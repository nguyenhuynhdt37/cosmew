import {afterEach, describe, expect, test} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  AUTO_COMPACT_MAX_FRACTION,
  AUTO_COMPACT_MIN_FRACTION,
  CONTRACT_VERSION,
  FutrynError,
  MAX_ATTACHMENT_BYTES,
  effectiveAutoCompactThreshold,
  messageSchema,
  supportsFastMode,
  type HookOutcome,
  type HookPort,
  type Message,
  type ModelEvent,
  type ModelPort,
  type ModelRequest,
  type ToolPort,
  type Usage,
} from '@cosmew/contracts';
import {
  COMPACTION_PROMPT,
  Conversation,
  ExecutionGate,
  GoalRunner,
  autoCompactThreshold,
  compactHistory,
} from '@cosmew/core';
import {openPrivateDatabase, SqliteConversations} from '@cosmew/persistence';
import {CacheTelemetry} from '../../packages/core/src/agent/cache-telemetry';
import {summarizeWithModel} from '../../packages/core/src/context/model-compaction';

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

const emptyHooksSnapshot = {supported: true, hooks: []};
const baseUsage = (input = 20, output = 10): Usage => ({inputTokens: input, outputTokens: output, costUSD: null});
const isSummaryRequest = (request: ModelRequest) =>
  request.messages.at(-1)?.content.startsWith(COMPACTION_PROMPT.slice(0, 30)) === true;

function createSqliteStore(prefix = 'cosmew-p2a-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const db = openPrivateDatabase(dir);
  cleanups.push(() => {
    db.close();
    rmSync(dir, {recursive: true, force: true});
  });
  return {db, store: new SqliteConversations(db)};
}

