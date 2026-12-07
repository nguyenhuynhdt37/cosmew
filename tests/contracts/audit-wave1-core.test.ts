import {afterEach, expect, test} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  CosmewError,
  type ConversationStore,
  type ExecutionEventData,
  type HookOutcome,
  type HookPort,
  type HooksSnapshot,
  type Message,
  type ModelEvent,
  type ModelPort,
  type ModelRequest,
  type RecoveredConversation,
  type ScheduledJobEvent,
  type SkillsPort,
  type ToolCall,
  type ToolPort,
  type ToolResult,
  type Usage,
} from '@cosmew/contracts';
import {Conversation, GoalRunner, SessionScheduler} from '@cosmew/core';
import {openPrivateDatabase, SqliteConversations} from '@cosmew/persistence';
import {extractTranscriptSteps} from '../../packages/agents/src/transcript-format';
import {ProgressQueue} from '../../packages/core/src/agent/progress-queue';
import {TurnTools} from '../../packages/core/src/agent/turn-tools';
import {VerificationTurn, verificationStatusLine} from '../../packages/core/src/agent/verification';
import {deriveContinuationLedger, hideSuperseded} from '../../packages/core/src/context/continuation-ledger';
import {summarizeWithModel} from '../../packages/core/src/context/model-compaction';
import {type GoalTurnResult} from '../../packages/core/src/automation/goal-runner';

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) {
    cleanups.pop()!();
  }
});

function createDbStore() {
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-audit-core-'));
  const db = openPrivateDatabase(dir);
  cleanups.push(() => {
    db.close();
    rmSync(dir, {recursive: true, force: true});
  });
  return {dir, store: new SqliteConversations(db)};
}

const selection = {accountId: crypto.randomUUID(), modelId: 'audit-model'};
const usage: Usage = {inputTokens: 12, outputTokens: 6, costUSD: null};

const emptyHooksSnapshot: HooksSnapshot = {
  supported: true,
  hooks: [],
  untrustedPendingCount: 0,
  installedCounts: {},
  untrustedRepoCount: 0,
  untrustedPluginCount: 0,
  diagnostics: [],
};

test('TurnSampler + TurnTools + ProgressQueue: breaking during drainTools marks cancelled, skips PostModelRequest yield, clears waiter, and caps publishHook', async () => {
  const queue = new ProgressQueue();
  for (let i = 0; i < 160; i++) {
    queue.publishHook({type: 'hook.ran', event: 'PreToolUse', name: 'test-hook', summary: 'ok'});
  }
  expect(queue.size).toBe(128);

  const {store} = createDbStore();
  let postModelStatus: string | undefined;
  let postModelYieldedHook = false;

  const hooks: HookPort = {
    snapshot: () => emptyHooksSnapshot,
    async run(input): Promise<HookOutcome> {
      if (input.event === 'PostModelRequest') {
        postModelStatus = input.modelRequestStatus;
        return {
          action: 'continue',
          events: [{type: 'hook.ran', event: 'PostModelRequest', name: 'post-model', summary: 'ok'}],
        };
      }
      return {action: 'continue', events: []};
    },
  };

  const model: ModelPort = {
    generate: async () => {
      throw new CosmewError('UNSUPPORTED');
    },
    async *stream(): AsyncGenerator<ModelEvent> {
      yield {type: 'toolCallComplete', call: {id: 'slow-1', name: 'read', input: {path: 'a.ts'}}};
      yield {type: 'completed', finishReason: 'tool_calls', usage};
    },
  };

  const tools: ToolPort = {
    descriptors: () => [{name: 'read', description: 'Read', capability: 'fs.read', inputSchema: {type: 'object'}}],
    async invoke(call, _signal, onProgress): Promise<ToolResult> {
      onProgress?.({stream: 'stdout', text: 'chunk-before-break'});
      await new Promise(resolve => setTimeout(resolve, 15));
      return {callId: call.id, name: call.name, status: 'ok', content: 'done'};
    },
  };

  const conv = new Conversation(selection, model, store, undefined, tools, undefined, undefined, {hooks});
  for await (const ev of conv.send('Read a.ts')) {
    if (ev.type === 'hook.ran' && ev.event === 'PostModelRequest') postModelYieldedHook = true;
    if (ev.type === 'toolOutputDelta') break;
  }

  expect(postModelStatus).toBe('cancelled');
  expect(postModelYieldedHook).toBe(false);
  const recovered = store.recover(conv.id);
  expect(recovered.turns[0]?.state).toBe('cancelled');
  const finished = recovered.turns[0]?.events.findLast(e => e.data.type === 'model.finished');
  expect(finished?.data).toMatchObject({type: 'model.finished', outcome: 'cancelled', errorCode: 'CANCELLED'});
});

