import {expect, test} from 'bun:test';
import {
  messagesToTranscript,
  transcriptPlainText,
  type TranscriptState,
} from '../../apps/tui/src/core/features/transcript/logic';
import {createTranscriptBatcher} from '../../apps/tui/src/core/features/transcript/stream-batch';
import type {
  DesktopNotificationEvent,
  ModelEvent,
  PermissionPromptRequest,
  ToolResult,
  VerificationVerdict,
} from '@cosmew/contracts';
import {
  CosmewIpcHost,
  RemoteCosmewClient,
  type FutrynBackendPorts,
  type RemoteBackendMessage,
  type RemoteClientMessage,
} from '@cosmew/sdk';
import {dialogFixture, selection, session} from '../../apps/tui/src/core/features/picker/test-fixture';

const completed = {
  type: 'completed',
  finishReason: 'stop',
  usage: {inputTokens: 1, outputTokens: 1, costUSD: null},
} as const;
const toolResult = {
  type: 'toolResult',
  result: {callId: 'read-1', name: 'read', status: 'ok', content: 'read once'},
} satisfies {type: 'toolResult'; result: ToolResult};

function fixture(sendTurn: FutrynBackendPorts['sendTurn'], ports?: Partial<FutrynBackendPorts>) {
  const {client} = dialogFixture({
    startSession: () => ({id: session.id, selection, messages: []}),
    sendTurn,
    ...ports,
  });
  client.createSession();
  client.setUserInputAvailable(true);
  const background: DesktopNotificationEvent[] = [];
  const connectionCounts: number[] = [];
  const host = new CosmewIpcHost(client, undefined, {
    detachOnDisconnect: true,
    onBackgroundNotification: event => background.push(event),
    onClientsChanged: count => connectionCounts.push(count),
  });

  const connect = async () => {
    const requests = new Set<(message: RemoteClientMessage) => void>();
    const replies = new Set<(message: RemoteBackendMessage) => void>();
    const disconnects = new Set<() => void>();
    const sent: RemoteClientMessage[] = [];
    host.attachTransport({
      send: message => replies.forEach(reply => reply(structuredClone(message))),
      onMessage(listener) {
        requests.add(listener);
        return () => requests.delete(listener);
      },
      onDisconnect(listener) {
        disconnects.add(listener);
        return () => disconnects.delete(listener);
      },
    });
    const remote = await RemoteCosmewClient.connect({
      send(message) {
        sent.push(message);
        requests.forEach(request => request(structuredClone(message)));
      },
      onMessage(listener) {
        replies.add(listener);
        return () => replies.delete(listener);
      },
      onExit: () => () => {},
      close: () => disconnects.forEach(disconnect => disconnect()),
    });
    return {remote, sent};
  };
  return {client, host, connect, background, connectionCounts};
}