function withEnv(vars: Record<string, string | undefined>, run: () => Promise<void> | void) {
  const saved = Object.entries(vars).map(([key]) => [key, process.env[key]] as const);
  for (const [key, value] of Object.entries(vars)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  const restore = () => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  try {
    const out = run();
    if (out && typeof (out as Promise<void>).finally === 'function') {
      return (out as Promise<void>).finally(restore);
    }
    restore();
  } catch (error) {
    restore();
    throw error;
  }
}

describe('Contracts 1.114: PDF user attachments, supportsFastMode, threshold helper & GoalRunner cleanup', () => {
  test('CONTRACT_VERSION advances to 1.114 and user messages accept bounded valid PDF attachments', () => {
    expect(CONTRACT_VERSION).toBe('1.114');

    const pdfBase64 = Buffer.from('%PDF-1.4\n%minimal\n').toString('base64');
    const valid = messageSchema.safeParse({
      role: 'user',
      content: 'Summarize attached PDF',
      attachments: [{mime: 'application/pdf', data: pdfBase64, name: 'spec.pdf'}],
    });
    expect(valid.success).toBe(true);

    // Reject empty or unpadded base64 PDFs on user messages.
    expect(
      messageSchema.safeParse({
        role: 'user',
        content: 'Bad empty PDF',
        attachments: [{mime: 'application/pdf', data: '', name: 'empty.pdf'}],
      }).success,
    ).toBe(false);
    expect(
      messageSchema.safeParse({
        role: 'user',
        content: 'Bad unpadded PDF',
        attachments: [{mime: 'application/pdf', data: 'abc', name: 'bad.pdf'}],
      }).success,
    ).toBe(false);

    // Reject PDFs exceeding MAX_ATTACHMENT_BYTES.
    const oversized = 'A'.repeat(Math.ceil((MAX_ATTACHMENT_BYTES + 3) / 3) * 4);
    expect(
      messageSchema.safeParse({
        role: 'user',
        content: 'Too large',
        attachments: [{mime: 'application/pdf', data: oversized, name: 'huge.pdf'}],
      }).success,
    ).toBe(false);

    // Assistant messages still cannot carry attachments.
    expect(
      messageSchema.safeParse({
        role: 'assistant',
        content: 'Nope',
        attachments: [{mime: 'application/pdf', data: pdfBase64, name: 'spec.pdf'}],
      }).success,
    ).toBe(false);
  });

  test('supportsFastMode narrows Anthropic to Claude 4+, enables vertex-anthropic, and supports gpt-7+', () => {
    for (const [provider, model] of [
      [{id: 'anthropic', protocol: 'anthropic'}, 'claude-opus-4-6'],
      [{id: 'anthropic', protocol: 'anthropic'}, 'claude-sonnet-4-6'],
      [{id: 'anthropic', protocol: 'anthropic'}, 'claude-opus-4-5-20251101'],
      [{id: 'anthropic', protocol: 'anthropic'}, 'claude-haiku-4-5'],
      [{id: 'anthropic', protocol: 'anthropic'}, 'claude-opus-5'],
      [{id: 'vertex', protocol: 'vertex-anthropic'}, 'claude-opus-4-6@20260205'],
      [{id: 'vertex', protocol: 'vertex-anthropic'}, 'claude-sonnet-4-5@20250929'],
      [{id: 'openai', protocol: 'responses'}, 'gpt-7'],
      [{id: 'openai', protocol: 'responses'}, 'gpt-7.2-pro'],
      [{id: 'openai', protocol: 'chat'}, 'gpt-10'],
      [{id: 'chatgpt-api', protocol: 'openai-responses'}, 'gpt-8.1'],
    ] as const) {
      expect(supportsFastMode(provider, model), `${provider.protocol}:${model}`).toBe(true);
    }

    for (const [provider, model] of [
      [{id: 'anthropic', protocol: 'anthropic'}, 'claude-3-5-sonnet-20241022'],
      [{id: 'anthropic', protocol: 'anthropic'}, 'claude-3-7-sonnet-20250219'],
      [{id: 'anthropic', protocol: 'anthropic'}, 'claude-3-haiku-20240307'],
      [{id: 'anthropic', protocol: 'anthropic'}, 'claude-2.1'],
      [{id: 'anthropic', protocol: 'anthropic'}, 'custom-gateway-model'],
      [{id: 'vertex', protocol: 'vertex-anthropic'}, 'claude-3-5-sonnet-v2@20241022'],
      [{id: 'bedrock', protocol: 'bedrock'}, 'claude-opus-4-6'],
      [{id: 'openai', protocol: 'responses'}, 'gpt-7-nano'],
      [{id: 'openai', protocol: 'responses'}, 'gpt-7-chat-latest'],
    ] as const) {
      expect(supportsFastMode(provider, model), `${provider.protocol}:${model}`).toBe(false);
    }
  });

  test('effectiveAutoCompactThreshold in contracts matches core autoCompactThreshold as single source of truth', () => {
    expect(AUTO_COMPACT_MIN_FRACTION).toBe(0.1);
    expect(AUTO_COMPACT_MAX_FRACTION).toBe(0.85);
    const envs: Readonly<Record<string, string | undefined>>[] = [
      {},
      {COSMEW_AUTO_COMPACT_PCT: '85'},
      {COSMEW_AUTO_COMPACT_PCT: '0.65'},
      {COSMEW_AUTO_COMPACT_PCT: '99'},
      {COSMEW_AUTO_COMPACT_TOKEN_LIMIT: '120000'},
      {COSMEW_AUTO_COMPACT_PCT: '50', COSMEW_AUTO_COMPACT_TOKEN_LIMIT: '90000'},
    ];
    for (const env of envs) {
      for (const window of [0, -10, 128_000, 200_000, 1_000_000]) {
        expect(effectiveAutoCompactThreshold(window, env)).toBe(autoCompactThreshold(window, env));
      }
    }
  });

  test('GoalRunner gates only on openFailedChecks without dead verificationStatus branch', async () => {
    let evaluated = 0;
    const runner = new GoalRunner({
      isBusy: () => false,
      executeTurn: async () => ({
        text: 'Completed',
        evidence: {openFailedChecks: [], modifiedFiles: ['src/a.ts']},
      }),
      evaluator: {
        evaluate: async () => {
          evaluated++;
          return {decision: 'done', summary: 'Verified via evaluator'};
        },
      },
    });
    const result = await runner.start('goal-clean', {objective: 'Finish work'});
    expect(result.status).toBe('completed');
    expect(evaluated).toBe(1);
  });
});

describe('Core Agent Loop Races: deliverSteering, round-0 steering & ExecutionGate', () => {
  test('deliverSteering does not drop the next item or deliver a retracted item while awaiting skills.loadPrompt', async () => {
    const {store} = createSqliteStore('cosmew-steer-race-');
    const selection = {accountId: crypto.randomUUID(), modelId: 'fixture'};
    const requests: ModelRequest[] = [];
    let conv!: Conversation;
    let skillStarted = Promise.withResolvers<void>();
    let releaseSkill = Promise.withResolvers<void>();
    let round = 0;

    const model: ModelPort = {
      generate: async () => {
        throw new FutrynError('UNSUPPORTED');
      },
      async *stream(request) {
        requests.push(structuredClone(request));
        round++;
        if (round === 1) {
          // Queue two steering items non-preemptively during round 1 tool call.
          conv.steer('FIRST-WILL-BE-RETRACTED', undefined, {preempt: false});
          conv.steer('SECOND-MUST-BE-DELIVERED', undefined, {preempt: false});
          yield {type: 'toolCallComplete', call: {id: 'r1', name: 'read', input: {path: 'a.ts'}}};
          yield {type: 'completed', finishReason: 'tool_calls', usage: baseUsage()};
          return;
        }
        yield {type: 'textDelta', text: 'Handled remaining steering safely.'};
        yield {type: 'completed', finishReason: 'stop', usage: baseUsage()};
      },
    };
    const tools: ToolPort = {
      descriptors: () => [{name: 'read', description: 'read', inputSchema: {type: 'object'}, capability: 'fs.read'}],
      invoke: async call => ({callId: call.id, name: call.name, status: 'ok', content: 'ok'}),
    };

    conv = new Conversation(selection, model, store, undefined, tools, undefined, undefined, {
      skills: {
        instructions: () => '',
        async loadPrompt(text) {
          if (text === 'FIRST-WILL-BE-RETRACTED') {
            skillStarted.resolve();
            await releaseSkill.promise;
          }
          return [];
        },
      },
    });

    const eventsPromise = Array.fromAsync(conv.send('Initial task'));
    await skillStarted.promise;

    // Retract ONLY the first steering item while `deliverSteering` is awaiting its skill prompt.
    const queued = conv.queuedInput();
    expect(queued.map(q => q.content)).toEqual(['FIRST-WILL-BE-RETRACTED', 'SECOND-MUST-BE-DELIVERED']);
    const retracted = conv.retractQueuedEntries({claimedIds: [queued[1]!.steerId]});
    expect(retracted.map(r => r.content)).toEqual(['FIRST-WILL-BE-RETRACTED']);
    releaseSkill.resolve();

    const events = await eventsPromise;
    const steeredEvents = events.filter((e): e is Extract<ModelEvent, {type: 'steered'}> => e.type === 'steered');
    expect(steeredEvents.map(e => e.content)).toEqual(['SECOND-MUST-BE-DELIVERED']);

    const secondReqUsers = requests[1]!.messages.filter(m => m.role === 'user').map(m => m.content);
    expect(secondReqUsers).not.toContain('FIRST-WILL-BE-RETRACTED');
    expect(secondReqUsers).toContain('SECOND-MUST-BE-DELIVERED');
  });

  test('steering queued before request 0 obeys journal-reconstruction invariant: preserved in turn history and never replayed in pendingInput', async () => {
    const {store} = createSqliteStore('cosmew-steer-r0-');
    const selection = {accountId: crypto.randomUUID(), modelId: 'fixture'};
    const requests: ModelRequest[] = [];
    let conv!: Conversation;

    const hooks: HookPort = {
      snapshot: () => emptyHooksSnapshot,
      async run(input): Promise<HookOutcome> {
        if (input.event === 'UserPromptSubmit') {
          expect(conv.steer('Pre-request-0 steering').accepted).toBe(true);
        }
        return {action: 'continue', events: []};
      },
    };
    const model: ModelPort = {
      generate: async () => {
        throw new FutrynError('UNSUPPORTED');
      },
      async *stream(request) {
        requests.push(structuredClone(request));
        yield {type: 'textDelta', text: 'Done with steering.'};
        yield {type: 'completed', finishReason: 'stop', usage: baseUsage()};
      },
    };

    conv = new Conversation(selection, model, store, undefined, undefined, undefined, undefined, {hooks});
    const events = await Array.fromAsync(conv.send('Initial task'));
    expect(events.some(e => e.type === 'steered' && e.content === 'Pre-request-0 steering')).toBe(true);
    expect(requests.length).toBeGreaterThanOrEqual(2);
    expect(requests[0]!.messages.map(m => m.content)).not.toContain('Pre-request-0 steering');
    expect(requests.at(-1)!.messages.map(m => m.content)).toContain('Pre-request-0 steering');

    // Journal reconstruction must record the steer inside Turn 1 and leave pendingInput empty.
    const recovered = store.recover(conv.id);
    expect(recovered.pendingInput ?? []).toEqual([]);
    expect(recovered.messages.filter(m => m.content === 'Pre-request-0 steering')).toHaveLength(1);
    expect(conv.queuedInput()).toEqual([]);
  });

  test('ExecutionGate blocks wildcard shared locks from overlapping with exclusive-key writers while allowing shared-shared concurrency', async () => {
    const gate = new ExecutionGate(4);
    const granted: string[] = [];
    const acquire = (label: string, mode: Parameters<ExecutionGate['acquire']>[0]) =>
      gate.acquire(mode).then(release => {
        granted.push(label);
        return release;
      });

    // 1) Writer first -> wildcard shared waits; keyed disjoint read overlaps; once writer releases, wildcard + other shared run together.
    const editA = acquire('edit a', {kind: 'exclusive-keys', keys: ['a.ts']});
    const readB = acquire('read b', {kind: 'shared', keys: ['b.ts']});
    const grepAll = acquire('grep', {kind: 'shared'});
    const globAll = acquire('glob', {kind: 'shared'});
    await Promise.resolve();
    expect(granted).toEqual(['edit a', 'read b']);

    (await editA)();
    await Promise.resolve();
    expect(granted).toEqual(['edit a', 'read b', 'grep', 'glob']);

    // 2) While wildcard shared holders are active, a new exclusive-key writer must wait,
    //    whereas another shared reader can overlap immediately.
    const editC = acquire('edit c', {kind: 'exclusive-keys', keys: ['c.ts']});
    const readD = acquire('read d', {kind: 'shared', keys: ['d.ts']});
    await Promise.resolve();
    // editC is queued behind grep+glob; readD conflicts with queued editC? No, d.ts != c.ts, and shared+shared doesn't conflict!
    expect(granted).toEqual(['edit a', 'read b', 'grep', 'glob', 'read d']);

    (await grepAll)();
    await Promise.resolve();
    expect(granted).toEqual(['edit a', 'read b', 'grep', 'glob', 'read d']);
    (await globAll)();
    await Promise.resolve();
    expect(granted).toEqual(['edit a', 'read b', 'grep', 'glob', 'read d', 'edit c']);

    for (const release of await Promise.all([readB, readD, editC])) release();
  });
});

describe('Compaction invariants, threshold alignment, retries, fallbacks & CacheTelemetry', () => {
  test('round-0 auto-compaction excludes uncommitted current user prompt from cachePrefix and durable snapshot', async () => {
    const {store} = createSqliteStore('cosmew-r0-leak-');
    const selection = {accountId: crypto.randomUUID(), modelId: 'fixture'};
    const requests: ModelRequest[] = [];
    const bigTurnText = 'HISTORY-TURN-DETAIL '.repeat(120);

    const model: ModelPort = {
      generate: async () => {
        throw new FutrynError('UNSUPPORTED');
      },
      async *stream(request) {
        requests.push(structuredClone(request));
        if (isSummaryRequest(request)) {
          yield {type: 'textDelta', text: 'CLEAN-PRIOR-HANDOFF'};
          yield {type: 'completed', finishReason: 'stop', usage: baseUsage(100, 30)};
          return;
        }
        yield {type: 'textDelta', text: bigTurnText};
        yield {
          type: 'completed',
          finishReason: 'stop',
          usage: {inputTokens: 900, outputTokens: 50, cacheReadTokens: 500, costUSD: null},
        };
      },
    };

    const conv = new Conversation(selection, model, store, undefined, undefined, undefined, undefined, {
      contextLimit: () => 4_000,
      sleep: async () => {},
    });

    // Seed prior turns with cache read observations so providerCache prefix replay is eligible.
    for (let i = 0; i < 3; i++) {
      await Array.fromAsync(conv.send(`Prior prompt ${i} ` + 'context '.repeat(80)));
    }

    const uncommittedPrompt = 'NEW-UNCOMMITTED-TURN-PROMPT-UNIQUE-TOKEN';
    await Array.fromAsync(conv.send(uncommittedPrompt + ' ' + 'extra '.repeat(120)));

    const summaryReq = requests.find(isSummaryRequest);
    expect(summaryReq).toBeDefined();
    // cachePrefix MUST NOT contain the uncommitted current turn's user prompt.
    const summaryJoined = summaryReq!.messages.map(m => m.content).join('\n');
    expect(summaryJoined).not.toContain(uncommittedPrompt);

    // The main request after round-0 compaction should contain the current prompt exactly once.
    const postCompactMain = requests.at(-1)!;
    const occurrences = postCompactMain.messages.filter(
      m => m.role === 'user' && m.content.includes(uncommittedPrompt),
    );
    expect(occurrences).toHaveLength(1);
  });

  test('COSMEW_AUTO_COMPACT_PCT=85 lets auto-compaction run at 85% without early recut or contextReserve withdrawal at 82%', async () => {
    await withEnv({COSMEW_AUTO_COMPACT_PCT: '85', COSMEW_AUTO_COMPACT_TOKEN_LIMIT: undefined}, async () => {
      const {store} = createSqliteStore('cosmew-pct85-');
      const selection = {accountId: crypto.randomUUID(), modelId: 'fixture'};
      const requests: ModelRequest[] = [];
      let round = 0;

      const model: ModelPort = {
        generate: async () => {
          throw new FutrynError('UNSUPPORTED');
        },
        async *stream(request) {
          requests.push(structuredClone(request));
          if (isSummaryRequest(request)) {
            yield {type: 'textDelta', text: 'PCT-85-HANDOFF'};
            yield {type: 'completed', finishReason: 'stop', usage: baseUsage(200, 40)};
            return;
          }
          round++;
          if (round === 1) {
            // 82% of 10_000 -> above 80% default, below 85% configured threshold.
            yield {type: 'toolCallComplete', call: {id: 'r1', name: 'read', input: {path: 'a.ts'}}};
            yield {type: 'completed', finishReason: 'tool_calls', usage: baseUsage(8_200, 0)};
            return;
          }
          if (round === 2) {
            // 86% of 10_000 -> crosses 85% auto-compact threshold, stays below 90% reserveThreshold.
            yield {type: 'toolCallComplete', call: {id: 'r2', name: 'read', input: {path: 'b.ts'}}};
            yield {type: 'completed', finishReason: 'tool_calls', usage: baseUsage(8_600, 0)};
            return;
          }
          yield {type: 'textDelta', text: 'Done after 85% auto-compaction.'};
          yield {type: 'completed', finishReason: 'stop', usage: baseUsage(1_200, 40)};
        },
      };
      const tools: ToolPort = {
        descriptors: () => [{name: 'read', description: 'read', inputSchema: {type: 'object'}, capability: 'fs.read'}],
        invoke: async call => ({callId: call.id, name: call.name, status: 'ok', content: 'data '.repeat(600)}),
      };

      const conv = new Conversation(selection, model, store, undefined, tools, undefined, undefined, {
        contextLimit: () => 10_000,
        sleep: async () => {},
      });

      const events = await Array.fromAsync(conv.send('Run under 85% threshold'));
      expect(events.at(-1)).toMatchObject({type: 'completed'});

      // Request 2 (at 82%): NO compaction yet, NO context truncation, and tools remain enabled (not withdrawn at 80%).
      const reqAt82 = requests[1]!;
      expect(isSummaryRequest(reqAt82)).toBe(false);
      expect(reqAt82.tools.length).toBeGreaterThan(0);
      expect(reqAt82.toolChoice).not.toBe('none');
      expect(reqAt82.messages.some(m => m.content.includes('context truncation'))).toBe(false);

      // Request 3 (at 86%): auto-compaction fires, then final main request still has tools available.
      expect(requests.some(isSummaryRequest)).toBe(true);
      const compacted = events.filter(e => e.type === 'context.compacted');
      expect(compacted).toHaveLength(1);
    });
  });

  test('summarizeWithModel retries once on transient RATE_LIMIT/TRANSPORT and honors AbortSignal during backoff', async () => {
    const sleeps: number[] = [];
    let attempts = 0;
    const flakyModel: ModelPort = {
      generate: async () => {
        throw new FutrynError('UNSUPPORTED');
      },
      async *stream() {
        attempts++;
        if (attempts === 1) throw new FutrynError('RATE_LIMIT', true, 300);
        yield {type: 'textDelta', text: 'Recovered on retry.'};
        yield {type: 'completed', finishReason: 'stop', usage: baseUsage(80, 20)};
      },
    };
    const res = await summarizeWithModel({
      model: flakyModel,
      selection: {accountId: crypto.randomUUID(), modelId: 'fixture'},
      visible: [{role: 'user', content: 'Hello'}],
      window: 8_000,
      sleep: async ms => {
        sleeps.push(ms);
      },
    });
    expect(res.text).toBe('Recovered on retry.');
    expect(attempts).toBe(2);
    expect(sleeps).toEqual([300]);

    // Abort during real backoff timer must cancel immediately without a second request.
    const controller = new AbortController();
    let abortAttempts = 0;
    const abortModel: ModelPort = {
      generate: flakyModel.generate,
      async *stream() {
        abortAttempts++;
        setTimeout(() => controller.abort(), 15);
        throw new FutrynError('TRANSPORT', true, 400);
      },
    };
    const startedAt = Date.now();
    await expect(
      summarizeWithModel({
        model: abortModel,
        selection: {accountId: crypto.randomUUID(), modelId: 'fixture'},
        visible: [{role: 'user', content: 'Hello'}],
        window: 8_000,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({code: 'CANCELLED'});
    expect(abortAttempts).toBe(1);
    expect(Date.now() - startedAt).toBeLessThan(300);
  });

  test('TurnProjector keeps model compaction enabled after a single transient failure and disables only after 2 consecutive transient failures', async () => {
    const {store} = createSqliteStore('cosmew-transient-off-');
    const selection = {accountId: crypto.randomUUID(), modelId: 'fixture'};
    let summaryAttempts = 0;
    let mainRound = 0;

    // Scenario A: Round 2 fails transiently (2 attempts via single retry), Round 3 retries and succeeds!
    const recoveringModel: ModelPort = {
      generate: async () => {
        throw new FutrynError('UNSUPPORTED');
      },
      async *stream(request) {
        if (isSummaryRequest(request)) {
          summaryAttempts++;
          if (summaryAttempts <= 2) throw new FutrynError('RATE_LIMIT', true, 50);
          yield {type: 'textDelta', text: 'RECOVERED-TRANSIENT-HANDOFF'};
          yield {type: 'completed', finishReason: 'stop', usage: baseUsage(100, 30)};
          return;
        }
        mainRound++;
        if (mainRound === 1) {
          // 81% measured usage -> triggers compaction attempt 1 (fails transiently), stays under 85% reserveThreshold!
          yield {type: 'toolCallComplete', call: {id: 'r1', name: 'read', input: {path: 'a.ts'}}};
          yield {type: 'completed', finishReason: 'tool_calls', usage: baseUsage(8_100, 0)};
          return;
        }
        if (mainRound === 2) {
          yield {type: 'toolCallComplete', call: {id: 'r2', name: 'read', input: {path: 'b.ts'}}};
          yield {type: 'completed', finishReason: 'tool_calls', usage: baseUsage(8_200, 0)};
          return;
        }
        yield {type: 'textDelta', text: 'Completed after recovering model compaction.'};
        yield {type: 'completed', finishReason: 'stop', usage: baseUsage(500, 30)};
      },
    };
    const tools: ToolPort = {
      descriptors: () => [{name: 'read', description: 'read', inputSchema: {type: 'object'}, capability: 'fs.read'}],
      invoke: async call => ({callId: call.id, name: call.name, status: 'ok', content: 'short evidence ' + call.id}),
    };
    const conv = new Conversation(selection, recoveringModel, store, undefined, tools, undefined, undefined, {
      contextLimit: () => 10_000,
      sleep: async () => {},
    });
    const events = await Array.fromAsync(conv.send('Recover from single transient compaction error'));
    expect(summaryAttempts).toBe(3); // 2 attempts in round 2 (1 + 1 retry) + 1 successful attempt in round 3
    expect(events.some(e => e.type === 'context.compacted' && e.strategy === 'model')).toBe(true);
    expect(events.at(-1)).toMatchObject({type: 'completed'});
  });

  test('extractive fallback runs with < 3 user messages when tool outputs are compressible, and after a prior mid-turn compaction', async () => {
    // 1) Direct compactHistory with only 1 user message + >= 4 messages containing large tool outputs.
    const singleUserMessages: Message[] = [
      {role: 'user', content: 'Inspect logs'},
      {role: 'assistant', content: '', toolCalls: [{id: 'c1', name: 'read', input: {path: 'a.log'}}]},
      {role: 'tool', toolCallId: 'c1', toolName: 'read', content: 'log-entry '.repeat(800)},
      {role: 'assistant', content: 'Inspected a.log'},
    ];
    const shortSnap = await compactHistory(singleUserMessages, undefined, 10_000);
    expect(shortSnap).toBeDefined();
    expect(shortSnap!.strategy).toBe('deterministic');
    expect(shortSnap!.throughRevision).toBe(3);

    // 2) Mid-turn compaction #1 succeeds via model; mid-turn compaction #2 fails non-retryably -> extractive fallback saves the turn.
    const {store} = createSqliteStore('cosmew-midturn-excerpt-');
    const selection = {accountId: crypto.randomUUID(), modelId: 'fixture'};
    let summaryCalls = 0;
    let toolRound = 0;
    let sawExcerptFallback = false;

    const model: ModelPort = {
      generate: async () => {
        throw new FutrynError('UNSUPPORTED');
      },
      async *stream(request) {
        if (isSummaryRequest(request)) {
          summaryCalls++;
          if (summaryCalls === 1) {
            yield {type: 'textDelta', text: 'FIRST-MIDTURN-MODEL-HANDOFF'};
            yield {type: 'completed', finishReason: 'stop', usage: baseUsage(100, 30)};
            return;
          }
          // Second mid-turn model summary fails permanently -> should trigger mid-turn extractive fallback.
          throw new FutrynError('PROTOCOL');
        }
        if (summaryCalls === 0) {
          toolRound++;
          yield {
            type: 'toolCallComplete',
            call: {id: `p1-${toolRound}`, name: 'read', input: {path: `a${toolRound}.ts`}},
          };
          yield {type: 'completed', finishReason: 'tool_calls', usage: baseUsage(400, 40)};
          return;
        }
        if (!sawExcerptFallback && toolRound < 12) {
          toolRound++;
          yield {
            type: 'toolCallComplete',
            call: {id: `p2-${toolRound}`, name: 'read', input: {path: `b${toolRound}.ts`}},
          };
          yield {type: 'completed', finishReason: 'tool_calls', usage: baseUsage(400, 40)};
          return;
        }
        yield {type: 'textDelta', text: 'Finished cleanly after mid-turn extractive fallback.'};
        yield {type: 'completed', finishReason: 'stop', usage: baseUsage(300, 30)};
      },
    };
    const tools: ToolPort = {
      descriptors: () => [{name: 'read', description: 'read', inputSchema: {type: 'object'}, capability: 'fs.read'}],
      invoke: async call => ({
        callId: call.id,
        name: call.name,
        status: 'ok',
        content: `CONTENT-${call.id} ` + 'z'.repeat(2_800),
      }),
    };

    const conv = new Conversation(selection, model, store, undefined, tools, undefined, undefined, {
      contextLimit: () => 4_000,
      sleep: async () => {},
    });
    const events: ModelEvent[] = [];
    for await (const event of conv.send('Run two phases of heavy reads')) {
      events.push(event);
      if (event.type === 'context.compacted' && event.strategy === 'excerpt') sawExcerptFallback = true;
    }
    const compactions = events.filter(
      (e): e is Extract<ModelEvent, {type: 'context.compacted'}> => e.type === 'context.compacted',
    );
    expect(compactions.some(c => c.strategy === 'model')).toBe(true);
    expect(compactions.some(c => c.strategy === 'excerpt' && c.fallback === true)).toBe(true);
    expect(events.at(-1)).toMatchObject({type: 'completed'});
  });

  test('TurnRun.complete() catches transient snapshot persistence errors without dropping the completed event', async () => {
    const {store} = createSqliteStore('cosmew-complete-catch-');
    const selection = {accountId: crypto.randomUUID(), modelId: 'fixture'};
    let saveAttempts = 0;
    const origSave = store.saveContextSnapshot.bind(store);
    store.saveContextSnapshot = () => {
      saveAttempts++;
      throw new FutrynError('STORAGE');
    };

    let summaryDone = false;
    let reads = 0;
    const model: ModelPort = {
      generate: async () => {
        throw new FutrynError('UNSUPPORTED');
      },
      async *stream(request) {
        if (isSummaryRequest(request)) {
          summaryDone = true;
          yield {type: 'textDelta', text: 'STAGED-MIDTURN-HANDOFF'};
          yield {type: 'completed', finishReason: 'stop', usage: baseUsage(80, 20)};
          return;
        }
        if (!summaryDone && reads < 6) {
          reads++;
          yield {type: 'toolCallComplete', call: {id: `r-${reads}`, name: 'read', input: {path: `f${reads}.ts`}}};
          yield {type: 'completed', finishReason: 'tool_calls', usage: baseUsage(300, 30)};
          return;
        }
        yield {type: 'textDelta', text: 'Committed answer despite snapshot save error.'};
        yield {type: 'completed', finishReason: 'stop', usage: baseUsage(120, 20)};
      },
    };
    const tools: ToolPort = {
      descriptors: () => [{name: 'read', description: 'read', inputSchema: {type: 'object'}, capability: 'fs.read'}],
      invoke: async call => ({callId: call.id, name: call.name, status: 'ok', content: 'payload '.repeat(350)}),
    };

    const conv = new Conversation(selection, model, store, undefined, tools, undefined, undefined, {
      contextLimit: () => 4_000,
      sleep: async () => {},
    });
    const events = await Array.fromAsync(conv.send('Trigger mid-turn compaction and fail snapshot save'));
    expect(saveAttempts).toBe(1);
    expect(events.at(-1)).toMatchObject({type: 'completed', finishReason: 'stop'});
    // Restore original so cleanup/recovery behaves normally and verify durable message committed.
    store.saveContextSnapshot = origSave;
    const recovered = store.recover(conv.id);
    expect(recovered.messages.at(-1)?.content).toBe('Committed answer despite snapshot save error.');
    expect(recovered.compaction).toBeUndefined();
  });

  test('CacheTelemetry subtracts both cacheReadTokens and cacheWriteTokens from uncachedInputTokens', () => {
    const telemetry = new CacheTelemetry();
    const prefix = telemetry.begin({tools: [], instructions: 'sys', messages: [{role: 'user', content: 'hi'}]}, 0, 0)!;
    telemetry.finish(prefix, {
      inputTokens: 100,
      cacheReadTokens: 60,
      cacheWriteTokens: 25,
      outputTokens: 10,
      costUSD: null,
    });
    const second = telemetry.begin(
      {
        tools: [],
        instructions: 'sys',
        messages: [
          {role: 'user', content: 'hi'},
          {role: 'assistant', content: 'ok'},
          {role: 'user', content: 'next'},
        ],
      },
      1,
      0,
    )!;
    telemetry.finish(second, {
      inputTokens: 50,
      cacheReadTokens: 40,
      cacheWriteTokens: 20,
      outputTokens: 5,
      costUSD: null,
    });
    const entries = telemetry.entries();
    expect(entries[0]!.uncachedInputTokens).toBe(15);
    expect(entries[1]!.uncachedInputTokens).toBe(0);
  });

  test('TurnProjector auto-compaction PreModelRequest/PostModelRequest runs hooks for each target and reports per-target usage', async () => {
    const {store} = createSqliteStore('cosmew-auto-hook-routing-');
    const mainSelection = {accountId: crypto.randomUUID(), modelId: 'main-opus'};
    const routedSelection = {accountId: mainSelection.accountId, modelId: 'compact-fast'};
    const hookCalls: Array<{
      event: string;
      model?: string;
      samplingKind?: string;
      tokenUsage?: {inputTokens: number; outputTokens: number; totalTokens: number};
    }> = [];
    let toolRounds = 0;

    const primaryModel: ModelPort = {
      generate: async () => {
        throw new FutrynError('UNSUPPORTED');
      },
      async *stream(request) {
        if (isSummaryRequest(request)) {
          yield {type: 'textDelta', text: 'Primary auto-compact fallback summary.'};
          yield {type: 'completed', finishReason: 'stop', usage: baseUsage(400, 60)};
          return;
        }
        if (toolRounds < 1) {
          toolRounds++;
          yield {type: 'toolCallComplete', call: {id: 'r1', name: 'read', input: {path: 'a.ts'}}};
          yield {type: 'completed', finishReason: 'tool_calls', usage: baseUsage(8_500, 100)};
          return;
        }
        yield {type: 'textDelta', text: 'Done.'};
        yield {type: 'completed', finishReason: 'stop', usage: baseUsage(500, 30)};
      },
    };
    const routedModel: ModelPort = {
      generate: primaryModel.generate,
      async *stream() {
        yield {type: 'usage', usage: baseUsage(150, 20)};
        throw new FutrynError('PROTOCOL');
      },
    };
    const tools: ToolPort = {
      descriptors: () => [{name: 'read', description: 'read', inputSchema: {type: 'object'}, capability: 'fs.read'}],
      invoke: async call => ({callId: call.id, name: call.name, status: 'ok', content: 'data '.repeat(400)}),
    };
    const conv = new Conversation(mainSelection, primaryModel, store, undefined, tools, undefined, undefined, {
      contextLimit: () => 10_000,
      sleep: async () => {},
      resolveCompactionModel: () => ({model: routedModel, selection: routedSelection, providerId: 'fixture'}),
      hooks: {
        snapshot: () => emptyHooksSnapshot,
        async run(input) {
          if (
            (input.event === 'PreModelRequest' || input.event === 'PostModelRequest') &&
            input.samplingKind === 'compaction'
          ) {
            hookCalls.push({
              event: input.event,
              model: input.model,
              samplingKind: input.samplingKind,
              tokenUsage: 'tokenUsage' in input ? input.tokenUsage : undefined,
            });
          }
          return {action: 'continue', events: []};
        },
      },
    });

    const events = await Array.fromAsync(conv.send('Trigger auto-compaction with routed fallback'));
    expect(events.some(e => e.type === 'context.compacted' && e.strategy === 'model')).toBe(true);
    expect(hookCalls).toEqual([
      {event: 'PreModelRequest', model: 'compact-fast', samplingKind: 'compaction', tokenUsage: undefined},
      {
        event: 'PostModelRequest',
        model: 'compact-fast',
        samplingKind: 'compaction',
        tokenUsage: {inputTokens: 150, outputTokens: 20, totalTokens: 170},
      },
      {event: 'PreModelRequest', model: 'main-opus', samplingKind: 'compaction', tokenUsage: undefined},
      {
        event: 'PostModelRequest',
        model: 'main-opus',
        samplingKind: 'compaction',
        tokenUsage: {inputTokens: 400, outputTokens: 60, totalTokens: 460},
      },
    ]);
  });
});
