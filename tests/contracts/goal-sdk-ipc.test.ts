import {
  FutrynError,
  GOAL_LIMITS,
  modelSchema,
  parseGoalCommand,
  providerSchema,
  type GoalEvaluationInput,
  type GoalEvent,
  type ModelEvent,
  type ModelInfo,
  type ModelPort,
  type ModelRequest,
  type Usage,
} from '@cosmew/contracts';
import {
  CosmewIpcHost,
  parseSlashCommand,
  REMOTE_IPC_PROTOCOL_VERSION,
  RemoteCosmewClient,
  SLASH_COMMANDS,
  type CosmewClient,
  type RemoteBackendMessage,
  type RemoteClientMessage,
} from '@cosmew/sdk';
import {Redactor} from '@cosmew/security';
import {afterEach, expect, spyOn, test} from 'bun:test';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {execCli} from '../../apps/cli/src/exec/cli';
import {ProviderGoalEvaluator} from '../../apps/cli/src/runtime/goal-evaluator';
import {memoryVault} from '../fixtures';

const usage: Usage = {inputTokens: 4, outputTokens: 2, costUSD: 0.01};
const verdict = (decision: 'done' | 'continue' | 'blocked') =>
  JSON.stringify({decision, summary: `Evaluator voted ${decision}.`, nextFocus: ''});

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setup(decision: 'done' | 'continue' | 'blocked' = 'done', authenticate = true) {
  const root = mkdtempSync(join(tmpdir(), 'cosmew-goal-sdk-'));
  const providerRequests: {stream?: boolean; model: string; tools?: unknown[]}[] = [];
  const fetchFixture = (async (input, init) => {
    const request = new Request(input, init);
    if (request.method === 'GET') return Response.json({data: [{id: 'fixture-model'}]});
    const body = (await request.json()) as (typeof providerRequests)[number];
    providerRequests.push(body);
    const base = {id: 'fixture', created: 123, model: 'fixture-model'};
    const tokenUsage = {prompt_tokens: 4, completion_tokens: 2, total_tokens: 6};
    const isEvaluator = !body.tools?.length && JSON.stringify(body).includes('independent, read-only goal evaluator');
    if (!body.stream) {
      return Response.json({
        ...base,
        object: 'chat.completion',
        choices: [{index: 0, message: {role: 'assistant', content: verdict(decision)}, finish_reason: 'stop'}],
        usage: tokenUsage,
      });
    }
    const content = isEvaluator ? verdict(decision) : 'Working turn summary.';
    const packets = [
      {choices: [{index: 0, delta: {role: 'assistant', content}, finish_reason: null}]},
      {choices: [{index: 0, delta: {}, finish_reason: 'stop'}], usage: tokenUsage},
    ];
    return new Response(
      packets
        .map(packet => `data: ${JSON.stringify({...base, ...packet, object: 'chat.completion.chunk'})}\n\n`)
        .join('') + 'data: [DONE]\n\n',
      {headers: {'content-type': 'text/event-stream'}},
    );
  }) as typeof fetch;
  const app = startup(join(root, 'state'), {vault: memoryVault(), fetch: fetchFixture});
  cleanups.push(async () => {
    await app.shutdownCommands();
    app.db.close();
    rmSync(root, {recursive: true, force: true});
  });
  const client = app.createCosmewClient(root);
  if (authenticate) {
    app.registry.add(
      providerSchema.parse({
        id: 'fixture',
        name: 'Fixture',
        protocol: 'chat',
        baseURL: 'https://fixture.invalid/v1',
        auth: 'none',
        catalog: 'openai',
        metadataVersion: 1,
      }),
    );
    await app.accounts.add('fixture', 'fixture', {kind: 'none'});
    await client.discoverModels();
    client.selectModel('fixture-model');
  }
  return {app, client, root, providerRequests, fetchFixture};
}