test('TurnTools.drain clears ProgressQueue waiter when exiting early', async () => {
  const queue = new ProgressQueue();
  const tools = new TurnTools({
    budget: {},
    signal: new AbortController().signal,
    progress: queue,
    parallelSlots: 1,
    record: () => 1,
    workExhausted: () => undefined,
    onSettled: () => {},
  });

  const flight = {
    call: {id: 'c1', name: 'read', input: {path: 'a.ts'}},
    settled: new Promise<{result: ToolResult}>(resolve => {
      setTimeout(() => resolve({result: {callId: 'c1', name: 'read', status: 'ok', content: 'ok'}}), 50);
    }),
  };

  queue.publish({id: 'c1', name: 'read', input: {path: 'a.ts'}}, {stream: 'stdout', text: 'first-chunk'});
  for await (const ev of tools.drain([flight])) {
    expect(ev.type).toBe('toolOutputDelta');
    break;
  }

  let secondWaiterResolved = false;
  const ready = queue.ready().then(() => {
    secondWaiterResolved = true;
  });
  queue.wake();
  await ready;
  expect(secondWaiterResolved).toBe(true);
});

test('TurnRun preemptive steer queued before request 0 merges into first request without losing a round', async () => {
  const {store} = createDbStore();
  const requests: ModelRequest[] = [];
  let conv!: Conversation;

  const hooks: HookPort = {
    snapshot: () => emptyHooksSnapshot,
    async run(input): Promise<HookOutcome> {
      if (input.event === 'UserPromptSubmit') {
        const steered = conv.steer('Also check edge cases.');
        expect(steered.accepted).toBe(true);
      }
      return {action: 'continue', events: []};
    },
  };

  const model: ModelPort = {
    generate: async () => {
      throw new CosmewError('UNSUPPORTED');
    },
    async *stream(request): AsyncGenerator<ModelEvent> {
      requests.push(structuredClone(request));
      yield {type: 'textDelta', text: 'Handled initial request and steer together.'};
      yield {type: 'completed', finishReason: 'stop', usage};
    },
  };

  conv = new Conversation(selection, model, store, undefined, undefined, undefined, undefined, {hooks});
  const events = await Array.fromAsync(conv.send('Initial task'));

  expect(requests).toHaveLength(1);
  expect(events.some(e => e.type === 'steered' && e.content === 'Also check edge cases.')).toBe(true);
  const userContents = requests[0]!.messages.filter(m => m.role === 'user').map(m => m.content);
  expect(userContents).toContain('Initial task');
  expect(userContents).toContain('Also check edge cases.');
});

test('TurnRun deliverSteering resets writeDenied only on real user steering, not synthetic notifications', async () => {
  const {store} = createDbStore();
  let round = 0;
  let conv!: Conversation;
  const invokeCalls: string[] = [];

  const model: ModelPort = {
    generate: async () => {
      throw new CosmewError('UNSUPPORTED');
    },
    async *stream(): AsyncGenerator<ModelEvent> {
      round++;
      if (round === 1) {
        yield {type: 'toolCallComplete', call: {id: 'w1', name: 'write', input: {path: 'a.ts', content: '1'}}};
        yield {type: 'completed', finishReason: 'tool_calls', usage};
        return;
      }
      if (round === 2) {
        conv.steer('<task-notification>\nBackground command done\n</task-notification>', undefined, {preempt: false});
        yield {type: 'toolCallComplete', call: {id: 'w2', name: 'write', input: {path: 'a.ts', content: '2'}}};
        yield {type: 'completed', finishReason: 'tool_calls', usage};
        return;
      }
      if (round === 3) {
        // Synthetic steering delivered before round 3 must NOT clear writeDenied.
        // Queue real user steering non-preemptively after w3 so w3 still executes its denial check first.
        yield {type: 'toolCallComplete', call: {id: 'w3', name: 'write', input: {path: 'a.ts', content: '3'}}};
        yield {type: 'completed', finishReason: 'tool_calls', usage};
        conv.steer('User approved trying write again.', undefined, {preempt: false});
        return;
      }
      if (round === 4) {
        // Real user steering delivered before round 4 MUST clear writeDenied.
        yield {type: 'toolCallComplete', call: {id: 'w4', name: 'write', input: {path: 'a.ts', content: '4'}}};
        yield {type: 'completed', finishReason: 'tool_calls', usage};
        return;
      }
      yield {type: 'textDelta', text: 'Write succeeded after user steer.'};
      yield {type: 'completed', finishReason: 'stop', usage};
    },
  };

  const tools: ToolPort = {
    descriptors: () => [{name: 'write', description: 'Write', capability: 'fs.write', inputSchema: {type: 'object'}}],
    async invoke(call): Promise<ToolResult> {
      invokeCalls.push(call.id);
      if (call.id === 'w1') {
        return {callId: call.id, name: call.name, status: 'denied', code: 'DENIED', content: 'Denied first write'};
      }
      return {callId: call.id, name: call.name, status: 'ok', content: '{"changes":[{"path":"a.ts"}]}'};
    },
  };

  conv = new Conversation(selection, model, store, undefined, tools);
  const events = await Array.fromAsync(conv.send('Write a.ts'));
  const results = events.flatMap(e => (e.type === 'toolResult' ? [e.result] : []));

  expect(results.find(r => r.callId === 'w1')?.status).toBe('denied');
  expect(results.find(r => r.callId === 'w2')?.status).toBe('denied');
  expect(results.find(r => r.callId === 'w3')?.status).toBe('denied');
  expect(results.find(r => r.callId === 'w4')?.status).toBe('ok');
  expect(invokeCalls).toEqual(['w1', 'w4']);
});

