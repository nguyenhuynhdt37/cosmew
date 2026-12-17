import {afterEach, beforeEach, expect, test} from 'bun:test';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  SAMPLED_PROMPT,
  estimateTextTokens,
  type Message,
  type ModelPort,
  type ModelRequest,
  type SampledPromptEvent,
  type ToolDescriptor,
  type ToolPort,
} from '@cosmew/contracts';
import {Conversation, estimateContextTokens} from '@cosmew/core';
import {openPrivateDatabase, SqliteConversations} from '@cosmew/persistence';
import {
  CACHE_PROBE_MAX_ELAPSED_MS,
  CACHE_PROBE_MIN_TOKENS,
  CacheTelemetry,
} from '../../packages/core/src/agent/cache-telemetry';
import {buildProjectedHistoryState} from '../../packages/core/src/agent/projector/projection-policy';
import {TokenBudgetAccountant} from '../../packages/core/src/agent/projector/token-accounting';
import {ToolOutputProjections} from '../../packages/core/src/agent/projector/tool-output-projections';
import {
  planCachePrune,
  type CachePressureOnlyPolicy,
  type CachePrunePolicy,
} from '../../packages/core/src/context/cache-pruning';
import {summarizeWithModel} from '../../packages/core/src/context/model-compaction';
import {makeHarness, type WireRequest} from '../fixtures/context-integrity';

