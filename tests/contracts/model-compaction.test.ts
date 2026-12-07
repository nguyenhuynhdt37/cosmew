/**
 * ADR 0054: model-written compaction (auto at 85% of the window, `/compact`), fallback, cancellation,
 * durability, usage. Deterministic in-process model; fixture evidence only.
 */
import {afterEach, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  FutrynError,
  type Message,
  type ModelEvent,
  type ModelPort,
  type ModelRequest,
  type ToolPort,
  type TurnBudget,
  type Usage,
} from '@cosmew/contracts';
import {
  COMPACT_USER_MESSAGE_MAX_TOKENS,
  COMPACTION_PROMPT,
  Conversation,
  SUMMARY_PREFIX,
  estimateTokens,
} from '@cosmew/core';
import {SLASH_COMMANDS} from '@cosmew/sdk';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {compactionNotice} from '../../apps/tui/src/core/features/commands';
import {hasEnabledTools, memoryVault} from '../fixtures';

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup.splice(0).reverse()) fn();
});

const usage = (input: number, output: number): Usage => ({inputTokens: input, outputTokens: output, costUSD: null});
const answer = (text: string, u = usage(10, 5)): ModelEvent[] => [
  {type: 'textDelta', text},
  {type: 'usage', usage: u},
  {type: 'completed', finishReason: 'stop', usage: u},
];
const isSummary = (request: ModelRequest) =>
  request.messages.at(-1)?.content.startsWith(COMPACTION_PROMPT.slice(0, 30));
let bulkCount = 0;
/** Assistant output dominates real histories: about 600 estimated tokens per reply. */
const BULK = () => `assistant-reply-${++bulkCount} ` + 'lorem ipsum dolor sit amet '.repeat(65);
const SUMMARY_USAGE = usage(1000, 100);

type Brain = (request: ModelRequest, summaryCalls: number) => ModelEvent[] | Error | Promise<ModelEvent[] | Error>;

function harness(options: {
  contextLimit: number;
  brain?: Brain;
  toolBytes?: number;
  modelCompaction?: boolean;
  budget?: TurnBudget;
}) {
  const home = mkdtempSync(join(tmpdir(), 'hannes-compaction-'));
  const app = startup(home, {vault: memoryVault()});
  cleanup.push(() => {
    app.db.close();
    rmSync(home, {recursive: true, force: true});
  });
  const requests: ModelRequest[] = [];
  let summaryCalls = 0;
  const brain: Brain =
    options.brain ??
    ((request, calls) => (isSummary(request) ? answer(`SUMMARY-BODY-${calls}`, SUMMARY_USAGE) : answer(BULK())));
  const model: ModelPort = {
    async *stream(request) {
      requests.push(request);
      const out = await brain(request, isSummary(request) ? ++summaryCalls : summaryCalls);
      if (out instanceof Error) throw out;
      yield* out;
    },
    generate: async () => {
      throw new FutrynError('UNSUPPORTED');
    },
  };
  const tools: ToolPort = {
    descriptors: () => [{name: 'read', description: 'read', inputSchema: {type: 'object'}, capability: 'fs.read'}],
    invoke: async call => ({
      callId: call.id,
      name: call.name,
      status: 'ok',
      content: `BIGOUT-${call.id} ` + 'x'.repeat(options.toolBytes ?? 100),
    }),
  };
  const selection = {accountId: crypto.randomUUID(), modelId: 'fixture'};
  const make = (existing?: {id: string; messages: Message[]}) =>
    new Conversation(selection, model, app.conversations, existing, tools, undefined, undefined, {
      contextLimit: () => options.contextLimit,
      modelCompaction: options.modelCompaction,
      budget: () => options.budget,
      sleep: async () => {},
    });
  const conversation = make();
  const send = async (text: string, signal?: AbortSignal, target: Conversation = conversation) => {
    const events: ModelEvent[] = [];
    for await (const e of target.send(text, signal)) events.push(e);
    return events;
  };
  const receipts = () =>
    (
      app.db.query('select data from turn_receipts where conversation = ? order by revision').all(conversation.id) as {
        data: string;
      }[]
    ).map(r => JSON.parse(r.data));
  const filler = (tag: string) => `${tag} please continue the investigation`;
  return {
    app,
    home,
    requests,
    send,
    receipts,
    filler,
    conversation,
    make,
    model,
    selection,
    summaryCalls: () => summaryCalls,
  };
}

const compacted = (events: ModelEvent[]) =>
  events.filter((e): e is Extract<ModelEvent, {type: 'context.compacted'}> => e.type === 'context.compacted');

/** A 4k usable window leaves room for the summary prompt after a fixture output increment.
 * Each completed fixture reply adds this much real history regardless of host guidance size.
 * Allow one current user request plus rounding headroom; stop at the observed summary, not a
 * fixed round count that accidentally depends on verbose versus compact host instructions.
 */
const AUTO_WINDOW = 4000;
const autoCompactionTurnBound = Math.ceil(AUTO_WINDOW / estimateTokens('lorem ipsum dolor sit amet '.repeat(65))) + 2;
async function reachAutoSummary(h: ReturnType<typeof harness>, signal?: AbortSignal) {
  const seen: ModelEvent[][] = [];
  for (let i = 0; i < autoCompactionTurnBound && !h.summaryCalls(); i++)
    seen.push(await h.send(h.filler(`turn-${i}`), signal));
  expect(h.summaryCalls()).toBe(1);
  return seen;
}

test('auto compaction fires at 85% of the window, keeps recent user messages and the plan, counts usage', async () => {
  const h = harness({contextLimit: AUTO_WINDOW});
  h.app.conversations.savePlan?.(h.conversation.id, {
    items: [{step: 'ship the checkpoint feature', status: 'in_progress'}],
    updatedAt: new Date().toISOString(),
  });
  const seen = await reachAutoSummary(h);
  const events = seen.flat();
  const [event] = compacted(events);
  expect(event).toBeDefined();
  expect(event).toMatchObject({trigger: 'auto', strategy: 'model'});
  expect(event!.tokensAfter).toBeLessThan(event!.tokensBefore);
  expect(event!.tokensBefore).toBeGreaterThanOrEqual(AUTO_WINDOW * 0.85);
  expect(h.summaryCalls()).toBe(1);

  // The request that follows the summary sees the handoff, the retained user messages and the plan.
  const index = h.requests.findIndex(isSummary);
  const next = h.requests[index + 1]!;
  const text = next.messages.map(m => m.content).join('\n');
  expect(text).toContain(SUMMARY_PREFIX);
  expect(text).toContain('SUMMARY-BODY-1');
  expect(text).toContain('ship the checkpoint feature');
  for (let i = 0; i < seen.length; i++) expect(text).toContain(`turn-${i} please`);
  // The summarization request carried the whole visible history; it ends with the checkpoint prompt.
  expect(h.requests[index]!.messages.length).toBeGreaterThan(3);
  expect(h.requests[index]!.tools).toEqual([]);

  // The checkpoint is durable; the journal history is intact.
  const recovered = h.app.conversations.recover(h.conversation.id);
  expect(recovered.compaction).toMatchObject({strategy: 'model'});
  expect(recovered.messages.filter(m => m.role === 'user')).toHaveLength(seen.length);

  // The compaction call's usage is counted in the turn that paid for it.
  const turn = h.receipts().find(r => (r.usage?.inputTokens ?? 0) >= SUMMARY_USAGE.inputTokens!);
  expect(turn).toBeDefined();
  expect(turn.usage.inputTokens).toBeGreaterThanOrEqual(1000 + 10);
});

