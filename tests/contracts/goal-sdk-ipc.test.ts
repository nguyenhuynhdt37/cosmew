import {afterEach, expect, spyOn, test} from 'bun:test';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  FutrynError,
  parseGoalCommand,
  providerSchema,
  type GoalEvaluationInput,
  type GoalEvent,
  type ModelEvent,
  type ModelPort,
  type ModelRequest,
  type Usage,
  type VerificationVerdict,
} from '@cosmew/contracts';
import {
  CosmewIpcHost,
  parseSlashCommand,
  REMOTE_IPC_PROTOCOL_VERSION,
  RemoteCosmewClient,
  SLASH_COMMANDS,
  type FutrynClient,
  type RemoteBackendMessage,
  type RemoteClientMessage,
} from '@cosmew/sdk';
import {Redactor} from '@cosmew/security';
import {ProviderGoalEvaluator} from '../../apps/cli/src/bootstrap/goal-evaluator';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {execCli} from '../../apps/cli/src/exec';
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
    if (!body.stream) {
      return Response.json({
        ...base,
        object: 'chat.completion',
        choices: [{index: 0, message: {role: 'assistant', content: verdict(decision)}, finish_reason: 'stop'}],
        usage: tokenUsage,
      });
    }
    const packets = [
      {choices: [{index: 0, delta: {role: 'assistant', content: 'Working turn summary.'}, finish_reason: null}]},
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
  const client = app.createFutrynClient(root);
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

async function connect(client: FutrynClient) {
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
  expect(providerRequests.find(request => !request.stream)).toMatchObject({model: 'fixture-model'});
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
  const reader = app.createFutrynClient(root);
  reader.resumeSession(sessionId);
  expect(reader.goal()?.status).toBe('paused');
});

test('default goal turns derive evidence from successful file receipts and actual command exits', async () => {
  const {client} = await setup();
  client.setGoalTurnExecutor(() => Promise.resolve({text: 'initial turn'}));
  const goal = client.startGoal({objective: 'collect evidence'});
  await client.waitForGoal();
  client.setGoalTurnExecutor();
  const verification: VerificationVerdict = {
    turnId: 'verification-turn',
    mode: 'strict',
    status: 'blocked',
    stopReason: 'reported',
    generation: 1,
    criteria: [
      {
        id: 'criterion',
        sourceId: 'user:1',
        sourceDigest: 'digest',
        acceptedSeq: 1,
        text: 'Tests pass',
        binding: true,
        oracles: [{path: 'test.ts', status: 'modified'}],
        status: 'blocked',
        reason: 'Test changed',
        evidenceIds: [],
      },
    ],
    evidence: [],
    required: 1,
    passed: 0,
    budget: {limits: {}, used: {steps: 0, toolCalls: 0, tokens: 0, durationMs: 0, knownCostUSD: 0}, corrections: 0},
  };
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
    {type: 'verification.completed', verdict: verification},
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
        verificationStatus: 'unverified_modified_oracle',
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
    async *stream() {
      throw new Error('Evaluator must use generate');
    },
    async generate(request, signal) {
      requests.push({request, signal});
      const text = responses.shift();
      if (text === undefined) throw new Error('Unexpected evaluator retry');
      return {text, calls: [], usage, finishReason: 'stop'};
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
  expect(sent.request).toMatchObject({modelId: 'pinned-model', tools: [], maxOutputTokens: 512});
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
  ['done', 'completed', 0, 'off', '1.90'],
  ['blocked', 'blocked', 4, 'off', '1.90'],
  ['continue', 'budget_limited', 4, 'off', '1.90'],
  ['done', 'completed', 0, 'adaptive', '1.97'],
] as const)(
  'headless evaluator decision %s yields %s and exits %d in %s',
  async (decision, status, code, mode, version) => {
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
          '--verify',
          mode,
          '--json',
          '--output-last-message',
          outputPath,
        ]),
      ).toBe(code);
      const events = stdout.mock.calls.map(([chunk]) => JSON.parse(String(chunk)));
      expect(events.length).toBeGreaterThan(2);
      expect(events.every(event => event.contractVersion === version)).toBe(true);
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
  },
);