test('per-target write denial blocks write and edit retries on the denied path while allowing authorized writes to other paths', async () => {
  const {store} = createDbStore();
  let round = 0;
  const invokeCalls: string[] = [];

  const model: ModelPort = {
    generate: async () => {
      throw new CosmewError('UNSUPPORTED');
    },
    async *stream(): AsyncGenerator<ModelEvent> {
      round++;
      if (round === 1) {
        yield {type: 'toolCallComplete', call: {id: 'w1-a', name: 'write', input: {path: 'a.ts', content: '1'}}};
        yield {type: 'completed', finishReason: 'tool_calls', usage};
        return;
      }
      if (round === 2) {
        yield {type: 'toolCallComplete', call: {id: 'w2-a', name: 'write', input: {path: 'a.ts', content: '2'}}};
        yield {
          type: 'toolCallComplete',
          call: {id: 'e3-a', name: 'edit', input: {path: './a.ts', oldText: '1', newText: '2'}},
        };
        yield {type: 'toolCallComplete', call: {id: 'w4-b', name: 'write', input: {path: 'b.ts', content: 'ok'}}};
        yield {type: 'completed', finishReason: 'tool_calls', usage};
        return;
      }
      yield {type: 'textDelta', text: 'Wrote b.ts while respecting denial on a.ts.'};
      yield {type: 'completed', finishReason: 'stop', usage};
    },
  };

  const tools: ToolPort = {
    descriptors: () => [
      {name: 'write', description: 'Write', capability: 'fs.write', inputSchema: {type: 'object'}},
      {name: 'edit', description: 'Edit', capability: 'fs.write', inputSchema: {type: 'object'}},
    ],
    async invoke(call): Promise<ToolResult> {
      invokeCalls.push(call.id);
      if (call.id === 'w1-a') {
        return {callId: call.id, name: call.name, status: 'denied', code: 'DENIED', content: 'Denied write to a.ts'};
      }
      return {callId: call.id, name: call.name, status: 'ok', content: '{"changes":[{"path":"b.ts"}]}'};
    },
  };

  const conv = new Conversation(selection, model, store, undefined, tools);
  const events = await Array.fromAsync(conv.send('Update a.ts and b.ts'));
  const results = events.flatMap(e => (e.type === 'toolResult' ? [e.result] : []));

  expect(results.find(r => r.callId === 'w1-a')?.status).toBe('denied');
  expect(results.find(r => r.callId === 'w2-a')?.status).toBe('denied');
  expect(results.find(r => r.callId === 'e3-a')?.status).toBe('denied');
  expect(results.find(r => r.callId === 'w4-b')?.status).toBe('ok');
  expect(invokeCalls).toEqual(['w1-a', 'w4-b']);
});

test('MODE_RESTRICTED write denial enables globalWriteDenied and blocks subsequent writes to other paths', async () => {
  const {store} = createDbStore();
  let round = 0;
  const invokeCalls: string[] = [];

  const model: ModelPort = {
    generate: async () => {
      throw new CosmewError('UNSUPPORTED');
    },
    async *stream(): AsyncGenerator<ModelEvent> {
      round++;
      if (round === 1) {
        yield {type: 'toolCallComplete', call: {id: 'w1-a', name: 'write', input: {path: 'a.ts', content: '1'}}};
        yield {type: 'completed', finishReason: 'tool_calls', usage};
        return;
      }
      if (round === 2) {
        yield {type: 'toolCallComplete', call: {id: 'w2-b', name: 'write', input: {path: 'b.ts', content: '2'}}};
        yield {type: 'completed', finishReason: 'tool_calls', usage};
        return;
      }
      yield {type: 'textDelta', text: 'Stopped writes under MODE_RESTRICTED.'};
      yield {type: 'completed', finishReason: 'stop', usage};
    },
  };

  const tools: ToolPort = {
    descriptors: () => [{name: 'write', description: 'Write', capability: 'fs.write', inputSchema: {type: 'object'}}],
    async invoke(call): Promise<ToolResult> {
      invokeCalls.push(call.id);
      return {
        callId: call.id,
        name: call.name,
        status: 'denied',
        code: 'MODE_RESTRICTED',
        content: 'Plan mode does not allow writes.',
      };
    },
  };

  const conv = new Conversation(selection, model, store, undefined, tools);
  const events = await Array.fromAsync(conv.send('Write a.ts and b.ts'));
  const results = events.flatMap(e => (e.type === 'toolResult' ? [e.result] : []));

  expect(results.find(r => r.callId === 'w1-a')).toMatchObject({status: 'denied', code: 'MODE_RESTRICTED'});
  expect(results.find(r => r.callId === 'w2-b')).toMatchObject({status: 'denied', code: 'DENIED'});
  expect(invokeCalls).toEqual(['w1-a']);
});