async function connect(client: CosmewClient) {
  // Exercise the complete JSON IPC codec without a socket or a child process.
  const requests = new Set<(message: RemoteClientMessage) => void>();
  const replies = new Set<(message: RemoteBackendMessage) => void>();
  const roundTrip = <T>(message: T): T => JSON.parse(JSON.stringify(message));
  const host = new CosmewIpcHost(client, {
    send: message => replies.forEach(listener => listener(roundTrip(message))),
    onMessage(listener) {
      requests.add(listener);
      return () => requests.delete(listener);
    },
  });
  cleanups.push(() => host.dispose());
  const remote = await RemoteCosmewClient.connect({
    send: message => requests.forEach(listener => listener(roundTrip(message))),
    onMessage(listener) {
      replies.add(listener);
      return () => replies.delete(listener);
    },
    onExit: () => () => {},
    close: () => replies.clear(),
  });
  cleanups.push(() => remote.shutdown());
  return remote;
}

const cancellationOnly = (signal: AbortSignal): Promise<never> =>
  new Promise((_, reject) => {
    const cancel = () => reject(new FutrynError('CANCELLED'));
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, {once: true});
  });

test('/goal is available during requests with optional arguments', () => {
  const result = parseSlashCommand('/goal --max-turns 2 verify the changes');
  expect(result.definition).toMatchObject({
    handler: 'goal',
    category: SLASH_COMMANDS.find(command => command.command === '/loop')?.category,
    duringRequest: true,
    argumentsDuringRequest: true,
    arguments: 'optional',
  });
  expect(result.definition?.unavailable).toBeUndefined();
  expect(parseGoalCommand(result.args)).toEqual({
    action: 'start',
    spec: {objective: 'verify the changes', maxTurns: 2},
  });
});

test('the goal surface uses IPC protocol v6', () => {
  expect(REMOTE_IPC_PROTOCOL_VERSION).toBe(6);
});

test('starting or resuming a goal requires an authenticated selection', async () => {
  const {client} = await setup('done', false);
  expect(() => client.startGoal({objective: 'verify the changes'})).toThrow(new FutrynError('AUTH'));
  expect(() => client.resumeGoal('test-session')).toThrow(new FutrynError('AUTH'));
});

test('SDK goal lifecycle reflects persisted state, cloned views, and reactive events', async () => {
  const {client, providerRequests} = await setup();
  const events: GoalEvent['type'][] = [];
  const notifications: string[] = [];
  const stopNotifications = client.onDesktopNotification(event => notifications.push(event.id));
  let reactive = 0;
  const stopState = client.onReactiveEvent(() => reactive++);
  const stopEvents = client.observeGoal(event => {
    events.push(event.type);
    event.goal.objective = 'mutated listener copy';
  });
  client.setGoalTurnExecutor((_prompt, _context, signal) => cancellationOnly(signal));

  expect(client.goal()).toBeNull();
  const started = client.startGoal({objective: 'verify the changes'});
  expect(started.status).toBe('active');
  expect(client.activeSession()?.id).toBe(started.sessionId);
  expect(() => client.startGoal({objective: 'busy'})).toThrow(new FutrynError('POLICY'));
  started.objective = 'mutated start result';
  expect(client.goal()?.objective).toBe('verify the changes');
  expect(client.goal('')).toBeNull();

  const running = client.waitForGoal();
  expect(client.pauseGoal('Take a break.')).toMatchObject({status: 'paused', stopReason: 'Take a break.'});
  expect(await running).toMatchObject({status: 'paused'});
  const changesBeforeResume = reactive;
  client.setGoalTurnExecutor(undefined);
  expect(client.resumeGoal().status).toBe('active');
  expect(await client.waitForGoal()).toMatchObject({
    status: 'completed',
    lastVerdict: {summary: 'Evaluator voted done.'},
  });
  expect(notifications.filter(id => id.startsWith('goal:'))).toEqual([`goal:${started.id}:completed`]);
  stopNotifications();
  expect(reactive).toBeGreaterThan(changesBeforeResume);
  expect(providerRequests.every(request => request.stream === true)).toBe(true);
  expect(
    providerRequests.find(request => !request.tools?.length && JSON.stringify(request).includes('goal evaluator')),
  ).toMatchObject({model: 'fixture-model', stream: true});
  expect(client.usage().inputTokens).toBe(8);
  expect(client.clearGoal()).toBe(true);
  expect(client.goal()).toBeNull();
  expect(() => client.resumeGoal()).toThrow(new FutrynError('INVALID_INPUT'));
  expect(() => client.startGoal({objective: ''})).toThrow(new FutrynError('INVALID_INPUT'));
  expect(events).toEqual([
    'goal.started',
    'goal.turn.started',
    'goal.paused',
    'goal.resumed',
    'goal.turn.started',
    'goal.evaluated',
    'goal.completed',
    'goal.stopped',
  ]);
  stopEvents();
  stopState();
});