test('no compaction below the threshold', async () => {
  const h = harness({contextLimit: 100_000});
  for (let i = 0; i < 4; i++) expect(compacted(await h.send(h.filler(`t${i}`)))).toHaveLength(0);
  expect(h.summaryCalls()).toBe(0);
});

test('model compaction can be disabled; the excerpt checkpoint still applies', async () => {
  const h = harness({contextLimit: 4000, modelCompaction: false});
  const events: ModelEvent[] = [];
  for (let i = 0; i < 8; i++) events.push(...(await h.send(h.filler(`t${i}`))));
  expect(h.summaryCalls()).toBe(0);
  expect(compacted(events).map(e => e.strategy)).toContain('excerpt');
});

test('retention keeps the newest user messages within 20k tokens and truncates the oldest that overflows', async () => {
  const {retainRecentUserMessages} = await import('../../packages/core/src/context/model-compaction');
  const big = (tag: string) => ({role: 'user' as const, content: `${tag} ` + 'y'.repeat(30_000)}); // ~10k tokens each
  const kept = retainRecentUserMessages([
    big('A'),
    big('B'),
    big('C'),
    {role: 'assistant', content: 'noise'},
    big('D'),
  ]);
  expect(kept.map(k => k.slice(0, 1))).toEqual(['B', 'C', 'D'].slice(-kept.length));
  expect(estimateTokens(kept)).toBeLessThanOrEqual(COMPACT_USER_MESSAGE_MAX_TOKENS + 100);
  expect(kept.some(k => k.includes('truncated by compaction'))).toBe(true);
  expect(kept.at(-1)!.startsWith('D')).toBe(true);
  expect(retainRecentUserMessages([{role: 'user', content: `${SUMMARY_PREFIX}\nold handoff`}])).toEqual([]);
});

test('a failed model summary falls back to the excerpt checkpoint; the turn still completes', async () => {
  const h = harness({
    contextLimit: 4000,
    brain: request => (isSummary(request) ? new FutrynError('TRANSPORT') : answer(BULK())),
  });
  const events: ModelEvent[] = [];
  for (let i = 0; i < 8; i++) events.push(...(await h.send(h.filler(`t${i}`))));
  const [first] = compacted(events);
  expect(first).toMatchObject({strategy: 'excerpt', fallback: true});
  expect(h.app.conversations.recover(h.conversation.id).compaction?.strategy).toBe('deterministic');
  // One failed attempt per turn at most; never a retry storm inside a turn.
  expect(h.requests.filter(isSummary).length).toBeLessThanOrEqual(8);
  expect(events.filter(e => e.type === 'completed')).toHaveLength(8);
});

test('cancelling during the summary cancels the turn and leaves the durable history and checkpoint untouched', async () => {
  const controller = new AbortController();
  const h = harness({
    contextLimit: AUTO_WINDOW,
    brain: request => {
      if (!isSummary(request)) return answer(BULK());
      controller.abort();
      return new FutrynError('CANCELLED');
    },
  });
  // Every candidate turn carries the signal; the fixture aborts it only when summary starts.
  await expect(reachAutoSummary(h, controller.signal)).rejects.toMatchObject({code: 'CANCELLED'});
  expect(controller.signal.aborted).toBe(true);
  expect(h.summaryCalls()).toBe(1);
  expect(h.requests.some(isSummary)).toBe(true);
  const recovered = h.app.conversations.recover(h.conversation.id);
  expect(recovered.compaction).toBeUndefined();
  expect(recovered.messages.filter(m => m.role === 'user').map(m => m.content)).toContain(h.filler('turn-0'));
});

test('recovery after restart loads the compacted state without another summary call', async () => {
  const h = harness({contextLimit: AUTO_WINDOW});
  await reachAutoSummary(h);
  expect(h.summaryCalls()).toBe(1);
  const stored = h.app.conversations.get(h.conversation.id)!;
  const restarted = h.make({id: h.conversation.id, messages: stored.recovery!.messages});
  const before = h.requests.length;
  await h.send('after restart', undefined, restarted);
  const request = h.requests[before]!;
  expect(isSummary(request)).toBeFalsy();
  const text = request.messages.map(m => m.content).join('\n');
  expect(text).toContain(SUMMARY_PREFIX);
  expect(text).toContain('SUMMARY-BODY-1');
  expect(text).toContain('after restart');
  expect(h.summaryCalls()).toBe(1);
});

test('mid-turn compaction folds tool rounds into the handoff; tool outputs of the span are dropped', async () => {
  let reads = 0;
  const h = harness({
    contextLimit: 4000,
    toolBytes: 2100,
    brain: request => {
      if (isSummary(request)) return answer('SUMMARY-MID', SUMMARY_USAGE);
      if (reads >= 5) return answer('done');
      reads++;
      return [
        {type: 'toolCallComplete', call: {id: `r${reads}`, name: 'read', input: {path: `f${reads}`}}},
        {type: 'usage', usage: usage(10, 5)},
        {type: 'completed', finishReason: 'tool_calls', usage: usage(10, 5)},
      ];
    },
  });
  const events = await h.send('Investigate the docs thoroughly');
  const [event] = compacted(events);
  expect(event).toMatchObject({trigger: 'auto', strategy: 'model'});
  const index = h.requests.findIndex(isSummary);
  expect(JSON.stringify(h.requests[index]!.messages)).toContain('BIGOUT-r1');
  const after = JSON.stringify(h.requests[index + 1]!.messages);
  expect(after).toContain('SUMMARY-MID');
  expect(after).toContain('Investigate the docs thoroughly');
  expect(after).not.toContain('BIGOUT-r1'); // dropped with the summarized span
  expect(events.at(-1)?.type).toBe('completed');
  // Durable journal still holds every tool result.
  const journal = JSON.stringify(h.app.conversations.recover(h.conversation.id).messages);
  expect(journal).toContain('BIGOUT-r1');
});

test('/compact: idle conversation is checkpointed, durable and counted in session usage', async () => {
  const h = harness({contextLimit: 100_000});
  for (let i = 0; i < 3; i++) await h.send(h.filler(`turn-${i}`));
  const usedBefore = h.receipts().reduce((n, r) => n + (r.usage?.inputTokens ?? 0), 0);
  const outcome = await h.conversation.compact('keep the file names');
  expect(outcome).toMatchObject({compacted: true, strategy: 'model'});
  const request = h.requests.find(isSummary)!;
  expect(request.messages.at(-1)!.content).toContain('keep the file names');
  expect(outcome.tokensAfter).toBeLessThan(outcome.tokensBefore);
  expect(h.app.conversations.recover(h.conversation.id).compaction?.strategy).toBe('model');
  const usedAfter = h.receipts().reduce((n, r) => n + (r.usage?.inputTokens ?? 0), 0);
  expect(usedAfter - usedBefore).toBe(SUMMARY_USAGE.inputTokens!);
  // The next turn starts from the compacted state.
  await h.send('continue');
  expect(
    h.requests
      .at(-1)!
      .messages.map(m => m.content)
      .join('\n'),
  ).toContain(SUMMARY_PREFIX);
});

