import {afterEach, expect, spyOn, test} from 'bun:test';
import {Socket} from 'node:net';
import type {Message, ModelInfo} from '@cosmew/contracts';
import {
  CosmewIpcHost,
  RemoteCosmewClient,
  decodeWireValue,
  type FutrynBackendPorts,
  type RemoteBackendMessage,
  type RemoteClientMessage,
} from '@cosmew/sdk';
import {account, dialogFixture, model, selection, session} from '../../apps/tui/src/core/features/picker/test-fixture';
import {ModelsDialog} from '../../apps/tui/src/solid/features/models';
import {routed} from '../../apps/tui/src/solid/features/models/testing';
import {captureBackendExit} from '../../apps/tui/src/solid/testing/ux-audit-backend';
import {frameSocket} from '../../packages/sdk/src/remote/unix-socket';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function remoteFixture(ports: Partial<FutrynBackendPorts> = {}) {
  const {client} = dialogFixture(ports);
  let publications = 0;
  const host = new CosmewIpcHost(client, undefined, {
    detachOnDisconnect: true,
    onSnapshotChanged: () => publications++,
  });
  cleanups.push(() => host.dispose());

  async function connect() {
    const requests = new Set<(message: RemoteClientMessage) => void>();
    const replies = new Set<(message: RemoteBackendMessage) => void>();
    const sent: RemoteClientMessage[] = [];
    const received: RemoteBackendMessage[] = [];
    const inject = (message: RemoteBackendMessage) => {
      const frame = JSON.parse(JSON.stringify(message)) as RemoteBackendMessage;
      received.push(frame);
      for (const listener of replies) listener(frame);
    };
    const disconnect = host.attachTransport({
      send: inject,
      onMessage(listener) {
        requests.add(listener);
        return () => requests.delete(listener);
      },
    });
    const remote = await RemoteCosmewClient.connect({
      send(message) {
        const frame = JSON.parse(JSON.stringify(message)) as RemoteClientMessage;
        sent.push(frame);
        for (const listener of requests) listener(frame);
      },
      onMessage(listener) {
        replies.add(listener);
        return () => replies.delete(listener);
      },
      onExit: () => () => {},
      close: disconnect,
    });
    cleanups.push(() => remote.detach());
    return {
      remote,
      sent,
      inject,
      hello: received.find(message => message.type === 'hello-ack')!,
      snapshots: () => received.filter(message => message.type === 'snapshot'),
    };
  }
  return {client, connect, publications: () => publications};
}

test('the optional display language reaches remote clients through the existing preferences snapshot', async () => {
  const {client, connect} = remoteFixture();
  const {remote} = await connect();
  expect(remote.userPreferences().uiLanguage).toBeUndefined();

  await remote.call('updateUserPreferences', {uiLanguage: 'vi'});
  expect(client.userPreferences().uiLanguage).toBe('vi');
  expect(remote.userPreferences().uiLanguage).toBe('vi');
  expect((await connect()).remote.userPreferences().uiLanguage).toBe('vi');
});

test('a heavy session is sent in full once and small changes preserve the transcript', async () => {
  const messages: Message[] = Array.from({length: 150}, (_, index) => ({
    role: 'user',
    content: `${index} ${'a'.repeat(10_000)}`,
  }));
  const f = remoteFixture({startSession: () => ({id: session.id, selection, messages})});
  f.client.createSession();
  await Promise.resolve();
  expect(f.publications()).toBe(1); // Detached publication still updates daemon state.
  const a = await f.connect();
  expect(Buffer.byteLength(JSON.stringify(a.hello))).toBeGreaterThan(1_500_000);
  expect(decodeWireValue(a.hello.state)).toMatchObject({activeSession: {messages}});
  f.client.setMode('plan');
  await Promise.resolve();

  expect(a.snapshots()).toHaveLength(1);
  const [delta] = a.snapshots();
  expect(Buffer.byteLength(JSON.stringify(delta))).toBeLessThan(10_000);
  expect(delta!.state).toMatchObject({mode: 'plan'});
  expect(delta!.state).not.toHaveProperty('activeSession');
  expect(a.remote.activeSession()?.messages).toEqual(messages);
});

test('a nested in-place mutation reaches each client from its own baseline', async () => {
  const args = {path: 'first.txt'};
  const messages: Message[] = [
    {role: 'assistant', content: '', toolCalls: [{id: 'call-1', name: 'read', input: args}]},
  ];
  const {client, connect} = remoteFixture({startSession: () => ({id: session.id, selection, messages})});
  client.createSession();
  await Promise.resolve();
  const a = await connect();

  args.path = 'second.txt';
  const b = await connect();
  expect(decodeWireValue(b.hello.state)).toMatchObject({activeSession: {messages}});
  expect(a.remote.activeSession()?.messages[0]?.toolCalls?.[0]?.input).toEqual({path: 'first.txt'});
  client.setMode('plan');
  await Promise.resolve();
  expect(a.snapshots()[0]?.state).toHaveProperty('activeSession');
  expect(b.snapshots()[0]?.state).not.toHaveProperty('activeSession');
  expect(a.snapshots()[0]?.revision).toBe(b.snapshots()[0]?.revision);

  client.setMode('review');
  await Promise.resolve();
  for (const peer of [a, b]) {
    expect(peer.remote.mode()).toBe('review');
    expect(peer.remote.activeSession()?.messages[0]?.toolCalls?.[0]?.input).toEqual({path: 'second.txt'});
    expect(peer.snapshots()[1]?.state).not.toHaveProperty('activeSession');
  }
});