test('IPC syncs the goal, streams events, and cancels a reverse executor when its wait is aborted', async () => {
  const {client} = await setup();
  const remote = await connect(client);
  const events: GoalEvent['type'][] = [];
  const stop = remote.observeGoal(event => events.push(event.type));
  const invoked = Promise.withResolvers<AbortSignal>();
  remote.setGoalTurnExecutor((_prompt, _context, signal) => {
    invoked.resolve(signal);
    return cancellationOnly(signal);
  });
  expect(remote.goal()).toBeNull();
  const started = await remote.call('startGoal', {objective: 'exercise IPC'});
  const executorSignal = await invoked.promise;
  expect(remote.goal()).toEqual(started);
  expect(remote.goal('other-session')).toBeNull();
  expect(await remote.call('pauseGoal', 'IPC pause')).toMatchObject({status: 'paused', stopReason: 'IPC pause'});
  expect(await remote.waitForGoal()).toMatchObject({status: 'paused'});
  expect(executorSignal.aborted).toBe(true);

  const resumed = Promise.withResolvers<AbortSignal>();
  remote.setGoalTurnExecutor((_prompt, _context, signal) => {
    resumed.resolve(signal);
    return cancellationOnly(signal);
  });
  expect(await remote.call('resumeGoal')).toMatchObject({status: 'active'});
  const resumedSignal = await resumed.promise;
  const controller = new AbortController();
  const waiting = remote.waitForGoal(controller.signal);
  controller.abort();
  expect(await waiting).toMatchObject({status: 'paused', stopReason: expect.stringContaining('interrupt')});
  expect(resumedSignal.aborted).toBe(true);
  expect(remote.goal()?.status).toBe('paused');
  expect(await remote.call('clearGoal')).toBe(true);
  expect(remote.goal()).toBeNull();
  expect(events).toEqual([
    'goal.started',
    'goal.turn.started',
    'goal.paused',
    'goal.resumed',
    'goal.turn.started',
    'goal.paused',
    'goal.stopped',
  ]);
  stop();
});

test('backend shutdown pauses its goal even when no caller is waiting', async () => {
  const {app, client, root} = await setup();
  const remote = await connect(client);
  remote.setGoalTurnExecutor((_prompt, _context, signal) => cancellationOnly(signal));
  const {sessionId} = await remote.call('startGoal', {objective: 'keep this goal resumable'});
  await remote.shutdown();
  const reader = app.createCosmewClient(root);
  reader.resumeSession(sessionId);
  expect(reader.goal()?.status).toBe('paused');
});

test('default goal turns derive evidence from successful file receipts and actual command exits', async () => {
  const {client} = await setup();
  client.setGoalTurnExecutor(() => Promise.resolve({text: 'initial turn'}));
  const goal = client.startGoal({objective: 'collect evidence'});
  await client.waitForGoal();
  client.setGoalTurnExecutor();
  const command = (id: string, cmd: string, exitCode: number): ModelEvent[] => [
    {type: 'toolCallComplete', call: {id, name: 'exec_command', input: {cmd}}},
    {type: 'toolResult', result: {callId: id, name: 'exec_command', status: 'ok', content: '', exitCode}},
  ];
  const events: ModelEvent[] = [
    {type: 'textDelta', text: 'discarded'},
    {type: 'responseDiscarded', reason: 'retry'},
    {type: 'textDelta', text: 'Final evidence'},
    {type: 'toolResult', result: {callId: 'write', name: 'write', status: 'ok', target: 'real.ts', content: 'ok'}},
    {
      type: 'toolResult',
      result: {
        callId: 'patch',
        name: 'apply_patch',
        status: 'ok',
        content: JSON.stringify({status: 'applied', changes: [{path: 'second.ts'}, {path: 'third.ts'}]}),
      },
    },
    {
      type: 'toolResult',
      result: {callId: 'denied', name: 'edit', status: 'denied', target: 'not-edited.ts', content: ''},
    },
    ...command('first', 'bun test', 1),
    ...command('second', 'bun test', 0),
    ...command('third', 'bun run typecheck', 2),
  ];
  const send = spyOn(client, 'sendMessage').mockImplementation(async function* () {
    yield* events;
    throw new FutrynError('TRANSPORT');
  });
  try {
    const {signal} = new AbortController();
    expect(await client.executeGoalTurn('prompt', {goal, turn: 1}, signal)).toMatchObject({
      text: 'Final evidence',
      errorCode: 'TRANSPORT',
      evidence: {
        modifiedFiles: ['real.ts', 'second.ts', 'third.ts'],
        openFailedChecks: [{command: 'bun run typecheck', exitCode: 2}],
      },
    });
  } finally {
    send.mockRestore();
  }
});