test('TurnTools records EXECUTION_UNKNOWN write in appliedSteps and TurnRun.cleanup marks task unfinished cancelled', async () => {
  const queue = new ProgressQueue();
  const recorded: ExecutionEventData[] = [];
  const tools = new TurnTools({
    port: {
      descriptors: () => [{name: 'write', description: 'Write', capability: 'fs.write', inputSchema: {type: 'object'}}],
      async invoke(): Promise<ToolResult> {
        throw new Error('interrupted mid-write');
      },
    },
    budget: {},
    signal: new AbortController().signal,
    progress: queue,
    parallelSlots: 1,
    record: ev => {
      recorded.push(ev);
      return recorded.length;
    },
    workExhausted: () => undefined,
    onSettled: () => {},
  });

  await expect(tools.run({id: 'write-err', name: 'write', input: {path: 'x.ts', content: '1'}})).rejects.toThrow(
    'interrupted mid-write',
  );
  expect(tools.appliedSteps).toHaveLength(2);
  expect(tools.appliedSteps[0]?.toolCalls?.[0]?.id).toBe('write-err');
  expect(tools.appliedSteps[1]?.content).toContain('EXECUTION_UNKNOWN');

  // Legacy/in-memory store check for TurnRun.cleanup() updating state.task without throwing.
  let savedTask: RecoveredConversation['task'];
  const memStore: ConversationStore = {
    create: () => 'mem-1',
    get: () => undefined,
    append: () => 1,
    complete: () => {},
    interrupt: () => {},
    saveTask: (_id, task) => {
      savedTask = structuredClone(task);
    },
  };
  const model: ModelPort = {
    generate: async () => {
      throw new CosmewError('UNSUPPORTED');
    },
    async *stream(): AsyncGenerator<ModelEvent> {
      yield {type: 'textDelta', text: 'partial'};
      await new Promise(resolve => setTimeout(resolve, 100));
    },
  };
  const conv = new Conversation(selection, model, memStore, {id: 'mem-1', messages: []});
  for await (const ev of conv.send('Edit x.ts')) {
    if (ev.type === 'textDelta') break;
  }
  expect(savedTask?.state).toBe('unfinished');
  expect(savedTask?.failures).toContain('cancelled');
});

test('resolveProvisional merges trailing assistant text step with hostSuffix so extractTranscriptSteps preserves answer', async () => {
  const {store} = createDbStore();
  const cmd = 'bun test tests/sample.test.ts';
  let round = 0;

  const model: ModelPort = {
    generate: async () => {
      throw new CosmewError('UNSUPPORTED');
    },
    async *stream(): AsyncGenerator<ModelEvent> {
      round++;
      if (round === 1) {
        yield {type: 'toolCallComplete', call: {id: 'check-1', name: 'exec_command', input: {cmd}}};
        yield {type: 'completed', finishReason: 'tool_calls', usage};
        return;
      }
      yield {type: 'textDelta', text: 'Implemented the change and summarized the findings.'};
      yield {type: 'completed', finishReason: 'stop', usage};
    },
  };

  const tools: ToolPort = {
    descriptors: () => [
      {name: 'exec_command', description: 'Run', capability: 'process.execute', inputSchema: {type: 'object'}},
    ],
    async invoke(call): Promise<ToolResult> {
      return {
        callId: call.id,
        name: call.name,
        status: 'ok',
        exitCode: 1,
        content: 'Exit code: 1\nOutput:\nFAIL',
        verification: {rootCommand: true},
      };
    },
  };

  const conv = new Conversation(selection, model, store, undefined, tools, undefined, undefined, {
    verification: () => ({mode: 'strict', budget: {maxSteps: 1}}),
    budget: () => ({maxSteps: 2}),
  });
  await Array.fromAsync(conv.send(`Run \`${cmd}\`.`));

  const saved = store.recover(conv.id).messages;
  const trailingAssistants = saved.slice(-2);
  expect(trailingAssistants.filter(m => m.role === 'assistant' && !m.toolCalls?.length)).toHaveLength(1);
  const lastMsg = saved.at(-1)!;
  expect(lastMsg.role).toBe('assistant');
  expect(lastMsg.content).toContain('Implemented the change and summarized the findings.');
  expect(lastMsg.content).toContain('Not verified');
  expect(extractTranscriptSteps(saved, t => t).lastAssistantText).toContain(
    'Implemented the change and summarized the findings.',
  );
});

