/**
 * ADR 0182 & ADR 0183: mid-turn compaction durability across SQLite reopen, uniform 80%
 * auto-compaction invariant + env overrides, cachePrefix retention on gateways, recent-round cap,
 * exec/stdin/subagent efficiency contracts, model family prompt profiles, and built-in
 * `frontend-design` skill discovery/loading.
 */
import {afterEach, describe, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  CosmewError,
  FutrynError,
  SAMPLED_PROMPT,
  combineUsage,
  type Message,
  type ModelEvent,
  type ModelPort,
  type ModelRequest,
  type SampledPromptEvent,
  type ToolPort,
  type Usage,
} from '@cosmew/contracts';
import {
  AUTO_COMPACT_FRACTION,
  AUTO_COMPACT_MAX_FRACTION,
  AUTO_COMPACT_MIN_FRACTION,
  COMPACT_RECENT_ROUND_MAX_TOKENS,
  COMPACTION_PROMPT,
  Conversation,
  SUMMARY_PREFIX,
  autoCompactThreshold,
  estimateTokens,
  normalizeHistory,
  useContextSnapshot,
  type PromptModelFamily,
} from '@cosmew/core';
import {summarizeWithModel} from '../../packages/core/src/context/model-compaction';
import {openPrivateDatabase, SqliteConversations, SqliteToolOutputArchive} from '@cosmew/persistence';
import {SessionGrants} from '@cosmew/security';
import {EXEC_LIMITS, ToolDispatcher, execDescriptor} from '@cosmew/tools';
import {SkillCatalog, WorkspaceRoot} from '@cosmew/workspace';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {modelFamilyGuidance} from '../../packages/core/src/agent/prompt-profiles';
import {snapshotSourceHash} from '../../packages/core/src/context/builder';
import {hasEnabledTools, memoryVault} from '../fixtures';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const usage = (input: number, output: number): Usage => ({inputTokens: input, outputTokens: output, costUSD: null});
const answer = (text: string, u = usage(10, 5)): ModelEvent[] => [
  {type: 'textDelta', text},
  {type: 'usage', usage: u},
  {type: 'completed', finishReason: 'stop', usage: u},
];
const toolCall = (id: string, path: string, u = usage(10, 5)): ModelEvent[] => [
  {type: 'toolCallComplete', call: {id, name: 'read', input: {path}}},
  {type: 'usage', usage: u},
  {type: 'completed', finishReason: 'tool_calls', usage: u},
];
const isSummary = (request: ModelRequest) =>
  request.messages.at(-1)?.content.startsWith(COMPACTION_PROMPT.slice(0, 30)) === true;
const compactedEvents = (events: ModelEvent[]) =>
  events.filter((e): e is Extract<ModelEvent, {type: 'context.compacted'}> => e.type === 'context.compacted');

const SUMMARY_USAGE = usage(500, 80);

type Brain = (request: ModelRequest, summaryCalls: number) => ModelEvent[] | Error | Promise<ModelEvent[] | Error>;

function createSqliteHarness(options: {
  contextLimit: number;
  brain: Brain;
  toolContent?: (callId: string, path: string) => string;
  autoCompact?: boolean;
}) {
  const home = mkdtempSync(join(tmpdir(), 'cosmew-midturn-compact-'));
  let app = startup(home, {vault: memoryVault()});
  cleanups.push(() => {
    try {
      app.db.close();
    } catch {
      /* already closed */
    }
    rmSync(home, {recursive: true, force: true});
  });

  const requests: ModelRequest[] = [];
  let summaryCalls = 0;
  const model: ModelPort = {
    async *stream(request) {
      requests.push(request);
      const out = await options.brain(request, isSummary(request) ? ++summaryCalls : summaryCalls);
      if (out instanceof Error) throw out;
      yield* out;
    },
    generate: async () => {
      throw new FutrynError('UNSUPPORTED');
    },
  };
  const tools: ToolPort = {
    descriptors: () => [{name: 'read', description: 'read', inputSchema: {type: 'object'}, capability: 'fs.read'}],
    invoke: async call => {
      const path =
        typeof (call.input as {path?: unknown})?.path === 'string' ? (call.input as {path: string}).path : '';
      return {
        callId: call.id,
        name: call.name,
        status: 'ok',
        content: options.toolContent ? options.toolContent(call.id, path) : `BIGOUT-${call.id} ` + 'x'.repeat(2100),
      };
    },
  };
  const selection = {accountId: crypto.randomUUID(), modelId: 'fixture'};
  const make = (existing?: {id: string; messages: Message[]}) =>
    new Conversation(selection, model, app.conversations, existing, tools, undefined, undefined, {
      contextLimit: () => options.contextLimit,
      autoCompact: () => options.autoCompact ?? true,
      sleep: async () => {},
    });

  const conversation = make();
  const send = async (text: string, target: Conversation = conversation, signal?: AbortSignal) => {
    const events: ModelEvent[] = [];
    for await (const event of target.send(text, signal)) events.push(event);
    return events;
  };
  const reopen = () => {
    app.db.close();
    app = startup(home, {vault: memoryVault()});
    const recovered = app.conversations.recover(conversation.id);
    const reopened = make({id: conversation.id, messages: recovered.messages});
    return {recovered, reopened};
  };

  return {
    get app() {
      return app;
    },
    home,
    selection,
    requests,
    conversation,
    make,
    send,
    reopen,
    summaryCalls: () => summaryCalls,
  };
}