test('clearing the SDK session view pauses the running goal before detaching it', async () => {
  const {client} = await setup();
  client.setGoalTurnExecutor((_prompt, _context, signal) => cancellationOnly(signal));
  const goal = client.startGoal({objective: 'preserve this goal'});
  const pending = client.waitForGoal();
  client.clearSessionView();
  expect(await pending).toMatchObject({status: 'paused'});
  expect(client.goal()).toBeNull();
  expect(client.goal(goal.sessionId)?.status).toBe('paused');
});

const evaluationInput: GoalEvaluationInput = {
  objective: 'Verify the changes',
  turn: 1,
  maxTurns: 2,
  lastAssistantText: 'The checks ran.',
  evidence: {modifiedFiles: [], openFailedChecks: []},
};

function evaluationFixture(...responses: string[]) {
  const recorded: Usage[] = [];
  const requests: {request: ModelRequest; signal?: AbortSignal}[] = [];
  const redactor = new Redactor();
  const model: ModelPort = {
    async *stream(request, signal) {
      requests.push({request, signal});
      const text = responses.shift();
      if (text === undefined) throw new Error('Unexpected evaluator retry');
      if (text) yield {type: 'textDelta', text};
      yield {type: 'completed', usage, finishReason: 'stop'};
    },
    async generate() {
      throw new Error('Evaluator must use stream');
    },
  };
  let resolutions = 0;
  const evaluator = new ProviderGoalEvaluator({
    redact: text => redactor.text(text),
    resolveModel: () => {
      resolutions++;
      return {model, modelId: 'pinned-model', recordUsage: entry => recorded.push(entry)};
    },
  });
  return {evaluator, redactor, requests, recorded, resolutions: () => resolutions};
}

test('evaluator validates fenced JSON and redacts all fields before generating', async () => {
  const secret = 'fixture-"quoted"\\-secret';
  const {evaluator, redactor, requests, recorded} = evaluationFixture(
    '```json\n' + JSON.stringify({decision: 'done', summary: `Checked ${secret}.`, nextFocus: ''}) + '\n```',
  );
  redactor.register(secret);
  const {signal} = new AbortController();
  const result = await evaluator.evaluate(
    {
      ...evaluationInput,
      objective: secret + 'o'.repeat(4_500),
      lastAssistantText: secret + 'a'.repeat(6_500),
      evidence: {openFailedChecks: [], modifiedFiles: [secret + 'f'.repeat(4_500)]},
    },
    signal,
  );
  expect(result).toEqual({decision: 'done', summary: 'Checked [REDACTED].', nextFocus: ''});
  expect(requests).toHaveLength(1);
  const sent = requests[0]!;
  expect(sent.signal).toBe(signal);
  expect(sent.request).toMatchObject({modelId: 'pinned-model', tools: [], maxOutputTokens: 2048});
  expect(sent.request.reasoningEffort).toBeUndefined();
  const prompt = sent.request.messages[0]!.content;
  expect(prompt).not.toContain('quoted');
  expect(prompt.match(/\[REDACTED\]/g)).toHaveLength(3);
  expect(prompt).not.toContain('o'.repeat(4_001));
  expect(prompt).not.toContain('a'.repeat(6_001));
  expect(prompt).not.toContain('f'.repeat(4_001));
  expect(recorded).toEqual([usage]);
});