test('hideSuperseded uses recovery.messageSources seq mapping so re-sent identical active prompt is not hidden', () => {
  const repeatedText = 'Run `bun test` and fix failures.';
  const replacementText = 'Switch focus to auth tests.';
  const historicalCopy: Message = {role: 'user', content: repeatedText};
  const supersededMsg: Message = {role: 'user', content: repeatedText};
  const replacementMsg: Message = {role: 'user', content: replacementText};
  const activeResentMsg: Message = {role: 'user', content: repeatedText};
  const at = '2026-12-01T00:00:00.000Z';

  const events: Array<{seq: number; turnId: string; at: string; data: ExecutionEventData}> = [
    {seq: 1, turnId: 't1', at, data: {type: 'user.accepted', message: supersededMsg}},
    {seq: 2, turnId: 't1', at, data: {type: 'turn.finished', state: 'cancelled'}},
    {seq: 3, turnId: 't2', at, data: {type: 'user.accepted', message: replacementMsg}},
    {seq: 4, turnId: 't2', at, data: {type: 'turn.finished', state: 'completed'}},
    {seq: 5, turnId: 't2', at, data: {type: 'requirement.superseded', id: 'user:1', byId: 'user:3'}},
    {seq: 6, turnId: 't3', at, data: {type: 'user.accepted', message: activeResentMsg}},
    {seq: 7, turnId: 't3', at, data: {type: 'turn.finished', state: 'completed'}},
  ];

  const recovery: RecoveredConversation = {
    messages: [historicalCopy, supersededMsg, replacementMsg, activeResentMsg],
    messageSources: [
      {index: 0, inherited: {kind: 'historical'}},
      {index: 1, seq: 1},
      {index: 2, seq: 3},
      {index: 3, seq: 6},
    ],
    turns: [
      {id: 't1', userRevision: 1, state: 'cancelled', events: events.slice(0, 2)},
      {id: 't2', userRevision: 2, state: 'completed', events: events.slice(2, 5)},
      {id: 't3', userRevision: 3, state: 'completed', events: events.slice(5, 7)},
    ],
  };

  const ledger = deriveContinuationLedger(recovery);
  const normalizedCopy = recovery.messages.map(m => ({...m}));
  const hidden = hideSuperseded(normalizedCopy, ledger, []);
  expect(hidden[0]!.content).toBe(repeatedText);
  expect(hidden[1]!.content).toContain('superseded requirement');
  expect(hidden[2]!.content).toBe(replacementText);
  expect(hidden[3]!.content).toBe(repeatedText);
});

test('summarizeWithModel passes reasoningEffort medium when supported and accepts length finish when text >= 200 chars', async () => {
  const seenRequests: ModelRequest[] = [];
  const longSummary = 'Summary section: '.padEnd(220, 'details ');
  const model: ModelPort = {
    generate: async () => {
      throw new CosmewError('UNSUPPORTED');
    },
    async *stream(request): AsyncGenerator<ModelEvent> {
      seenRequests.push(request);
      yield {type: 'textDelta', text: longSummary};
      yield {type: 'completed', finishReason: 'length', usage};
    },
  };

  const res = await summarizeWithModel({
    model,
    selection,
    visible: [{role: 'user', content: 'Investigate module'}],
    window: 8_000,
    reasoningEffort: 'high',
  });
  expect(seenRequests[0]?.reasoningEffort).toBe('medium');
  expect(res.text).toBe(longSummary.trim());

  await expect(
    summarizeWithModel({
      model: {
        generate: async () => {
          throw new CosmewError('UNSUPPORTED');
        },
        async *stream() {
          yield {type: 'textDelta', text: 'Too short'};
          yield {type: 'completed', finishReason: 'length', usage};
        },
      },
      selection,
      visible: [{role: 'user', content: 'Investigate module'}],
      window: 8_000,
    }),
  ).rejects.toMatchObject({code: 'PROTOCOL'});
});

test('TurnProjector in-turn compaction does not duplicate initial user message with openingContext and steering', async () => {
  const {store} = createDbStore();
  const requests: ModelRequest[] = [];
  let conv!: Conversation;
  let step = 0;

  const initialPrompt = 'UNIQUE_INITIAL_USER_PROMPT_MARKER';
  const steerPrompt = 'UNIQUE_STEER_PROMPT_MARKER';
  const largeToolOut = 'tool-output-chunk '.repeat(350);

  const hooks: HookPort = {
    snapshot: () => emptyHooksSnapshot,
    async run(input): Promise<HookOutcome> {
      if (input.event === 'UserPromptSubmit') {
        return {action: 'continue', events: [], additionalContext: 'Hook context block'};
      }
      return {action: 'continue', events: []};
    },
  };
  const skills: SkillsPort = {
    instructions: () => '',
    async loadPrompt(prompt) {
      return prompt === initialPrompt ? ['Loaded skill instructions'] : [];
    },
  };

  const model: ModelPort = {
    generate: async () => {
      throw new CosmewError('UNSUPPORTED');
    },
    async *stream(request): AsyncGenerator<ModelEvent> {
      requests.push(structuredClone(request));
      if (request.messages.at(-1)?.content.startsWith('CONTEXT CHECKPOINT.')) {
        yield {type: 'textDelta', text: 'Compacted summary handoff. '.padEnd(240, 'x')};
        yield {type: 'completed', finishReason: 'stop', usage};
        return;
      }
      step++;
      if (step === 1) {
        yield {type: 'toolCallComplete', call: {id: 'r1', name: 'read', input: {path: 'f1.ts'}}};
        yield {type: 'completed', finishReason: 'tool_calls', usage};
        return;
      }
      if (step === 2) {
        yield {type: 'toolCallComplete', call: {id: 'r2', name: 'read', input: {path: 'f2.ts'}}};
        yield {type: 'completed', finishReason: 'tool_calls', usage};
        conv.steer(steerPrompt, undefined, {preempt: false});
        return;
      }
      yield {type: 'textDelta', text: 'Done after in-turn compaction.'};
      yield {type: 'completed', finishReason: 'stop', usage};
    },
  };

  const tools: ToolPort = {
    descriptors: () => [{name: 'read', description: 'Read', capability: 'fs.read', inputSchema: {type: 'object'}}],
    async invoke(call): Promise<ToolResult> {
      return {callId: call.id, name: call.name, status: 'ok', content: largeToolOut};
    },
  };

  conv = new Conversation(selection, model, store, undefined, tools, undefined, undefined, {
    contextLimit: () => 4_000,
    hooks,
    skills,
    sleep: async () => {},
  });

  const events = await Array.fromAsync(conv.send(initialPrompt));
  expect(events.some(e => e.type === 'context.compacted')).toBe(true);

  const summaryIndex = requests.findIndex(r => r.messages.at(-1)?.content.startsWith('CONTEXT CHECKPOINT.'));
  expect(summaryIndex).toBeGreaterThan(0);
  const postCompactionRequest = requests[summaryIndex + 1]!;
  const initialOccurrences = postCompactionRequest.messages.filter(
    m => m.role === 'user' && m.content.includes(initialPrompt),
  );
  expect(initialOccurrences).toHaveLength(1);
});