describe('autoCompactThreshold 80% invariant and env overrides (ADR 0183)', () => {
  test('applies uniform 80% invariant across all window sizes and handles non-positive/non-finite inputs', () => {
    expect(AUTO_COMPACT_FRACTION).toBe(0.8);
    expect(AUTO_COMPACT_MIN_FRACTION).toBe(0.1);
    expect(AUTO_COMPACT_MAX_FRACTION).toBe(0.85);
    expect(COMPACT_RECENT_ROUND_MAX_TOKENS).toBe(16_000);

    const cleanEnv: NodeJS.ProcessEnv = {};
    expect(autoCompactThreshold(-100_000, cleanEnv)).toBe(0);
    expect(autoCompactThreshold(-1, cleanEnv)).toBe(0);
    expect(autoCompactThreshold(0, cleanEnv)).toBe(0);
    expect(autoCompactThreshold(Number.NaN, cleanEnv)).toBe(0);
    expect(autoCompactThreshold(Number.NEGATIVE_INFINITY, cleanEnv)).toBe(0);
    expect(autoCompactThreshold(Number.POSITIVE_INFINITY, cleanEnv)).toBe(0);

    expect(autoCompactThreshold(200_000, cleanEnv)).toBe(160_000);
    expect(autoCompactThreshold(272_000, cleanEnv)).toBe(217_600);
    expect(autoCompactThreshold(300_000, cleanEnv)).toBe(240_000);
    expect(autoCompactThreshold(400_000, cleanEnv)).toBe(320_000);
    expect(autoCompactThreshold(1_000_000, cleanEnv)).toBe(800_000);
    expect(autoCompactThreshold(1_048_576, cleanEnv)).toBe(838_860);
  });

  test('supports opt-in COSMEW_AUTO_COMPACT_PCT (clamped to 10%..85%) and COSMEW_AUTO_COMPACT_TOKEN_LIMIT tightening', () => {
    expect(autoCompactThreshold(1_000_000, {COSMEW_AUTO_COMPACT_PCT: '50'})).toBe(500_000);
    expect(autoCompactThreshold(1_000_000, {COSMEW_AUTO_COMPACT_PCT: '0.6'})).toBe(600_000);
    // Clamped safely at 85% max and 10% min; invalid strings fall back to 80%.
    expect(autoCompactThreshold(1_000_000, {COSMEW_AUTO_COMPACT_PCT: '99'})).toBe(850_000);
    expect(autoCompactThreshold(1_000_000, {COSMEW_AUTO_COMPACT_PCT: '2'})).toBe(100_000);
    expect(autoCompactThreshold(1_000_000, {COSMEW_AUTO_COMPACT_PCT: 'not-a-number'})).toBe(800_000);

    // Token limit can tighten below the fraction limit, never raise above it.
    expect(autoCompactThreshold(1_000_000, {COSMEW_AUTO_COMPACT_TOKEN_LIMIT: '480000'})).toBe(480_000);
    expect(autoCompactThreshold(1_000_000, {COSMEW_AUTO_COMPACT_TOKEN_LIMIT: '950000'})).toBe(800_000);
    expect(autoCompactThreshold(200_000, {COSMEW_AUTO_COMPACT_TOKEN_LIMIT: '480000'})).toBe(160_000);
    expect(
      autoCompactThreshold(1_000_000, {COSMEW_AUTO_COMPACT_PCT: '50', COSMEW_AUTO_COMPACT_TOKEN_LIMIT: '400000'}),
    ).toBe(400_000);
  });
});

