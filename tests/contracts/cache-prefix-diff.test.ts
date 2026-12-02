import {expect, test} from 'bun:test';
import type {Message, ModelRequest} from '@cosmew/contracts';
import {CacheTelemetry} from '../../packages/core/src/agent/cache-telemetry';

const project: Message = {role: 'user', content: 'Project rules'};
const user: Message = {role: 'user', content: 'First question'};
const notice: Message = {role: 'user', content: 'A runtime-only notice'};
const read: Message = {role: 'tool', content: 'A large read result', toolCallId: 'r', toolName: 'read'};
const request = {
  instructions: 'System instructions',
  tools: [{name: 'read', description: 'Read a file', inputSchema: {type: 'object', properties: {}}}],
  messages: [project, user, notice, read],
} satisfies Pick<ModelRequest, 'instructions' | 'tools' | 'messages'>;
const firstProjection = {runtimeNotices: new Set([2])};

test('prefix diagnostics compare canonical fields and an append reuses the whole previous prefix', () => {
  const telemetry = new CacheTelemetry();
  const initial = telemetry.begin(request, 0, 1, firstProjection)!;
  expect(initial).toMatchObject({lcpChars: 0, lcpRatio: 0, invalidationReason: 'initial'});
  const appended = telemetry.begin(
    {
      ...request,
      tools: [{...request.tools[0]!, inputSchema: {properties: {}, type: 'object'}}],
      messages: [...request.messages, {role: 'assistant', content: 'Answer'}],
    },
    1,
    1,
    firstProjection,
  )!;
  expect(appended).toMatchObject({lcpRatio: 1, prefixChanged: false, invalidationReason: 'stable_append'});
  expect(appended.lcpChars).toBe(initial.totalChars);
});

test.each([
  ['tools_changed', {...request, tools: []}],
  ['system_changed', {...request, instructions: 'Another policy'}],
  ['project_prefix_changed', {...request, messages: [{...project, content: 'New rules'}, user, notice, read]}],
  ['history_mutated', {...request, messages: [project, {...user, content: 'Changed question'}, notice, read]}],
] as const)('classifies %s', (invalidationReason, changed) => {
  const telemetry = new CacheTelemetry();
  telemetry.begin(request, 0, 1, firstProjection);
  const details = telemetry.begin({...changed, messages: [...changed.messages], tools: [...changed.tools]}, 0, 1)!;
  expect(details).toMatchObject({prefixChanged: true, invalidationReason});
  expect(details.lcpChars).toBeGreaterThan(0);
  expect(details.lcpRatio).toBeLessThan(1);
});

test('classifies a removed or shifted runtime notice', () => {
  const telemetry = new CacheTelemetry();
  telemetry.begin(request, 0, 1, firstProjection);
  const shifted = telemetry.begin(
    {...request, messages: [project, user, {role: 'assistant', content: 'Answer'}, notice, read]},
    1,
    1,
    {runtimeNotices: new Set([3])},
  );
  expect(shifted?.invalidationReason).toBe('runtime_notice_drift');
  const removed = telemetry.begin(
    {...request, messages: [project, user, {role: 'assistant', content: 'Answer'}, read]},
    0,
    1,
  );
  expect(removed?.invalidationReason).toBe('runtime_notice_drift');
});

test('classifies a rewritten tool result and records bounded, read-only usage counters', () => {
  const telemetry = new CacheTelemetry();
  telemetry.begin(request, 0, 1, firstProjection);
  const pruned = telemetry.begin({...request, messages: [project, user, notice, {...read, content: 'Pruned'}]}, 1, 1, {
    ...firstProjection,
    prunedHistory: new Set([3]),
  })!;
  telemetry.finish(pruned, {inputTokens: 20, cacheReadTokens: 30, outputTokens: 6, costUSD: null});
  expect(telemetry.entries()).toEqual([
    expect.objectContaining({
      requestIndex: 1,
      round: 1,
      invalidationReason: 'pruned_history',
      inputTokens: 20,
      cacheReadTokens: 30,
      cacheWriteTokens: null,
      uncachedInputTokens: 0,
      outputTokens: 6,
      reasoningTokens: null,
      estimatedCostUSD: null,
    }),
  ]);
  expect(telemetry.entries()).not.toBe(telemetry.entries());
  expect(Object.isFrozen(telemetry.entries()[0])).toBe(true);
});

test('classifies compaction through the next sampled request and then compares normally', () => {
  const telemetry = new CacheTelemetry();
  telemetry.begin(request, 0, 1, firstProjection);
  telemetry.markCompacted();
  const compacted = {...request, messages: [project, {role: 'user' as const, content: 'Summary'}]};
  expect(telemetry.begin(compacted, 0, 1)?.invalidationReason).toBe('compacted');
  expect(telemetry.begin(compacted, 1, 1)?.invalidationReason).toBe('stable_append');
});