test('/compact with nothing to compact, on model failure and on cancellation', async () => {
  const empty = harness({contextLimit: 100_000});
  expect(await empty.conversation.compact()).toMatchObject({compacted: false, reason: 'empty'});

  const failing = harness({
    contextLimit: 100_000,
    brain: request => (isSummary(request) ? new FutrynError('TRANSPORT') : answer(BULK())),
  });
  for (let i = 0; i < 4; i++) await failing.send(failing.filler(`t${i}`));
  expect(await failing.conversation.compact()).toMatchObject({compacted: true, strategy: 'excerpt', fallback: true});

  const controller = new AbortController();
  const slow = harness({
    contextLimit: 100_000,
    brain: request => {
      if (!isSummary(request)) return answer(BULK());
      controller.abort();
      return new FutrynError('CANCELLED');
    },
  });
  for (let i = 0; i < 4; i++) await slow.send(slow.filler(`t${i}`));
  await expect(slow.conversation.compact(undefined, controller.signal)).rejects.toBeDefined();
  expect(slow.app.conversations.recover(slow.conversation.id).compaction).toBeUndefined();
});

test('/compact is refused while a turn runs', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => (release = resolve));
  const h = harness({contextLimit: 100_000, brain: async () => (await gate, answer('late'))});
  const running = h.send('start');
  while (!h.requests.length) await Bun.sleep(2);
  await expect(h.conversation.compact()).rejects.toMatchObject({code: 'POLICY'});
  release();
  await running;
  expect(h.requests.some(isSummary)).toBe(false);
});

test('/compact is a canonical slash command with an optional argument and a transcript notice', () => {
  const command = SLASH_COMMANDS.find(c => c.command === '/compact')!;
  expect(command).toMatchObject({handler: 'compact', arguments: 'optional'});
  expect(command.unavailable).toBeUndefined();
  expect(command.duringRequest).toBeFalsy(); // the router refuses it while a turn runs
  expect(compactionNotice({strategy: 'model', tokensBefore: 91000, tokensAfter: 4200})).toBe(
    'Context compacted (summarized by the model): ~91,000 -> ~4,200 tokens.',
  );
  expect(compactionNotice({strategy: 'excerpt', tokensBefore: 10, tokensAfter: 5, fallback: true})).toContain(
    'model summary failed',
  );
});

test('summary generation uses its own bounded output reserve and keeps the turn cost cap', async () => {
  const {summarizeWithModel} = await import('../../packages/core/src/context/model-compaction');
  const seen: ModelRequest[] = [];
  const model = {
    async *stream(request: ModelRequest) {
      seen.push(request);
      yield {type: 'textDelta', text: 'summary'} as ModelEvent;
      yield {type: 'completed', finishReason: 'stop', usage: null} as unknown as ModelEvent;
    },
  };
  await summarizeWithModel({
    model: model as never,
    selection: {accountId: 'a', modelId: 'm'} as never,
    visible: [{role: 'user', content: 'hello'}] as never,
    window: 100_000,
    maxEstimatedCostUSD: 0.25,
  });
  expect(seen[0]).toMatchObject({maxOutputTokens: 16_384, maxEstimatedCostUSD: 0.25, tools: []});
});

test('summarizeWithModel caps high reasoningEffort at medium and falls back cleanly on UNSUPPORTED', async () => {
  const {summarizeWithModel} = await import('../../packages/core/src/context/model-compaction');
  const seenHigh: ModelRequest[] = [];
  const acceptMedium: ModelPort = {
    async *stream(request) {
      seenHigh.push(request);
      yield* answer('medium effort handoff', SUMMARY_USAGE);
    },
    generate: async () => {
      throw new FutrynError('UNSUPPORTED');
    },
  };
  await summarizeWithModel({
    model: acceptMedium,
    selection: {accountId: 'a', modelId: 'm'},
    visible: [{role: 'user', content: 'hello'}],
    window: 100_000,
    reasoningEffort: 'high',
  });
  expect(seenHigh.map(r => r.reasoningEffort)).toEqual(['medium']);

  const seenFallback: ModelRequest[] = [];
  const highOnly: ModelPort = {
    async *stream(request) {
      seenFallback.push(request);
      if (request.reasoningEffort === 'medium') throw new FutrynError('UNSUPPORTED');
      yield* answer('fallback high handoff', SUMMARY_USAGE);
    },
    generate: async () => {
      throw new FutrynError('UNSUPPORTED');
    },
  };
  const fallbackResult = await summarizeWithModel({
    model: highOnly,
    selection: {accountId: 'a', modelId: 'm'},
    visible: [{role: 'user', content: 'hello'}],
    window: 100_000,
    reasoningEffort: 'high',
  });
  expect(seenFallback.map(r => r.reasoningEffort)).toEqual(['medium', 'high']);
  expect(fallbackResult.text).toBe('fallback high handoff');

  const seenSupportsOnly: ModelRequest[] = [];
  const noEffortParam: ModelPort = {
    async *stream(request) {
      seenSupportsOnly.push(request);
      if (request.reasoningEffort !== undefined) throw new FutrynError('UNSUPPORTED');
      yield* answer('default effort handoff', SUMMARY_USAGE);
    },
    generate: async () => {
      throw new FutrynError('UNSUPPORTED');
    },
  };
  await summarizeWithModel({
    model: noEffortParam,
    selection: {accountId: 'a', modelId: 'm'},
    visible: [{role: 'user', content: 'hello'}],
    window: 100_000,
    supportsReasoning: true,
  });
  expect(seenSupportsOnly.map(r => r.reasoningEffort)).toEqual(['medium', 'low', undefined]);
});

