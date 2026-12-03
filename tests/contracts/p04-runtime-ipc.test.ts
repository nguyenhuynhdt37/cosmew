import {expect, spyOn, test} from 'bun:test';
import {Socket} from 'node:net';
import {CosmewIpcHost, RemoteCosmewClient, type RemoteBackendMessage, type RemoteClientMessage} from '@cosmew/sdk';
import type {Message} from '@cosmew/contracts';
import {dialogFixture, selection, session} from '../../apps/tui/src/core/features/picker/test-fixture';
import {frameSocket} from '../../packages/sdk/src/remote/unix-socket';

async function fixture(messages: Message[], enabled: boolean) {
  const previous = process.env.COSMEW_OPT_RUNTIME;
  process.env.COSMEW_OPT_RUNTIME = enabled ? 'on' : 'off';
  let sessionReads = 0;
  const release = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const {client} = dialogFixture({
    listSessions: () => {
      sessionReads++;
      return [];
    },
    startSession: () => ({id: session.id, selection, messages}),
    async *sendTurn() {
      entered.resolve();
      await release.promise;
      yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: 0, outputTokens: 0, costUSD: null}};
    },
  });
  client.createSession();
  const host = new CosmewIpcHost(client, undefined, {detachOnDisconnect: true});
  let request: (message: RemoteClientMessage) => void = () => {};
  const replies = new Set<(message: RemoteBackendMessage) => void>();
  const frames: RemoteBackendMessage[] = [];
  const disconnect = host.attachTransport({
    send(message) {
      frames.push(message);
      for (const reply of [...replies]) reply(message);
    },
    onMessage(listener) {
      request = listener;
      return () => {};
    },
  });
  const remote = await RemoteCosmewClient.connect({
    send: message => request(message),
    onMessage(listener) {
      replies.add(listener);
      return () => replies.delete(listener);
    },
    onExit: () => () => {},
    close: disconnect,
  });
  return {
    client,
    remote,
    frames,
    sessionReads: () => sessionReads,
    entered,
    release,
    async close() {
      await host.dispose();
      remote.detach();
      if (previous === undefined) delete process.env.COSMEW_OPT_RUNTIME;
      else process.env.COSMEW_OPT_RUNTIME = previous;
    },
  };
}

test('rapid turn notifications reuse expensive snapshot getters and refresh at turn end', async () => {
  for (const enabled of [false, true]) {
    const f = await fixture([], enabled);
    const turn = (async () => {
      for await (const _ of f.remote.sendMessage('hello')) {
      }
    })();
    try {
      await f.entered.promise;
      await Promise.resolve();
      const before = f.sessionReads();
      for (let tick = 0; tick < 20; tick++) {
        f.client.planUpdated();
        await Promise.resolve();
      }
      expect(f.sessionReads() - before).toBe(enabled ? 0 : 40);
      const midTurn = f.sessionReads();
      f.release.resolve();
      await turn;
      expect(f.sessionReads()).toBeGreaterThan(midTurn);
    } finally {
      f.release.resolve();
      await turn;
      await f.close();
    }
  }
});

test('media-heavy session hello keeps attachment labels and original model bytes', async () => {
  const attachment = {mime: 'image/png' as const, name: 'evidence.png', data: 'a'.repeat(17 * 1024 * 1024)};
  const messages: Message[] = ['a', 'b'].map(toolCallId => ({
    role: 'tool',
    content: 'evidence',
    toolCallId,
    toolName: 'read',
    attachments: [attachment],
  }));
  const legacy = await fixture(messages, false);
  try {
    const hello = legacy.frames.find(message => message.type === 'hello-ack');
    expect(Buffer.byteLength(JSON.stringify(hello))).toBeGreaterThan(32 * 1024 * 1024);
  } finally {
    await legacy.close();
  }
  const f = await fixture(messages, true);
  try {
    const hello = f.frames.find(message => message.type === 'hello-ack');
    expect(Buffer.byteLength(JSON.stringify(hello))).toBeLessThan(32 * 1024);
    expect(f.remote.activeSession()?.messages[0]?.attachments?.[0]).toEqual({
      mime: 'image/png',
      name: 'evidence.png',
      data: '',
    });
    expect(f.client.activeSession()?.messages[0]?.attachments?.[0]?.data.length).toBe(17 * 1024 * 1024);
  } finally {
    await f.close();
  }
});

test('a rejected outgoing frame writes zero bytes and leaves the connection usable', () => {
  const prev = process.env.COSMEW_OPT_RUNTIME;
  for (const enabled of [false, true]) {
    process.env.COSMEW_OPT_RUNTIME = enabled ? 'on' : 'off';
    const socket = new Socket();
    const write = spyOn(socket, 'write').mockReturnValue(true);
    try {
      const transport = frameSocket<unknown, {type: string; text?: string}>(socket, 128);
      expect(() => transport.send({type: 'test', text: '🌱'.repeat(33)})).toThrow(/frame/i);
      expect(write).toHaveBeenCalledTimes(0);
      expect(socket.destroyed).toBe(!enabled);
      if (enabled) {
        transport.send({type: 'test'});
        expect(write).toHaveBeenCalledTimes(1);
      }
    } finally {
      write.mockRestore();
      socket.destroy();
      if (prev === undefined) delete process.env.COSMEW_OPT_RUNTIME;
      else process.env.COSMEW_OPT_RUNTIME = prev;
    }
  }
});