test('evaluator makes one correction attempt on malformed or schema-invalid output', async () => {
  const corrected = evaluationFixture('not JSON', 'Here is the result: ' + verdict('continue') + '\nEnd.');
  const signal = new AbortController().signal;
  expect(await corrected.evaluator.evaluate(evaluationInput, signal)).toMatchObject({decision: 'continue'});
  expect(corrected.resolutions()).toBe(1);
  expect(corrected.requests[1]?.request.instructions).toContain('previous response was invalid');
  expect(corrected.requests[0]?.request.requestId).not.toBe(corrected.requests[1]?.request.requestId);
  expect(corrected.recorded).toEqual([usage, usage]);

  const invalid = evaluationFixture('malformed', '{"decision":"done","summary":"missing nextFocus"}');
  await expect(invalid.evaluator.evaluate(evaluationInput, signal)).rejects.toMatchObject({code: 'PROTOCOL'});
  expect(invalid.requests).toHaveLength(2);
  expect(invalid.recorded).toEqual([usage, usage]);
});

function makeEvaluatorModelInfo(overrides: Partial<ModelInfo> = {}): ModelInfo {
  return modelSchema.parse({
    id: 'pinned-model',
    name: 'Pinned Model',
    capabilities: {
      text: 'supported',
      tools: 'supported',
      streaming: 'supported',
      vision: 'unknown',
      reasoning: 'unsupported',
    },
    contextLimit: 128_000,
    outputLimit: 16_384,
    pricing: null,
    source: 'provider',
    fetchedAt: new Date(0).toISOString(),
    metadataSource: null,
    metadataFetchedAt: null,
    ...overrides,
  });
}

function evaluationScenario(options: {info?: ModelInfo; steps: Array<string | Error | ModelEvent[]>}) {
  const recorded: Usage[] = [];
  const requests: {request: ModelRequest; signal?: AbortSignal}[] = [];
  const redactor = new Redactor();
  const queue = [...options.steps];
  const model: ModelPort = {
    async *stream(request, signal) {
      requests.push({request: structuredClone(request), signal});
      const step = queue.shift();
      if (step === undefined) throw new Error('Unexpected evaluator call');
      if (step instanceof Error) throw step;
      if (Array.isArray(step)) {
        for (const event of step) yield event;
        return;
      }
      if (step) yield {type: 'textDelta', text: step};
      yield {type: 'completed', usage, finishReason: 'stop'};
    },
    async generate() {
      throw new Error('Evaluator must use stream');
    },
  };
  let resolutions = 0;
  const evaluator = new ProviderGoalEvaluator({
    redact: text => redactor.text(text),
    resolveModel: () => {
      resolutions++;
      return {
        model,
        modelId: options.info?.id ?? 'pinned-model',
        ...(options.info ? {info: options.info} : {}),
        recordUsage: entry => recorded.push(entry),
      };
    },
  });
  return {evaluator, redactor, requests, recorded, resolutions: () => resolutions};
}

test('evaluator sizes maxOutputTokens and selects safe reasoningEffort for reasoning and manual models', async () => {
  const signal = new AbortController().signal;
  const reasoningCaps = {
    text: 'supported' as const,
    tools: 'supported' as const,
    streaming: 'supported' as const,
    vision: 'unknown' as const,
    reasoning: 'supported' as const,
  };

  // Reasoning model with low..xhigh gets maxOutputTokens=4096 and reasoningEffort='low'.
  const lowReasoning = evaluationScenario({
    info: makeEvaluatorModelInfo({
      capabilities: reasoningCaps,
      reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
      outputLimit: 16_384,
      contextLimit: 128_000,
    }),
    steps: [verdict('done')],
  });
  expect(await lowReasoning.evaluator.evaluate(evaluationInput, signal)).toMatchObject({decision: 'done'});
  expect(lowReasoning.requests).toHaveLength(1);
  expect(lowReasoning.requests[0]!.request).toMatchObject({maxOutputTokens: 4096, reasoningEffort: 'low'});

  // Clamped by outputLimit when outputLimit < 4096.
  const outputClamped = evaluationScenario({
    info: makeEvaluatorModelInfo({
      capabilities: reasoningCaps,
      reasoningEfforts: ['minimal', 'low', 'medium'],
      outputLimit: 2_000,
      contextLimit: 128_000,
    }),
    steps: [verdict('done')],
  });
  await outputClamped.evaluator.evaluate(evaluationInput, signal);
  expect(outputClamped.requests[0]!.request).toMatchObject({maxOutputTokens: 2_000, reasoningEffort: 'minimal'});

  // Clamped by contextLimit when desired budget >= contextLimit.
  const contextClamped = evaluationScenario({
    info: makeEvaluatorModelInfo({
      capabilities: reasoningCaps,
      reasoningOptions: {toggle: true, efforts: ['none', 'minimal', 'low']},
      outputLimit: 8_192,
      contextLimit: 2_048,
    }),
    steps: [verdict('done')],
  });
  await contextClamped.evaluator.evaluate(evaluationInput, signal);
  expect(contextClamped.requests[0]!.request).toMatchObject({maxOutputTokens: 512, reasoningEffort: 'none'});

  // 'none' is NOT selected unless reasoningOptions.toggle === true.
  const noToggle = evaluationScenario({
    info: makeEvaluatorModelInfo({
      capabilities: reasoningCaps,
      reasoningEfforts: ['none', 'low', 'high'],
    }),
    steps: [verdict('done')],
  });
  await noToggle.evaluator.evaluate(evaluationInput, signal);
  expect(noToggle.requests[0]!.request.reasoningEffort).toBe('low');

  // Manual model (reasoning: 'unknown', no reasoningEfforts) never sends reasoningEffort.
  const manual = evaluationScenario({
    info: makeEvaluatorModelInfo({
      id: 'manual-custom',
      source: 'manual',
      capabilities: {
        text: 'unknown',
        tools: 'unknown',
        streaming: 'unknown',
        vision: 'unknown',
        reasoning: 'unknown',
      },
      outputLimit: null,
      contextLimit: null,
    }),
    steps: [verdict('done')],
  });
  await manual.evaluator.evaluate(evaluationInput, signal);
  expect(manual.requests).toHaveLength(1);
  expect(manual.requests[0]!.request.maxOutputTokens).toBe(2048);
  expect('reasoningEffort' in manual.requests[0]!.request).toBe(false);
});