test('calibrated measured pressure avoids premature tool withdrawal when local ASCII estimate exceeds 85% but provider usage is 55%', async () => {
  const home = mkdtempSync(join(tmpdir(), 'hannes-calibrated-pressure-'));
  const app = startup(home, {vault: memoryVault()});
  cleanup.push(() => {
    app.db.close();
    rmSync(home, {recursive: true, force: true});
  });
  const asciiSource = 'export function compute(value: number): number { return value + 1; }\n';
  const bigFile = asciiSource.repeat(760); // ~52.4 KB (~17.5k local tokens > 85% of 20k)
  const smallFile = asciiSource.repeat(45); // ~3.1 KB (~1k local tokens)
  const requests: ModelRequest[] = [];
  let round = 0;
  const model: ModelPort = {
    async *stream(request) {
      requests.push(request);
      const current = round++;
      if (current === 0) {
        const local0 =
          estimateTokens(request.messages) + estimateTokens(request.tools) + estimateTokens(request.instructions ?? '');
        const measured0 = Math.max(1, Math.round(local0 * 0.62));
        yield {type: 'toolCallComplete', call: {id: 'r1', name: 'read', input: {path: 'big.ts'}}};
        yield {type: 'completed', finishReason: 'tool_calls', usage: usage(measured0, 20)};
        return;
      }
      if (current === 1) {
        yield {type: 'toolCallComplete', call: {id: 'r2', name: 'read', input: {path: 'small.ts'}}};
        yield {type: 'completed', finishReason: 'tool_calls', usage: usage(11_000, 30)}; // 55% of 20_000
        return;
      }
      yield* answer('Completed full ASCII inspection with tools still enabled.', usage(11_600, 40));
    },
    generate: async () => {
      throw new FutrynError('UNSUPPORTED');
    },
  };
  const tools: ToolPort = {
    descriptors: () => [{name: 'read', description: 'read', inputSchema: {type: 'object'}, capability: 'fs.read'}],
    invoke: async call => ({
      callId: call.id,
      name: call.name,
      status: 'ok',
      content: call.id === 'r1' ? bigFile : smallFile,
    }),
  };
  const selection = {accountId: crypto.randomUUID(), modelId: 'fixture'};
  const conversation = new Conversation(selection, model, app.conversations, undefined, tools, undefined, undefined, {
    contextLimit: () => 20_000,
    autoCompact: () => false,
    sleep: async () => {},
  });
  const events: ModelEvent[] = [];
  for await (const event of conversation.send('Inspect large ASCII source files')) events.push(event);
  expect(events.at(-1)).toMatchObject({type: 'completed'});
  expect(requests).toHaveLength(3);
  expect(requests.some(isSummary)).toBe(false);
  expect(hasEnabledTools(requests[1])).toBe(true);
  expect(hasEnabledTools(requests[2])).toBe(true);
  expect(requests[2]!.messages.find(m => m.toolCallId === 'r1')?.content).toBe(bigFile);
  const receipt = app.conversations.get(conversation.id)?.turns?.at(-1);
  expect(receipt?.stopReason).not.toBe('context_window');
});

test('the summarizer drops oversized older exchanges before the newest user request and tool result', async () => {
  const {summarizeWithModel} = await import('../../packages/core/src/context/model-compaction');
  const seen: ModelRequest[] = [];
  const visible: Message[] = [
    {role: 'user', content: 'retained in durable history '.repeat(20_000)},
    {role: 'assistant', content: 'earliest response'},
    {role: 'user', content: 'Keep the newest requirement'},
    {role: 'assistant', content: '', toolCalls: [{id: 'read-latest', name: 'read', input: {path: 'source'}}]},
    {role: 'tool', content: 'newest evidence', toolCallId: 'read-latest', toolName: 'read'},
  ];
  const model: ModelPort = {
    async *stream(request) {
      seen.push(request);
      yield* answer('The latest evidence is available', SUMMARY_USAGE);
    },
    generate: async () => {
      throw new FutrynError('UNSUPPORTED');
    },
  };
  await summarizeWithModel({model, selection: {accountId: 'a', modelId: 'fixture'}, visible, window: 4000});
  expect(seen).toHaveLength(1);
  expect(seen[0]!.messages).toEqual(expect.arrayContaining(visible.slice(2)));
  expect(seen[0]!.messages.some(message => message.content.includes('earliest response'))).toBe(false);
  expect(visible[0]!.content).toContain('retained in durable history');
});

test('87% measured pressure compacts before withdrawing tools and continues investigation', async () => {
  let rounds = 0;
  let offered: string[] = [];
  const h = harness({
    contextLimit: 4000,
    toolBytes: 2100,
    brain: request => {
      if (isSummary(request)) return answer('Reduced investigation handoff', SUMMARY_USAGE);
      if (++rounds > 1) {
        offered = request.tools.map(t => t.name);
        return answer('continued with tools');
      }
      return [
        {type: 'toolCallComplete', call: {id: 'pressure', name: 'read', input: {path: 'source'}}},
        {type: 'completed', finishReason: 'tool_calls', usage: usage(3480, 0)},
      ];
    },
  });
  const events = await h.send('Keep investigating the source');
  expect(offered).toContain('read');
  expect(h.summaryCalls()).toBe(1);
  expect(compacted(events)[0]).toMatchObject({strategy: 'model', tokensBefore: 3480});
  expect(events.at(-1)).toMatchObject({type: 'completed'});
});

test('producer pages are preserved verbatim while the whole request fits', async () => {
  let rounds = 0;
  let page = '';
  const h = harness({
    contextLimit: 100_000,
    toolBytes: 40_000,
    brain: request => {
      if (++rounds > 1) {
        page = request.messages.find(m => m.role === 'tool')!.content;
        return answer('checked the entire page');
      }
      return [
        {type: 'toolCallComplete', call: {id: 'page', name: 'read', input: {path: 'source'}}},
        {type: 'completed', finishReason: 'tool_calls', usage: usage(10, 5)},
      ];
    },
  });
  await h.send('Read this page');
  expect(page).toBe('BIGOUT-page ' + 'x'.repeat(40_000));
  expect(h.summaryCalls()).toBe(0);
});

test.each(['failure', 'no-gain'] as const)('%s summary at 87% is attempted once and finishes honestly', async mode => {
  let rounds = 0;
  const h = harness({
    contextLimit: 4000,
    toolBytes: 700, // Below the truncation threshold so the measured provider count remains relevant.
    brain: request => {
      if (isSummary(request))
        return mode === 'failure' ? new FutrynError('TRANSPORT') : answer('too long '.repeat(1500), SUMMARY_USAGE);
      if (++rounds > 1) return answer('Context is full; investigation remains unfinished');
      return [
        {type: 'toolCallComplete', call: {id: 'full', name: 'read', input: {path: 'source'}}},
        {type: 'completed', finishReason: 'tool_calls', usage: usage(3480, 0)},
      ];
    },
  });
  const events = await h.send('Investigate until the evidence is sufficient');
  expect(h.summaryCalls()).toBe(1);
  expect(hasEnabledTools(h.requests.at(-1))).toBe(false);
  expect(compacted(events)).toHaveLength(0);
  expect(h.receipts().at(-1).stopReason).toBe('context_window');
  expect(h.app.conversations.recover(h.conversation.id).messages.some(m => m.toolCallId === 'full')).toBe(true);
  if (mode === 'no-gain') expect(h.receipts().at(-1).usage.inputTokens).toBe(3480 + 1000 + 10);
});

test('UTF-8 context clipping is bounded and preserves real retrieval references through handoffs', async () => {
  const {truncateToolResults} = await import('../../packages/core/src/context/builder');
  const {assembleHandoff} = await import('../../packages/core/src/context/model-compaction');
  const marker =
    '[tool_output output_id=12345678-1234-1234-1234-123456789abc; use tool_output to retrieve archived evidence]';
  const original: Message = {
    role: 'tool',
    toolName: 'read',
    toolCallId: 'utf8',
    content: 'Tiếng Việt 🐈 '.repeat(5000) + marker,
  };
  const [clipped] = truncateToolResults([original], 1024);
  expect(Buffer.byteLength(clipped!.content)).toBeLessThan(1300);
  expect(clipped!.content).not.toContain('\uFFFD');
  expect(clipped!.content).toContain(marker);
  expect(clipped!.content).toContain('not a complete read');
  expect(assembleHandoff('Model omitted all handles', [original], null)).toContain(marker);
  expect(assembleHandoff('No archive exists', [{...original, content: 'ordinary evidence'}], null)).not.toContain(
    'output_id=',
  );
  expect(original.content).not.toContain('context truncation');
});