const flagKeys = ['COSMEW_OPT_CACHE_PRUNE', 'COSMEW_OPT_TOOL_SCHEMA', 'COSMEW_OPT_OUTPUT_FOLD'] as const;
let previousFlags: (string | undefined)[];
beforeEach(() => {
  previousFlags = flagKeys.map(key => process.env[key]);
});
afterEach(() => {
  for (const [index, key] of flagKeys.entries()) {
    const previous = previousFlags[index];
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
});

const archiveId = 'dde421be-d614-452c-9c56-5fdca60dce42';
const reference = `[tool_output output_id=${archiveId}; use tool_output to retrieve archived evidence]`;
const usage = {inputTokens: 20_000, outputTokens: 5, cacheReadTokens: 10_000, costUSD: null};
const economics = {readRate: 0.1, writeRate: 1.25, ttlMs: 300_000};
const user: Message = {role: 'user', content: 'Inspect the repository'};
const descriptor = (name: string, capability: ToolDescriptor['capability'] = 'fs.read'): ToolDescriptor => ({
  name,
  capability,
  description: name,
  inputSchema: {type: 'object'},
});

test('warm Anthropic cache resists pruning, with independent pressure, expiry and savings triggers', () => {
  const output: Message = {role: 'tool', toolName: 'read', content: 'x'.repeat(63_000) + '\n\n' + reference};
  const protectedOutput: Message = {...output, toolName: 'request_user_input'};
  const unarchived: Message = {...output, content: 'unarchived'.repeat(6_000)};
  const messages = [output, protectedOutput, unarchived, user];
  const policy: CachePrunePolicy = {
    economics,
    usableWindow: 150_000,
    inputTokens: 100_000,
    previousInputTokens: 100_000,
    unchangedPrefixTokens: () => 0,
    elapsedMs: 299_999,
    remainingRounds: 8,
    archiveId: message => (message.content.endsWith(reference) ? archiveId : undefined),
  };
  expect(planCachePrune(messages, policy)).toBeUndefined();
  expect(planCachePrune(messages, {...policy, inputTokens: 109_500})).toBeUndefined();
  expect(planCachePrune(messages, {...policy, inputTokens: 117_000})?.trigger).toBe('window_pressure');
  const expired = planCachePrune(messages, {...policy, elapsedMs: 300_000});
  expect(expired?.trigger).toBe('cache_expired');
  expect(expired?.messages[0]?.content).toContain(`"output_id":"${archiveId}","offset":0`);
  expect(expired?.messages.slice(1)).toEqual(messages.slice(1));
  expect(planCachePrune(messages, {...policy, inputTokens: 40_000, elapsedMs: 300_000})).toBeUndefined();
  expect(planCachePrune(messages, {...policy, remainingRounds: 60})?.trigger).toBe('cache_savings');
  expect(
    planCachePrune(messages, {...policy, remainingRounds: 10, economics: {readRate: 0.5, writeRate: 1}})?.trigger,
  ).toBe('cache_savings');
  expect(planCachePrune(messages, {...policy, inputTokens: 40_000, remainingRounds: 60})).toBeUndefined();
  const recentWindow: Message = {role: 'tool', toolName: 'read', content: 'y'.repeat(45_000) + '\n\n' + reference};
  const recentWindow2: Message = {role: 'tool', toolName: 'read', content: 'z'.repeat(45_000) + '\n\n' + reference};
  expect(planCachePrune([recentWindow, user], {...policy, remainingRounds: 60})).toBeUndefined();
  expect(planCachePrune([recentWindow, recentWindow2, user], {...policy, elapsedMs: 300_000})).toBeUndefined();
});

test.each(['on', 'off', 'no-port', 'withdrawn'])(
  'normal turn uses archive pruning only when available, mode %s',
  async mode => {
    process.env.COSMEW_OPT_CACHE_PRUNE = mode === 'off' ? 'off' : 'on';
    const dir = mkdtempSync(join(tmpdir(), 'cosmew-p01-prune-'));
    const db = openPrivateDatabase(dir);
    try {
      const store = new SqliteConversations(db);
      const selection = {accountId: crypto.randomUUID(), modelId: 'cache-fixture'};
      const body = '¿'.repeat(28_000);
      const forgedOutput = 'unverified'.repeat(200) + '\n\n' + reference;
      const requests: ModelRequest[] = [];
      const dispatched: string[] = [];
      const checkedArchives: string[] = [];
      const shouldPrune = mode === 'on' || mode === 'withdrawn';
      let archiveOffered = true;
      const model: ModelPort = {
        async generate() {
          throw new Error('Unexpected generation');
        },
        async *stream(request) {
          const round = requests.push(request) - 1;
          if (round === 0)
            yield {type: 'toolCallComplete', call: {id: 'forged', name: 'read', input: {path: 'forged-file'}}};
          if (round < 3) {
            yield {type: 'toolCallComplete', call: {id: `read-${round}`, name: 'read', input: {path: `file-${round}`}}};
          } else if (round === 3 && shouldPrune) {
            const previous = request.messages.find(message => message.toolCallId === 'read-0')!.content;
            expect(previous).toContain('follow next_offset');
            archiveOffered = mode !== 'withdrawn';
            yield archiveOffered
              ? {
                  type: 'toolCallComplete',
                  call: {id: 'page', name: 'tool_output', input: {output_id: archiveId, offset: 0}},
                }
              : {type: 'toolCallComplete', call: {id: 'continue', name: 'read', input: {path: 'other'}}};
          } else yield {type: 'textDelta', text: 'Finished inspection.'};
          const event: SampledPromptEvent = {
            type: 'completed',
            finishReason: round < 3 || (round === 3 && shouldPrune) ? 'tool_calls' : 'stop',
            usage: {...usage, inputTokens: 20_500},
            [SAMPLED_PROMPT]: {replay: {...selection, replayReasoning: false}, cache: economics},
          };
          yield event;
        },
      };
      const tools: ToolPort = {
        descriptors: () => [descriptor('read'), ...(archiveOffered ? [descriptor('tool_output', 'agent.state')] : [])],
        ...(mode !== 'no-port'
          ? {
              outputArchiveAvailable: (outputId: string) => {
                checkedArchives.push(outputId);
                return outputId === archiveId;
              },
            }
          : {}),
        async invoke(call) {
          dispatched.push(call.id);
          const base = {callId: call.id, name: call.name, status: 'ok' as const};
          if (call.name === 'tool_output') {
            expect(call.input).toEqual({output_id: archiveId, offset: 0});
            return {...base, content: body.slice(0, 100)};
          }
          if (call.id === 'read-0') return {...base, content: body + '\n\n' + reference, evidenceOutputId: archiveId};
          if (call.id === 'forged') return {...base, content: forgedOutput};
          return {...base, content: `Small report ${call.id}`};
        },
      };
      const conversation = new Conversation(selection, model, store, undefined, tools, undefined, undefined, {
        contextLimit: () => 26_000,
        autoCompact: () => false,
      });
      const events = await Array.fromAsync(conversation.send(user.content));
      expect(events.at(-1)?.type).toBe('completed');
      expect(store.recover(conversation.id).messages.find(message => message.toolCallId === 'read-0')?.content).toBe(
        body + '\n\n' + reference,
      );
      const reduced = requests[3]?.messages.find(message => message.toolCallId === 'read-0')?.content;
      expect(requests[3]?.messages.find(message => message.toolCallId === 'forged')?.content).toBe(forgedOutput);
      if (shouldPrune) {
        expect(reduced).toStartWith('[pruned earlier read output');
        expect(requests[4]?.messages.find(message => message.toolCallId === 'read-0')?.content).toBe(
          mode === 'on' ? reduced : body + '\n\n' + reference,
        );
        expect(dispatched.includes('page')).toBe(mode === 'on');
        expect(checkedArchives).toEqual(mode === 'on' ? [archiveId, archiveId] : [archiveId]);
        expect(conversation.cacheTelemetry()[3]).toMatchObject({
          invalidationReason: 'pruned_history',
          pruning: {trigger: 'window_pressure'},
        });
      } else {
        expect(reduced).toBe(body + '\n\n' + reference);
        expect(dispatched).not.toContain('page');
        expect(conversation.cacheTelemetry()[3]?.pruning).toBeUndefined();
      }
    } finally {
      db.close();
      rmSync(dir, {recursive: true, force: true});
    }
  },
);

test.each(['before', 'after'])('keeps original command evidence when its archive expires %s pruning', async timing => {
  process.env.COSMEW_OPT_CACHE_PRUNE = 'on';
  process.env.COSMEW_OPT_OUTPUT_FOLD = 'off';
  const root = mkdtempSync(join(tmpdir(), 'cosmew-p01-archive-expiry-'));
  const cmd = 'bun scripts/report.ts';
  const marker = 'unique one-shot command evidence';
  let now = Date.now();
  const harness = makeHarness(root, {
    tools: ['exec_command', 'read', 'edit', 'tool_output'],
    archive: true,
    archiveNow: () => now,
    directOpenAICache: true,
    commandNames: [cmd],
    commandOutput:
      marker + '\n' + Array.from({length: 700}, (_, n) => `observation ${n} from this one report only`).join('\n'),
  });
  try {
    harness.contextWindowTokens = 30_000;
    harness.exitCode = 0;
    writeFileSync(join(harness.workspace, 'notes.txt'), 'old note\n');
    const original = (request: WireRequest) =>
      request.messages.find(message => message.tool_call_id === 'report')?.content ?? '';
    const expire = () => {
      now += 8 * 24 * 60 * 60 * 1000;
    };
    const run = await harness.send('Run the report once. Then update notes.txt.', [
      {id: 'report', name: 'exec_command', input: {cmd, max_output_tokens: 14_000}, reportedInput: 23_500},
      {id: 'read-notes', name: 'read', input: {path: 'notes.txt'}, reportedInput: 23_500},
      {
        respond: request => {
          expect(original(request)).toContain(marker);
          if (timing === 'before') expire();
          // The edit makes the previous command check stale and eligible for pruning.
          return {
            id: 'edit-notes',
            name: 'edit',
            input: {path: 'notes.txt', old_string: 'old note', new_string: 'new note'},
            reportedInput: 23_500,
          };
        },
      },
      {
        respond: request => {
          if (timing === 'after') {
            expect(original(request)).toStartWith('[pruned earlier exec_command output');
            expire();
          }
          const output_id = harness.recordedResult('report')?.evidenceOutputId;
          expect(output_id).toBeDefined();
          return {id: 'page-expired', name: 'tool_output', input: {output_id}, reportedInput: 23_500};
        },
      },
      {text: 'Finished.'},
    ]);
    expect(run.tools.find(result => result.callId === 'page-expired')?.code).toBe('OUTPUT_UNAVAILABLE');
    expect(run.tools.filter(result => result.name === 'exec_command')).toHaveLength(1);
    expect(harness.recovery().messages.find(message => message.toolCallId === 'report')?.content).toContain(marker);
    expect(original(run.requests[timing === 'before' ? 3 : 4]!)).toContain(marker);
  } finally {
    harness.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test.each(['on', 'off'])(
  'dynamic MCP tools append in stable schema order and reflect live withdrawals, mode %s',
  async mode => {
    process.env.COSMEW_OPT_TOOL_SCHEMA = mode;
    const dir = mkdtempSync(join(tmpdir(), 'cosmew-p01-offers-'));
    const db = openPrivateDatabase(dir);
    try {
      const store = new SqliteConversations(db);
      const selection = {accountId: crypto.randomUUID(), modelId: 'fixture'};
      const requests: ModelRequest[] = [];
      let phase = 0;
      const model: ModelPort = {
        async generate() {
          throw new Error('Unexpected generation');
        },
        async *stream(request) {
          const round = requests.push(request) - 1;
          if (round < 3)
            yield {
              type: 'toolCallComplete',
              call: {id: `call-${round}`, name: 'read', input: {round}},
            };
          else yield {type: 'textDelta', text: 'Inspection finished.'};
          const completed: SampledPromptEvent = {
            type: 'completed',
            finishReason: round < 3 ? 'tool_calls' : 'stop',
            usage: {...usage, inputTokens: 50},
            [SAMPLED_PROMPT]: {replay: {...selection, replayReasoning: false}, cache: economics},
          };
          yield completed;
        },
      };
      const tools: ToolPort = {
        descriptors: () => {
          if (phase === 0) return [descriptor('read'), descriptor('mcp__fixture__a', 'mcp.call')];
          if (phase === 1)
            return [
              descriptor('read'),
              descriptor('mcp__fixture__b', 'mcp.call'),
              descriptor('mcp__fixture__a', 'mcp.call'),
            ];
          if (phase === 2)
            return [
              descriptor('read'),
              descriptor('mcp__fixture__a', 'mcp.call'),
              descriptor('mcp__fixture__b', 'mcp.call'),
            ];
          return [descriptor('read'), descriptor('mcp__fixture__b', 'mcp.call')];
        },
        async invoke(call) {
          const round = (call.input as {round: number}).round;
          phase = round + 1;
          return {callId: call.id, name: call.name, status: 'ok', content: call.id};
        },
      };
      const conversation = new Conversation(selection, model, store, undefined, tools);
      const events = await Array.fromAsync(conversation.send('Inspect module exports.'));
      expect(events.at(-1)?.type).toBe('completed');
      expect(requests.slice(0, 4).map(request => request.tools.map(tool => tool.name))).toEqual(
        mode === 'on'
          ? [
              ['read', 'mcp__fixture__a'],
              ['read', 'mcp__fixture__a', 'mcp__fixture__b'],
              ['read', 'mcp__fixture__a', 'mcp__fixture__b'],
              ['read', 'mcp__fixture__b'],
            ]
          : [
              ['read', 'mcp__fixture__a'],
              ['read', 'mcp__fixture__b', 'mcp__fixture__a'],
              ['read', 'mcp__fixture__a', 'mcp__fixture__b'],
              ['read', 'mcp__fixture__b'],
            ],
      );
      if (mode === 'on') {
        expect(conversation.cacheTelemetry()[2]?.invalidationReason).toBe('stable_append');
        expect(conversation.cacheTelemetry().at(-1)?.invalidationReasonCounts).toEqual({
          initial: 1,
          tools_changed: 2,
          stable_append: 1,
        });
      } else {
        expect(conversation.cacheTelemetry()[2]?.invalidationReason).toBe('tools_changed');
        expect(conversation.cacheTelemetry().at(-1)?.invalidationReasonCounts).toEqual({
          initial: 1,
          tools_changed: 3,
        });
      }
    } finally {
      db.close();
      rmSync(dir, {recursive: true, force: true});
    }
  },
);

test('estimation counts UTF-8, sent reasoning and opaque replay without charging another account', () => {
  expect(estimateTextTokens('đ🐈')).toBe(2);
  const replay = {
    providerId: 'openai',
    accountId: crypto.randomUUID(),
    modelId: 'm',
    endpointHash: '0'.repeat(64),
    protocol: 'responses' as const,
    version: 1 as const,
    parts: [{type: 'reasoning' as const, text: '', metadata: {reasoningEncryptedContent: 'a'.repeat(15_000)}}],
  };
  const call = {id: 'read', name: 'read', input: {path: 'app.ts'}};
  const messages: Message[] = [{role: 'assistant', content: 'Private long thought', providerReplay: replay}];
  const same = {binding: replay, accountId: replay.accountId, modelId: 'm', replayReasoning: false};
  expect(estimateContextTokens(messages, same)).toBeGreaterThan(500);
  expect(estimateContextTokens(messages, same)).toBeLessThan(600);
  expect(estimateContextTokens(messages, {...same, accountId: crypto.randomUUID()})).toBe(
    estimateContextTokens(messages),
  );
  const raw: Message[] = [{role: 'assistant', content: '', toolCalls: [call], reasoning: 'đ'.repeat(9_000)}];
  expect(estimateContextTokens(raw, {...same, replayReasoning: true})).toBeGreaterThan(6_000);
  expect(estimateContextTokens(raw, same)).toBe(estimateContextTokens(raw));
});

test('cache reason counts track only completed requests in the bounded diagnostics window', () => {
  const tracker = new CacheTelemetry();
  const prompt = {messages: [user], tools: []};
  tracker.finish(tracker.begin(prompt, 0, 0), usage);
  tracker.begin(prompt, 1, 0);
  for (let index = 0; index < 256; index++) tracker.finish(tracker.begin(prompt, index + 2, 0), usage);
  expect(tracker.invalidationReasonCounts()).toEqual({stable_append: 256});
});

test('an interrupted attempt postpones expiry without adding a completed sample', () => {
  const tracker = new CacheTelemetry();
  const selection = {accountId: crypto.randomUUID(), modelId: 'fixture'};
  const projection = {messages: [user], tools: []};
  const cacheKey = 'ttl-fixture';
  const started = Date.now();
  const observation = {
    cacheKey,
    estimate: 1,
    projection: {},
    providerCache: true,
    metadata: {replay: {...selection, replayReasoning: false}, cache: economics},
  };
  tracker.finish(tracker.begin(projection, 0, 0), usage, {...observation, requestedAt: started});
  const savedSampleAt = tracker.lastSample(selection, cacheKey)?.sampledAt;
  expect(savedSampleAt).toBeNumber();
  const interruptedAt = savedSampleAt! + 299_000;
  expect(tracker.noteAttempt(selection, cacheKey, interruptedAt)).toBe(savedSampleAt);
  const requestedAt = savedSampleAt! + 300_000;
  const previousSampleAt = tracker.noteAttempt(selection, cacheKey, requestedAt);
  tracker.finish(tracker.begin(projection, 1, 0), usage, {...observation, requestedAt, previousSampleAt});
  expect(tracker.entries()).toHaveLength(2);
  expect(tracker.entries()[1]?.providerCache?.expired).toBeUndefined();
  const staleAt = tracker.lastSample(selection, cacheKey)!.sampledAt + 300_000;
  const staleSampleAt = tracker.noteAttempt(selection, cacheKey, staleAt);
  tracker.finish(tracker.begin(projection, 2, 0), usage, {
    ...observation,
    requestedAt: staleAt,
    previousSampleAt: staleSampleAt,
  });
  expect(tracker.entries()[2]).toMatchObject({
    invalidationReason: 'stable_append',
    prefixChanged: false,
    providerCache: {expired: true},
    invalidationReasonCounts: {initial: 1, stable_append: 2, cache_expired: 1},
  });
});

test('compaction retains a fitting prefix with tools disabled and falls back when the header would overflow', async () => {
  const requests: ModelRequest[] = [];
  const model: ModelPort = {
    async generate() {
      throw new Error('Unexpected generation');
    },
    async *stream(request) {
      requests.push(request);
      yield {type: 'textDelta', text: 'Analyzed the exports.'};
      yield {type: 'completed', finishReason: 'stop', usage};
    },
  };
  const cachePrefix = {messages: [user], tools: [descriptor('read')], instructions: 'Host prompt', cacheKey: 'session'};
  const options = {
    model,
    selection: {accountId: crypto.randomUUID(), modelId: 'fixture'},
    visible: [user],
    window: 8_000,
  };
  await summarizeWithModel({...options, cachePrefix});
  expect(requests[0]).toMatchObject({...cachePrefix, messages: [user, {role: 'user'}], toolChoice: 'none'});
  await summarizeWithModel({...options, cachePrefix: {...cachePrefix, instructions: 'x'.repeat(28_000)}});
  expect(requests[1]?.cacheKey).toBeUndefined();
  expect(requests[1]?.tools).toEqual([]);

  const evidence: Message = {role: 'tool', content: 'original command evidence\n'.repeat(450)};
  await summarizeWithModel({...options, cachePrefix, visible: [user, evidence], preserveEvidence: true});
  expect(requests[2]?.cacheKey).toBeUndefined();
  expect(requests[2]?.messages[1]).toEqual(evidence);
  await expect(
    summarizeWithModel({...options, cachePrefix, visible: [user, evidence], window: 2_000, preserveEvidence: true}),
  ).rejects.toMatchObject({code: 'CONTEXT_LIMIT'});
  expect(requests).toHaveLength(3);
});

const archiveId2 = '2f71c4a9-1d5a-4b10-9f63-11c72b8b4e21';
const archiveId3 = '8c93a012-7e31-4c28-8b42-90e5b6d11f03';
const archiveRef = (id: string) => `[tool_output output_id=${id}; use tool_output to retrieve archived evidence]`;

test('unknown cache state avoids legacy 60k pruning on cold start and resume round 0, pruning only at window pressure', async () => {
  process.env.COSMEW_OPT_CACHE_PRUNE = 'on';
  // Mỗi ký tự 'ế'/'ớ' dài 1 UTF-16 code unit (<= 65536 giới hạn toolResultSchema) nhưng 3 byte UTF-8 (= 1 token ước lượng).
  const oldContent = 'ế'.repeat(22_000) + '\n\n' + archiveRef(archiveId);
  const midContent = 'ớ'.repeat(42_000) + '\n\n' + archiveRef(archiveId2);
  const archiveLookup = (message: Message) => {
    if (message.content.endsWith(archiveRef(archiveId))) return archiveId;
    if (message.content.endsWith(archiveRef(archiveId2))) return archiveId2;
    return undefined;
  };

  // Xác nhận cùng tập message này chắc chắn bị legacy cắt ở ngưỡng 60k, nhưng pressureOnly giữ nguyên dưới 78%.
  const unitMessages: Message[] = [
    {role: 'tool', toolCallId: 'old', toolName: 'read', content: oldContent},
    {role: 'tool', toolCallId: 'mid', toolName: 'read', content: midContent},
    user,
  ];
  expect(planCachePrune(unitMessages, undefined, undefined, archiveLookup)?.trigger).toBe('legacy');
  const pressurePolicy: CachePressureOnlyPolicy = {
    pressureOnly: true,
    usableWindow: 150_000,
    inputTokens: 65_000,
    archiveId: archiveLookup,
  };
  expect(planCachePrune(unitMessages, pressurePolicy)).toBeUndefined();
  expect(planCachePrune(unitMessages, {...pressurePolicy, inputTokens: 116_999})).toBeUndefined();
  expect(planCachePrune(unitMessages, {...pressurePolicy, inputTokens: 117_000})?.trigger).toBe('window_pressure');

  const dir = mkdtempSync(join(tmpdir(), 'cosmew-p01-unknown-state-'));
  const db = openPrivateDatabase(dir);
  try {
    const store = new SqliteConversations(db);
    const selection = {accountId: crypto.randomUUID(), modelId: 'custom-gateway-model'};
    const availableArchives = new Set([archiveId, archiveId2]);
    const tools: ToolPort = {
      descriptors: () => [descriptor('read'), descriptor('tool_output', 'agent.state')],
      outputArchiveAvailable: id => availableArchives.has(id),
      async invoke(call) {
        const base = {callId: call.id, name: call.name, status: 'ok' as const};
        if (call.id === 'read-old') return {...base, content: oldContent, evidenceOutputId: archiveId};
        if (call.id === 'read-mid') return {...base, content: midContent, evidenceOutputId: archiveId2};
        return {...base, content: `small-${call.id}`};
      },
    };

    // Pha 1 (cold start): custom gateway thiếu metadata.cache, chưa đủ 2 lượt probe-eligible miss -> giữ trạng thái unknown.
    const coldRequests: ModelRequest[] = [];
    const coldModel: ModelPort = {
      async generate() {
        throw new Error('Unexpected generation');
      },
      async *stream(request) {
        const round = coldRequests.push(request) - 1;
        if (round === 0)
          yield {type: 'toolCallComplete', call: {id: 'read-old', name: 'read', input: {path: 'old.ts'}}};
        else if (round === 1)
          yield {type: 'toolCallComplete', call: {id: 'read-mid', name: 'read', input: {path: 'mid.ts'}}};
        else if (round === 2)
          yield {type: 'toolCallComplete', call: {id: 'read-small', name: 'read', input: {path: 'small.ts'}}};
        else yield {type: 'textDelta', text: 'Cold start complete.'};
        // Round 0 < 4096 nên round 1 không tính là probe miss; round 2 mới là probe miss #1 -> vẫn unknown.
        const reportedInputs = [2_000, 25_000, 66_000, 67_000];
        const event: SampledPromptEvent = {
          type: 'completed',
          finishReason: round < 3 ? 'tool_calls' : 'stop',
          usage: {inputTokens: reportedInputs[round]!, outputTokens: 10, cacheReadTokens: 0, costUSD: null},
          [SAMPLED_PROMPT]: {replay: {...selection, replayReasoning: false}},
        };
        yield event;
      },
    };
    const initial = new Conversation(selection, coldModel, store, undefined, tools, undefined, undefined, {
      contextLimit: () => 150_000,
      autoCompact: () => false,
    });
    const coldEvents = await Array.fromAsync(initial.send('Inspect repository on cold start'));
    expect(coldEvents.at(-1)?.type).toBe('completed');
    expect(coldRequests[3]?.messages.find(m => m.toolCallId === 'read-old')?.content).toBe(oldContent);
    expect(initial.cacheTelemetry()[3]?.pruning).toBeUndefined();

    // Pha 2 (vòng 0 sau --resume ở cửa sổ 150k): CacheTelemetry mới hoàn toàn -> unknown, KHÔNG rơi về legacy ở 66k.
    const resumedRequests: ModelRequest[] = [];
    const singleReplyModel = (sink: ModelRequest[]): ModelPort => ({
      async generate() {
        throw new Error('Unexpected generation');
      },
      async *stream(request) {
        sink.push(request);
        yield {type: 'textDelta', text: 'Resumed reply.'};
        const event: SampledPromptEvent = {
          type: 'completed',
          finishReason: 'stop',
          usage: {inputTokens: 67_000, outputTokens: 10, cacheReadTokens: 0, costUSD: null},
          [SAMPLED_PROMPT]: {replay: {...selection, replayReasoning: false}},
        };
        yield event;
      },
    });
    const recovered = store.recover(initial.id);
    const resumed = new Conversation(
      selection,
      singleReplyModel(resumedRequests),
      store,
      {id: initial.id, messages: recovered.messages},
      tools,
      undefined,
      undefined,
      {contextLimit: () => 150_000, autoCompact: () => false},
    );
    await Array.fromAsync(resumed.send('Continue after --resume with plenty of window'));
    expect(resumedRequests[0]?.messages.find(m => m.toolCallId === 'read-old')?.content).toBe(oldContent);
    expect(resumed.cacheTelemetry()[0]?.pruning).toBeUndefined();

    // Pha 3 (vòng 0 sau --resume khi chạm window_pressure >= 78% của 80k = 62.4k): cắt bằng window_pressure, không phải legacy.
    const pressuredRequests: ModelRequest[] = [];
    const resumedPressured = new Conversation(
      selection,
      singleReplyModel(pressuredRequests),
      store,
      {id: initial.id, messages: store.recover(initial.id).messages},
      tools,
      undefined,
      undefined,
      {contextLimit: () => 80_000, autoCompact: () => false},
    );
    await Array.fromAsync(resumedPressured.send('Continue after --resume under window pressure'));
    expect(pressuredRequests[0]?.messages.find(m => m.toolCallId === 'read-old')?.content).toStartWith(
      '[pruned earlier read output',
    );
    expect(resumedPressured.cacheTelemetry()[0]?.pruning?.trigger).toBe('window_pressure');
    expect(resumedPressured.cacheTelemetry()[0]?.pruning?.savedTokens).toBeGreaterThan(20_000);
  } finally {
    db.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('confirmed cache state is inferred from cacheRead/cacheWrite without pricing metadata and applies ADR 0156 thresholds', async () => {
  process.env.COSMEW_OPT_CACHE_PRUNE = 'on';
  const prompt = {messages: [user], tools: []};
  const cacheKey = 'custom-gw-session';

  // 1. Suy luận conservative economics theo protocol & cacheWriteTokens khi metadata.cache === undefined.
  const tracker = new CacheTelemetry();
  const responsesSel = {accountId: crypto.randomUUID(), modelId: 'gw-responses'};
  const chatSel = {accountId: crypto.randomUUID(), modelId: 'gw-chat'};
  const writeSel = {accountId: crypto.randomUUID(), modelId: 'gw-write'};
  expect(tracker.cacheState(responsesSel, cacheKey)).toBe('unknown');
  expect(tracker.effectiveEconomics(responsesSel, cacheKey)).toBeUndefined();

  const bindingFor = (sel: typeof responsesSel, protocol: 'responses' | 'chat') => ({
    providerId: 'custom-gateway',
    accountId: sel.accountId,
    modelId: sel.modelId,
    endpointHash: 'a'.repeat(64),
    protocol,
  });

  tracker.finish(
    tracker.begin(prompt, 0, 0),
    {inputTokens: 12_000, outputTokens: 20, cacheReadTokens: 6_000, costUSD: null},
    {
      metadata: {replay: {...responsesSel, binding: bindingFor(responsesSel, 'responses'), replayReasoning: false}},
      cacheKey,
      estimate: 12_000,
      requestedAt: 1_000,
      projection: {},
      providerCache: true,
    },
  );
  expect(tracker.cacheState(responsesSel, cacheKey)).toBe('confirmed');
  const responsesEcon = tracker.effectiveEconomics(responsesSel, cacheKey);
  expect(responsesEcon).toEqual({readRate: 0.1, writeRate: 1});
  expect(responsesEcon?.ttlMs).toBeUndefined();

  tracker.finish(
    tracker.begin(prompt, 1, 0),
    {inputTokens: 12_000, outputTokens: 20, cacheReadTokens: 6_000, costUSD: null},
    {
      metadata: {replay: {...chatSel, binding: bindingFor(chatSel, 'chat'), replayReasoning: false}},
      cacheKey,
      estimate: 12_000,
      requestedAt: 2_000,
      projection: {},
      providerCache: true,
    },
  );
  expect(tracker.cacheState(chatSel, cacheKey)).toBe('confirmed');
  const chatEcon = tracker.effectiveEconomics(chatSel, cacheKey);
  expect(chatEcon).toEqual({readRate: 0.1, writeRate: 1, ttlMs: 300_000});

  tracker.finish(
    tracker.begin(prompt, 2, 0),
    {inputTokens: 12_000, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 8_000, costUSD: null},
    {
      metadata: {replay: {...writeSel, binding: bindingFor(writeSel, 'responses'), replayReasoning: false}},
      cacheKey,
      estimate: 12_000,
      requestedAt: 3_000,
      projection: {},
      providerCache: true,
    },
  );
  expect(tracker.cacheState(writeSel, cacheKey)).toBe('confirmed');
  expect(tracker.effectiveEconomics(writeSel, cacheKey)).toEqual({readRate: 0.1, writeRate: 1.25, ttlMs: 300_000});
  // Lượt sau chỉ có cacheReadTokens > 0 vẫn giữ nguyên writeRate = 1.25 đã suy luận.
  tracker.finish(
    tracker.begin(prompt, 3, 0),
    {inputTokens: 14_000, outputTokens: 20, cacheReadTokens: 8_000, cacheWriteTokens: 0, costUSD: null},
    {
      metadata: {replay: {...writeSel, binding: bindingFor(writeSel, 'responses'), replayReasoning: false}},
      cacheKey,
      estimate: 14_000,
      requestedAt: 4_000,
      projection: {},
      providerCache: true,
    },
  );
  expect(tracker.effectiveEconomics(writeSel, cacheKey)).toEqual({readRate: 0.1, writeRate: 1.25, ttlMs: 300_000});

  // Kiểm tra ngưỡng ADR 0156 với economics suy luận: <50% không cắt; >=50% + 5m chỉ cắt trên chat (có TTL), không cắt trên responses.
  const oldOutput: Message = {role: 'tool', toolName: 'read', content: 'ế'.repeat(22_000) + '\n\n' + reference};
  const recentProtectedOutput: Message = {role: 'tool', toolName: 'read', content: 'ớ'.repeat(35_000)};
  const basePolicy: CachePrunePolicy = {
    economics: chatEcon!,
    usableWindow: 160_000,
    inputTokens: 79_000,
    previousInputTokens: 79_000,
    elapsedMs: 300_000,
    remainingRounds: 8,
    unchangedPrefixTokens: () => 0,
    archiveId: message => (message.content.endsWith(reference) ? archiveId : undefined),
  };
  expect(planCachePrune([oldOutput, recentProtectedOutput, user], basePolicy)).toBeUndefined();
  expect(planCachePrune([oldOutput, recentProtectedOutput, user], {...basePolicy, inputTokens: 80_000})?.trigger).toBe(
    'cache_expired',
  );
  expect(
    planCachePrune([oldOutput, recentProtectedOutput, user], {
      ...basePolicy,
      economics: responsesEcon!,
      inputTokens: 80_000,
    }),
  ).toBeUndefined();

  // 2. End-to-end trong Conversation với custom gateway thiếu pricing: không cắt ở <50% cửa sổ, cắt và ghi telemetry.pruning khi chạm áp lực.
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-p01-inferred-confirmed-'));
  const db = openPrivateDatabase(dir);
  try {
    const store = new SqliteConversations(db);
    const selection = {accountId: crypto.randomUUID(), modelId: 'gateway-no-pricing'};
    const bigOld = 'ế'.repeat(22_000) + '\n\n' + archiveRef(archiveId);
    const bigMid = 'ớ'.repeat(42_000) + '\n\n' + archiveRef(archiveId2);
    const requests: ModelRequest[] = [];
    const model: ModelPort = {
      async generate() {
        throw new Error('Unexpected generation');
      },
      async *stream(request) {
        const round = requests.push(request) - 1;
        if (round === 0) yield {type: 'toolCallComplete', call: {id: 'read-0', name: 'read', input: {path: 'f0'}}};
        else if (round === 1) yield {type: 'toolCallComplete', call: {id: 'read-1', name: 'read', input: {path: 'f1'}}};
        else if (round === 2) yield {type: 'toolCallComplete', call: {id: 'read-2', name: 'read', input: {path: 'f2'}}};
        else if (round === 3) yield {type: 'toolCallComplete', call: {id: 'read-3', name: 'read', input: {path: 'f3'}}};
        else yield {type: 'textDelta', text: 'Confirmed gateway done.'};
        const inputs = [20_000, 45_000, 70_000, 142_000, 115_000];
        const event: SampledPromptEvent = {
          type: 'completed',
          finishReason: round < 4 ? 'tool_calls' : 'stop',
          usage: {inputTokens: inputs[round]!, outputTokens: 10, cacheReadTokens: 15_000, costUSD: null},
          [SAMPLED_PROMPT]: {
            replay: {
              ...selection,
              binding: bindingFor(selection, 'chat'),
              replayReasoning: false,
            },
          },
        };
        yield event;
      },
    };
    const tools: ToolPort = {
      descriptors: () => [descriptor('read'), descriptor('tool_output', 'agent.state')],
      outputArchiveAvailable: id => id === archiveId || id === archiveId2,
      async invoke(call) {
        const base = {callId: call.id, name: call.name, status: 'ok' as const};
        if (call.id === 'read-0') return {...base, content: bigOld, evidenceOutputId: archiveId};
        if (call.id === 'read-1') return {...base, content: bigMid, evidenceOutputId: archiveId2};
        return {...base, content: `tiny-${call.id}`};
      },
    };
    const conversation = new Conversation(selection, model, store, undefined, tools, undefined, undefined, {
      contextLimit: () => 180_000,
      autoCompact: () => false,
    });
    const events = await Array.fromAsync(conversation.send('Inspect via custom gateway without pricing'));
    expect(events.at(-1)?.type).toBe('completed');
    // Round 3 (~70k / 180k = 39% < 50%, dù > 60k): không cắt read-0.
    expect(requests[3]?.messages.find(m => m.toolCallId === 'read-0')?.content).toBe(bigOld);
    expect(conversation.cacheTelemetry()[3]?.pruning).toBeUndefined();
    // Round 4 (>= 78% của 180k = 140.4k): cắt read-0 và ghi rõ pruning vào CacheRequestTelemetry.
    expect(requests[4]?.messages.find(m => m.toolCallId === 'read-0')?.content).toStartWith(
      '[pruned earlier read output',
    );
    expect(conversation.cacheTelemetry()[4]).toMatchObject({
      invalidationReason: 'pruned_history',
      pruning: {trigger: 'window_pressure'},
    });
    expect(conversation.cacheTelemetry()[4]?.pruning?.savedTokens).toBeGreaterThan(20_000);
  } finally {
    db.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('absent cache state transitions after 2 probe-eligible misses, enables legacy pruning, upgrades on hit, and never downgrades once confirmed', async () => {
  process.env.COSMEW_OPT_CACHE_PRUNE = 'on';
  const selection = {accountId: crypto.randomUUID(), modelId: 'llama3.3:70b'};
  const cacheKey = 'ollama-local-session';
  const metadata = {
    replay: {
      ...selection,
      binding: {
        providerId: 'ollama',
        accountId: selection.accountId,
        modelId: selection.modelId,
        endpointHash: 'b'.repeat(64),
        protocol: 'chat' as const,
      },
      replayReasoning: false,
    },
  };
  const tracker = new CacheTelemetry();
  const basePrompt = {messages: [user], tools: [descriptor('read')]};
  const runSample = (
    request: Pick<ModelRequest, 'tools' | 'instructions' | 'messages'>,
    round: number,
    sampleUsage: {inputTokens: number; cacheReadTokens?: number},
    deltaMs: number,
  ) => {
    const baseAt = tracker.lastSample(selection, cacheKey)?.sampledAt ?? Date.now();
    const requestedAt = baseAt + deltaMs;
    const previousSampleAt = tracker.noteAttempt(selection, cacheKey, requestedAt);
    const prefix = tracker.begin(request, round, 0);
    tracker.finish(
      prefix,
      {
        inputTokens: sampleUsage.inputTokens,
        outputTokens: 10,
        ...(sampleUsage.cacheReadTokens !== undefined ? {cacheReadTokens: sampleUsage.cacheReadTokens} : {}),
        costUSD: null,
      },
      {
        metadata,
        cacheKey,
        estimate: sampleUsage.inputTokens,
        requestedAt,
        previousSampleAt,
        projection: {},
        providerCache: true,
      },
    );
    return prefix;
  };

  // Lượt 0 (initial): chưa phải stable_append -> unknown.
  runSample(basePrompt, 0, {inputTokens: 5_000}, 0);
  expect(tracker.cacheState(selection, cacheKey)).toBe('unknown');

  // Probe không hợp lệ: elapsed >= 4m không được tính.
  runSample(basePrompt, 1, {inputTokens: 5_100, cacheReadTokens: 0}, CACHE_PROBE_MAX_ELAPSED_MS);
  expect(tracker.cacheState(selection, cacheKey)).toBe('unknown');

  // Probe không hợp lệ: tools_changed (không phải stable_append) không được tính.
  const changedToolsPrompt = {messages: [user], tools: [descriptor('read'), descriptor('grep')]};
  const changedPrefix = runSample(
    changedToolsPrompt,
    2,
    {inputTokens: CACHE_PROBE_MIN_TOKENS - 1, cacheReadTokens: 0},
    5_000,
  );
  expect(changedPrefix?.invalidationReason).toBe('tools_changed');
  expect(tracker.cacheState(selection, cacheKey)).toBe('unknown');

  // Probe không hợp lệ: prevInputTokens < 4096 không được tính (lượt trước = 4095).
  runSample(changedToolsPrompt, 3, {inputTokens: 5_500, cacheReadTokens: 0}, 5_000);
  expect(tracker.cacheState(selection, cacheKey)).toBe('unknown');

  // 2 lượt stable_append liên tiếp đủ điều kiện (prevInputTokens >= 4096, elapsed < 4m): miss #1 -> unknown, miss #2 -> absent.
  runSample(changedToolsPrompt, 4, {inputTokens: 6_000, cacheReadTokens: 0}, 5_000);
  expect(tracker.cacheState(selection, cacheKey)).toBe('unknown');
  runSample(changedToolsPrompt, 5, {inputTokens: 6_500}, 5_000);
  expect(tracker.cacheState(selection, cacheKey)).toBe('absent');
  expect(tracker.effectiveEconomics(selection, cacheKey)).toBeUndefined();

  // Nếu sau đó có lượt trả cacheReadTokens > 0 -> tự nâng cấp lại confirmed.
  runSample(changedToolsPrompt, 6, {inputTokens: 7_000, cacheReadTokens: 2_500}, 5_000);
  expect(tracker.cacheState(selection, cacheKey)).toBe('confirmed');
  expect(tracker.effectiveEconomics(selection, cacheKey)).toEqual({readRate: 0.1, writeRate: 1, ttlMs: 300_000});

  // Miss tạm thời sau khi đã confirmed (3 lượt liên tiếp cacheReadTokens = 0) KHÔNG hạ cấp về absent.
  for (let round = 7; round <= 9; round++) {
    runSample(changedToolsPrompt, round, {inputTokens: 7_500 + round * 100, cacheReadTokens: 0}, 5_000);
    expect(tracker.cacheState(selection, cacheKey)).toBe('confirmed');
  }

  // End-to-end trên Conversation với local Ollama: sau 2 probe misses chuyển absent -> cho phép legacy cắt ở 60k.
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-p01-absent-ollama-'));
  const db = openPrivateDatabase(dir);
  try {
    const store = new SqliteConversations(db);
    const oldBody = 'ế'.repeat(22_000) + '\n\n' + archiveRef(archiveId);
    const midBody = 'ớ'.repeat(42_000) + '\n\n' + archiveRef(archiveId2);
    const requests: ModelRequest[] = [];
    const model: ModelPort = {
      async generate() {
        throw new Error('Unexpected generation');
      },
      async *stream(request) {
        const round = requests.push(request) - 1;
        if (round === 0) yield {type: 'toolCallComplete', call: {id: 'read-0', name: 'read', input: {path: 'a.ts'}}};
        else if (round === 1)
          yield {type: 'toolCallComplete', call: {id: 'read-1', name: 'read', input: {path: 'b.ts'}}};
        else if (round === 2)
          yield {type: 'toolCallComplete', call: {id: 'read-2', name: 'read', input: {path: 'c.ts'}}};
        else yield {type: 'textDelta', text: 'Ollama finished.'};
        // Round 0 (initial, 5k) -> Round 1 (probe miss #1, 28k) -> Round 2 (probe miss #2, 70k => absent) -> Round 3 (legacy prune ở 60k < 78% của 200k).
        const inputs = [5_000, 28_000, 70_000, 50_000];
        const event: SampledPromptEvent = {
          type: 'completed',
          finishReason: round < 3 ? 'tool_calls' : 'stop',
          usage: {
            inputTokens: inputs[round]!,
            outputTokens: 10,
            ...(round === 1 ? {cacheReadTokens: 0} : {}),
            costUSD: null,
          },
          [SAMPLED_PROMPT]: metadata,
        };
        yield event;
      },
    };
    const tools: ToolPort = {
      descriptors: () => [descriptor('read'), descriptor('tool_output', 'agent.state')],
      outputArchiveAvailable: id => id === archiveId || id === archiveId2,
      async invoke(call) {
        const base = {callId: call.id, name: call.name, status: 'ok' as const};
        if (call.id === 'read-0') return {...base, content: oldBody, evidenceOutputId: archiveId};
        if (call.id === 'read-1') return {...base, content: midBody, evidenceOutputId: archiveId2};
        return {...base, content: `small-${call.id}`};
      },
    };
    const conversation = new Conversation(selection, model, store, undefined, tools, undefined, undefined, {
      contextLimit: () => 200_000,
      autoCompact: () => false,
    });
    const events = await Array.fromAsync(conversation.send('Run on local Ollama without KV cache'));
    expect(events.at(-1)?.type).toBe('completed');
    expect(requests[2]?.messages.find(m => m.toolCallId === 'read-0')?.content).toBe(oldBody);
    expect(requests[3]?.messages.find(m => m.toolCallId === 'read-0')?.content).toStartWith(
      '[pruned earlier read output',
    );
    expect(conversation.cacheTelemetry()[3]?.invalidationReason).toBe('pruned_history');
  } finally {
    db.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('cache_savings picks minimum firstChanged index and calibrates unchangedPrefixTokens against provider inputTokens', () => {
  // 1. firstChanged phải là chỉ số nhỏ nhất (pruneOldToolOutputs duyệt ngược nên Map keys theo thứ tự giảm dần).
  const earlyTool: Message = {
    role: 'tool',
    toolCallId: 'early',
    toolName: 'read',
    content: 'e'.repeat(24_000) + '\n\n' + archiveRef(archiveId),
  };
  const midTool: Message = {
    role: 'tool',
    toolCallId: 'mid',
    toolName: 'read',
    content: 'm'.repeat(24_000) + '\n\n' + archiveRef(archiveId2),
  };
  const recentTool: Message = {
    role: 'tool',
    toolCallId: 'recent',
    toolName: 'read',
    content: 'r'.repeat(66_000) + '\n\n' + archiveRef(archiveId3),
  };
  const lookup = (message: Message) => {
    for (const id of [archiveId, archiveId2, archiveId3]) {
      if (message.content.endsWith(archiveRef(id))) return id;
    }
    return undefined;
  };
  const multiMessages: Message[] = [user, earlyTool, midTool, recentTool, user];
  const seenIndices: number[] = [];
  const decision = planCachePrune(multiMessages, {
    economics,
    usableWindow: 150_000,
    inputTokens: 100_000,
    previousInputTokens: 100_000,
    elapsedMs: 1_000,
    remainingRounds: 8,
    // Nếu lấy nhầm key đầu tiên (index 2) thì penalty chỉ 5_000 * 1.15 = 5_750 < savings (~12_800) và sẽ cắt sai.
    // Lấy đúng chỉ số nhỏ nhất (index 1) thì penalty là 90_000 * 1.15 = 103_500 > savings -> giữ nguyên cache.
    unchangedPrefixTokens: index => {
      seenIndices.push(index);
      return index === 1 ? 10_000 : 95_000;
    },
    archiveId: lookup,
  });
  expect(seenIndices).toEqual([1]);
  expect(decision).toBeUndefined();

  // 2. ToolOutputProjections.applyCachePrune hiệu chỉnh unchangedPrefixTokens theo tỷ lệ prevSample.inputTokens / prevSample.estimate.
  const accountant = new TokenBudgetAccountant();
  accountant.initializeLimits(100_000, undefined);
  const source: Message[] = [
    {role: 'user', content: 'p'.repeat(180_000)},
    {role: 'assistant', content: '', toolCalls: [{id: 'c1', name: 'read', input: {path: 'a.ts'}}]},
    {role: 'tool', toolCallId: 'c1', toolName: 'read', content: 'a'.repeat(45_000) + '\n\n' + archiveRef(archiveId)},
    {role: 'assistant', content: '', toolCalls: [{id: 'c2', name: 'read', input: {path: 'b.ts'}}]},
    {role: 'tool', toolCallId: 'c2', toolName: 'read', content: 'b'.repeat(66_000) + '\n\n' + archiveRef(archiveId2)},
    {role: 'assistant', content: '', toolCalls: [{id: 'c3', name: 'read', input: {path: 'c.ts'}}]},
    {role: 'tool', toolCallId: 'c3', toolName: 'read', content: 'small-c3'},
  ];
  const projected = buildProjectedHistoryState(undefined, undefined, source, 0);
  const prevEstimate = projected.tokens;
  // UTF-8 raw estimate (~97k) lớn hơn nhiều provider inputTokens (~53.5k), và rawPrefix (~60k) > prevInputTokens (~53.5k).
  // Không hiệu chỉnh sẽ cho affectedTokens = max(0, 53.5k - 60k) = 0 -> cắt nhầm; có hiệu chỉnh giữ đúng penalty ~20k * 1.15.
  const prevInputTokens = Math.floor(prevEstimate * 0.55);
  accountant.notePreparedEstimate(prevEstimate);
  accountant.noteMeasuredUsage(prevInputTokens, 100, 30_000);
  const ctx = {
    flags: {cacheAwarePrune: true},
    budget: {},
    tools: {executed: 3},
  } as unknown as ConstructorParameters<typeof ToolOutputProjections>[0];
  const prevSample = {
    replay: {accountId: 'acc', modelId: 'm', replayReasoning: false},
    cacheKey: 'k',
    sampledAt: Date.now() - 1_000,
    inputTokens: prevInputTokens,
    estimate: prevEstimate,
  };
  const projections = new ToolOutputProjections(ctx);
  const anthropicResult = projections.applyCachePrune({
    source,
    projected,
    exactPrefixLength: 0,
    round: 8,
    withdrawTools: false,
    cacheState: 'confirmed',
    previousSample: prevSample,
    economics,
    offeredTokens: 0,
    initialGuidanceTokens: 0,
    safeArchiveId: lookup,
    pinned: undefined,
    accountant,
    updateProjection: (raw, prefixLen) => buildProjectedHistoryState(undefined, undefined, raw, prefixLen),
  });
  expect(anthropicResult.pruning).toBeUndefined();

  // Khi tỷ lệ tiết kiệm cao hơn penalty đã hiệu chỉnh (vd readRate = 0.5, writeRate = 1), cache_savings vẫn kích hoạt bình thường.
  const openAiResult = projections.applyCachePrune({
    source,
    projected,
    exactPrefixLength: 0,
    round: 8,
    withdrawTools: false,
    cacheState: 'confirmed',
    previousSample: prevSample,
    economics: {readRate: 0.5, writeRate: 1},
    offeredTokens: 0,
    initialGuidanceTokens: 0,
    safeArchiveId: lookup,
    pinned: undefined,
    accountant,
    updateProjection: (raw, prefixLen) => buildProjectedHistoryState(undefined, undefined, raw, prefixLen),
  });
  expect(openAiResult.pruning?.trigger).toBe('cache_savings');
  expect(openAiResult.projected.messages[2]?.content).toStartWith('[pruned earlier read output');
});