test('turn completion and clearing a session transmit explicit undefined and null', async () => {
  const finish = Promise.withResolvers<void>();
  const waiting = Promise.withResolvers<void>();
  const {client, connect} = remoteFixture({
    startSession: () => ({id: session.id, selection, messages: []}),
    async *sendTurn() {
      yield {type: 'started', requestId: 'turn-1'};
      waiting.resolve();
      await finish.promise;
      yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: 1, outputTokens: 0, costUSD: null}};
    },
  });
  const a = await connect();
  const events = (async () => {
    for await (const _event of a.remote.sendMessage('Test prompt')) {
      // Drain the stream so its terminal snapshot is published.
    }
  })();
  try {
    await waiting.promise;
    expect(a.remote.currentTurnId()).toBe('turn-1');
  } finally {
    finish.resolve();
    await events;
  }
  expect(
    a
      .snapshots()
      .some(frame =>
        Bun.deepEquals((frame.state as Record<string, unknown>).currentTurnId, {__cosmewWire: 'undefined'}),
      ),
  ).toBe(true);
  expect(a.remote.currentTurnId()).toBeUndefined();

  client.clearSessionView();
  await Promise.resolve();
  expect(a.snapshots().at(-1)?.state).toMatchObject({activeSession: null});
  expect(a.remote.activeSession()).toBeNull();
});

test('model metadata skips cached, unsupported, missing and offline lookups without an RPC', async () => {
  const unsupported = {
    ...model,
    id: 'no-reasoning',
    capabilities: {...model.capabilities, reasoning: 'unsupported' as const},
    reasoningEfforts: undefined,
  };
  const unknown = {...model, id: 'unknown-effort', reasoningEfforts: undefined};
  const f = remoteFixture({cachedModels: () => [model, unsupported, unknown]});
  const a = await f.connect();
  expect(a.remote.refreshModelMetadata()).toBeUndefined();
  expect(a.remote.refreshModelMetadata({modelId: unsupported.id})).toBeUndefined();
  expect(a.remote.refreshModelMetadata({modelId: 'missing'})).toBeUndefined();
  expect(a.remote.refreshModelMetadata({modelId: unknown.id, offline: true})).toBeUndefined();
  expect(a.sent).toEqual([{type: 'hello', protocolVersion: 6}]);
  expect(a.snapshots()).toEqual([]);
});

test('metadata RPCs share completion and backend getters that do not refresh publish no snapshot', async () => {
  const unknown = {...model, reasoningEfforts: undefined};
  const f = remoteFixture({cachedModels: () => [unknown]});
  const a = await f.connect();
  const pending = a.remote.refreshModelMetadata();
  expect(pending).toBeDefined();
  expect(a.remote.refreshModelMetadata()).toBe(pending);
  await pending;
  expect(a.remote.refreshModelMetadata()).toBeUndefined();
  expect(a.sent.filter(frame => frame.type === 'call' && frame.method === 'refreshModelMetadata')).toHaveLength(1);
  expect(f.publications()).toBe(0);
  expect(a.snapshots()).toEqual([]);
});

test('new effort metadata arrives in one snapshot before the refresh RPC completes', async () => {
  let cached: ModelInfo = {...model, reasoningEfforts: undefined};
  const ready = Promise.withResolvers<void>();
  const {connect, publications} = remoteFixture({
    cachedModels: () => [cached],
    refreshModelMetadata: () => ready.promise,
  });
  const a = await connect();
  const pending = a.remote.refreshModelMetadata();
  expect(pending).toBeDefined();
  expect(a.snapshots()).toHaveLength(0);
  cached = model;
  ready.resolve();
  await pending;

  expect(a.remote.cachedModels(account.id)[0]?.reasoningEfforts).toEqual(['low', 'high']);
  expect(a.snapshots()).toHaveLength(1);
  expect(publications()).toBe(1);
});