test('excerpt checkpoints keep retrieval references from the clipped middle evidence', async () => {
  const {compactHistory, useContextSnapshot} = await import('../../packages/core/src/context/compaction');
  const marker =
    '[tool_output output_id=12345678-1234-1234-1234-123456789abc; use tool_output to retrieve archived evidence]';
  const messages: Message[] = [
    {role: 'user', content: 'first question'},
    {role: 'assistant', content: '', toolCalls: [{id: 'ref', name: 'read', input: {path: 'src'}}]},
    {role: 'tool', toolName: 'read', toolCallId: 'ref', content: 'x'.repeat(5000) + marker},
    {role: 'user', content: 'second question'},
    {role: 'assistant', content: 'answer'},
    {role: 'user', content: 'third question'},
  ];
  const snapshot = await compactHistory(messages, undefined, 10_000);
  expect(snapshot).toBeDefined();
  expect(JSON.stringify(useContextSnapshot(messages, snapshot))).toContain(marker);
});

test('summarizer keeps a complete producer page when it fits including its middle evidence', async () => {
  const {summarizeWithModel} = await import('../../packages/core/src/context/model-compaction');
  const content = 'a'.repeat(20_000) + 'middle evidence Tiếng Việt 🐈' + 'z'.repeat(20_000);
  let supplied = '';
  const model: ModelPort = {
    async *stream(request) {
      supplied = request.messages.find(m => m.role === 'tool')!.content;
      yield* answer('handoff', SUMMARY_USAGE);
    },
    generate: async () => {
      throw new FutrynError('UNSUPPORTED');
    },
  };
  await summarizeWithModel({
    model,
    selection: {accountId: 'a', modelId: 'fixture'},
    visible: [
      {role: 'assistant', content: '', toolCalls: [{id: 'page', name: 'read', input: {path: 'source'}}]},
      {role: 'tool', toolName: 'read', toolCallId: 'page', content},
    ],
    window: 100_000,
  });
  expect(supplied).toBe(content);
});

test('mid-turn handoff keeps a small newest evidence round paired and the current user request', async () => {
  let rounds = 0;
  const h = harness({
    contextLimit: 4000,
    toolBytes: 300,
    brain: request => {
      if (isSummary(request)) return answer('Compact older evidence', SUMMARY_USAGE);
      if (++rounds === 1) return answer('older evidence '.repeat(200));
      if (rounds > 2) return answer('done');
      return [
        {type: 'toolCallComplete', call: {id: 'newest', name: 'read', input: {path: 'latest'}}},
        {type: 'completed', finishReason: 'tool_calls', usage: usage(3480, 0)},
      ];
    },
  });
  await h.send('Earlier investigation');
  await h.send('Keep the latest evidence and continue');
  const next = h.requests[h.requests.findIndex(isSummary) + 1]!;
  expect(next.messages.some(m => m.role === 'user' && m.content === 'Keep the latest evidence and continue')).toBe(
    true,
  );
  const result = next.messages.findIndex(m => m.role === 'tool' && m.toolCallId === 'newest');
  expect(result).toBeGreaterThan(0);
  expect(next.messages[result - 1]!.toolCalls?.map(c => c.id)).toContain('newest');
  expect(next.messages[result]!.content).toContain('BIGOUT-newest');
  expect(next.tools.map(t => t.name)).toContain('read');
});

test('SDK Auto-compact OFF skips automatic checkpoints under pressure and keeps manual /compact', async () => {
  const home = mkdtempSync(join(tmpdir(), 'cosmew-auto-compact-'));
  const workspace = join(home, 'workspace');
  mkdirSync(workspace);
  writeFileSync(join(workspace, 'note.txt'), 'fixture read');
  const window = 16_000;
  const pressure = window * 0.9;
  let summaries = 0;
  let reportPressure = false;
  const app = startup(home, {
    vault: memoryVault(),
    offline: true,
    fetch: (async (_url, init) => {
      if (!init?.body) return Response.json({data: [{id: 'fixture-model'}]});
      const body = JSON.parse(String(init.body)) as {messages: Message[]};
      const summary = isSummary({messages: body.messages} as ModelRequest);
      if (summary) summaries++;
      const base = {id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture-model'};
      const pressured = reportPressure && !summary;
      if (pressured) reportPressure = false;
      const delta = pressured
        ? {
            tool_calls: [
              {
                index: 0,
                id: 'pressure',
                type: 'function',
                function: {name: 'read', arguments: JSON.stringify({path: 'note.txt'})},
              },
            ],
          }
        : {role: 'assistant', content: summary ? 'Fixture handoff' : BULK()};
      const events = [
        {...base, choices: [{index: 0, delta, finish_reason: null}]},
        {
          ...base,
          choices: [{index: 0, delta: {}, finish_reason: pressured ? 'tool_calls' : 'stop'}],
          usage: {
            prompt_tokens: pressured ? pressure : 1000,
            completion_tokens: pressured ? 0 : 10,
            total_tokens: pressured ? pressure : 1010,
          },
        },
      ];
      return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n', {
        headers: {'content-type': 'text/event-stream'},
      });
    }) as typeof fetch,
  });
  cleanup.push(() => {
    app.db.close();
    rmSync(home, {recursive: true, force: true});
  });
  app.registry.add({
    id: 'compaction-fixture',
    name: 'Compaction fixture',
    baseURL: 'https://api.example.test/v1',
    protocol: 'chat',
    auth: 'none',
    catalog: 'openai',
    metadataVersion: 1,
    streamUsage: true,
  });
  const account = await app.accounts.add('compaction-fixture', 'Fixture', {kind: 'none'});
  const client = app.createFutrynClient(workspace);
  await client.discoverModels();
  app.catalog(account).enrichModelsDev({'compaction-fixture': {models: {'fixture-model': {limit: {context: window}}}}});
  client.selectModel('fixture-model');
  const liveEstimates: number[] = [];
  const send = async (input: string) => {
    const events: ModelEvent[] = [];
    for await (const event of client.sendMessage(input)) {
      events.push(event);
      if (event.type === 'started') {
        const context = client.context();
        expect(context.estimateSource).toBe('prepared');
        liveEstimates.push(context.estimateTokens);
      }
    }
    return events;
  };
  client.setToolsEnabled(true);
  await send('First request');
  await send('Continue the fixture');
  client.updateUserPreferences({autoCompact: false});
  reportPressure = true;
  const events = await send('Read the fixture before answering');
  expect(events.some(event => event.type === 'toolResult')).toBe(true);
  expect(compacted(events)).toHaveLength(0);
  expect(summaries).toBe(0);
  const before = client.context('Continue from the handoff');
  expect(await client.compact()).toMatchObject({compacted: true, strategy: 'model'});
  expect(client.context('Continue from the handoff').estimateTokens).toBeLessThan(before.estimateTokens);
  expect(summaries).toBe(1);

  client.updateUserPreferences({autoCompact: true});
  reportPressure = true;
  const reenabled = await send('Read again with auto-compaction enabled');
  expect(compacted(reenabled)[0]).toMatchObject({trigger: 'auto', tokensBefore: pressure});
  const journal = app.conversations.get(client.activeSession()!.id)?.recovery?.turns.at(-1)?.events ?? [];
  const requests = journal.flatMap(({data}) => (data.type === 'model.requested' ? [data.context?.estimateTokens] : []));
  expect(requests).toEqual(liveEstimates.slice(-2));
  expect(summaries).toBe(2);
});

