import {expect, jest, test} from 'bun:test';
import {CosmewError, type ModelEvent} from '@cosmew/contracts';
import {
  CosmewIpcHost,
  RemoteCosmewClient,
  decodeWireValue,
  type FutrynBackendPorts,
  type RemoteBackendMessage,
  type RemoteClientMessage,
} from '@cosmew/sdk';
import {dialogFixture, selection} from '../../core/features/picker/test-fixture';

async function connect(sendTurn: FutrynBackendPorts['sendTurn']) {
  const {client} = dialogFixture({startSession: () => ({id: 'batch', selection, messages: []}), sendTurn});
  const sent: RemoteBackendMessage[] = [];
  let fromUI!: (message: RemoteClientMessage) => void;
  const toUI = new Set<(message: RemoteBackendMessage) => void>();
  const host = new CosmewIpcHost(client, {
    send(message) {
      sent.push(message);
      toUI.forEach(listener => listener(message));
    },
    onMessage(listener) {
      fromUI = listener;
      return () => {};
    },
  });
  const remote = await RemoteCosmewClient.connect({
    send: message => queueMicrotask(() => fromUI(message)),
    onMessage(listener) {
      toUI.add(listener);
      return () => toUI.delete(listener);
    },
    onExit: () => () => {},
    close: () => toUI.clear(),
  });
  return {client, remote, host, sent};
}

async function collect(remote: RemoteCosmewClient, signal?: AbortSignal) {
  const events: ModelEvent[] = [];
  for await (const event of remote.sendMessage('stream a response', {signal})) events.push(event);
  return events;
}

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const drain = async () => {
  for (let tick = 0; tick < 16; tick++) await Promise.resolve();
};
const completed = {
  type: 'completed',
  finishReason: 'stop',
  usage: {inputTokens: null, outputTokens: null, costUSD: null},
} as const;
const payload = (message: RemoteBackendMessage) =>
  message.type === 'stream-item' ? (decodeWireValue(message.value) as ModelEvent) : undefined;

test('the host coalesces a 25-second stream and flushes before tools, questions and completion', async () => {
  const fragments = Array.from({length: 1000}, (_, i) => `[${i}]`);
  const boundary = Promise.withResolvers<void>();
  const proceed = Promise.withResolvers<void>();
  let released = 0;
  const {client, remote, host, sent} = await connect(async function* (_id, _text, signal) {
    yield {type: 'started', requestId: 'turn'};
    for (const text of fragments) {
      released++;
      yield {type: 'textDelta', text};
      await pause(25);
    }
    boundary.resolve();
    await proceed.promise;
    yield {type: 'textDelta', text: ' before tool'};
    yield {type: 'toolCallComplete', call: {id: 'tool', name: 'sample', input: {}}};
    yield {type: 'reasoningDelta', text: 'reason '};
    yield {type: 'reasoningDelta', text: 'before prompt'};
    await client.askUser([{id: 'continue', header: 'Continue', question: 'Continue?', options: []}], signal);
    yield {type: 'textDelta', text: ' after prompt'};
    yield completed;
  });
  try {
    client.setUserInputAvailable(true);
    remote.setUiHandlers({onQuestionPrompt: () => null});
    jest.useFakeTimers();
    const result = collect(remote);
    for (let index = 0; index < fragments.length; index++) {
      await drain();
      expect(released).toBe(index + 1);
      jest.advanceTimersByTime(25);
    }
    await boundary.promise;
    const beforeBoundary = sent.length;
    proceed.resolve();
    const events = await result;
    const count = sent.slice(0, beforeBoundary).filter(message => payload(message)?.type === 'textDelta').length;
    const activity = sent
      .slice(0, beforeBoundary)
      .filter(
        message =>
          message.type === 'event' &&
          'channel' in message &&
          message.channel === 'reactive' &&
          (decodeWireValue(message.payload) as {kind: string}).kind === 'streaming',
      ).length;
    console.info(
      `P5 IPC / 25 s: delta messages ${fragments.length} -> ${count} (${count / 25}/s); streaming notifications ${fragments.length} -> ${activity}`,
    );
    expect(count).toBeLessThanOrEqual(525);
    expect(activity).toBe(1);
    expect(
      events
        .filter(event => event.type === 'textDelta')
        .map(event => event.text)
        .join(''),
    ).toBe(fragments.join('') + ' before tool after prompt');
    expect(events.slice(-5)).toEqual([
      {type: 'textDelta', text: ' before tool'},
      {type: 'toolCallComplete', call: {id: 'tool', name: 'sample', input: {}}},
      {type: 'reasoningDelta', text: 'reason before prompt'},
      {type: 'textDelta', text: ' after prompt'},
      completed,
    ]);
    const reason = sent.findIndex(message => payload(message)?.type === 'reasoningDelta');
    const question = sent.findIndex(
      message => message.type === 'reverse-call' && message.target === 'ui.questionPrompt',
    );
    expect(reason).toBeGreaterThan(0);
    expect(question).toBeGreaterThan(reason);
  } finally {
    jest.useRealTimers();
    await remote.shutdown();
    await host.dispose();
  }
});

for (const interrupted of ['cancel', 'error', 'shutdown'] as const) {
  test(`the host flushes pending text before ${interrupted}`, async () => {
    let input!: () => void;
    const ready = Promise.withResolvers<void>();
    const fixture = await connect(async function* (_id, _text, signal) {
      yield {type: 'textDelta', text: 'pending '};
      yield {type: 'textDelta', text: 'tail'};
      await new Promise<void>(resolve => {
        input = resolve;
        ready.resolve();
        signal?.addEventListener('abort', () => resolve(), {once: true});
      });
      if (interrupted === 'error') throw new CosmewError('TRANSPORT');
    });
    const controller = new AbortController();
    const items: ModelEvent[] = [];
    const result = (async () => {
      try {
        for await (const event of fixture.remote.sendMessage('prompt', {signal: controller.signal})) items.push(event);
        return undefined;
      } catch (error) {
        return error;
      }
    })();
    try {
      await ready.promise;
      expect(fixture.sent.filter(message => payload(message)?.type === 'textDelta')).toHaveLength(0);
      if (interrupted === 'cancel') controller.abort();
      else if (interrupted === 'error') input();
      else await fixture.remote.shutdown();
      const error = await result;
      const tail = fixture.sent.findIndex(message => payload(message)?.type === 'textDelta');
      const end = fixture.sent.findIndex(
        message =>
          message.type ===
          (interrupted === 'shutdown' ? 'shutdown-ack' : interrupted === 'error' ? 'stream-error' : 'stream-end'),
      );
      expect(tail).toBeGreaterThan(0);
      expect(end).toBeGreaterThan(tail);
      expect(payload(fixture.sent[tail]!)).toEqual({type: 'textDelta', text: 'pending tail'});
      expect(items).toEqual([{type: 'textDelta', text: 'pending tail'}]);
      if (interrupted === 'error') expect(error).toMatchObject({code: 'TRANSPORT'});
    } finally {
      await fixture.remote.shutdown();
      await fixture.host.dispose();
    }
  });
}