test('evaluator falls back without reasoningEffort on UNSUPPORTED/INVALID_INPUT without consuming correction attempt', async () => {
  const signal = new AbortController().signal;
  const reasoningInfo = makeEvaluatorModelInfo({
    capabilities: {
      text: 'supported',
      tools: 'supported',
      streaming: 'supported',
      vision: 'unknown',
      reasoning: 'supported',
    },
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
  });

  // UNSUPPORTED retries immediately without reasoningEffort in attempt 0, leaving the correction attempt intact.
  const unsupportedThenMalformed = evaluationScenario({
    info: reasoningInfo,
    steps: [new FutrynError('UNSUPPORTED'), 'not valid JSON', verdict('done')],
  });
  expect(await unsupportedThenMalformed.evaluator.evaluate(evaluationInput, signal)).toMatchObject({decision: 'done'});
  expect(unsupportedThenMalformed.resolutions()).toBe(1);
  expect(unsupportedThenMalformed.requests).toHaveLength(3);
  expect(unsupportedThenMalformed.requests[0]!.request.reasoningEffort).toBe('low');
  expect(unsupportedThenMalformed.requests[0]!.request.instructions).not.toContain('previous response was invalid');
  expect('reasoningEffort' in unsupportedThenMalformed.requests[1]!.request).toBe(false);
  expect(unsupportedThenMalformed.requests[1]!.request.instructions).not.toContain('previous response was invalid');
  expect(unsupportedThenMalformed.requests[1]!.request.requestId).not.toBe(
    unsupportedThenMalformed.requests[0]!.request.requestId,
  );
  // Attempt 1 correction also keeps reasoningEffort omitted after prior fallback.
  expect('reasoningEffort' in unsupportedThenMalformed.requests[2]!.request).toBe(false);
  expect(unsupportedThenMalformed.requests[2]!.request.instructions).toContain('previous response was invalid');
  expect(unsupportedThenMalformed.recorded).toEqual([usage, usage]);

  // INVALID_INPUT also falls back immediately without consuming the correction attempt.
  const invalidInputFallback = evaluationScenario({
    info: reasoningInfo,
    steps: [new FutrynError('INVALID_INPUT'), verdict('continue')],
  });
  expect(await invalidInputFallback.evaluator.evaluate(evaluationInput, signal)).toMatchObject({decision: 'continue'});
  expect(invalidInputFallback.requests).toHaveLength(2);
  expect(invalidInputFallback.requests[0]!.request.reasoningEffort).toBe('low');
  expect('reasoningEffort' in invalidInputFallback.requests[1]!.request).toBe(false);
  expect(invalidInputFallback.requests[1]!.request.instructions).not.toContain('previous response was invalid');
  expect(invalidInputFallback.recorded).toEqual([usage]);

  // Unrelated errors (e.g. TRANSPORT) do not silently retry without reasoningEffort.
  const transportError = evaluationScenario({
    info: reasoningInfo,
    steps: [new FutrynError('TRANSPORT')],
  });
  await expect(transportError.evaluator.evaluate(evaluationInput, signal)).rejects.toMatchObject({code: 'TRANSPORT'});
  expect(transportError.requests).toHaveLength(1);
});