test.each(['length', 'empty', 'stream-error', 'cancelled', 'success'] as const)(
  '/compact retains reported usage exactly once for %s, including after reopening SQLite',
  async mode => {
    const {attributeUsage} = await import('@cosmew/contracts');
    const {openPrivateDatabase, SqliteConversations} = await import('@cosmew/persistence');
    const source = {providerId: 'fixture-provider', accountId: crypto.randomUUID(), modelId: 'actual-summary-model'};
    const billed = attributeUsage({...SUMMARY_USAGE, costUSD: 0.123}, source);
    const controller = new AbortController();
    const h = harness({contextLimit: 100_000});
    for (let i = 0; i < 4; i++) await h.send(h.filler(`paid-${i}`));
    const original = h.model.stream;
    h.model.stream = async function* (request, signal) {
      if (!isSummary(request)) return yield* original(request, signal);
      yield {type: 'textDelta', text: mode === 'empty' ? '  ' : 'INVALID-OR-VALID-SUMMARY'};
      yield {type: 'usage', usage: billed};
      yield {type: 'usage', usage: billed};
      if (mode === 'stream-error') throw new FutrynError('TRANSPORT');
      if (mode === 'cancelled') {
        controller.abort();
        signal?.throwIfAborted();
      }
      yield {type: 'completed', finishReason: mode === 'length' ? 'length' : 'stop', usage: billed};
    };
    if (mode === 'cancelled') await expect(h.conversation.compact(undefined, controller.signal)).rejects.toBeDefined();
    else {
      const outcome = await h.conversation.compact();
      expect(outcome.usage?.inputTokens).toBe(1000);
      expect(outcome.strategy).toBe(mode === 'success' ? 'model' : 'excerpt');
    }
    const saved = h.app.conversations.get(h.conversation.id)!;
    const summary = saved.turns!.at(-1)!.usage!;
    expect(saved.turns!.reduce((n, r) => n + (r.usage?.inputTokens ?? 0), 0)).toBe(1040);
    expect(summary.breakdown?.find(b => b.providerId === source.providerId)?.costUSD).toBe(0.123);
    expect(summary.breakdown?.find(b => b.providerId === source.providerId)).toMatchObject({
      ...source,
      sessionId: h.conversation.id,
      inputTokens: 1000,
      outputTokens: 100,
      costUSD: 0.123,
    });
    const checkpoint = h.app.conversations.recover(h.conversation.id).compaction;
    if (mode === 'cancelled') expect(checkpoint).toBeUndefined();
    else if (mode !== 'success') expect(checkpoint?.summary).not.toContain('INVALID-OR-VALID-SUMMARY');
    // Separate connection exercises the persisted receipt, rather than the in-memory Conversation.
    const reopened = openPrivateDatabase(h.home);
    try {
      const store = new SqliteConversations(reopened);
      expect(store.get(h.conversation.id)!.turns!.at(-1)!.usage).toEqual(summary);
    } finally {
      reopened.close();
    }
  },
);

test.each(['length', 'empty', 'stream-error', 'cancelled'] as const)(
  'automatic compaction retains billed usage on %s in its durable turn receipt',
  async mode => {
    const controller = new AbortController();
    const h = harness({contextLimit: AUTO_WINDOW});
    const original = h.model.stream;
    let summaries = 0;
    h.model.stream = async function* (request, signal) {
      if (!isSummary(request)) return yield* original(request, signal);
      summaries++;
      yield {type: 'textDelta', text: mode === 'empty' ? '' : 'INVALID-HANDOFF'};
      yield {type: 'usage', usage: {...SUMMARY_USAGE, costUSD: 0.123}};
      if (mode === 'stream-error') throw new FutrynError('TRANSPORT');
      if (mode === 'cancelled') {
        controller.abort();
        signal?.throwIfAborted();
      }
      yield {
        type: 'completed',
        finishReason: mode === 'length' ? 'length' : 'stop',
        usage: {...SUMMARY_USAGE, costUSD: 0.123},
      };
    };
    for (let i = 0; i < autoCompactionTurnBound && !summaries; i++) {
      if (mode === 'cancelled') {
        try {
          await h.send(h.filler(`auto-paid-${i}`), controller.signal);
        } catch (error) {
          if (!controller.signal.aborted) throw error;
        }
      } else await h.send(h.filler(`auto-paid-${i}`));
    }
    expect(summaries).toBe(1);
    const receipt = h.receipts().at(-1)!;
    expect(receipt.usage.inputTokens).toBe(mode === 'cancelled' ? 1000 : 1010);
    expect(receipt.usage.breakdown?.find((b: Usage) => b.costUSD === 0.123)).toBeDefined();
    expect(JSON.stringify(h.app.conversations.recover(h.conversation.id).compaction) ?? '').not.toContain(
      'INVALID-HANDOFF',
    );
  },
);

test.each(['length', 'stream-error', 'cancelled', 'success'] as const)(
  'rewind records %s billing before fork publication, once, with source attribution',
  async mode => {
    const {summarizeCheckpointSpan} = await import('@cosmew/core');
    const {attributeUsage} = await import('@cosmew/contracts');
    const {accountModelUsage} = await import('../../apps/cli/src/bootstrap/usage-model');
    const h = harness({contextLimit: 100_000});
    await h.send('original request');
    const controller = new AbortController();
    const source = {providerId: 'rewind-fixture', accountId: crypto.randomUUID(), modelId: 'actual-rewind-model'};
    const billed = attributeUsage({...SUMMARY_USAGE, costUSD: 0.123}, source);
    const model: ModelPort = {
      generate: async () => {
        throw new FutrynError('UNSUPPORTED');
      },
      async *stream(_request, signal) {
        yield {type: 'textDelta', text: 'POTENTIALLY-INVALID-REWIND'};
        yield {type: 'usage', usage: billed};
        yield {type: 'usage', usage: billed};
        if (mode === 'stream-error') throw new FutrynError('TRANSPORT');
        if (mode === 'cancelled') {
          controller.abort();
          signal?.throwIfAborted();
        }
        yield {type: 'completed', finishReason: mode === 'length' ? 'length' : 'stop', usage: billed};
      },
    };
    const run = summarizeCheckpointSpan({
      model: accountModelUsage(model, u =>
        h.app.conversations.addUsage(h.conversation.id, attributeUsage(u, {sessionId: h.conversation.id})),
      ),
      selection: h.selection,
      messages: h.app.conversations.recover(h.conversation.id).messages,
      window: 100_000,
      signal: controller.signal,
    });
    if (mode === 'cancelled') await expect(run).rejects.toBeDefined();
    else {
      const summary = await run;
      expect(summary.strategy).toBe(mode === 'success' ? 'model' : 'excerpt');
      expect(summary.usage?.inputTokens).toBe(1000);
      if (mode !== 'success') expect(summary.message.content).not.toContain('POTENTIALLY-INVALID-REWIND');
    }
    const saved = h.app.conversations.get(h.conversation.id)!;
    expect(saved.turns!.at(-1)!.usage!.inputTokens).toBe(1010);
    expect(saved.turns!.at(-1)!.usage!.breakdown?.find(b => b.providerId === source.providerId)).toMatchObject({
      ...source,
      sessionId: h.conversation.id,
      inputTokens: 1000,
      costUSD: 0.123,
    });
    expect(h.app.conversations.recover(h.conversation.id).compaction).toBeUndefined();
  },
);