test('VerificationTurn handles env setup rerun without permanent flaky flag, catches pass->fail, normalizes runner variants, and hides raw user:N ids', async () => {
  const {store} = createDbStore();
  let calls: ToolCall[] = [];
  let results: Array<{call: ToolCall; result: ToolResult}> = [];

  const runScenario = async (
    prompt: string,
    sequence: Array<{cmd: string; exitCode: number; status?: ToolResult['status']; output?: string}>,
  ) => {
    const convId = store.create(selection);
    const turnId = crypto.randomUUID();
    const receipt = {
      requestId: turnId,
      ...selection,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      outcome: 'pending' as const,
      usage: null,
      context: null,
    };
    const rev = store.beginExecution(convId, {role: 'user', content: prompt}, receipt);
    for (let i = 0; i < sequence.length; i++) {
      const entry = sequence[i]!;
      const call: ToolCall = {id: `c-${i}`, name: 'exec_command', input: {cmd: entry.cmd}};
      const res: ToolResult = {
        callId: call.id,
        name: 'exec_command',
        status: entry.status ?? 'ok',
        exitCode: entry.exitCode,
        content: entry.output ?? `Exit code: ${entry.exitCode}\nOutput:\n${entry.exitCode === 0 ? '1 pass' : '1 fail'}`,
        verification: {rootCommand: true},
      };
      store.recordExecution(convId, turnId, {type: 'tool.call', call});
      store.recordExecution(convId, turnId, {type: 'tool.result', result: res});
      calls.push(call);
      results.push({call, result: res});
    }
    store.complete(
      convId,
      rev,
      {role: 'assistant', content: 'Done.'},
      {...receipt, outcome: 'completed', finishedAt: new Date().toISOString()},
    );

    const verification = new VerificationTurn(
      'strict',
      {},
      turnId,
      {
        descriptors: () => [],
        invoke: async call => ({callId: call.id, name: call.name, status: 'ok', content: ''}),
        verificationOracle: async path => ({path, canonicalPath: path, status: 'pinned', digest: `digest:${path}`}),
      },
      () => deriveContinuationLedger(store.recover(convId), Infinity, new Set(), true),
      () => {},
      t => t,
    );
    verification.configure({}, 8_000, 0);
    await verification.sync(deriveContinuationLedger(store.recover(convId), Infinity, new Set(), true));
    return verification.verdict('reported');
  };

  // 1. Environment failure -> setup exec_command -> rerun pass should PASS and NOT be marked flaky.
  const recoveredEnvVerdict = await runScenario('Run `bun test tests/cart.test.ts`.', [
    {cmd: 'bun test tests/cart.test.ts', exitCode: 1},
    {cmd: 'bun install', exitCode: 0},
    {cmd: 'bun test tests/cart.test.ts', exitCode: 0},
  ]);
  expect(recoveredEnvVerdict.status).toBe('pass');
  expect(recoveredEnvVerdict.criteria[0]?.flaky).toBeUndefined();

  // 2. pass -> fail fluctuation in the same epoch MUST still be flagged flaky.
  const fluctuatedVerdict = await runScenario('Run `bun test tests/cart.test.ts`.', [
    {cmd: 'bun test tests/cart.test.ts', exitCode: 0},
    {cmd: 'bun test tests/cart.test.ts', exitCode: 1},
  ]);
  expect(fluctuatedVerdict.status).toBe('fail');
  expect(fluctuatedVerdict.criteria[0]?.flaky).toBe(true);

  // 3. Safe command variant normalization across vitest/go test/pytest -q.
  const vitestVerdict = await runScenario('Run `vitest run`.', [{cmd: 'vitest', exitCode: 0}]);
  expect(vitestVerdict.status).toBe('pass');
  const goVerdict = await runScenario('Run `go test ./...`.', [{cmd: 'go test', exitCode: 0}]);
  expect(goVerdict.status).toBe('pass');
  const pytestVerdict = await runScenario('Run `pytest -q`.', [{cmd: 'pytest', exitCode: 0}]);
  expect(pytestVerdict.status).toBe('pass');
  const pytestReverse = await runScenario('Run `pytest`.', [{cmd: 'pytest -q', exitCode: 0}]);
  expect(pytestReverse.status).toBe('pass');

  // 4. verificationStatusLine must not leak raw internal `user:N` identifiers.
  const line = verificationStatusLine(fluctuatedVerdict);
  expect(line).not.toMatch(/\buser:\d+\b/);
  expect(line).toContain('bun test tests/cart.test.ts');
});