test('evaluator parses trailing JSON verdict past prose fragments, redacts before truncating >1000-char fields, and rejects extra keys', async () => {
  const signal = new AbortController().signal;

  // Prose containing earlier JSON objects (both metadata and quoted draft verdict) still extracts final verdict on attempt 1.
  const trailing = evaluationFixture(
    'Reviewed receipt {"status":"ok","exitCode":0} and quoted {"decision":"continue","summary":"quoted evidence","nextFocus":"wrong"}.\n' +
      'Final verdict:\n' +
      '{"decision":"done","summary":"All checks passed.","nextFocus":""}',
  );
  expect(await trailing.evaluator.evaluate(evaluationInput, signal)).toEqual({
    decision: 'done',
    summary: 'All checks passed.',
    nextFocus: '',
  });
  expect(trailing.requests).toHaveLength(1);
  expect(trailing.recorded).toEqual([usage]);

  // Summary and nextFocus longer than 1000 chars redact boundary secrets BEFORE truncating to 1000 chars, passing on attempt 1.
  const boundarySecret = 'sk-goal-boundary-secret-9999';
  const longSummary = 's'.repeat(990) + boundarySecret + 't'.repeat(120);
  const longNextFocus = 'f'.repeat(995) + boundarySecret + 'u'.repeat(120);
  const oversized = evaluationFixture(
    JSON.stringify({decision: 'continue', summary: longSummary, nextFocus: longNextFocus}),
  );
  oversized.redactor.register(boundarySecret);
  const clipped = await oversized.evaluator.evaluate(evaluationInput, signal);
  expect(oversized.requests).toHaveLength(1);
  expect(clipped.decision).toBe('continue');
  expect(clipped.summary).toHaveLength(GOAL_LIMITS.maxSummaryChars);
  expect(clipped.summary.endsWith('[REDACTED]')).toBe(true);
  expect(clipped.summary).not.toContain('sk-goal');
  expect(clipped.nextFocus).toHaveLength(GOAL_LIMITS.maxSummaryChars);
  expect(clipped.nextFocus).not.toContain('sk-go');
  expect(clipped.nextFocus).not.toContain(boundarySecret);

  // Extra unexpected keys on verdict objects are still rejected across both attempts.
  const extraKeyPayload = JSON.stringify({decision: 'done', summary: 'ok', nextFocus: '', extra: 'forbidden'});
  const extraKey = evaluationFixture(extraKeyPayload, extraKeyPayload);
  await expect(extraKey.evaluator.evaluate(evaluationInput, signal)).rejects.toMatchObject({code: 'PROTOCOL'});
  expect(extraKey.requests).toHaveLength(2);
});