test.each(['tokens', 'cost'] as const)(
  'failed compaction billing exhausts the %s work budget before more tools',
  async kind => {
    const h = harness({contextLimit: AUTO_WINDOW, budget: kind === 'tokens' ? {maxTokens: 1000} : {maxCostUSD: 0.1}});
    const original = h.model.stream;
    let summaries = 0;
    h.model.stream = async function* (request, signal) {
      if (!isSummary(request)) return yield* original(request, signal);
      summaries++;
      yield {type: 'usage', usage: {...SUMMARY_USAGE, costUSD: 0.123}};
      throw new FutrynError('TRANSPORT');
    };
    for (let i = 0; i < autoCompactionTurnBound && !summaries; i++) await h.send(h.filler(`budget-${i}`));
    expect(summaries).toBe(1);
    expect(hasEnabledTools(h.requests.at(-1))).toBe(false);
    expect(h.receipts().at(-1)!.stopReason).toBe(kind === 'tokens' ? 'budget_tokens' : 'budget_cost');
  },
);

test('compaction cannot publish a fallback when recording reported billing fails', async () => {
  const h = harness({contextLimit: 100_000});
  for (let i = 0; i < 4; i++) await h.send(h.filler(`storage-${i}`));
  h.app.conversations.addUsage = () => {
    throw new FutrynError('STORAGE');
  };
  await expect(h.conversation.compact()).rejects.toMatchObject({code: 'STORAGE'});
  expect(h.app.conversations.recover(h.conversation.id).compaction).toBeUndefined();
});

test('known failed-summary cost exhausts the budget even when earlier round pricing is unknown', async () => {
  let round = 0;
  const h = harness({
    contextLimit: AUTO_WINDOW,
    budget: {maxCostUSD: 0.1},
    brain: request => {
      if (isSummary(request))
        return answer('length-cut', {...SUMMARY_USAGE, costUSD: 0.123}).map(e =>
          e.type === 'completed' ? {...e, finishReason: 'length'} : e,
        );
      if (++round > 1) return answer('Budget is exhausted');
      return [
        {type: 'toolCallComplete', call: {id: 'pressure-cost', name: 'read', input: {path: 'source'}}},
        {type: 'completed', finishReason: 'tool_calls', usage: usage(3480, 0)},
      ];
    },
  });
  await h.send('Investigate within the cost budget');
  expect(h.summaryCalls()).toBe(1);
  expect(hasEnabledTools(h.requests.at(-1))).toBe(false);
  const receipt = h.receipts().at(-1)!;
  expect(receipt.usage.costUSD).toBeNull();
  expect(receipt.stopReason).toBe('budget_cost');
});

const SMALL_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function setupMediaCompactionStore(prefix: string) {
  const {openPrivateDatabase, SqliteConversations} = await import('@cosmew/persistence');
  const home = mkdtempSync(join(tmpdir(), prefix));
  const db = openPrivateDatabase(home);
  cleanup.push(() => {
    db.close();
    rmSync(home, {recursive: true, force: true});
  });
  return {home, db, store: new SqliteConversations(db)};
}

test('evicting tool_attachments past MAX_SESSION_ATTACHMENT_BYTES preserves compaction snapshot across reload, turn and fork', async () => {
  const {store} = await setupMediaCompactionStore('hannes-attach-evict-');
  const selection = {accountId: crypto.randomUUID(), modelId: 'fixture'};
  // 18 MiB decoded per call (< 20 MiB single-attachment cap); 4 calls = 72 MiB > 64 MiB session cap.
  const largePng = 'A'.repeat(24 * 1024 * 1024);
  let evictIndex = 0;
  const attachmentsByPath: Record<string, string> = {
    'small.png': SMALL_PNG,
    'large.png': largePng,
  };
  const tools: ToolPort = {
    descriptors: () => [{name: 'read', description: 'read', inputSchema: {type: 'object'}, capability: 'fs.read'}],
    invoke: async call => {
      const path = String((call.input as {path?: string}).path ?? 'small.png');
      return {
        callId: call.id,
        name: call.name,
        status: 'ok',
        content: `read ${path}`,
        attachments: [{mime: 'image/png', data: attachmentsByPath[path] ?? SMALL_PNG, name: path}],
      };
    },
  };
  const model: ModelPort = {
    async *stream(request) {
      if (isSummary(request)) {
        yield* answer('SUMMARY-WITH-MEDIA', SUMMARY_USAGE);
        return;
      }
      const last = request.messages.at(-1);
      if (last?.role === 'tool') {
        yield* answer('acknowledged tool attachment');
        return;
      }
      if (last?.role === 'user' && last.content === 'read small image') {
        yield {type: 'toolCallComplete', call: {id: 'old-img-call', name: 'read', input: {path: 'small.png'}}};
        yield {type: 'usage', usage: usage(10, 5)};
        yield {type: 'completed', finishReason: 'tool_calls', usage: usage(10, 5)};
        return;
      }
      if (last?.role === 'user' && last.content.startsWith('evict-')) {
        yield {
          type: 'toolCallComplete',
          call: {id: `evict-call-${evictIndex++}`, name: 'read', input: {path: 'large.png'}},
        };
        yield {type: 'usage', usage: usage(10, 5)};
        yield {type: 'completed', finishReason: 'tool_calls', usage: usage(10, 5)};
        return;
      }
      yield* answer('plain reply');
    },
    generate: async () => {
      throw new FutrynError('UNSUPPORTED');
    },
  };
  const sendTurn = async (target: Conversation, text: string) => {
    const events: ModelEvent[] = [];
    for await (const e of target.send(text)) events.push(e);
    return events;
  };
  const conv = new Conversation(selection, model, store, undefined, tools, undefined, undefined, {
    contextLimit: () => 1_000_000,
    sleep: async () => {},
  });
  await sendTurn(conv, 'read small image');
  await sendTurn(conv, 'turn before compaction');

  const outcome = await conv.compact();
  expect(outcome).toMatchObject({compacted: true, strategy: 'model'});
  const snapshot = store.recover(conv.id).compaction!;
  expect(snapshot).toBeDefined();
  const oldToolIndex = store.recover(conv.id).messages.findIndex(m => m.toolCallId === 'old-img-call');
  expect(oldToolIndex).toBeGreaterThanOrEqual(0);
  expect(oldToolIndex).toBeLessThan(snapshot.throughRevision);
  expect(store.recover(conv.id).messages[oldToolIndex]?.attachments).toHaveLength(1);

  for (let i = 0; i < 4; i++) await sendTurn(conv, `evict-${i}`);
  expect(store.recover(conv.id).messages[oldToolIndex]?.attachments).toBeUndefined();

  const recovered = store.recover(conv.id);
  const reopened = new Conversation(
    selection,
    model,
    store,
    {id: conv.id, messages: recovered.messages},
    tools,
    undefined,
    undefined,
    {contextLimit: () => 1_000_000, sleep: async () => {}},
  );
  expect(reopened.previewContext(undefined, 0).messages).toBeGreaterThan(0);
  const afterEvict = await sendTurn(reopened, 'follow-up after eviction');
  expect(afterEvict.at(-1)).toMatchObject({type: 'completed'});

  const forked = store.fork(conv.id, selection);
  expect(store.recover(forked.id).compaction).toEqual(snapshot);
  const forkedConv = new Conversation(selection, model, store, {id: forked.id, messages: forked.messages}, tools);
  expect(forkedConv.previewContext(undefined, 0).messages).toBeGreaterThan(0);
}, 30_000);