test('GoalRunner stagnation guard catches repeated open failures across repeated file edits, honors duration timeout, and saves cost on pause', async () => {
  const repeatedFailure = {
    openFailedChecks: [{command: 'bun test', exitCode: 1, summary: 'AssertionError'}],
    modifiedFiles: ['src/app.ts'],
    verificationStatus: 'failed' as const,
  };
  const stagnantRunner = new GoalRunner({
    isBusy: () => false,
    executeTurn: async () => ({text: 'Edited src/app.ts again', evidence: repeatedFailure}),
    evaluator: {evaluate: async () => ({decision: 'done', summary: 'done'})},
  });
  const blocked = await stagnantRunner.start('s-stag', {objective: 'Fix tests'});
  expect(blocked).toMatchObject({
    status: 'blocked',
    turnsCompleted: 3,
    stagnationCount: 2,
    lastVerdict: {source: 'stagnation'},
  });

  // Progressing turns (research -> edit -> verify) must NOT trip stagnation guard.
  let progressTurn = 0;
  const progressRunner = new GoalRunner({
    isBusy: () => false,
    executeTurn: async () => {
      progressTurn++;
      if (progressTurn === 1) return {text: 'Researched', evidence: {openFailedChecks: [], modifiedFiles: []}};
      if (progressTurn === 2) return {text: 'Edited', evidence: {openFailedChecks: [], modifiedFiles: ['src/a.ts']}};
      if (progressTurn === 3) return {text: 'Verified', evidence: {openFailedChecks: [], modifiedFiles: []}};
      return {text: 'Complete', evidence: {openFailedChecks: [], modifiedFiles: ['src/b.ts']}};
    },
    evaluator: {
      evaluate: async input =>
        input.turn >= 4 ? {decision: 'done', summary: 'Done'} : {decision: 'continue', summary: 'More'},
    },
  });
  expect(await progressRunner.start('s-prog', {objective: 'Work cleanly'})).toMatchObject({
    status: 'completed',
    turnsCompleted: 4,
  });

  // pause() during an active turn persists spentCostUSD from getSessionCostUSD delta.
  let sessionCost = 1.0;
  const pausedTurnStarted = Promise.withResolvers<void>();
  const pendingTurn = Promise.withResolvers<GoalTurnResult>();
  const pauseRunner = new GoalRunner({
    isBusy: () => false,
    getSessionCostUSD: () => sessionCost,
    executeTurn: async (_id, _prompt, _ctx, signal) => {
      sessionCost += 0.42;
      pausedTurnStarted.resolve();
      signal.addEventListener('abort', () => pendingTurn.resolve({text: '', errorCode: 'CANCELLED'}), {once: true});
      return pendingTurn.promise;
    },
    evaluator: {evaluate: async () => ({decision: 'done', summary: 'done'})},
  });
  const runningGoal = pauseRunner.start('s-pause', {objective: 'Measure cost on pause'});
  await pausedTurnStarted.promise;
  const paused = pauseRunner.pause('s-pause', 'User paused');
  expect(paused?.spentCostUSD).toBeCloseTo(0.42, 6);
  expect((await runningGoal).spentCostUSD).toBeCloseTo(0.42, 6);

  // executeTurn receives combined timeout signal that limits turn to maxDurationMs - elapsedMs.
  let now = 0;
  const timeoutRunner = new GoalRunner({
    now: () => now,
    isBusy: () => false,
    executeTurn: async (_id, _prompt, _ctx, signal) => {
      expect(signal.aborted).toBe(false);
      // Verify signal is composite (listening to controller & timeout) and responds to AbortSignal.
      now += 60_000;
      return {text: 'step', evidence: {openFailedChecks: [], modifiedFiles: []}};
    },
    evaluator: {evaluate: async () => ({decision: 'continue', summary: 'keep going'})},
  });
  const timed = await timeoutRunner.start('s-time', {objective: 'Respect maxDurationMs', maxDurationMs: 60_000});
  expect(timed.status).toBe('budget_limited');
});