test('a no-op mutation sends no snapshot and empty or equal snapshots skip observers', async () => {
  const {client, connect} = remoteFixture();
  const a = await connect();
  const changes: ReadonlySet<string>[] = [];
  a.remote.onSnapshotChanged(keys => changes.push(keys));
  expect(await a.remote.stopBackgroundTask('missing')).toBe(false);
  expect(a.snapshots()).toEqual([]);
  expect(changes).toEqual([]);
  client.setMode('plan');
  await Promise.resolve();
  expect(a.snapshots()[0]?.revision).toBe(a.hello.revision + 1);
  expect(changes).toHaveLength(1);
  a.inject({type: 'snapshot', revision: a.hello.revision + 2, state: {}});
  a.inject({type: 'snapshot', revision: a.hello.revision + 3, state: {mode: 'plan'}});
  expect(changes).toHaveLength(1);
});

for (const hasMetadata of [true, false]) {
  test(`fast model scrolling ${hasMetadata ? 'skips known levels' : 'requests only the final unknown model'}`, async () => {
    const models = Array.from({length: 5}, (_, index) => ({
      ...model,
      id: `model-${index + 1}`,
      name: `Model ${index + 1}`,
      reasoningEfforts: hasMetadata && index !== 2 ? model.reasoningEfforts : undefined,
      capabilities:
        hasMetadata && index === 2 ? {...model.capabilities, reasoning: 'unsupported' as const} : model.capabilities,
    }));
    const fixture = dialogFixture({
      cachedModels: () => models,
      resolveSelection: () => ({...selection, modelId: models[0]!.id}),
    });
    const lookup = spyOn(fixture.client, 'refreshModelMetadata');
    const view = await routed(ModelsDialog.bind(null, {}), fixture);
    try {
      await view.mockInput.pressKeys(Array(4).fill('\x1b[B'), 0);
      await view.flush();
      expect(view.frame()).toMatch(/❯\s+model-5/);
      expect(lookup).not.toHaveBeenCalled();
      await Bun.sleep(150);
      expect(lookup.mock.calls).toEqual(hasMetadata ? [] : [[{accountId: account.id, modelId: 'model-5'}]]);
    } finally {
      await view.unmount();
      lookup.mockRestore();
    }
  });
}

test('throwing Unix socket observers leave other observers and subsequent frames intact', () => {
  const socket = new Socket();
  cleanups.push(() => {
    socket.destroy();
  });
  const transport = frameSocket<RemoteClientMessage, RemoteBackendMessage>(socket);
  const received: RemoteClientMessage[] = [];
  transport.onMessage(() => {
    throw new Error('observer failed');
  });
  transport.onMessage(message => received.push(message));

  socket.emit('data', Buffer.from('{"type":"client-focus","focused":true}\n'));
  expect(socket.destroyed).toBe(false);
  socket.emit('data', Buffer.from('{"type":"client-focus","focused":false}\n'));
  expect(received).toEqual([
    {type: 'client-focus', focused: true},
    {type: 'client-focus', focused: false},
  ]);
  expect(socket.destroyed).toBe(false);
});

test.each([
  ['oversized', Buffer.from('x'.repeat(129))],
  ['invalid JSON', Buffer.from('{malformed}\n')],
  ['invalid UTF-8', Buffer.from([0xff, 10])],
])('Unix socket destroys the stream on %s input', (_name, frame) => {
  const socket = new Socket();
  cleanups.push(() => {
    socket.destroy();
  });
  const transport = frameSocket<RemoteClientMessage, RemoteBackendMessage>(socket, 128);
  const received: RemoteClientMessage[] = [];
  transport.onMessage(message => received.push(message));

  socket.emit('data', frame);
  expect(socket.destroyed).toBe(true);
  expect(received).toHaveLength(0);
});

test('Unix socket accepts a 9 MiB frame with the default limit', () => {
  const socket = new Socket();
  cleanups.push(() => {
    socket.destroy();
  });
  const transport = frameSocket<RemoteBackendMessage, RemoteClientMessage>(socket);
  let received: RemoteBackendMessage | undefined;
  transport.onMessage(message => {
    received = message;
  });
  const payload = 'x'.repeat(9 * 1024 * 1024);
  socket.emit('data', Buffer.from(JSON.stringify({type: 'result', id: 'large', value: payload}) + '\n'));
  expect(socket.destroyed).toBe(false);
  expect(received?.type === 'result' && received.value === payload).toBe(true);
});

test('the backend exit banner shows a sanitized, bounded reason and preserves diagnostic lines', async () => {
  const prefix = 'Socket closed ';
  const diagnostic = await captureBackendExit(240, 24, ` \x1b[31mSocket\x1b[0m\t closed\r\n\x00 ${'x'.repeat(250)} `);
  expect(diagnostic).toContain('Cosmew backend process exited.');
  expect(diagnostic).toContain('BACKEND_EXITED · exit 23 · signal none');
  expect(diagnostic).toContain(`cosmew --resume ${session.id}`);
  expect(diagnostic).toContain('Diagnostic logs: terminal stderr.');
  expect(diagnostic).toContain(prefix + 'x'.repeat(200 - prefix.length) + '\n');
});