test('ephemeral user image attachments before compaction do not break recovery after reload', async () => {
  const {compactHistory, useContextSnapshot} = await import('../../packages/core/src/context/compaction');
  const {modelSnapshot} = await import('../../packages/core/src/context/model-compaction');
  const {store} = await setupMediaCompactionStore('hannes-user-attach-');
  const selection = {accountId: crypto.randomUUID(), modelId: 'fixture'};
  const model: ModelPort = {
    async *stream() {
      yield* answer('ok');
    },
    generate: async () => {
      throw new FutrynError('UNSUPPORTED');
    },
  };
  const conv = new Conversation(selection, model, store, undefined, undefined, undefined, undefined, {
    contextLimit: () => 100_000,
    sleep: async () => {},
  });
  for await (const _ of conv.send('describe screenshot', undefined, undefined, undefined, undefined, undefined, [
    {mime: 'image/png', data: SMALL_PNG, name: 'screen.png'},
  ])) {
    /* consume */
  }
  for await (const _ of conv.send('turn 2')) {
    /* consume */
  }
  for await (const _ of conv.send('turn 3')) {
    /* consume */
  }

  const recovered = store.recover(conv.id);
  expect(recovered.messages[0]?.attachments).toBeUndefined();
  const inMemoryWithUserAttachment: Message[] = recovered.messages.map((m, idx) =>
    idx === 0 ? {...m, attachments: [{mime: 'image/png', data: SMALL_PNG, name: 'screen.png'}]} : m,
  );

  const excerptSnapshot = await compactHistory(inMemoryWithUserAttachment, undefined, 100_000);
  expect(excerptSnapshot).toBeDefined();
  expect(useContextSnapshot(recovered.messages, excerptSnapshot).length).toBeGreaterThan(0);

  const durableModelSnapshot = modelSnapshot(inMemoryWithUserAttachment, 'Handoff with user image', ['turn 3']);
  store.saveContextSnapshot(conv.id, durableModelSnapshot);
  const reloaded = store.recover(conv.id);
  const restarted = new Conversation(selection, model, store, {id: conv.id, messages: reloaded.messages});
  expect(restarted.previewContext(undefined, 0).messages).toBeGreaterThan(0);
  const events: ModelEvent[] = [];
  for await (const e of restarted.send('continue after reload')) events.push(e);
  expect(events.at(-1)).toMatchObject({type: 'completed'});
});

test('legacy snapshots with attachment-inclusive hashes remain valid and tampering still throws STORAGE', async () => {
  const {contextHash, snapshotSourceHash} = await import('../../packages/core/src/context/builder');
  const {useContextSnapshot} = await import('../../packages/core/src/context/compaction');
  const {modelSnapshot} = await import('../../packages/core/src/context/model-compaction');
  const {store} = await setupMediaCompactionStore('hannes-legacy-tamper-');
  const selection = {accountId: crypto.randomUUID(), modelId: 'fixture'};
  const id = store.create(selection);
  store.append(id, {role: 'user', content: 'inspect chart'}, 'committed');
  store.append(
    id,
    {role: 'assistant', content: '', toolCalls: [{id: 'legacy-call', name: 'read', input: {path: 'chart.png'}}]},
    'committed',
  );
  store.append(id, {role: 'tool', content: 'chart summary', toolCallId: 'legacy-call', toolName: 'read'}, 'committed');
  store.append(id, {role: 'assistant', content: 'looks good'}, 'committed');
  store.append(id, {role: 'user', content: 'next question'}, 'committed');
  store.saveAttachments(id, 'legacy-call', [{mime: 'image/png', data: SMALL_PNG, name: 'chart.png'}]);

  const recovered = store.recover(id);
  const throughRevision = 4;
  const prefix = recovered.messages.slice(0, throughRevision);
  expect(prefix[2]?.attachments).toHaveLength(1);

  const legacySnapshot = {
    version: 1 as const,
    throughRevision,
    sourceHash: contextHash(prefix),
    createdAt: new Date().toISOString(),
    strategy: 'model' as const,
    summary: 'legacy handoff',
    retainedUserRequests: ['inspect chart'],
  };
  store.saveContextSnapshot(id, legacySnapshot);

  expect(useContextSnapshot(recovered.messages, legacySnapshot).length).toBeGreaterThan(0);
  const forked = store.fork(id, selection);
  const expectedDurableHash = snapshotSourceHash(prefix);
  const forkedCompaction = store.recover(forked.id).compaction;
  expect(forkedCompaction).toBeDefined();
  expect(forkedCompaction!.sourceHash).toBe(expectedDurableHash);

  const durableSnapshot = modelSnapshot(prefix, 'durable handoff', ['inspect chart']);
  const tamperedContent = recovered.messages.map((m, i) => (i === 0 ? {...m, content: 'tampered'} : m));
  const tamperedToolId = recovered.messages.map((m, i) => (i === 2 ? {...m, toolCallId: 'tampered-id'} : m));
  const expectStorageError = (fn: () => unknown) => {
    try {
      fn();
      expect.unreachable('expected FutrynError(STORAGE)');
    } catch (error) {
      expect(error).toBeInstanceOf(FutrynError);
      expect((error as FutrynError).code).toBe('STORAGE');
    }
  };
  expectStorageError(() => useContextSnapshot(tamperedContent, durableSnapshot));
  expectStorageError(() => useContextSnapshot(tamperedToolId, durableSnapshot));
  expectStorageError(() => useContextSnapshot(tamperedContent, legacySnapshot));
  expectStorageError(() => useContextSnapshot(tamperedToolId, legacySnapshot));
});