async function collect(stream: AsyncIterable<ModelEvent>) {
  const events: ModelEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

async function readThroughTool(remote: RemoteCosmewClient) {
  const stream = remote.sendMessage('test prompt');
  for (;;) {
    const next = await stream.next();
    if (next.done) throw new Error('Turn ended before the first tool result.');
    if (next.value.type === 'toolResult') return stream;
  }
}

test('disconnect leaves an unattended turn running and delivers its completion once', async () => {
  const end = Promise.withResolvers<void>();
  const delivered = Promise.withResolvers<void>();
  let aborted = false;
  const {client, host, connect, background, connectionCounts} = fixture(async function* (_id, _text, signal) {
    yield {type: 'started', requestId: 'unattended'};
    yield {type: 'textDelta', text: 'Before '};
    yield toolResult;
    await end.promise;
    aborted = signal?.aborted ?? false;
    yield {type: 'textDelta', text: 'after'};
    yield completed;
  });
  const removeListener = client.onDesktopNotification(() => delivered.resolve());
  try {
    const {remote, sent} = await connect();
    const stream = await readThroughTool(remote);
    remote.detach();
    expect(connectionCounts).toEqual([1, 0]);
    expect(client.isSending()).toBe(true);
    expect(sent.some(message => message.type === 'cancel' || message.type === 'shutdown')).toBe(false);
    end.resolve();
    await delivered.promise;
    expect(aborted).toBe(false);
    expect(background.map(event => event.id)).toEqual(['turn:unattended:completed']);
    await stream.return();
  } finally {
    end.resolve();
    removeListener();
    await host.dispose();
  }
});

test('reattach replays flushed deltas and tool results once, then broadcasts live events', async () => {
  const end = Promise.withResolvers<void>();
  let toolRuns = 0;
  const {host, connect, background} = fixture(async function* () {
    yield {type: 'started', requestId: 'reattached'};
    yield {type: 'textDelta', text: 'Before '};
    toolRuns++;
    yield toolResult;
    yield {type: 'textDelta', text: 'buffered '};
    await end.promise;
    yield {type: 'textDelta', text: 'after'};
    yield completed;
  });
  try {
    const first = (await connect()).remote;
    const stream = await readThroughTool(first);
    const id = first.activeStreamId();
    expect(id).toBeString();
    first.detach();
    await stream.return();

    const second = (await connect()).remote;
    const third = (await connect()).remote;
    expect(second.activeStreamId()).toBe(id);
    expect(second.activeStreamPrompt()).toBe('test prompt');
    second.reportFocus(false);
    third.reportFocus(true);
    const secondStream = collect(second.attachActiveStream());
    const thirdStream = collect(third.attachActiveStream());
    end.resolve();

    const events = await secondStream;
    expect(await thirdStream).toEqual(events);
    expect(events.filter(event => event.type === 'toolResult')).toEqual([toolResult]);
    expect(events.flatMap(event => (event.type === 'textDelta' ? [event.text] : [])).join('')).toBe(
      'Before buffered after',
    );
    expect(toolRuns).toBe(1);
    expect(second.activeStreamId()).toBeNull();
    expect(background).toEqual([]);
    second.detach();
    third.detach();
  } finally {
    end.resolve();
    await host.dispose();
  }
});

test('pending permission survives disconnect with its scope hash and one approval notification', async () => {
  const ask = Promise.withResolvers<void>();
  let original: PermissionPromptRequest;
  let decision: string | undefined;
  const {client, host, connect, background} = fixture(async function* (_id, _text, signal) {
    yield {type: 'started', requestId: 'permission'};
    yield toolResult;
    await ask.promise;
    decision = await client.requestPermission(
      {
        capability: 'process.execute',
        action: 'exec_command',
        target: 'echo fixture',
        reason: 'test approval',
      },
      signal,
    );
    yield completed;
  });
  const requested = Promise.withResolvers<PermissionPromptRequest>();
  const stop = client.onInteractionEvent(event => {
    if (event.type === 'permission.requested') requested.resolve(event.request);
  });
  try {
    const first = (await connect()).remote;
    const stream = await readThroughTool(first);
    first.reportFocus(false);
    first.setUiHandlers({
      onPermissionPrompt: () => {
        throw new Error('Detached prompts use snapshots.');
      },
    });
    ask.resolve();
    original = await requested.promise;
    await Promise.resolve();
    expect(first.listPendingPermissions()).toEqual([original]);
    first.detach();

    const second = (await connect()).remote;
    expect(second.listPendingPermissions()).toEqual([original]);
    const events = collect(second.attachActiveStream());
    await expect(second.call('resolvePermission', original.approvalId, 'invalid', 'once')).rejects.toBeDefined();
    expect(second.listPendingPermissions()).toEqual([original]);
    await second.call('resolvePermission', original.approvalId, original.scopeHash, 'once');
    expect((await events).at(-1)).toEqual(completed);
    expect(decision).toBe('once');
    expect(background.filter(event => event.kind === 'approval_needed').map(event => event.id)).toEqual([
      `approval:${original.approvalId}`,
    ]);
    await stream.return();
    second.detach();
  } finally {
    ask.resolve();
    stop();
    await host.dispose();
  }
});

test('return detaches one subscriber and AbortSignal from another subscriber cancels the shared turn', async () => {
  const cancelled = Promise.withResolvers<void>();
  const {client, host, connect} = fixture(async function* (_id, _text, signal) {
    yield {type: 'started', requestId: 'cancelled'};
    yield toolResult;
    await new Promise<void>(resolve => {
      if (signal?.aborted) resolve();
      else signal?.addEventListener('abort', () => resolve(), {once: true});
    });
    cancelled.resolve();
  });
  try {
    const first = (await connect()).remote;
    const original = await readThroughTool(first);
    first.detach();
    await original.return();

    const {remote: second, sent: secondMessages} = await connect();
    const replay = second.attachActiveStream(undefined, {cancelOnReturn: false});
    expect((await replay.next()).value).toEqual({type: 'started', requestId: 'cancelled'});
    await replay.return();
    expect(secondMessages.at(-1)?.type).toBe('stream-detach');
    expect(secondMessages.some(message => message.type === 'cancel')).toBe(false);
    expect(client.isSending()).toBe(true);

    const {remote: third, sent: thirdMessages} = await connect();
    const controller = new AbortController();
    const attached = third.attachActiveStream(undefined, {signal: controller.signal, cancelOnReturn: false});
    expect((await attached.next()).value).toEqual({type: 'started', requestId: 'cancelled'});
    controller.abort();
    await cancelled.promise;
    await collect(attached);
    expect(thirdMessages.at(-1)?.type).toBe('cancel');
    expect(client.isSending()).toBe(false);
    second.detach();
    third.detach();
  } finally {
    await host.dispose();
  }
});

test('the Solid shell reopens an existing approval and unmounts without dismissing it', async () => {
  const {SolidShell} = await import('../../apps/tui/src/solid/shell');
  const {renderSolid} = await import('../../apps/tui/src/solid/testing/render-solid');
  const {waitForFrame, settle} = await import('../../apps/tui/src/solid/testing/wait');
  const asking = Promise.withResolvers<void>();
  const cancelled = Promise.withResolvers<void>();
  const {client, host, connect} = fixture(async function* (_id, _text, signal) {
    yield {type: 'started', requestId: 'solid-replay'};
    yield {type: 'textDelta', text: 'Earlier output'};
    await client.requestPermission(
      {
        capability: 'process.execute',
        action: 'exec_command',
        target: 'echo detached-approval',
        reason: 'Testing',
      },
      signal,
    );
    asking.resolve();
    yield {type: 'textDelta', text: 'Waiting for Esc'};
    await new Promise<void>(resolve => {
      if (signal?.aborted) resolve();
      else signal?.addEventListener('abort', () => resolve(), {once: true});
    });
    cancelled.resolve();
  });
  client.trustWorkspace();
  try {
    const first = (await connect()).remote;
    const original = first.sendMessage('Return to the running turn');
    expect((await original.next()).value?.type).toBe('started');
    first.detach();
    await original.return();

    const mount = (remote: RemoteCosmewClient) =>
      renderSolid(() => SolidShell({client: remote, detachOnExit: true}), {
        client: remote,
        width: 100,
        rows: 35,
      });
    const middle = (await connect()).remote;
    const secondView = await mount(middle);
    try {
      await waitForFrame({lastFrame: secondView.frame}, frame => frame.includes('detached-approval'));
    } finally {
      await secondView.unmount();
      middle.detach();
    }

    const {remote, sent} = await connect();
    const request = remote.listPendingPermissions()[0];
    expect(request?.target).toContain('detached-approval');
    expect(client.toolsEnabled()).toBe(true);
    const view = await mount(remote);
    try {
      await waitForFrame({lastFrame: view.frame}, frame => frame.includes('detached-approval'));
      await view.press('1');
      await asking.promise;
      await waitForFrame({lastFrame: view.frame}, frame => frame.includes('Waiting for Esc'));
      expect(view.frame()).toContain('Earlier output');
      await view.press('\x1b');
      await cancelled.promise;
      await settle();
      expect(sent.some(message => message.type === 'cancel')).toBe(true);
      expect(client.isSending()).toBe(false);
    } finally {
      await view.unmount();
      remote.detach();
    }
  } finally {
    await host.dispose();
  }
});

test('a backend-owned scheduled turn streams to a reattached UI without a reverse executor', async () => {
  const checkpoint = Promise.withResolvers<void>();
  const end = Promise.withResolvers<void>();
  const {host, connect, client} = fixture(async function* () {
    yield {type: 'started', requestId: 'scheduled-1'};
    yield {type: 'textDelta', text: 'Part one '};
    yield toolResult;
    checkpoint.resolve();
    await end.promise;
    yield {type: 'textDelta', text: 'part two'};
    yield completed;
  });
  try {
    const run = client.executeScheduledTurn(
      {
        id: 'job-1',
        sessionId: session.id,
        kind: 'schedule',
        prompt: 'Scheduled prompt',
        status: 'running',
        maxIterations: 1,
        intervalMs: 1000,
        completedIterations: 0,
        consecutiveErrors: 0,
        createdAt: new Date(0).toISOString(),
      },
      1,
      new AbortController().signal,
    );
    await checkpoint.promise;
    const {remote} = await connect();
    expect(remote.activeStreamPrompt()).toBe('Scheduled prompt');
    const events = collect(remote.attachActiveStream());
    end.resolve();
    expect((await events).at(-1)).toEqual(completed);
    expect(await run).toMatchObject({text: 'Part one part two'});
    remote.detach();
  } finally {
    end.resolve();
    await host.dispose();
  }
});

test('reattach exposes the original question and plan revision after disconnect', async () => {
  const {client, host, connect} = fixture(async function* () {});
  try {
    const {remote: first} = await connect();
    const question = client.askUser([{id: 'confirm', header: 'Check', question: 'Continue?', options: []}]);
    client.setPermissionMode('plan');
    const plan = client.proposePlan('Check the pending plan');
    const pendingQuestion = client.listPendingQuestions()[0]!;
    const pendingPlan = client.pendingPlanApproval()!;
    first.detach();

    const {remote: second} = await connect();
    expect(second.listPendingQuestions()).toEqual([pendingQuestion]);
    expect(second.pendingPlanApproval()).toEqual(pendingPlan);
    await second.call('dismissQuestion', pendingQuestion.questionId);
    await second.call('resolvePlanApproval', {feedback: 'Revise before proceeding.'});
    expect(await question).toMatchObject({kind: 'dismissed'});
    expect(await plan).toMatchObject({kind: 'feedback', feedback: 'Revise before proceeding.'});
    second.detach();
  } finally {
    await host.dispose();
  }
});

for (const {count, size, retained} of [
  {count: 2100, size: 5, retained: 2000},
  {count: 4, size: 600_000, retained: 3},
]) {
  test(`replay retains the newest events within its ${count > 2000 ? 'event' : 'byte'} limit`, async () => {
    const waiting = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const {host, connect} = fixture(async function* () {
      for (let i = 0; i < count; i++) {
        yield {
          type: 'toolOutputDelta',
          callId: String(i),
          name: 'exec_command',
          stream: 'stdout',
          text: 'x'.repeat(size),
        };
      }
      waiting.resolve();
      await finish.promise;
    });
    try {
      const {remote: first} = await connect();
      const stream = first.sendMessage('Bounded replay');
      await stream.next();
      first.detach();
      await stream.return();
      await waiting.promise;

      const {remote: second} = await connect();
      const replay = collect(second.attachActiveStream());
      finish.resolve();
      const events = await replay;
      expect(events).toHaveLength(retained);
      expect(events[0]).toMatchObject({callId: String(count - retained)});
      expect(events.at(-1)).toMatchObject({callId: String(count - 1)});
      second.detach();
    } finally {
      finish.resolve();
      await host.dispose();
    }
  });
}

test('reattach during post-turn work renders the committed verification warning once', async () => {
  const committed = Promise.withResolvers<void>();
  const settle = Promise.withResolvers<void>();
  const warning = '⚠ Not verified: 0/1 requirements';
  const verdict = {
    turnId: 'verification-reattach',
    mode: 'strict',
    status: 'unknown',
    generation: 0,
    required: 1,
    passed: 0,
    criteria: [],
    evidence: [],
    stopReason: 'round_limit',
    budget: {limits: {}, used: {steps: 0, toolCalls: 0, tokens: 0, durationMs: 0, knownCostUSD: 0}, corrections: 0},
  } satisfies VerificationVerdict;
  const {client, host, connect} = fixture(
    async function* () {
      yield {type: 'started', requestId: verdict.turnId};
      yield {type: 'textDelta', text: 'Changes made.'};
      yield {type: 'verification.completed', verdict};
      yield {type: 'textDelta', source: 'host-verification', text: '\n\n' + warning};
      yield completed;
    },
    {
      getSession: () => undefined,
      async afterTurnCompleted() {
        committed.resolve();
        await settle.promise;
      },
    },
  );
  try {
    const first = (await connect()).remote;
    const live = first.sendMessage('Change it');
    while (true) {
      const next = await live.next();
      if (next.done) throw new Error('Expected the verification status line.');
      if (next.value.type === 'textDelta' && next.value.source === 'host-verification') break;
    }
    await committed.promise;
    expect(client.activeSession()?.messages.at(-1)?.content).toContain(warning);
    first.detach();
    await live.return();

    const remote = (await connect()).remote;
    expect(remote.activeStreamId()).toBeString();
    let state: TranscriptState = {items: messagesToTranscript(remote.activeSession()?.messages ?? [])};
    const batcher = createTranscriptBatcher(state, next => (state = next));
    batcher.apply({type: 'begin', id: 'replay', prompt: 'Change it', now: 1});
    const replay = remote.attachActiveStream();
    for (let index = 0; index < 4; index++) {
      const next = await replay.next();
      if (next.done) throw new Error('Expected the verification replay.');
      batcher.apply({type: 'event', event: next.value, now: 2});
    }
    expect(transcriptPlainText(batcher.snapshot().items).match(/⚠ Not verified:/g)).toHaveLength(1);
    settle.resolve();
    for await (const event of replay) batcher.apply({type: 'event', event, now: 3});
    batcher.apply({type: 'finish', now: 4});
    expect(transcriptPlainText(state.items).match(/⚠ Not verified:/g)).toHaveLength(1);
    expect(remote.activeSession()?.messages.at(-1)?.content).toBe('Changes made.\n\n' + warning);
    batcher.dispose();
    remote.detach();
  } finally {
    settle.resolve();
    await host.dispose();
  }
});