test('SessionScheduler prevents same-session overlap, compensates schedule drift, bounds terminal jobs, and keeps scheduled.completed on budget_exceeded', async () => {
  let now = 1_000_000;
  const timers = new Map<number, {at: number; delay: number; fn: () => void}>();
  let nextTimer = 1;
  const flushDue = async () => {
    const entries = [...timers.entries()].sort((a, b) => a[1].at - b[1].at);
    if (!entries.length) return false;
    const [id, entry] = entries[0]!;
    timers.delete(id);
    now = Math.max(now, entry.at);
    entry.fn();
    await Promise.resolve();
    await Promise.resolve();
    return true;
  };

  // 1. Same-session concurrency guard across two active jobs.
  let activeInSession = 0;
  let maxConcurrentInSession = 0;
  const firstEntered = Promise.withResolvers<void>();
  const firstRelease = Promise.withResolvers<void>();
  const overlapScheduler = new SessionScheduler({
    isBusy: () => false,
    execute: async (job, _iter) => {
      activeInSession++;
      maxConcurrentInSession = Math.max(maxConcurrentInSession, activeInSession);
      if (job.id.endsWith('-1')) {
        firstEntered.resolve();
        await firstRelease.promise;
      }
      activeInSession--;
      return {text: 'ok'};
    },
    now: () => now,
    setTimer: (fn, ms) => {
      const id = nextTimer++;
      timers.set(id, {at: now + ms, delay: ms, fn});
      return id;
    },
    clearTimer: h => timers.delete(h as number),
    minIntervalMs: 100,
    busyRecheckMs: 50,
  });

  overlapScheduler.start('shared-session', {
    kind: 'loop',
    prompt: 'job-1',
    intervalMs: 1_000,
    runImmediately: true,
    maxIterations: 1,
  });
  overlapScheduler.start('shared-session', {
    kind: 'loop',
    prompt: 'job-2',
    intervalMs: 1_000,
    runImmediately: true,
    maxIterations: 1,
  });
  // Fire both initial 0ms timers before job-1 finishes.
  const job1Timer = [...timers.entries()][0]!;
  const job2Timer = [...timers.entries()][1]!;
  timers.delete(job1Timer[0]);
  timers.delete(job2Timer[0]);
  job1Timer[1].fn();
  await firstEntered.promise;
  job2Timer[1].fn();
  await Promise.resolve();
  expect(maxConcurrentInSession).toBe(1);
  expect(overlapScheduler.list('shared-session').find(j => j.prompt === 'job-2')?.status).toBe('active');
  firstRelease.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await flushDue();
  expect(overlapScheduler.list('shared-session').every(j => j.status === 'completed')).toBe(true);
  timers.clear();

  // 2. Schedule drift compensation for kind: 'schedule'.
  const scheduledDelays: number[] = [];
  const driftScheduler = new SessionScheduler({
    isBusy: () => false,
    execute: async () => {
      now += 2_500;
      return {text: 'tick'};
    },
    now: () => now,
    setTimer: (fn, ms) => {
      const id = nextTimer++;
      scheduledDelays.push(ms);
      timers.set(id, {at: now + ms, delay: ms, fn});
      return id;
    },
    clearTimer: h => timers.delete(h as number),
    minIntervalMs: 100,
  });
  driftScheduler.start('s-drift', {
    kind: 'schedule',
    prompt: 'periodic',
    intervalMs: 10_000,
    runImmediately: false,
    maxIterations: 3,
  });
  await flushDue();
  await flushDue();
  // Initial delay = 10_000; after 2_500ms run time, next delay compensates to 7_500ms.
  expect(scheduledDelays[0]).toBe(10_000);
  expect(scheduledDelays[1]).toBe(7_500);
  timers.clear();

  // 3. Budget exceeded keeps 'scheduled.completed' contract event with status 'budget_exceeded', and terminal jobs map is bounded per session.
  const events: ScheduledJobEvent[] = [];
  const capScheduler = new SessionScheduler({
    isBusy: () => false,
    execute: async () => ({text: 'done', costUSD: 2.0}),
    onEvent: ev => events.push(ev),
    now: () => now,
    setTimer: (fn, ms) => {
      const id = nextTimer++;
      timers.set(id, {at: now + ms, delay: ms, fn});
      return id;
    },
    clearTimer: h => timers.delete(h as number),
    minIntervalMs: 100,
  });

  for (let i = 0; i < 65; i++) {
    capScheduler.start('s-cap', {
      kind: 'loop',
      prompt: `cap-${i}`,
      intervalMs: 1_000,
      runImmediately: true,
      maxIterations: 5,
      maxEstimatedCostUSD: 1.0,
    });
    await flushDue();
  }
  const stoppedBudgetEvents = events.filter(e => e.job.status === 'budget_exceeded');
  expect(stoppedBudgetEvents).toHaveLength(65);
  expect(stoppedBudgetEvents.every(e => e.type === 'scheduled.completed')).toBe(true);
  expect(capScheduler.list('s-cap').length).toBeLessThanOrEqual(50);
});
