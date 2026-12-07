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
import {CacheTelemetry} from '../../packages/core/src/agent/cache-telemetry';
import {planCachePrune, type CachePrunePolicy} from '../../packages/core/src/context/cache-pruning';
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
  'R01 probes append after earlier tools and a withdrawn schema cannot dispatch, mode %s',
  async mode => {
    process.env.COSMEW_OPT_TOOL_SCHEMA = mode;
    const dir = mkdtempSync(join(tmpdir(), 'cosmew-p01-offers-'));
    const db = openPrivateDatabase(dir);
    try {
      const store = new SqliteConversations(db);
      const requests: ModelRequest[] = [];
      let hasBackgroundTask = false;
      let hasActivatedMcp = false;
      let invokedProbe = 0;
      const model: ModelPort = {
        async generate() {
          throw new Error('Unexpected generation');
        },
        async *stream(request) {
          const round = requests.push(request) - 1;
          if (round === 2) hasActivatedMcp = true;
          if (round < 3)
            yield {
              type: 'toolCallComplete',
              call: {id: `call-${round}`, name: round === 2 ? 'verify_http' : 'read', input: {round}},
            };
          else yield {type: 'textDelta', text: 'Inspection finished.'};
          yield {
            type: 'completed',
            finishReason: round < 3 ? 'tool_calls' : 'stop',
            usage: {...usage, inputTokens: 50},
          };
        },
      };
      const tools: ToolPort = {
        descriptors: () =>
          hasActivatedMcp ? [descriptor('read'), descriptor('mcp__fixture__read')] : [descriptor('read')],
        verificationHasBackgroundTask: () => hasBackgroundTask,
        verificationProbes: () => [descriptor('verify_http', 'agent.state')],
        async invoke(call) {
          if (call.name === 'verify_http') {
            invokedProbe++;
            return {
              callId: call.id,
              name: call.name,
              status: 'error',
              code: 'UNKNOWN_TOOL',
              content: 'Probe unavailable',
            };
          }
          hasBackgroundTask = (call.input as {round: number}).round === 0;
          return {callId: call.id, name: call.name, status: 'ok', content: call.id};
        },
      };
      const conversation = new Conversation(
        {accountId: crypto.randomUUID(), modelId: 'fixture'},
        model,
        store,
        undefined,
        tools,
        undefined,
        undefined,
        {verification: () => ({mode: 'strict', maxCorrectionRounds: 0})},
      );
      const events = await Array.fromAsync(conversation.send('Inspect module exports.'));
      expect(invokedProbe).toBe(mode === 'on' ? 0 : 1);
      expect(events.find(event => event.type === 'toolResult' && event.result.callId === 'call-2')).toMatchObject({
        type: 'toolResult',
        result: {code: 'UNKNOWN_TOOL'},
      });
      expect(requests.slice(0, 4).map(request => request.tools.map(tool => tool.name))).toEqual(
        mode === 'on'
          ? [['read'], ['read', 'verify_http'], ['read', 'verify_http'], ['read', 'verify_http', 'mcp__fixture__read']]
          : [['read'], ['read', 'verify_http'], ['read'], ['read', 'mcp__fixture__read']],
      );
      if (mode === 'on') {
        expect(
          requests[2]?.messages.some(
            message =>
              message.role === 'user' &&
              message.content.includes('Do not call currently unavailable tools: verify_http'),
          ),
        ).toBe(true);
        expect(conversation.cacheTelemetry()[2]?.verificationSchemas).toEqual({appended: 0, retained: 1});
        expect(conversation.cacheTelemetry()[2]?.invalidationReason).toBe('stable_append');
        expect(conversation.cacheTelemetry().at(-1)?.invalidationReasonCounts).toEqual({
          initial: 1,
          tools_changed: 2,
          stable_append: 1,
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