describe('large-window (1M) 80% invariant, cachePrefix compaction & recent-round cap', () => {
  test('does not compact prematurely at 265K on a 1M window, and compacts cleanly at 80% (800K) with tools offered', async () => {
    let rounds = 0;
    let postCompactRequest: ModelRequest | undefined;
    const h = createSqliteHarness({
      contextLimit: 1_000_000,
      toolContent: callId => `EVIDENCE-${callId} ` + 'z'.repeat(2_000),
      brain: request => {
        if (isSummary(request)) return answer('INVARIANT-80PCT-1M-HANDOFF', SUMMARY_USAGE);
        rounds++;
        if (rounds === 1) return toolCall('r1', 'mid.ts', usage(265_000, 500));
        if (rounds === 2) return toolCall('r2', 'large.ts', usage(805_000, 500));
        postCompactRequest = request;
        return answer('Finished after 80% invariant compaction.');
      },
    });

    const events = await h.send('Audit the large 1M-window workspace');
    const compactions = compactedEvents(events);
    expect(compactions).toHaveLength(1);
    expect(compactions[0]).toMatchObject({trigger: 'auto', strategy: 'model', tokensBefore: 805_500});
    expect(compactions[0]!.tokensBefore).toBeGreaterThanOrEqual(800_000);
    expect(h.summaryCalls()).toBe(1);
    expect(hasEnabledTools(postCompactRequest)).toBe(true);
    expect(events.at(-1)).toMatchObject({type: 'completed'});
  });

  test('retains cachePrefix and active reasoningEffort when provider observed cacheReadTokens without pricing table', async () => {
    let rounds = 0;
    let summaryRequest: ModelRequest | undefined;
    const h = createSqliteHarness({
      contextLimit: 1_000_000,
      toolContent: callId => `CACHE-EVIDENCE-${callId} ` + 'q'.repeat(2_000),
      brain: request => {
        if (isSummary(request)) {
          summaryRequest = request;
          return answer('CACHED-PREFIX-HANDOFF', SUMMARY_USAGE);
        }
        rounds++;
        if (rounds === 1) {
          return toolCall('r1', 'file.ts', {
            inputTokens: 810_000,
            cacheReadTokens: 780_000,
            outputTokens: 500,
            costUSD: null,
          });
        }
        return answer('Done after cache-preserving compaction.');
      },
    });

    const events: ModelEvent[] = [];
    for await (const event of h.conversation.send('Run long cached task', undefined, undefined, undefined, 'high')) {
      events.push(event);
    }
    expect(summaryRequest).toBeDefined();
    expect(summaryRequest!.tools.length).toBeGreaterThan(0);
    expect(summaryRequest!.toolChoice).toBe('none');
    expect(summaryRequest!.cacheKey).toBe(h.conversation.id);
    expect(summaryRequest!.reasoningEffort).toBe('high');
    expect(events.at(-1)).toMatchObject({type: 'completed'});
  });

  test('summarizeWithModel preserves reasoningEffort when useCachedPrefix is active', async () => {
    const seen: ModelRequest[] = [];
    const model: ModelPort = {
      async *stream(request) {
        seen.push(request);
        yield* answer('CACHED-SUMMARY', SUMMARY_USAGE);
      },
      generate: async () => {
        throw new FutrynError('UNSUPPORTED');
      },
    };
    const user: Message = {role: 'user', content: 'Build social feed'};
    await summarizeWithModel({
      model,
      selection: {accountId: crypto.randomUUID(), modelId: 'gemini-4-neon'},
      visible: [user],
      cachePrefix: {
        cacheKey: 'sess-1',
        messages: [user],
        instructions: 'System prompt',
        tools: [{name: 'read', description: 'read', inputSchema: {type: 'object'}}],
      },
      window: 200_000,
      reasoningEffort: 'high',
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.reasoningEffort).toBe('high');
    expect(seen[0]!.toolChoice).toBe('none');
    expect(seen[0]!.tools).toHaveLength(1);
  });

  test('caps verbatim recent evidence round after mid-turn compaction to COMPACT_RECENT_ROUND_MAX_TOKENS on 1M windows', async () => {
    let rounds = 0;
    let postCompactRequest: ModelRequest | undefined;
    const h = createSqliteHarness({
      contextLimit: 1_000_000,
      // Two parallel reads of ~30 KB each -> ~20K tokens combined (> 16K cap, well under 15% of 1M = 150K)
      toolContent: callId => `OVERSIZED-RECENT-${callId} ` + 'a'.repeat(30_000),
      brain: request => {
        if (isSummary(request)) return answer('COMPACT-SLIM-HANDOFF', SUMMARY_USAGE);
        rounds++;
        if (rounds === 1) {
          return [
            {type: 'toolCallComplete', call: {id: 'r1a', name: 'read', input: {path: 'huge-a.ts'}}},
            {type: 'toolCallComplete', call: {id: 'r1b', name: 'read', input: {path: 'huge-b.ts'}}},
            {type: 'usage', usage: usage(810_000, 500)},
            {type: 'completed', finishReason: 'tool_calls', usage: usage(810_000, 500)},
          ];
        }
        postCompactRequest = request;
        return answer('Done slim.');
      },
    });

    await h.send('Inspect huge files on 1M window');
    expect(postCompactRequest).toBeDefined();
    const postText = postCompactRequest!.messages.map(m => m.content).join('\n');
    expect(postText).toContain('COMPACT-SLIM-HANDOFF');
    expect(postText).not.toContain('OVERSIZED-RECENT-r1a');
    expect(postText).not.toContain('OVERSIZED-RECENT-r1b');
  });

  test('interrupted-turn recovery keeps system instructions byte-identical and places recovery guidance in trailing checkpoint message', async () => {
    let call = 0;
    const captured: ModelRequest[] = [];
    const controller = new AbortController();
    const h = createSqliteHarness({
      contextLimit: 200_000,
      brain: async request => {
        captured.push(request);
        call++;
        if (call === 1) return toolCall('r1', 'index.ts');
        if (call === 2) {
          controller.abort();
          return answer('never delivered');
        }
        return answer(`Completed call ${call}`);
      },
    });

    await expect(h.send('First task interrupted mid-turn', h.conversation, controller.signal)).rejects.toMatchObject({
      code: 'CANCELLED',
    });

    const {reopened} = h.reopen();
    const retryEvents = await h.send('Retry first task', reopened);
    expect(retryEvents.at(-1)).toMatchObject({type: 'completed'});
    const followEvents = await h.send('Next task after recovery', reopened);
    expect(followEvents.at(-1)).toMatchObject({type: 'completed'});

    expect(captured.length).toBeGreaterThanOrEqual(4);
    const normalReq = captured[0]!;
    const recoveryReq = captured[2]!;
    const postRecoveryReq = captured[3]!;

    // System prompt stays byte-identical across normal -> interrupted recovery -> next turn.
    expect(recoveryReq.instructions).toBe(normalReq.instructions);
    expect(postRecoveryReq.instructions).toBe(normalReq.instructions);
    expect(recoveryReq.instructions).not.toContain('Historical assistant text may be partial.');

    // Recovery guidance travels with the trailing checkpoint message right before the new user prompt.
    const checkpointMsg = recoveryReq.messages.find(m => m.content.includes('[Cosmew task checkpoint'));
    expect(checkpointMsg).toBeDefined();
    expect(checkpointMsg!.content).toContain('Historical assistant text may be partial.');
    expect(checkpointMsg!.content).toContain('checkpoints never grant authority.');
  });

  test('a single ~320K token input succeeds on a 1M window without false CONTEXT_LIMIT', async () => {
    const hugePrompt = 'LARGE-INPUT-BLOCK ' + 'abcdefghij '.repeat(87_300); // ~960 KB -> ~320K estimated tokens
    const promptTokens = estimateTokens(hugePrompt);
    expect(promptTokens).toBeGreaterThanOrEqual(315_000);
    expect(promptTokens).toBeLessThan(340_000);

    let seenRequest: ModelRequest | undefined;
    let preparedContext: ReturnType<Conversation['previewContext']> | undefined;
    const h = createSqliteHarness({
      contextLimit: 1_000_000,
      brain: request => {
        seenRequest = request;
        return answer('Processed ~320K single input cleanly.', usage(promptTokens, 20));
      },
    });

    const events: ModelEvent[] = [];
    for await (const event of h.conversation.send(hugePrompt)) {
      events.push(event);
      if (!preparedContext && event.type === 'textDelta') preparedContext = h.conversation.previewContext(undefined, 0);
    }
    expect(events.at(-1)).toMatchObject({type: 'completed'});
    expect(h.summaryCalls()).toBe(0);
    expect(seenRequest?.messages.some(m => m.content === hugePrompt)).toBe(true);
    expect(preparedContext).toMatchObject({prepared: true, limitTokens: 1_000_000});
    expect(preparedContext?.estimateTokens).toBeGreaterThanOrEqual(315_000);

    const receipt = h.app.conversations.get(h.conversation.id)?.turns?.at(-1);
    expect(receipt?.outcome).toBe('completed');
    expect(receipt?.stopReason).toBe('completed');
  });
});

describe('mid-turn compaction persistence with real SQLite SessionStore', () => {
  test('persists mid-turn handoff on turn commit, survives SQLite reopen, and avoids redundant compaction on next turn', async () => {
    let preCompactCalls = 0;
    let postCompactCalled = false;
    const h = createSqliteHarness({
      contextLimit: 4_000,
      toolContent: (callId, path) =>
        path === 'post.ts' ? `SMALL-POST-EVIDENCE-${callId}` : `BIGOUT-${callId} ` + 'x'.repeat(2_100),
      brain: (request, summaryCalls) => {
        if (isSummary(request)) return answer('MIDTURN-HANDOFF-V1', SUMMARY_USAGE);
        if (summaryCalls === 0) {
          preCompactCalls++;
          if (preCompactCalls > 12) throw new Error('expected mid-turn compaction to trigger within 12 tool rounds');
          return toolCall(`pre-${preCompactCalls}`, `f${preCompactCalls}.ts`);
        }
        if (!postCompactCalled) {
          postCompactCalled = true;
          return toolCall('post-1', 'post.ts');
        }
        return answer('FINAL-ANSWER-AFTER-MIDTURN');
      },
    });

    const events = await h.send('Investigate files across multiple tool rounds');
    expect(events.at(-1)).toMatchObject({type: 'completed'});
    expect(h.summaryCalls()).toBe(1);
    expect(preCompactCalls).toBeGreaterThanOrEqual(2);
    expect(postCompactCalled).toBe(true);
    expect(compactedEvents(events)).toHaveLength(1);

    const beforeClose = h.app.conversations.recover(h.conversation.id);
    expect(beforeClose.compaction).toBeDefined();
    expect(beforeClose.compaction?.strategy).toBe('model');
    expect(beforeClose.compaction?.summary).toContain('MIDTURN-HANDOFF-V1');

    // Close and reopen real SQLite database to verify full durability.
    const {recovered, reopened} = h.reopen();
    const persisted = recovered.compaction!;
    expect(persisted).toEqual(beforeClose.compaction!);

    const normalized = normalizeHistory(recovered.messages);
    expect(persisted.throughRevision).toBeGreaterThan(1);
    expect(persisted.throughRevision).toBeLessThan(normalized.length);
    const covered = normalized.slice(0, persisted.throughRevision);
    const tail = normalized.slice(persisted.throughRevision);
    expect(persisted.sourceHash).toBe(snapshotSourceHash(covered));

    // Reconstructing model-visible history from SQLite snapshot must succeed and retain the post-compaction tail.
    const projected = useContextSnapshot(normalized, persisted);
    expect(projected.some(m => m.content.includes('MIDTURN-HANDOFF-V1'))).toBe(true);
    const tailText = JSON.stringify(tail);
    expect(tailText).toContain('SMALL-POST-EVIDENCE-post-1');
    expect(tailText).toContain('FINAL-ANSWER-AFTER-MIDTURN');
    expect(tailText).not.toContain('BIGOUT-pre-1');
    // Durable history still preserves every original tool output.
    expect(JSON.stringify(recovered.messages)).toContain('BIGOUT-pre-1');

    // Next turn starts from persisted handoff without triggering another summary call.
    const requestsBeforeNext = h.requests.length;
    await h.send('Continue after SQLite reopen', reopened);
    expect(h.summaryCalls()).toBe(1);
    const nextRequest = h.requests[requestsBeforeNext]!;
    expect(isSummary(nextRequest)).toBe(false);
    const nextWire = JSON.stringify(nextRequest.messages);
    expect(nextWire).toContain(SUMMARY_PREFIX);
    expect(nextWire).toContain('MIDTURN-HANDOFF-V1');
    expect(nextWire).toContain('SMALL-POST-EVIDENCE-post-1');
    expect(nextWire).toContain('FINAL-ANSWER-AFTER-MIDTURN');
    expect(nextWire).toContain('Continue after SQLite reopen');
    expect(nextWire).not.toContain('BIGOUT-pre-1');
  });

  test('double mid-turn compaction in the same turn persists the second/latest handoff snapshot', async () => {
    let phase1Calls = 0;
    let phase2Calls = 0;
    let postSecondCalled = false;
    const h = createSqliteHarness({
      contextLimit: 4_000,
      toolContent: (callId, path) =>
        path === 'tail.ts' ? `SMALL-SECOND-TAIL-${callId}` : `BIGOUT-${callId} ` + 'y'.repeat(2_100),
      brain: (request, summaryCalls) => {
        if (isSummary(request)) {
          return answer(summaryCalls === 1 ? 'MIDTURN-HANDOFF-FIRST' : 'MIDTURN-HANDOFF-SECOND', SUMMARY_USAGE);
        }
        if (summaryCalls === 0) {
          phase1Calls++;
          if (phase1Calls > 12) throw new Error('expected first mid-turn compaction within 12 calls');
          return toolCall(`p1-${phase1Calls}`, `p1-${phase1Calls}.ts`);
        }
        if (summaryCalls === 1) {
          phase2Calls++;
          if (phase2Calls > 12) throw new Error('expected second mid-turn compaction within 12 calls');
          return toolCall(`p2-${phase2Calls}`, `p2-${phase2Calls}.ts`);
        }
        if (!postSecondCalled) {
          postSecondCalled = true;
          return toolCall('tail-1', 'tail.ts');
        }
        return answer('DOUBLE-MIDTURN-COMPLETE');
      },
    });

    const events = await h.send('Run a long multi-phase investigation');
    expect(events.at(-1)).toMatchObject({type: 'completed'});
    expect(h.summaryCalls()).toBe(2);
    expect(compactedEvents(events)).toHaveLength(2);
    expect(phase1Calls).toBeGreaterThanOrEqual(2);
    expect(phase2Calls).toBeGreaterThanOrEqual(2);

    const {recovered, reopened} = h.reopen();
    const persisted = recovered.compaction!;
    expect(persisted).toBeDefined();
    expect(persisted.strategy).toBe('model');
    expect(persisted.summary).toContain('MIDTURN-HANDOFF-SECOND');
    expect(persisted.summary).not.toContain('MIDTURN-HANDOFF-FIRST');

    const normalized = normalizeHistory(recovered.messages);
    const covered = normalized.slice(0, persisted.throughRevision);
    const tail = normalized.slice(persisted.throughRevision);
    expect(persisted.sourceHash).toBe(snapshotSourceHash(covered));
    expect(JSON.stringify(covered)).toContain('BIGOUT-p1-1');
    expect(JSON.stringify(covered)).toContain('BIGOUT-p2-1');
    expect(JSON.stringify(tail)).toContain('SMALL-SECOND-TAIL-tail-1');
    expect(JSON.stringify(tail)).toContain('DOUBLE-MIDTURN-COMPLETE');
    expect(JSON.stringify(tail)).not.toContain('BIGOUT-p2-1');

    const beforeNext = h.requests.length;
    await h.send('Follow-up after double compaction', reopened);
    expect(h.summaryCalls()).toBe(2);
    const wire = JSON.stringify(h.requests[beforeNext]!.messages);
    expect(wire).toContain('MIDTURN-HANDOFF-SECOND');
    expect(wire).not.toContain('MIDTURN-HANDOFF-FIRST');
    expect(wire).toContain('SMALL-SECOND-TAIL-tail-1');
    expect(wire).toContain('DOUBLE-MIDTURN-COMPLETE');
    expect(wire).not.toContain('BIGOUT-p1-1');
    expect(wire).not.toContain('BIGOUT-p2-1');
  });

  test('cancelled turn after mid-turn compaction never persists a snapshot to SQLite', async () => {
    const controller = new AbortController();
    let calls = 0;
    const h = createSqliteHarness({
      contextLimit: 4_000,
      brain: (request, summaryCalls) => {
        if (isSummary(request)) return answer('UNCOMMITTED-MIDTURN-HANDOFF', SUMMARY_USAGE);
        if (summaryCalls === 0) {
          calls++;
          if (calls > 12) throw new Error('expected mid-turn compaction within 12 calls');
          return toolCall(`c-${calls}`, `c-${calls}.ts`);
        }
        // Mid-turn compaction has completed and staged; abort the turn before completion.
        controller.abort();
        return new FutrynError('CANCELLED');
      },
    });

    const seen: ModelEvent[] = [];
    await expect(
      (async () => {
        for await (const event of h.conversation.send('Abort after mid-turn compaction', controller.signal)) {
          seen.push(event);
        }
      })(),
    ).rejects.toMatchObject({code: 'CANCELLED'});

    expect(h.summaryCalls()).toBe(1);
    expect(compactedEvents(seen)).toHaveLength(1);
    const {recovered} = h.reopen();
    expect(recovered.compaction).toBeUndefined();
  });

  test('cancelled turn after mid-turn compaction preserves an earlier durable snapshot unchanged', async () => {
    const controller = new AbortController();
    let phase: 'seed' | 'abort-turn' = 'seed';
    let abortTurnCalls = 0;
    const h = createSqliteHarness({
      contextLimit: 4_000,
      brain: (request, summaryCalls) => {
        if (isSummary(request)) {
          return answer(phase === 'seed' ? 'PRIOR-DURABLE-HANDOFF' : 'ABORTED-MIDTURN-HANDOFF', SUMMARY_USAGE);
        }
        if (phase === 'seed') return answer('seed reply ' + 'detail '.repeat(60));
        if (summaryCalls === 1) {
          abortTurnCalls++;
          if (abortTurnCalls > 12) throw new Error('expected mid-turn compaction during abort-turn');
          return toolCall(`a-${abortTurnCalls}`, `a-${abortTurnCalls}.ts`);
        }
        controller.abort();
        return new FutrynError('CANCELLED');
      },
    });

    await h.send('seed turn 1');
    await h.send('seed turn 2');
    expect(await h.conversation.compact()).toMatchObject({compacted: true, strategy: 'model'});
    const priorSnapshot = h.app.conversations.recover(h.conversation.id).compaction!;
    expect(priorSnapshot.summary).toContain('PRIOR-DURABLE-HANDOFF');

    phase = 'abort-turn';
    await expect(
      h.send('trigger mid-turn compaction then cancel', h.conversation, controller.signal),
    ).rejects.toMatchObject({
      code: 'CANCELLED',
    });
    expect(h.summaryCalls()).toBe(2);

    const {recovered} = h.reopen();
    expect(recovered.compaction).toEqual(priorSnapshot);
  });
});

describe('prompt profiles, exec/stdin/agent efficiency, and frontend-design system skill', () => {
  test('EXEC_LIMITS and tool descriptors encode poll default 15s, yield discipline, and subagent discipline', () => {
    expect(EXEC_LIMITS.pollDefaultYieldMs).toBe(15_000);
    expect(execDescriptor.inputSchema.properties.yield_time_ms.description).toContain('Omit');
    expect(execDescriptor.inputSchema.properties.yield_time_ms.description).toContain(
      `${EXEC_LIMITS.defaultYieldMs}ms`,
    );

    const root = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-tool-desc-')));
    cleanups.push(() => rmSync(root, {recursive: true, force: true}));

    const buildDispatcher = (customAgentDescription?: string) =>
      new ToolDispatcher({
        workspace: new WorkspaceRoot(root),
        grants: new SessionGrants(),
        approve: async () => 'deny',
        redact: s => s,
        commands: {
          id: 'stub',
          label: 'Stub',
          availability: () => ({ok: true}),
          capabilities: () => ({
            modes: [],
            network: false,
            tty: true,
            unsandboxed: true,
            shells: ['bash'],
            tools: [],
          }),
          run: async () => ({kind: 'exited', exitCode: 0, signal: null, output: '', omittedBytes: 0, durationMs: 0}),
          writeStdin: async () => ({
            kind: 'exited',
            exitCode: 0,
            signal: null,
            output: '',
            omittedBytes: 0,
            durationMs: 0,
          }),
          session: () => undefined,
        } as never,
        subagents: {
          run: async () => ({}) as never,
          message: async () => ({}) as never,
          wait: async () => ({}) as never,
          close: async () => ({}) as never,
          ...(customAgentDescription ? {description: () => customAgentDescription} : {}),
        } as never,
      });

    const descriptors = buildDispatcher().descriptors();
    const stdinDesc = descriptors.find(d => d.name === 'write_stdin');
    expect(stdinDesc).toBeDefined();
    const stdinYieldDesc = (stdinDesc!.inputSchema as {properties: {yield_time_ms: {description: string}}}).properties
      .yield_time_ms.description;
    expect(stdinYieldDesc).toContain('poll 15000');
    expect(stdinYieldDesc).toContain('>=10000');
    expect(stdinYieldDesc).toContain('avoid 1s loops');

    const defaultAgentDesc = descriptors.find(d => d.name === 'agent')?.description ?? '';
    expect(defaultAgentDesc).toContain('cold context prefix');
    expect(defaultAgentDesc).toContain('genuinely independent multi-file parallel workstreams');
    expect(defaultAgentDesc).toContain('do not spawn for single files');

    const customAgentDesc =
      buildDispatcher('Custom roles: explore, worker.')
        .descriptors()
        .find(d => d.name === 'agent')?.description ?? '';
    expect(customAgentDesc).toContain('cold context prefix');
    expect(customAgentDesc).toContain('Custom roles: explore, worker.');
  });

  test('modelFamilyGuidance is byte-identical across repeated calls and encodes Gemini UI craft + GPT efficiency', () => {
    const families: PromptModelFamily[] = ['openai-gpt', 'anthropic-claude', 'gemini', 'default'];
    const capabilityMatrix = [
      {canWrite: true, canExec: true, canPlanMode: true},
      {canWrite: true, canExec: false, canPlanMode: false},
      {canWrite: false, canExec: true, canPlanMode: false},
      {canWrite: false, canExec: false, canPlanMode: true},
    ] as const;

    for (const family of families) {
      for (const caps of capabilityMatrix) {
        const first = modelFamilyGuidance(family, caps);
        const second = modelFamilyGuidance(family, caps);
        expect(second).toEqual(first);
        expect(first.join('\n\n')).toBe(second.join('\n\n'));
      }
    }

    const fullCaps = {canWrite: true, canExec: true, canPlanMode: true};
    const geminiText = modelFamilyGuidance('gemini', fullCaps).join('\n\n');
    expect(geminiText).toContain('frontend-design');
    expect(geminiText).toContain('calm editorial utility');
    expect(geminiText).toContain('expressive, brand-rich visuals');
    expect(geminiText).toContain('art-directed hero artwork');
    expect(geminiText).toContain('non-occluding overlays/toasts');
    expect(geminiText).toContain('<track default>');
    expect(geminiText).toContain('context-fitted art direction');
    expect(geminiText).toContain('avoiding disjointed AI slop, clutter, or weak contrast');
    expect(geminiText).toContain('Batch independent read-only calls');
    expect(geminiText).toContain('1280×800');

    const claudeText = modelFamilyGuidance('anthropic-claude', fullCaps).join('\n\n');
    expect(claudeText).toContain('Batch independent read-only inspections');
    expect(claudeText).toContain('avoid re-reading files you just wrote or edited unchanged');

    const gptText = modelFamilyGuidance('openai-gpt', fullCaps).join('\n\n');
    expect(gptText).toContain('Omit `yield_time_ms` for normal non-interactive commands');
    expect(gptText).toContain('1-second session-polling loops');
    expect(gptText).toContain('Reserve subagents for large, genuinely parallel workstreams');

    // Read-only without exec must not leak write/UI/exec/subagent directives.
    const gptReadOnly = modelFamilyGuidance('openai-gpt', {canWrite: false, canExec: false, canPlanMode: false}).join(
      '\n\n',
    );
    expect(gptReadOnly).not.toContain('yield_time_ms');
    expect(gptReadOnly).not.toContain('Reserve subagents');
    expect(gptReadOnly).not.toContain('frontend-design');
  });

  test('built-in frontend-design system skill is discovered and loadable via SkillCatalog and ToolDispatcher', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-frontend-skill-')));
    cleanups.push(() => rmSync(root, {recursive: true, force: true}));
    const project = join(root, 'project');
    const home = join(root, 'home');
    mkdirSync(join(project, '.git'), {recursive: true});
    mkdirSync(home, {recursive: true});

    const catalog = new SkillCatalog({workspace: new WorkspaceRoot(project), home});
    const report = catalog.report();
    const skill = report.skills.find(s => s.name === 'frontend-design');
    expect(skill).toBeDefined();
    expect(skill).toMatchObject({
      name: 'frontend-design',
      source: 'system',
      visibility: 'on',
      disableModelInvocation: false,
    });
    expect(skill!.description).toContain('editorial');
    expect(skill!.description).toContain('adaptive');

    const loaded = catalog.read('frontend-design');
    expect(loaded.content).toContain('Adaptive Visual Craft: Choose the Right Mode & Color Discipline');
    expect(loaded.content).toContain('Mode A — Calm Editorial / Product Utility');
    expect(loaded.content).toContain('Mode B — Expressive / Brand-Rich Visuals');
    expect(loaded.content).toContain('Typography, Hierarchy, Motion & Whitespace');
    expect(loaded.content).toContain('Generated Visual Assets (`generate_image`)');
    expect(loaded.content).toContain('Component Density & Navigation Hygiene');
    expect(loaded.content).toContain('Overlays, Media & Viewport Fit (`1280×800`) Discipline');
    expect(loaded.content).toContain('2-pane desktop workspaces');
    expect(loaded.content).toContain('Vertical 9:16 media viewers');
    expect(loaded.content).toContain('whitespace-nowrap shrink-0');
    expect(loaded.content).toContain('Pre-Ship UI Self-Audit');
    expect(loaded.content).toContain('<track>');

    const dispatcher = new ToolDispatcher({
      workspace: new WorkspaceRoot(project),
      skills: catalog,
      grants: new SessionGrants(),
      approve: async () => 'deny',
      redact: s => s,
    });
    const result = await dispatcher.invoke({
      id: 'load-frontend-design',
      name: 'skill',
      input: {name: 'frontend-design'},
    });
    expect(result.status).toBe('ok');
    expect(result.content).toContain('Adaptive Visual Craft: Choose the Right Mode & Color Discipline');
    expect(result.content).toContain('Generated Visual Assets (`generate_image`)');
    expect(result.content).toContain('Pre-Ship UI Self-Audit');
  });
});