test('evaluator handles streaming discards, tool calls, incomplete streams, and post-output effort errors safely', async () => {
  const signal = new AbortController().signal;
  const reasoningInfo = makeEvaluatorModelInfo({
    capabilities: {
      text: 'supported',
      tools: 'supported',
      streaming: 'supported',
      vision: 'unknown',
      reasoning: 'supported',
    },
    reasoningEfforts: ['low', 'medium'],
  });

  // responseDiscarded clears stale chunks before the final verdict.
  const discarded = evaluationScenario({
    info: reasoningInfo,
    steps: [
      [
        {type: 'textDelta', text: '{"decision":"blocked","summary":"stale","nextFocus":""}'},
        {type: 'responseDiscarded', reason: 'retry'},
        {type: 'textDelta', text: verdict('done')},
        {type: 'completed', usage, finishReason: 'stop'},
      ],
    ],
  });
  expect(await discarded.evaluator.evaluate(evaluationInput, signal)).toMatchObject({decision: 'done'});
  expect(discarded.requests).toHaveLength(1);
  expect(discarded.recorded).toEqual([usage]);

  // toolCallComplete or missing completed event rejects the attempt and triggers correction.
  const toolThenDone = evaluationScenario({
    steps: [
      [
        {type: 'textDelta', text: verdict('done')},
        {type: 'toolCallComplete', call: {id: 'c1', name: 'read', input: {}}},
        {type: 'completed', usage, finishReason: 'tool-calls'},
      ],
      verdict('continue'),
    ],
  });
  expect(await toolThenDone.evaluator.evaluate(evaluationInput, signal)).toMatchObject({decision: 'continue'});
  expect(toolThenDone.requests).toHaveLength(2);

  const incomplete = evaluationScenario({
    steps: [[{type: 'textDelta', text: verdict('done')}], [{type: 'textDelta', text: verdict('done')}]],
  });
  await expect(incomplete.evaluator.evaluate(evaluationInput, signal)).rejects.toMatchObject({code: 'PROTOCOL'});
  expect(incomplete.requests).toHaveLength(2);

  // UNSUPPORTED after reasoningDelta has already streamed must not silently retry without effort.
  const recorded: Usage[] = [];
  let streamCalls = 0;
  const postOutputError = new ProviderGoalEvaluator({
    redact: text => text,
    resolveModel: () => ({
      modelId: reasoningInfo.id,
      info: reasoningInfo,
      recordUsage: entry => recorded.push(entry),
      model: {
        async *stream() {
          streamCalls++;
          yield {type: 'reasoningDelta', text: 'thinking'};
          throw new FutrynError('UNSUPPORTED');
        },
        async generate() {
          throw new Error('Evaluator must use stream');
        },
      },
    }),
  });
  await expect(postOutputError.evaluate(evaluationInput, signal)).rejects.toMatchObject({code: 'UNSUPPORTED'});
  expect(streamCalls).toBe(1);
  expect(recorded).toEqual([]);
});

test('headless goal flags reject conflicting arguments and invalid durations', async () => {
  const stderr = spyOn(process.stderr, 'write').mockReturnValue(true);
  try {
    expect(await execCli(['positional', '--goal', 'objective'])).toBe(64);
    expect(await execCli(['--goal', '  '])).toBe(64);
    expect(await execCli(['--goal', 'objective', '--max-time', '59s'])).toBe(64);
    expect(await execCli(['--goal', 'objective', '--max-time', '9h'])).toBe(64);
    expect(await execCli(['prompt', '--max-time', '1m'])).toBe(64);
  } finally {
    stderr.mockRestore();
  }
});

test.each([
  ['done', 'completed', 0],
  ['blocked', 'blocked', 4],
  ['continue', 'budget_limited', 4],
] as const)('headless evaluator decision %s yields %s and exits %d', async (decision, status, code) => {
  const {root, fetchFixture} = await setup(decision);
  const outputPath = join(root, 'last-message.txt');
  const previousState = process.env.COSMEW_HOME;
  process.env.COSMEW_HOME = join(root, 'state');
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(fetchFixture);
  const stdout = spyOn(process.stdout, 'write').mockReturnValue(true);
  const stderr = spyOn(process.stderr, 'write').mockReturnValue(true);
  try {
    expect(
      await execCli([
        '--goal',
        'headless objective',
        '--cd',
        root,
        '--max-turns',
        '1',
        '--max-time',
        '1m',
        '--json',
        '--output-last-message',
        outputPath,
      ]),
    ).toBe(code);
    const events = stdout.mock.calls.map(([chunk]) => JSON.parse(String(chunk)));
    expect(events.length).toBeGreaterThan(2);
    expect(events.every(event => event.contractVersion === '1.90')).toBe(true);
    expect(events.at(-1)).toMatchObject({
      type: 'goal',
      event: {goal: {status, maxDurationMs: 60_000, maxTurns: 1}},
    });
    expect(readFileSync(outputPath, 'utf8')).toBe(
      (status === 'budget_limited' ? 'Reached maximum turns (1).' : `Evaluator voted ${decision}.`) + '\n',
    );
  } finally {
    stderr.mockRestore();
    stdout.mockRestore();
    fetch.mockRestore();
    if (previousState === undefined) delete process.env.COSMEW_HOME;
    else process.env.COSMEW_HOME = previousState;
  }
});