describe('readElision cachePrefix alignment, Ollama warm-cache guard & plain fallback', () => {
  test('readElision sends elided projected.messages in auto-compaction cachePrefix byte-for-byte with latest main request', async () => {
    const previousReadElision = process.env.COSMEW_OPT_READ_ELISION;
    const previousCachePrune = process.env.COSMEW_OPT_CACHE_PRUNE;
    process.env.COSMEW_OPT_READ_ELISION = 'on';
    process.env.COSMEW_OPT_CACHE_PRUNE = 'on';
    cleanups.push(() => {
      if (previousReadElision === undefined) delete process.env.COSMEW_OPT_READ_ELISION;
      else process.env.COSMEW_OPT_READ_ELISION = previousReadElision;
      if (previousCachePrune === undefined) delete process.env.COSMEW_OPT_CACHE_PRUNE;
      else process.env.COSMEW_OPT_CACHE_PRUNE = previousCachePrune;
    });

    const root = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-read-elision-prefix-')));
    const db = openPrivateDatabase(root);
    cleanups.push(() => {
      try {
        db.close();
      } catch {
        /* already closed */
      }
      rmSync(root, {recursive: true, force: true});
    });

    const fileContent = Array.from({length: 24}, (_, i) => `evidence-row-${i} ` + 'stable payload '.repeat(6)).join(
      '\n',
    );
    writeFileSync(join(root, 'evidence.txt'), fileContent + '\n');
    writeFileSync(join(root, 'note.txt'), 'short trailing note\n');

    const store = new SqliteConversations(db);
    const selection = {accountId: crypto.randomUUID(), modelId: 'cached-elision-model'};
    let activeId = '';
    const dispatcher = new ToolDispatcher({
      workspace: new WorkspaceRoot(root),
      grants: new SessionGrants(),
      approve: async () => 'once',
      redact: text => text,
      sessionId: () => activeId,
      outputArchive: {
        store: new SqliteToolOutputArchive(db),
        scope: () => ({workspace: root, session: activeId}),
        permissionContext: () => 'rules',
      },
    });
    const tools: ToolPort = {
      descriptors: () => dispatcher.descriptors(),
      outputArchiveAvailable: outputId => dispatcher.outputArchiveAvailable(outputId),
      invoke: (call, signal, output, event) => dispatcher.invoke(call, signal, output, event),
    };

    const mainRequests: ModelRequest[] = [];
    let summaryRequest: ModelRequest | undefined;
    const sampleMeta = {replay: {...selection, replayReasoning: false}};
    const model: ModelPort = {
      async generate() {
        throw new CosmewError('UNSUPPORTED');
      },
      async *stream(request) {
        const snapshot = structuredClone(request);
        if (isSummary(snapshot)) {
          summaryRequest = snapshot;
          yield* answer('ELISION-PREFIX-HANDOFF', SUMMARY_USAGE);
          return;
        }
        const round = mainRequests.push(snapshot) - 1;
        if (round === 0) {
          yield {type: 'toolCallComplete', call: {id: 'read-1', name: 'read', input: {path: 'evidence.txt'}}};
          const completed: SampledPromptEvent = {
            type: 'completed',
            finishReason: 'tool_calls',
            usage: {inputTokens: 5_000, outputTokens: 20, cacheReadTokens: 0, costUSD: null},
            [SAMPLED_PROMPT]: sampleMeta,
          };
          yield completed;
          return;
        }
        if (round === 1) {
          yield {type: 'toolCallComplete', call: {id: 'read-2', name: 'read', input: {path: 'evidence.txt'}}};
          const completed: SampledPromptEvent = {
            type: 'completed',
            finishReason: 'tool_calls',
            usage: {inputTokens: 12_000, outputTokens: 20, cacheReadTokens: 5_000, costUSD: null},
            [SAMPLED_PROMPT]: sampleMeta,
          };
          yield completed;
          return;
        }
        if (round === 2) {
          yield {type: 'toolCallComplete', call: {id: 'read-3', name: 'read', input: {path: 'note.txt'}}};
          const completed: SampledPromptEvent = {
            type: 'completed',
            finishReason: 'tool_calls',
            usage: {inputTokens: 82_000, outputTokens: 500, cacheReadTokens: 70_000, costUSD: null},
            [SAMPLED_PROMPT]: sampleMeta,
          };
          yield completed;
          return;
        }
        yield* answer('Completed after elided cached compaction.');
      },
    };

    const conversation = new Conversation(selection, model, store, undefined, tools, undefined, undefined, {
      contextLimit: () => 100_000,
      autoCompact: () => true,
      sleep: async () => {},
    });
    activeId = conversation.id;

    const events = await Array.fromAsync(conversation.send('Read evidence.txt twice, then inspect note.txt'));
    expect(events.at(-1)).toMatchObject({type: 'completed'});
    expect(compactedEvents(events)).toHaveLength(1);
    expect(summaryRequest).toBeDefined();

    const latestMainBeforeCompact = mainRequests[2]!;
    const read1InMain = latestMainBeforeCompact.messages.find(m => m.toolCallId === 'read-1')?.content ?? '';
    const read2InMain = latestMainBeforeCompact.messages.find(m => m.toolCallId === 'read-2')?.content ?? '';
    const read2InSummary = summaryRequest!.messages.find(m => m.toolCallId === 'read-2')?.content ?? '';
    const durableRead2 = store.recover(conversation.id).messages.find(m => m.toolCallId === 'read-2')?.content ?? '';

    // Xác nhận read-2 thực sự đã bị elide ở request chính trong khi journal bền vững vẫn giữ nguyên văn.
    expect(read1InMain).toContain('evidence-row-0');
    expect(durableRead2).toContain('evidence-row-0');
    expect(read2InMain).not.toContain('evidence-row-0');
    expect(read2InMain.length).toBeLessThan(durableRead2.length / 2);

    // Compaction với useCachedPrefix phải giữ nguyên tiền tố khớp byte-for-byte với request chính gần nhất.
    expect(summaryRequest!.tools).toEqual(latestMainBeforeCompact.tools);
    expect(summaryRequest!.tools.length).toBeGreaterThan(0);
    expect(summaryRequest!.toolChoice).toBe('none');
    expect(summaryRequest!.cacheKey).toBe(latestMainBeforeCompact.cacheKey);
    expect(summaryRequest!.instructions).toBe(latestMainBeforeCompact.instructions);
    expect(read2InSummary).toBe(read2InMain);
    expect(read2InSummary).not.toBe(durableRead2);
    expect(JSON.stringify(summaryRequest!.messages.slice(0, latestMainBeforeCompact.messages.length))).toBe(
      JSON.stringify(latestMainBeforeCompact.messages),
    );
  });

  test.each(['unknown', 'absent'] as const)(
    'hasWarmCache does not false-positive for local Ollama chat with keyRouting only when cacheState is %s',
    async state => {
      let rounds = 0;
      let summaryRequest: ModelRequest | undefined;
      const h = createSqliteHarness({
        contextLimit: 100_000,
        toolContent: callId => `LOCAL-${callId} ` + 'v'.repeat(400),
        brain: request => {
          if (isSummary(request)) {
            summaryRequest = structuredClone(request);
            return answer('OLLAMA-PLAIN-HANDOFF', SUMMARY_USAGE);
          }
          const round = rounds++;
          const sample: SampledPromptEvent[typeof SAMPLED_PROMPT] = {
            replay: {
              ...h.selection,
              binding: {
                providerId: 'ollama',
                accountId: h.selection.accountId,
                modelId: h.selection.modelId,
                endpointHash: 'c'.repeat(64),
                protocol: 'chat',
              },
              replayReasoning: false,
            },
            keyRouting: true,
          };
          const emitToolRound = (id: string, inputTokens: number): ModelEvent[] => {
            const u: Usage = {inputTokens, outputTokens: 500, cacheReadTokens: 0, costUSD: null};
            const completed: SampledPromptEvent = {
              type: 'completed',
              finishReason: 'tool_calls',
              usage: u,
              [SAMPLED_PROMPT]: sample,
            };
            return [
              {type: 'toolCallComplete', call: {id, name: 'read', input: {path: `${id}.ts`}}},
              {type: 'usage', usage: u},
              completed,
            ];
          };
          if (state === 'unknown') {
            if (round === 0) return emitToolRound('u1', 82_000);
            return answer('Done unknown.');
          }
          // 3 lượt với prevInputTokens >= 4096 và cacheReadTokens === 0 -> 2 probe-eligible misses -> absent.
          if (round === 0) return emitToolRound('a1', 10_000);
          if (round === 1) return emitToolRound('a2', 20_000);
          if (round === 2) return emitToolRound('a3', 82_000);
          return answer('Done absent.');
        },
      });

      const events = await h.send(`Compact on local Ollama (${state})`);
      expect(events.at(-1)).toMatchObject({type: 'completed'});
      expect(compactedEvents(events)).toHaveLength(1);
      // Xác nhận keyRouting: true thực sự đã được truyền qua SAMPLED_PROMPT nhưng không kích hoạt nhầm useCachedPrefix.
      expect(h.conversation.cacheTelemetry().some(entry => entry.providerCache?.keyRouting === true)).toBe(true);
      expect(summaryRequest).toBeDefined();
      expect(summaryRequest!.tools).toEqual([]);
      expect(summaryRequest!.toolChoice).toBeUndefined();
      expect(summaryRequest!.cacheKey).toBeUndefined();
    },
  );

  test.each(['UNSUPPORTED', 'INVALID_INPUT'] as const)(
    'summarizeWithModel falls back once from useCachedPrefix to plain mode on %s before text/usage and calls onUsage once',
    async code => {
      const userMsg: Message = {role: 'user', content: 'Summarize workspace'};
      const cachePrefix = {
        cacheKey: 'sess-fallback',
        messages: [userMsg],
        instructions: 'Cached system prompt',
        tools: [{name: 'read', description: 'read', inputSchema: {type: 'object'}}],
      };

      const seen: ModelRequest[] = [];
      const reportedUsage: Usage[] = [];
      let cachePrefixHits = 0;
      const model: ModelPort = {
        async *stream(request) {
          seen.push(request);
          if (seen.length === 1) throw new CosmewError(code);
          yield* answer('PLAIN-FALLBACK-SUMMARY', SUMMARY_USAGE);
        },
        generate: async () => {
          throw new CosmewError('UNSUPPORTED');
        },
      };

      const result = await summarizeWithModel({
        model,
        selection: {accountId: crypto.randomUUID(), modelId: 'gateway-model'},
        visible: [userMsg],
        additionalInstructions: () => 'Plain extra instructions',
        cachePrefix,
        onCachePrefix: () => {
          cachePrefixHits++;
        },
        onUsage: u => {
          reportedUsage.push(u);
        },
        window: 200_000,
        reasoningEffort: 'high',
      });

      expect(result).toEqual({text: 'PLAIN-FALLBACK-SUMMARY', usage: SUMMARY_USAGE});
      expect(cachePrefixHits).toBe(1);
      expect(seen).toHaveLength(2);
      expect(seen[0]).toMatchObject({
        cacheKey: 'sess-fallback',
        toolChoice: 'none',
        instructions: 'Cached system prompt',
        reasoningEffort: 'high',
      });
      expect(seen[0]!.tools).toHaveLength(1);
      expect(seen[1]).toMatchObject({
        tools: [],
        instructions: 'Plain extra instructions',
        reasoningEffort: 'medium',
      });
      expect(seen[1]!.toolChoice).toBeUndefined();
      expect(seen[1]!.cacheKey).toBeUndefined();
      expect(reportedUsage).toEqual([SUMMARY_USAGE]);

      // Nếu lần fallback cũng thất bại, chỉ thử fallback tối đa 1 lần (không lặp vô hạn).
      const failSeen: ModelRequest[] = [];
      const alwaysFail: ModelPort = {
        async *stream(request) {
          failSeen.push(request);
          throw new CosmewError(code);
        },
        generate: async () => {
          throw new CosmewError('UNSUPPORTED');
        },
      };
      await expect(
        summarizeWithModel({
          model: alwaysFail,
          selection: {accountId: crypto.randomUUID(), modelId: 'gateway-model'},
          visible: [userMsg],
          cachePrefix,
          window: 200_000,
        }),
      ).rejects.toMatchObject({code});
      expect(failSeen).toHaveLength(2);
      expect(failSeen[0]!.toolChoice).toBe('none');
      expect(failSeen[1]!.tools).toEqual([]);
      expect(failSeen[1]!.toolChoice).toBeUndefined();
    },
  );

  test('summarizeWithModel falls back once when model ignores toolChoice: none, combines both usages, and calls onUsage once', async () => {
    const userMsg: Message = {role: 'user', content: 'Summarize ignored toolChoice'};
    const firstUsage: Usage = {inputTokens: 1_200, outputTokens: 40, cacheReadTokens: 1_000, costUSD: 0.01};
    const secondUsage: Usage = {inputTokens: 800, outputTokens: 120, cacheReadTokens: 0, costUSD: 0.02};
    const seen: ModelRequest[] = [];
    const reportedUsage: Usage[] = [];
    const model: ModelPort = {
      async *stream(request) {
        seen.push(request);
        if (seen.length === 1) {
          yield {type: 'usage', usage: firstUsage};
          yield {type: 'toolCallComplete', call: {id: 'rogue-1', name: 'read', input: {path: 'index.ts'}}};
          return;
        }
        yield* answer('RECOVERED-AFTER-ROGUE-TOOL', secondUsage);
      },
      generate: async () => {
        throw new CosmewError('UNSUPPORTED');
      },
    };

    const result = await summarizeWithModel({
      model,
      selection: {accountId: crypto.randomUUID(), modelId: 'rogue-tool-model'},
      visible: [userMsg],
      cachePrefix: {
        cacheKey: 'sess-rogue',
        messages: [userMsg],
        instructions: 'Cached system prompt',
        tools: [{name: 'read', description: 'read', inputSchema: {type: 'object'}}],
      },
      onUsage: u => {
        reportedUsage.push(u);
      },
      window: 200_000,
    });

    const expectedUsage = combineUsage(firstUsage, secondUsage);
    expect(seen).toHaveLength(2);
    expect(seen[0]!.toolChoice).toBe('none');
    expect(seen[0]!.tools).toHaveLength(1);
    expect(seen[1]!.tools).toEqual([]);
    expect(seen[1]!.toolChoice).toBeUndefined();
    expect(seen[1]!.cacheKey).toBeUndefined();
    expect(result).toEqual({text: 'RECOVERED-AFTER-ROGUE-TOOL', usage: expectedUsage});
    expect(reportedUsage).toHaveLength(1);
    expect(reportedUsage[0]).toEqual(expectedUsage);
  });

  test('summarizeWithModel does not fall back on ineligible errors or UNSUPPORTED after text/usage', async () => {
    const userMsg: Message = {role: 'user', content: 'Check ineligible fallback cases'};
    const cachePrefix = {
      cacheKey: 'sess-no-fallback',
      messages: [userMsg],
      instructions: 'Cached system prompt',
      tools: [{name: 'read', description: 'read', inputSchema: {type: 'object'}}],
    };
    const partialUsage: Usage = {inputTokens: 900, outputTokens: 15, costUSD: null};

    const cases: {
      name: string;
      code: 'CANCELLED' | 'BUDGET' | 'STORAGE' | 'UNSUPPORTED';
      beforeThrow?: 'usage' | 'text';
    }[] = [
      {name: 'CANCELLED', code: 'CANCELLED'},
      {name: 'BUDGET', code: 'BUDGET'},
      {name: 'STORAGE', code: 'STORAGE'},
      {name: 'UNSUPPORTED after usage', code: 'UNSUPPORTED', beforeThrow: 'usage'},
      {name: 'UNSUPPORTED after text', code: 'UNSUPPORTED', beforeThrow: 'text'},
    ];

    for (const item of cases) {
      const seen: ModelRequest[] = [];
      const reportedUsage: Usage[] = [];
      const model: ModelPort = {
        async *stream(request) {
          seen.push(request);
          if (item.beforeThrow === 'usage') yield {type: 'usage', usage: partialUsage};
          if (item.beforeThrow === 'text') yield {type: 'textDelta', text: 'partial text'};
          throw new CosmewError(item.code);
        },
        generate: async () => {
          throw new CosmewError('UNSUPPORTED');
        },
      };

      await expect(
        summarizeWithModel({
          model,
          selection: {accountId: crypto.randomUUID(), modelId: 'no-fallback-model'},
          visible: [userMsg],
          cachePrefix,
          onUsage: u => {
            reportedUsage.push(u);
          },
          window: 200_000,
        }),
      ).rejects.toMatchObject({code: item.code});
      expect(seen, item.name).toHaveLength(1);
      expect(reportedUsage, item.name).toEqual(item.beforeThrow === 'usage' ? [partialUsage] : []);
    }
  });
});
