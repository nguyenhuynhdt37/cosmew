import {afterEach, beforeEach, expect, test} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  SAMPLED_PROMPT,
  type Message,
  type ModelEvent,
  type ModelPort,
  type ModelRequest,
  type SampledPromptEvent,
  type ToolDescriptor,
  type ToolPort,
} from '@cosmew/contracts';
import {COMPACTION_PROMPT, Conversation} from '@cosmew/core';
import {openPrivateDatabase, SqliteConversations} from '@cosmew/persistence';
import {
  MAX_ANCHORED_NOTICES,
  MAX_TOOL_PROJECTIONS,
  SessionProjections,
  interleavePriorNotices,
  messageAnchorHash,
  recordTurnAnchoredNotices,
} from '../../packages/core/src/agent/projector/session-projections';
import {deriveContinuationLedger} from '../../packages/core/src/context/continuation-ledger';

const FLAG_KEYS = ['COSMEW_OPT_CACHE_PRUNE', 'COSMEW_OPT_PRUNE_RECALL', 'COSMEW_OPT_OUTPUT_FOLD'] as const;
let savedFlags: (string | undefined)[] = [];
const cleanups: (() => void)[] = [];

beforeEach(() => {
  savedFlags = FLAG_KEYS.map(key => process.env[key]);
});

afterEach(() => {
  for (const [index, key] of FLAG_KEYS.entries()) {
    const prev = savedFlags[index];
    if (prev === undefined) delete process.env[key];
    else process.env[key] = prev;
  }
  for (const clean of cleanups.splice(0).reverse()) clean();
});

const ECONOMICS = {readRate: 0.1, writeRate: 1.25, ttlMs: 300_000};
const ARCHIVE_ID_1 = '11111111-1111-4111-8111-111111111111';
const ARCHIVE_ID_2 = '22222222-2222-4222-8222-222222222222';
const ARCHIVE_REF = (id: string) => `[tool_output output_id=${id}; use tool_output to retrieve archived evidence]`;

const descriptor = (name: string, capability: ToolDescriptor['capability'] = 'fs.read'): ToolDescriptor => ({
  name,
  capability,
  description: name,
  inputSchema: {type: 'object'},
});

function createDbStore() {
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-cross-turn-prune-'));
  const db = openPrivateDatabase(dir);
  cleanups.push(() => {
    db.close();
    rmSync(dir, {recursive: true, force: true});
  });
  return {dir, db, store: new SqliteConversations(db)};
}

async function sendAndDrain(conversation: Conversation, content: string, signal?: AbortSignal): Promise<ModelEvent[]> {
  const events: ModelEvent[] = [];
  for await (const event of conversation.send(content, signal)) events.push(event);
  return events;
}

function numberedPage(needle: string, fillerCount = 700): string {
  return Array.from(
    {length: fillerCount},
    (_, i) =>
      `${String(i + 1).padStart(3)}\t${i + 1 === 12 ? `export function ${needle}() { /* ${needle} */ }` : `// filler line ${i + 1} ${'x'.repeat(30)}`}`,
  ).join('\n');
}

test('Ca 1: Multi-turn sau Cache-Aware Pruning không bị Pruning Rebound, không tỉa lại và giữ stable_append', async () => {
  process.env.COSMEW_OPT_CACHE_PRUNE = 'on';
  process.env.COSMEW_OPT_PRUNE_RECALL = 'off';
  process.env.COSMEW_OPT_OUTPUT_FOLD = 'off';

  const {store} = createDbStore();
  const selection = {accountId: crypto.randomUUID(), modelId: 'cache-fixture'};
  const body = '¿'.repeat(28_000);
  const originalContent = `${body}\n\n${ARCHIVE_REF(ARCHIVE_ID_1)}`;
  const requests: ModelRequest[] = [];
  let turn = 1;
  let roundInTurn = 0;

  const model: ModelPort = {
    async generate() {
      throw new Error('Unexpected generate');
    },
    async *stream(request) {
      requests.push(structuredClone(request));
      const r = roundInTurn++;
      if (turn === 1) {
        if (r < 3) {
          yield {type: 'toolCallComplete', call: {id: `read-${r}`, name: 'read', input: {path: `src/f${r}.ts`}}};
        } else {
          yield {type: 'textDelta', text: 'Turn 1 complete.'};
        }
        const event: SampledPromptEvent = {
          type: 'completed',
          finishReason: r < 3 ? 'tool_calls' : 'stop',
          usage: {inputTokens: 20_500, outputTokens: 10, cacheReadTokens: 10_000, costUSD: null},
          [SAMPLED_PROMPT]: {replay: {...selection, replayReasoning: false}, cache: ECONOMICS},
        };
        yield event;
        return;
      }

      yield {type: 'textDelta', text: 'Turn 2 complete.'};
      const event: SampledPromptEvent = {
        type: 'completed',
        finishReason: 'stop',
        usage: {inputTokens: 12_000, outputTokens: 8, cacheReadTokens: 11_000, costUSD: null},
        [SAMPLED_PROMPT]: {replay: {...selection, replayReasoning: false}, cache: ECONOMICS},
      };
      yield event;
    },
  };

  const tools: ToolPort = {
    descriptors: () => [descriptor('read'), descriptor('tool_output', 'agent.state')],
    outputArchiveAvailable: id => id === ARCHIVE_ID_1,
    async invoke(call) {
      const base = {callId: call.id, name: call.name, status: 'ok' as const};
      if (call.id === 'read-0') return {...base, content: originalContent, evidenceOutputId: ARCHIVE_ID_1};
      return {...base, content: `small output ${call.id}`};
    },
  };

  const conversation = new Conversation(selection, model, store, undefined, tools, undefined, undefined, {
    contextLimit: () => 26_000,
    autoCompact: () => false,
  });

  const t1Events = await sendAndDrain(conversation, 'Turn 1: inspect files');
  expect(t1Events.at(-1)?.type).toBe('completed');
  const turn1LastReq = requests[3]!;
  const turn1Pruned = turn1LastReq.messages.find(m => m.toolCallId === 'read-0')!.content;
  expect(turn1Pruned).toStartWith('[pruned earlier read output');

  turn = 2;
  roundInTurn = 0;
  const t2Events = await sendAndDrain(conversation, 'Turn 2: summarize findings');
  expect(t2Events.at(-1)?.type).toBe('completed');

  const turn2FirstReq = requests[4]!;
  // Không rebound lại nguyên bản gốc ở vòng 0 Turn 2
  expect(turn2FirstReq.messages.find(m => m.toolCallId === 'read-0')?.content).toBe(turn1Pruned);
  // Tiền tố Turn 2 khớp từng byte với toàn bộ request cuối Turn 1 + câu trả lời cuối Turn 1
  expect(turn2FirstReq.messages.slice(0, turn1LastReq.messages.length)).toEqual(turn1LastReq.messages);
  expect(turn2FirstReq.messages[turn1LastReq.messages.length]).toEqual({
    role: 'assistant',
    content: 'Turn 1 complete.',
  });

  const telemetry = conversation.cacheTelemetry();
  expect(telemetry[3]).toMatchObject({
    requestIndex: 3,
    invalidationReason: 'pruned_history',
    pruning: {trigger: 'window_pressure'},
  });
  expect(telemetry[4]).toMatchObject({
    requestIndex: 4,
    round: 0,
    invalidationReason: 'stable_append',
    lcpRatio: 1,
    prefixChanged: false,
  });
  expect(telemetry[4]?.pruning).toBeUndefined();

  // Lịch sử bền vững SQLite vẫn giữ nguyên 100% nội dung gốc
  expect(store.recover(conversation.id).messages.find(m => m.toolCallId === 'read-0')?.content).toBe(originalContent);
});

test('Ca 2: Bảo toàn ledgerFrame và PruneRecall xuyên turn không phát trùng, vẫn recall mục mới phát sinh', async () => {
  process.env.COSMEW_OPT_CACHE_PRUNE = 'on';
  process.env.COSMEW_OPT_PRUNE_RECALL = 'on';
  process.env.COSMEW_OPT_OUTPUT_FOLD = 'off';

  const {store} = createDbStore();
  const selection = {accountId: crypto.randomUUID(), modelId: 'cache-fixture'};
  const page1 = `${numberedPage('computeTotal')}\n\n${ARCHIVE_REF(ARCHIVE_ID_1)}`;
  const page2 = `${numberedPage('computeTax')}\n\n${ARCHIVE_REF(ARCHIVE_ID_2)}`;
  const requests: ModelRequest[] = [];
  let turn = 1;
  let round = 0;

  const model: ModelPort = {
    async generate() {
      throw new Error('Unexpected generate');
    },
    async *stream(request) {
      requests.push(structuredClone(request));
      const r = round++;
      let finishReason: 'tool_calls' | 'stop' = 'tool_calls';
      if (turn === 1) {
        if (r === 0) {
          yield {type: 'toolCallComplete', call: {id: 'read-a', name: 'read', input: {path: 'src/a.ts'}}};
        } else if (r === 1) {
          yield {
            type: 'toolCallComplete',
            call: {id: 'exec-1', name: 'exec_command', input: {cmd: 'bun test src/a.ts'}},
          };
        } else if (r === 2) {
          yield {type: 'toolCallComplete', call: {id: 'edit-a', name: 'edit', input: {path: 'src/a.ts'}}};
        } else if (r === 3) {
          yield {type: 'toolCallComplete', call: {id: 'read-pad-1', name: 'read', input: {path: 'src/pad1.ts'}}};
        } else {
          finishReason = 'stop';
          yield {type: 'textDelta', text: 'Turn 1 ready.'};
        }
      } else if (turn === 2) {
        if (r === 0) {
          yield {type: 'toolCallComplete', call: {id: 'read-c', name: 'read', input: {path: 'src/c.ts'}}};
        } else if (r === 1) {
          yield {type: 'toolCallComplete', call: {id: 'grep-c', name: 'grep', input: {pattern: 'computeTax'}}};
        } else if (r === 2) {
          yield {type: 'toolCallComplete', call: {id: 'read-pad-2', name: 'read', input: {path: 'src/pad2.ts'}}};
        } else {
          finishReason = 'stop';
          yield {type: 'textDelta', text: 'Turn 2 ready.'};
        }
      } else {
        finishReason = 'stop';
        yield {type: 'textDelta', text: 'Turn 3 ready.'};
      }
      const event: SampledPromptEvent = {
        type: 'completed',
        finishReason,
        usage: {inputTokens: 20_500, outputTokens: 8, cacheReadTokens: 10_000, costUSD: null},
        [SAMPLED_PROMPT]: {replay: {...selection, replayReasoning: false}, cache: ECONOMICS},
      };
      yield event;
    },
  };

  const tools: ToolPort = {
    descriptors: () => [
      descriptor('read'),
      descriptor('edit', 'fs.write'),
      descriptor('exec_command', 'process.execute'),
      descriptor('grep'),
      descriptor('tool_output', 'agent.state'),
    ],
    outputArchiveAvailable: id => id === ARCHIVE_ID_1 || id === ARCHIVE_ID_2,
    async invoke(call) {
      const base = {callId: call.id, name: call.name, status: 'ok' as const};
      if (call.id === 'read-a') return {...base, content: page1, evidenceOutputId: ARCHIVE_ID_1};
      if (call.id === 'exec-1') {
        return {
          ...base,
          exitCode: 0,
          content: 'Exit code: 0\nOutput:\nTrace note: at computeTotal (src/a.ts:12:3)',
        };
      }
      if (call.id === 'edit-a') {
        return {...base, content: JSON.stringify({changes: [{path: 'src/a.ts', action: 'update'}]})};
      }
      if (call.id === 'read-c') return {...base, content: page2, evidenceOutputId: ARCHIVE_ID_2};
      if (call.id === 'grep-c') {
        return {...base, content: 'TypeError at computeTax (src/c.ts:12:1)'};
      }
      return {...base, content: 'ok'};
    },
  };

  const conversation = new Conversation(selection, model, store, undefined, tools, undefined, undefined, {
    contextLimit: () => 26_000,
    autoCompact: () => false,
  });

  await sendAndDrain(conversation, 'Check src/a.ts computeTotal');
  const t1Last = requests.at(-1)!;
  expect(t1Last.messages.some(m => m.content.includes('[Cosmew continuation ledger'))).toBe(true);
  expect(t1Last.messages.some(m => m.content.includes('prune recall') && m.content.includes('computeTotal'))).toBe(
    true,
  );

  turn = 2;
  round = 0;
  await sendAndDrain(conversation, 'Inspect computeTax in src/c.ts');
  const t2First = requests[5]!;
  expect(t2First.messages.slice(0, t1Last.messages.length)).toEqual(t1Last.messages);
  const t2Last = requests.at(-1)!;
  // Khung cũ không bị nhân bản, khung recall mới cho computeTax xuất hiện
  expect(t2Last.messages.filter(m => m.content.includes('[Cosmew continuation ledger'))).toHaveLength(1);
  const recallMsgsT2 = t2Last.messages.filter(m => m.content.includes('prune recall'));
  expect(recallMsgsT2).toHaveLength(2);
  expect(recallMsgsT2[0]!.content).toContain('computeTotal');
  expect(recallMsgsT2[1]!.content).toContain('computeTax');
  expect(recallMsgsT2[1]!.content).not.toContain('computeTotal');

  const recovered = store.recover(conversation.id);
  const t2ReqEvents = recovered.turns[1]!.events.filter(e => e.data.type === 'model.requested');
  expect(t2ReqEvents[0]?.data.type === 'model.requested' ? t2ReqEvents[0].data.integrity?.restored : undefined).toBe(0);

  turn = 3;
  round = 0;
  await sendAndDrain(conversation, 'Turn 3: verify prefix');
  const t3First = requests.at(-1)!;
  expect(t3First.messages.slice(0, t2Last.messages.length)).toEqual(t2Last.messages);

  const telemetry = conversation.cacheTelemetry();
  // Round 0 của Turn 2 (index 5) và Turn 3 (index 9) đều giữ stable_append, lcpRatio === 1
  expect(telemetry[5]).toMatchObject({round: 0, invalidationReason: 'stable_append', lcpRatio: 1});
  expect(telemetry[9]).toMatchObject({round: 0, invalidationReason: 'stable_append', lcpRatio: 1});
});

test('Ca 3: Turn-control notice (OUTPUT_CONTINUATION_NOTICE) vẫn rớt khỏi đầu Turn 2 (runtime_notice_drift)', async () => {
  const {store} = createDbStore();
  const selection = {accountId: crypto.randomUUID(), modelId: 'cache-fixture'};
  const requests: ModelRequest[] = [];
  let reqCount = 0;

  const model: ModelPort = {
    async generate() {
      throw new Error('Unexpected generate');
    },
    async *stream(request) {
      requests.push(structuredClone(request));
      const idx = reqCount++;
      yield {type: 'textDelta', text: `Reply ${idx}.`};
      yield {
        type: 'completed',
        finishReason: idx === 0 ? 'length' : 'stop',
        usage: {inputTokens: 20, outputTokens: 5, costUSD: null},
      };
    },
  };

  const conversation = new Conversation(selection, model, store, undefined, {
    descriptors: () => [descriptor('read')],
    async invoke() {
      throw new Error('unexpected');
    },
  });

  await sendAndDrain(conversation, 'Turn 1');
  await sendAndDrain(conversation, 'Turn 2');

  expect(requests[1]!.messages.some(m => m.content.includes('reached its output limit'))).toBe(true);
  expect(requests[2]!.messages.some(m => m.content.includes('reached its output limit'))).toBe(false);
  expect(conversation.cacheTelemetry().map(e => [e.requestIndex, e.round, e.invalidationReason])).toEqual([
    [0, 0, 'initial'],
    [1, 1, 'stable_append'],
    [2, 0, 'runtime_notice_drift'],
  ]);
});

test('Ca 4: Thu hồi khi archive hết hạn và khi toolsWithdrawn chuyển sang true giữa Turn 2', async () => {
  process.env.COSMEW_OPT_CACHE_PRUNE = 'on';
  process.env.COSMEW_OPT_PRUNE_RECALL = 'on';
  process.env.COSMEW_OPT_OUTPUT_FOLD = 'off';

  // Phần 4a: archive hết hạn giữa Turn 1 và Turn 2
  {
    const {store} = createDbStore();
    const selection = {accountId: crypto.randomUUID(), modelId: 'cache-fixture'};
    const page1 = `${numberedPage('computeTotal')}\n\n${ARCHIVE_REF(ARCHIVE_ID_1)}`;
    const requests: ModelRequest[] = [];
    let archiveAlive = true;
    let turn = 1;
    let round = 0;

    const model: ModelPort = {
      async generate() {
        throw new Error('Unexpected generate');
      },
      async *stream(request) {
        requests.push(structuredClone(request));
        const r = round++;
        if (turn === 1 && r < 4) {
          yield {
            type: 'toolCallComplete',
            call: {id: `r-${r}`, name: 'read', input: {path: r === 0 ? 'src/a.ts' : `src/x${r}.ts`}},
          };
          yield {
            type: 'completed',
            finishReason: 'tool_calls',
            usage: {inputTokens: 20_500, outputTokens: 5, cacheReadTokens: 10_000, costUSD: null},
            [SAMPLED_PROMPT]: {replay: {...selection, replayReasoning: false}, cache: ECONOMICS},
          } satisfies SampledPromptEvent;
          return;
        }
        yield {type: 'textDelta', text: 'Done.'};
        yield {
          type: 'completed',
          finishReason: 'stop',
          usage: {inputTokens: 20_500, outputTokens: 5, cacheReadTokens: 10_000, costUSD: null},
          [SAMPLED_PROMPT]: {replay: {...selection, replayReasoning: false}, cache: ECONOMICS},
        } satisfies SampledPromptEvent;
      },
    };

    const tools: ToolPort = {
      descriptors: () => [descriptor('read'), descriptor('tool_output', 'agent.state')],
      outputArchiveAvailable: id => archiveAlive && id === ARCHIVE_ID_1,
      async invoke(call) {
        const base = {callId: call.id, name: call.name, status: 'ok' as const};
        if (call.id === 'r-0') return {...base, content: page1, evidenceOutputId: ARCHIVE_ID_1};
        if (call.id === 'r-1') return {...base, content: 'TypeError: at computeTotal (src/a.ts:12:3)'};
        return {...base, content: 'ok'};
      },
    };

    const conv = new Conversation(selection, model, store, undefined, tools, undefined, undefined, {
      contextLimit: () => 26_000,
      autoCompact: () => false,
    });
    await sendAndDrain(conv, 'Fix computeTotal');
    expect(requests.at(-1)!.messages.some(m => m.content.includes('prune recall'))).toBe(true);

    archiveAlive = false;
    turn = 2;
    round = 0;
    await sendAndDrain(conv, 'Continue after expiry');
    const t2Req = requests.at(-1)!;
    // Khôi phục bản gốc của r-0 và bỏ qua khung PruneRecall phụ thuộc archive đã hết hạn
    expect(t2Req.messages.find(m => m.toolCallId === 'r-0')?.content).toBe(page1);
    expect(t2Req.messages.some(m => m.content.includes('prune recall'))).toBe(false);
  }

  // Phần 4b: toolsWithdrawn chuyển sang true sau enforceContextBudgetAndReserve ở Turn 2
  {
    const {store} = createDbStore();
    const selection = {accountId: crypto.randomUUID(), modelId: 'cache-fixture'};
    const page1 = `${numberedPage('computeTotal')}\n\n${ARCHIVE_REF(ARCHIVE_ID_1)}`;
    const requests: ModelRequest[] = [];
    let turn = 1;
    let round = 0;

    const model: ModelPort = {
      async generate() {
        throw new Error('Unexpected generate');
      },
      async *stream(request) {
        requests.push(structuredClone(request));
        const r = round++;
        if (turn === 1 && r < 4) {
          yield {
            type: 'toolCallComplete',
            call: {id: `r-${r}`, name: 'read', input: {path: r === 0 ? 'src/a.ts' : `src/x${r}.ts`}},
          };
          yield {
            type: 'completed',
            finishReason: 'tool_calls',
            usage: {inputTokens: 20_500, outputTokens: 5, cacheReadTokens: 10_000, costUSD: null},
            [SAMPLED_PROMPT]: {replay: {...selection, replayReasoning: false}, cache: ECONOMICS},
          } satisfies SampledPromptEvent;
          return;
        }
        if (turn === 2 && r === 0) {
          yield {type: 'toolCallComplete', call: {id: 't2-r0', name: 'read', input: {path: 'src/big.ts'}}};
          yield {
            type: 'completed',
            finishReason: 'tool_calls',
            // Báo mức dùng cao (> 85% của 26_000 = 22_100) để vòng 1 Turn 2 kích hoạt reserve -> toolsWithdrawn = true
            usage: {inputTokens: 22_500, outputTokens: 200, cacheReadTokens: 10_000, costUSD: null},
            [SAMPLED_PROMPT]: {replay: {...selection, replayReasoning: false}, cache: ECONOMICS},
          } satisfies SampledPromptEvent;
          return;
        }
        yield {type: 'textDelta', text: 'Final answer without tools.'};
        yield {
          type: 'completed',
          finishReason: 'stop',
          usage: {inputTokens: 22_500, outputTokens: 5, cacheReadTokens: 10_000, costUSD: null},
          [SAMPLED_PROMPT]: {replay: {...selection, replayReasoning: false}, cache: ECONOMICS},
        } satisfies SampledPromptEvent;
      },
    };

    const tools: ToolPort = {
      descriptors: () => [descriptor('read'), descriptor('tool_output', 'agent.state')],
      outputArchiveAvailable: id => id === ARCHIVE_ID_1,
      async invoke(call) {
        const base = {callId: call.id, name: call.name, status: 'ok' as const};
        if (call.id === 'r-0') return {...base, content: page1, evidenceOutputId: ARCHIVE_ID_1};
        if (call.id === 'r-1') return {...base, content: 'TypeError: at computeTotal (src/a.ts:12:3)'};
        if (call.id === 't2-r0') return {...base, content: 'small note'};
        return {...base, content: 'ok'};
      },
    };

    const conv = new Conversation(selection, model, store, undefined, tools, undefined, undefined, {
      contextLimit: () => 26_000,
      autoCompact: () => false,
    });
    await sendAndDrain(conv, 'Fix computeTotal');

    turn = 2;
    round = 0;
    await sendAndDrain(conv, 'Continue until reserve withdraws tools');
    // Vòng 0 Turn 2 vẫn còn pruned + prune recall cũ
    expect(requests[5]!.messages.find(m => m.toolCallId === 'r-0')?.content).toStartWith('[pruned earlier read output');
    expect(requests[5]!.messages.some(m => m.content.includes('prune recall'))).toBe(true);
    // Vòng 1 Turn 2: toolsWithdrawn === true -> bung lại bản gốc và loại bỏ prune_recall cũ
    const withdrawnReq = requests[6]!;
    expect(withdrawnReq.toolChoice === 'none' || (withdrawnReq.tools?.length ?? 0) === 0).toBe(true);
    expect(withdrawnReq.messages.find(m => m.toolCallId === 'r-0')?.content).toBe(page1);
    expect(withdrawnReq.messages.some(m => m.content.includes('prune recall'))).toBe(false);
  }
});

test('Ca 5: TurnCompactor xuyên turn phát hiện hasRetrievalProjected và truyền nguyên bản gốc vào model compaction', async () => {
  process.env.COSMEW_OPT_CACHE_PRUNE = 'on';
  process.env.COSMEW_OPT_PRUNE_RECALL = 'off';
  process.env.COSMEW_OPT_OUTPUT_FOLD = 'off';

  const {store} = createDbStore();
  const selection = {accountId: crypto.randomUUID(), modelId: 'cache-fixture'};
  const uniqueEvidence = 'UNIQUE_ORIGINAL_EVIDENCE_FOR_COMPACT_PRESERVE';
  const originalContent = `${uniqueEvidence}\n${'z'.repeat(28_000)}\n\n${ARCHIVE_REF(ARCHIVE_ID_1)}`;
  const requests: ModelRequest[] = [];
  const compactionPrompts: ModelRequest[] = [];
  let turn = 1;
  let round = 0;

  const model: ModelPort = {
    async generate() {
      throw new Error('Unexpected generate');
    },
    async *stream(request) {
      if (request.messages.at(-1)?.content.startsWith(COMPACTION_PROMPT.slice(0, 30))) {
        compactionPrompts.push(structuredClone(request));
        yield {type: 'textDelta', text: 'Compacted summary preserving evidence.'};
        yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: 400, outputTokens: 20, costUSD: null}};
        return;
      }
      requests.push(structuredClone(request));
      const r = round++;
      if (turn === 1 && r < 3) {
        yield {type: 'toolCallComplete', call: {id: `r-${r}`, name: 'read', input: {path: `f${r}.ts`}}};
        yield {
          type: 'completed',
          finishReason: 'tool_calls',
          usage: {inputTokens: 31_500, outputTokens: 5, cacheReadTokens: 10_000, costUSD: null},
          [SAMPLED_PROMPT]: {replay: {...selection, replayReasoning: false}, cache: ECONOMICS},
        } satisfies SampledPromptEvent;
        return;
      }
      if (turn === 2 && r === 0) {
        yield {type: 'toolCallComplete', call: {id: 'r-3', name: 'read', input: {path: 'f3.ts'}}};
        yield {
          type: 'completed',
          finishReason: 'tool_calls',
          // Báo inputTokens >= 80% của 40_000 (32_000) để kích hoạt auto-compaction ở vòng 1 Turn 2
          usage: {inputTokens: 33_000, outputTokens: 100, cacheReadTokens: 10_000, costUSD: null},
          [SAMPLED_PROMPT]: {replay: {...selection, replayReasoning: false}, cache: ECONOMICS},
        } satisfies SampledPromptEvent;
        return;
      }
      yield {type: 'textDelta', text: 'Done.'};
      yield {
        type: 'completed',
        finishReason: 'stop',
        usage: {inputTokens: 1_000, outputTokens: 5, cacheReadTokens: 0, costUSD: null},
        [SAMPLED_PROMPT]: {replay: {...selection, replayReasoning: false}, cache: ECONOMICS},
      } satisfies SampledPromptEvent;
    },
  };

  const tools: ToolPort = {
    descriptors: () => [descriptor('read'), descriptor('tool_output', 'agent.state')],
    outputArchiveAvailable: id => id === ARCHIVE_ID_1,
    async invoke(call) {
      const base = {callId: call.id, name: call.name, status: 'ok' as const};
      if (call.id === 'r-0') return {...base, content: originalContent, evidenceOutputId: ARCHIVE_ID_1};
      if (call.id === 'r-1' || call.id === 'r-2' || call.id === 'r-3') return {...base, content: 'p'.repeat(24_000)};
      return {...base, content: 'small'};
    },
  };

  const conv = new Conversation(selection, model, store, undefined, tools, undefined, undefined, {
    contextLimit: () => 40_000,
    outputLimit: () => 2_000,
    autoCompact: () => true,
  });

  await sendAndDrain(conv, 'Turn 1: prune r-0');
  expect(requests.at(-1)!.messages.find(m => m.toolCallId === 'r-0')?.content).toStartWith(
    '[pruned earlier read output',
  );

  // Sang Turn 2 kích hoạt auto-compaction: TurnCompactor phải nhận diện hasRetrievalProjected và gửi bản gốc
  turn = 2;
  round = 0;
  const t2Events = await sendAndDrain(conv, 'Turn 2: trigger auto-compact');
  expect(t2Events.some(e => e.type === 'context.compacted')).toBe(true);
  expect(compactionPrompts).toHaveLength(1);
  expect(compactionPrompts[0]!.messages.some(m => m.content.includes(uniqueEvidence))).toBe(true);
  // Sau khi compaction thành công, request chính không còn r-0 cũ
  expect(requests.at(-1)!.messages.some(m => m.toolCallId === 'r-0')).toBe(false);
});

test('Ca 6: Chống va chạm khóa, /compact thủ công, supersedeRequirement, turn CANCELLED và --resume', async () => {
  process.env.COSMEW_OPT_CACHE_PRUNE = 'on';
  process.env.COSMEW_OPT_PRUNE_RECALL = 'on';
  process.env.COSMEW_OPT_OUTPUT_FOLD = 'off';

  // 6a + 6b + 6d + 6e: Chống va chạm toolCallId tái dùng / cùng nội dung, turn bị CANCELLED, /compact và --resume
  {
    const {store} = createDbStore();
    const selection = {accountId: crypto.randomUUID(), modelId: 'cache-fixture'};
    const sharedBody = `${numberedPage('computeTotal', 300)}\n\n${ARCHIVE_REF(ARCHIVE_ID_1)}`;
    const secondTurnBody = `${'m'.repeat(3_000)}\n\n${ARCHIVE_REF(ARCHIVE_ID_2)}`;
    const requests: ModelRequest[] = [];
    let turn = 1;
    let round = 0;
    const abortTurn2 = new AbortController();

    const model: ModelPort = {
      async generate() {
        throw new Error('Unexpected generate');
      },
      async *stream(request) {
        if (request.messages.at(-1)?.content.startsWith(COMPACTION_PROMPT.slice(0, 30))) {
          yield {type: 'textDelta', text: 'Manual summary.'};
          yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: 200, outputTokens: 10, costUSD: null}};
          return;
        }
        requests.push(structuredClone(request));
        const r = round++;
        if (turn === 1) {
          if (r === 0) {
            yield {type: 'toolCallComplete', call: {id: 'dup-call', name: 'read', input: {path: 'src/a.ts'}}};
          } else if (r === 1) {
            // Khác toolCallId nhưng nội dung y hệt dup-call -> nằm trong 2 vòng gần nhất nên không bị tỉa và không lây vết cắt
            yield {type: 'toolCallComplete', call: {id: 'other-id', name: 'read', input: {path: 'src/b.ts'}}};
          } else if (r === 2) {
            yield {type: 'toolCallComplete', call: {id: 'small-1', name: 'read', input: {path: 'src/small.ts'}}};
          } else {
            yield {type: 'textDelta', text: 'Turn 1 done.'};
          }
          yield {
            type: 'completed',
            finishReason: r < 3 ? 'tool_calls' : 'stop',
            usage: {inputTokens: 28_400, outputTokens: 5, cacheReadTokens: 10_000, costUSD: null},
            [SAMPLED_PROMPT]: {replay: {...selection, replayReasoning: false}, cache: ECONOMICS},
          } satisfies SampledPromptEvent;
          return;
        }
        if (turn === 2) {
          if (r === 0) {
            // Tái dùng đúng id 'dup-call' ở Turn 2 với nội dung mới
            yield {type: 'toolCallComplete', call: {id: 'dup-call', name: 'read', input: {path: 'src/new.ts'}}};
            yield {
              type: 'completed',
              finishReason: 'tool_calls',
              usage: {inputTokens: 28_400, outputTokens: 5, cacheReadTokens: 10_000, costUSD: null},
              [SAMPLED_PROMPT]: {replay: {...selection, replayReasoning: false}, cache: ECONOMICS},
            } satisfies SampledPromptEvent;
            return;
          }
          // Vòng 1 Turn 2 phát sinh exec-stale để tạo ledgerFrame rồi bị CANCELLED ngay khi stream
          if (r === 1) {
            yield {type: 'toolCallComplete', call: {id: 'exec-t2', name: 'exec_command', input: {cmd: 'bun test'}}};
            yield {
              type: 'completed',
              finishReason: 'tool_calls',
              usage: {inputTokens: 28_400, outputTokens: 5, cacheReadTokens: 10_000, costUSD: null},
              [SAMPLED_PROMPT]: {replay: {...selection, replayReasoning: false}, cache: ECONOMICS},
            } satisfies SampledPromptEvent;
            return;
          }
          if (r === 2) {
            yield {type: 'toolCallComplete', call: {id: 'edit-t2', name: 'edit', input: {path: 'src/new.ts'}}};
            yield {
              type: 'completed',
              finishReason: 'tool_calls',
              usage: {inputTokens: 28_400, outputTokens: 5, cacheReadTokens: 10_000, costUSD: null},
              [SAMPLED_PROMPT]: {replay: {...selection, replayReasoning: false}, cache: ECONOMICS},
            } satisfies SampledPromptEvent;
            return;
          }
          // Vòng 3 Turn 2 thấy ledgerFrame được neo rồi hủy giữa chừng
          abortTurn2.abort();
          yield {type: 'textDelta', text: 'Should abort'};
          return;
        }
        yield {type: 'textDelta', text: 'Final.'};
        yield {
          type: 'completed',
          finishReason: 'stop',
          usage: {inputTokens: 5_000, outputTokens: 5, cacheReadTokens: 0, costUSD: null},
          [SAMPLED_PROMPT]: {replay: {...selection, replayReasoning: false}, cache: ECONOMICS},
        } satisfies SampledPromptEvent;
      },
    };

    const tools: ToolPort = {
      descriptors: () => [
        descriptor('read'),
        descriptor('edit', 'fs.write'),
        descriptor('exec_command', 'process.execute'),
        descriptor('tool_output', 'agent.state'),
      ],
      outputArchiveAvailable: id => id === ARCHIVE_ID_1 || id === ARCHIVE_ID_2,
      async invoke(call) {
        const base = {callId: call.id, name: call.name, status: 'ok' as const};
        if (call.id === 'dup-call' && turn === 1) return {...base, content: sharedBody, evidenceOutputId: ARCHIVE_ID_1};
        if (call.id === 'other-id') return {...base, content: sharedBody, evidenceOutputId: ARCHIVE_ID_1};
        if (call.id === 'dup-call' && turn === 2)
          return {...base, content: secondTurnBody, evidenceOutputId: ARCHIVE_ID_2};
        if (call.id === 'exec-t2') return {...base, exitCode: 1, content: 'Exit code: 1\nOutput:\nFAIL'};
        if (call.id === 'edit-t2')
          return {...base, content: JSON.stringify({changes: [{path: 'src/new.ts', action: 'update'}]})};
        if (call.id === 'small-1') return {...base, content: 'TypeError: at computeTotal (src/a.ts:12:3)'};
        return {...base, content: 'ok'};
      },
    };

    const conv = new Conversation(selection, model, store, undefined, tools, undefined, undefined, {
      contextLimit: () => 36_000,
      autoCompact: () => false,
    });

    await sendAndDrain(conv, 'Turn 1');
    const t1Last = requests.at(-1)!;
    // dup-call ở Turn 1 bị tỉa, other-id (cùng nội dung nhưng gần cuối) giữ nguyên
    const toolMsgsT1 = t1Last.messages.filter(m => m.role === 'tool');
    expect(toolMsgsT1[0]?.content).toStartWith('[pruned earlier read output');
    expect(toolMsgsT1[1]?.content).toBe(sharedBody);

    // Turn 2 gọi lại dup-call (nội dung mới) rồi kích hoạt ledgerFrame và bị CANCELLED ở vòng 3
    const convInternal = conv as unknown as {sessionProjections: SessionProjections};
    const anchoredBeforeCancel = convInternal.sessionProjections.anchoredNoticeCount;
    turn = 2;
    round = 0;
    await expect(sendAndDrain(conv, 'Turn 2 cancelled', abortTurn2.signal)).rejects.toMatchObject({code: 'CANCELLED'});
    const firstWithDup2 = requests.find(req => req.messages.filter(m => m.toolCallId === 'dup-call').length === 2)!;
    const dupCallsInT2Early = firstWithDup2.messages.filter(m => m.toolCallId === 'dup-call');
    expect(dupCallsInT2Early[0]!.content).toStartWith('[pruned earlier read output');
    expect(dupCallsInT2Early[1]!.content).toBe(secondTurnBody);
    const abortedT2Req = requests.at(-1)!;
    expect(abortedT2Req.messages.some(m => m.content.includes('[Cosmew continuation ledger'))).toBe(true);
    // Turn bị CANCELLED không được phép lưu anchoredNotice của nó vào SessionProjections
    expect(convInternal.sessionProjections.anchoredNoticeCount).toBe(anchoredBeforeCancel);

    // Turn 3: không tái chèn anchoredNotice từ turn đã CANCELLED vào trước prompt Turn 3
    turn = 3;
    round = 0;
    await sendAndDrain(conv, 'Turn 3 after cancel');
    const t3Msgs = requests.at(-1)!.messages;
    const t3UserIdx = t3Msgs.findLastIndex(m => m.role === 'user' && m.content === 'Turn 3 after cancel');
    const priorLedgerIndices = t3Msgs
      .map((m, idx) => (m.content.includes('[Cosmew continuation ledger') ? idx : -1))
      .filter(idx => idx !== -1);
    expect(priorLedgerIndices.every(idx => idx > t3UserIdx)).toBe(true);

    // /compact thủ công dọn sạch sessionProjections
    expect((await conv.compact()).compacted).toBe(true);
    turn = 4;
    round = 0;
    await sendAndDrain(conv, 'Turn 4 after manual compact');
    expect(requests.at(-1)!.messages.some(m => m.toolCallId === 'dup-call')).toBe(false);

    // --resume (Conversation mới từ cùng SQLite DB) bắt đầu sạch
    const resumed = new Conversation(
      selection,
      model,
      store,
      {id: conv.id, messages: store.recover(conv.id).messages},
      tools,
      undefined,
      undefined,
      {contextLimit: () => 200_000, autoCompact: () => false},
    );
    await sendAndDrain(resumed, 'Turn 5 resumed');
    expect(requests.at(-1)!.messages.some(m => m.content.startsWith('[pruned earlier'))).toBe(false);
  }

  // 6c: supersedeRequirement() chỉ xóa integrity notices, giữ nguyên prune_recall & prunedToolOutputs
  {
    const {store} = createDbStore();
    const selection = {accountId: crypto.randomUUID(), modelId: 'cache-fixture'};
    const projections = new SessionProjections();
    const anchor: Message = {role: 'user', content: 'Req 1'};
    const toolMsg: Message = {role: 'tool', toolCallId: 'c1', toolName: 'read', content: 'big'};
    const key = projections.buildKey(toolMsg, 0)!;
    projections.setPruned(key, {content: '[pruned]', archiveId: ARCHIVE_ID_1}, 'c1');
    projections.markRetrievalProjected(key, 'c1');
    projections.appendAnchoredNotice({
      snapshotThroughRevision: 0,
      visibleAnchorIndex: 0,
      anchorHash: messageAnchorHash(anchor),
      message: {role: 'user', content: '[Cosmew continuation ledger ...]'},
      kind: 'integrity',
    });
    projections.appendAnchoredNotice({
      snapshotThroughRevision: 0,
      visibleAnchorIndex: 0,
      anchorHash: messageAnchorHash(anchor),
      message: {role: 'user', content: '[Cosmew prune recall ...]'},
      kind: 'prune_recall',
      recall: {keys: [key], archiveIds: [ARCHIVE_ID_1]},
    });

    // Kiểm tra qua Conversation thật khi supersedeRequirement chạy
    const model: ModelPort = {
      async generate() {
        throw new Error('Unexpected');
      },
      async *stream() {
        yield {type: 'textDelta', text: 'ok'};
        yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: 10, outputTokens: 2, costUSD: null}};
      },
    };
    const conv = new Conversation(selection, model, store);
    await sendAndDrain(conv, 'First requirement');
    await sendAndDrain(conv, 'Second requirement');
    const [r1, r2] = deriveContinuationLedger(store.recover(conv.id)).requirements;
    // Gắn thử notice lên sessionProjections của conv để xác minh clearLedgerNotices() khi supersedeRequirement
    const convInternal = conv as unknown as {sessionProjections: SessionProjections};
    const visible = store.recover(conv.id).messages;
    convInternal.sessionProjections.appendAnchoredNotice({
      snapshotThroughRevision: 0,
      visibleAnchorIndex: 0,
      anchorHash: messageAnchorHash(visible[0]!),
      message: {role: 'user', content: '[Cosmew continuation ledger ...]'},
      kind: 'integrity',
    });
    convInternal.sessionProjections.appendAnchoredNotice({
      snapshotThroughRevision: 0,
      visibleAnchorIndex: 1,
      anchorHash: messageAnchorHash(visible[1]!),
      message: {role: 'user', content: '[Cosmew prune recall ...]'},
      kind: 'prune_recall',
      recall: {keys: [key], archiveIds: [ARCHIVE_ID_1]},
    });
    convInternal.sessionProjections.setPruned(key, {content: '[pruned]', archiveId: ARCHIVE_ID_1}, 'c1');
    conv.supersedeRequirement(r1!.id, r2!.id);
    expect(convInternal.sessionProjections.anchoredNoticeCount).toBe(1);
    expect(convInternal.sessionProjections.hasPruned(key)).toBe(true);
  }
});

test('Ca 7: Unit test SessionProjections.sweepUnreachable() và hành vi Tail-stop tại MAX_TOOL_PROJECTIONS / MAX_ANCHORED_NOTICES', () => {
  expect(MAX_TOOL_PROJECTIONS).toBe(2_048);
  expect(MAX_ANCHORED_NOTICES).toBe(256);

  // 7a: sweepUnreachable() xóa rác mồ côi khỏi cả tool projections lẫn anchoredNotices
  const projections = new SessionProjections();
  const keptMsg: Message = {role: 'tool', toolCallId: 'keep-1', toolName: 'read', content: 'kept body'};
  const orphanMsg: Message = {role: 'tool', toolCallId: 'orphan-1', toolName: 'read', content: 'orphan body'};
  const anchorMsg: Message = {role: 'user', content: 'anchor user'};
  const missingAnchorMsg: Message = {role: 'user', content: 'removed user'};

  const keptKey = projections.buildKey(keptMsg, 0)!;
  const orphanKey = projections.buildKey(orphanMsg, 0)!;
  projections.setPruned(keptKey, {content: '[pruned kept]', archiveId: ARCHIVE_ID_1}, 'keep-1');
  projections.markRetrievalProjected(keptKey, 'keep-1');
  projections.setTruncated(orphanKey, {content: '[truncated orphan]'}, 'orphan-1');
  projections.markRetrievalProjected(orphanKey, 'orphan-1');

  projections.appendAnchoredNotice({
    snapshotThroughRevision: 0,
    visibleAnchorIndex: 0,
    anchorHash: messageAnchorHash(anchorMsg),
    message: {role: 'user', content: 'notice-kept'},
    kind: 'lesson',
  });
  projections.appendAnchoredNotice({
    snapshotThroughRevision: 0,
    visibleAnchorIndex: 2,
    anchorHash: messageAnchorHash(missingAnchorMsg),
    message: {role: 'user', content: 'notice-orphan'},
    kind: 'integrity',
  });

  projections.sweepUnreachable([anchorMsg, keptMsg]);
  expect(projections.hasPruned(keptKey)).toBe(true);
  expect(projections.hasRetrievalProjectedKey(keptKey)).toBe(true);
  expect(projections.hasTruncated(orphanKey)).toBe(false);
  expect(projections.hasRetrievalProjectedKey(orphanKey)).toBe(false);
  expect(projections.hasKnownToolCallId('orphan-1')).toBe(false);
  expect(projections.hasKnownToolCallId('keep-1')).toBe(true);
  expect(projections.anchoredNoticeCount).toBe(1);
  expect(projections.resolveAnchoredNotices([anchorMsg, keptMsg], 0, new Set())).toHaveLength(1);

  // 7b: Tail-stop cho tool projections tại MAX_TOOL_PROJECTIONS (giữ nguyên mục đầu tiền tố)
  const boundedTools = new SessionProjections();
  const visibleTools: Message[] = [];
  let firstKey = '';
  for (let i = 0; i < MAX_TOOL_PROJECTIONS; i++) {
    const msg: Message = {role: 'tool', toolCallId: `c-${i}`, toolName: 'read', content: `body-${i}`};
    visibleTools.push(msg);
    const k = boundedTools.buildKey(msg, 0)!;
    if (i === 0) firstKey = k;
    expect(boundedTools.setPruned(k, {content: `[p-${i}]`}, msg.toolCallId)).toBe(true);
  }
  expect(boundedTools.toolProjectionCount).toBe(MAX_TOOL_PROJECTIONS);

  const overflowMsg: Message = {role: 'tool', toolCallId: 'c-overflow', toolName: 'read', content: 'overflow'};
  const overflowKey = boundedTools.buildKey(overflowMsg, 0)!;
  // Không có mục mồ côi trong visibleTools -> Tail-stop trả false, giữ nguyên firstKey
  expect(boundedTools.setPruned(overflowKey, {content: '[p-overflow]'}, overflowMsg.toolCallId, visibleTools)).toBe(
    false,
  );
  expect(boundedTools.setTruncated(overflowKey, {content: '[t-overflow]'}, overflowMsg.toolCallId, visibleTools)).toBe(
    false,
  );
  expect(boundedTools.markRetrievalProjected(overflowKey, overflowMsg.toolCallId, visibleTools)).toBe(false);
  expect(boundedTools.hasPruned(firstKey)).toBe(true);
  expect(boundedTools.hasPruned(overflowKey)).toBe(false);
  expect(boundedTools.toolProjectionCount).toBe(MAX_TOOL_PROJECTIONS);

  // Cập nhật key đã tồn tại trong bảng vẫn được chấp nhận (không bị Tail-stop chặn oan)
  expect(boundedTools.markRetrievalProjected(firstKey, 'c-0')).toBe(true);

  // 7c: Tail-stop cho anchoredNotices tại MAX_ANCHORED_NOTICES (giữ nguyên mục đầu tiền tố)
  const boundedNotices = new SessionProjections();
  const anchorMessages: Message[] = [];
  for (let i = 0; i < MAX_ANCHORED_NOTICES; i++) {
    const anchor: Message = {role: 'user', content: `anchor-${i}`};
    anchorMessages.push(anchor);
    expect(
      boundedNotices.appendAnchoredNotice({
        snapshotThroughRevision: 0,
        visibleAnchorIndex: i,
        anchorHash: messageAnchorHash(anchor),
        message: {role: 'user', content: `notice-${i}`},
        kind: 'lesson',
      }),
    ).toBe(true);
  }
  expect(boundedNotices.anchoredNoticeCount).toBe(MAX_ANCHORED_NOTICES);

  const overflowAnchor: Message = {role: 'user', content: 'anchor-overflow'};
  expect(
    boundedNotices.appendAnchoredNotice(
      {
        snapshotThroughRevision: 0,
        visibleAnchorIndex: MAX_ANCHORED_NOTICES,
        anchorHash: messageAnchorHash(overflowAnchor),
        message: {role: 'user', content: 'notice-overflow'},
        kind: 'lesson',
      },
      anchorMessages,
    ),
  ).toBe(false);

  const resolvedAfterOverflow = boundedNotices.resolveAnchoredNotices(anchorMessages, 0, new Set());
  expect(resolvedAfterOverflow).toHaveLength(MAX_ANCHORED_NOTICES);
  expect(resolvedAfterOverflow[0]!.message.content).toBe('notice-0');

  // 7d: Chống va chạm khóa khi tái dùng cùng toolCallId + cùng nội dung ở occurrence khác, hoặc khác toolCallId cùng nội dung
  const keyTester = new SessionProjections();
  const sameId0: Message = {role: 'tool', toolCallId: 'reused', toolName: 'read', content: 'identical'};
  const sameId1: Message = {role: 'tool', toolCallId: 'reused', toolName: 'read', content: 'identical'};
  const diffId0: Message = {role: 'tool', toolCallId: 'other', toolName: 'read', content: 'identical'};
  const k0 = keyTester.buildKey(sameId0, 0)!;
  const k1 = keyTester.buildKey(sameId1, 1)!;
  const kOther = keyTester.buildKey(diffId0, 0)!;
  expect(k0).not.toBe(k1);
  expect(k0).not.toBe(kOther);
  keyTester.setPruned(k0, {content: '[pruned 0]'}, 'reused');
  expect(keyTester.hasPruned(k0)).toBe(true);
  expect(keyTester.hasPruned(k1)).toBe(false);
  expect(keyTester.hasPruned(kOther)).toBe(false);

  // 7e: recordTurnAnchoredNotices với carriedCount, afterStep = 0, đồng neo nhiều notice và bảo vệ rewind/snapshot
  const anchorProj = new SessionProjections();
  const prior0: Message = {role: 'user', content: 'prior-0'};
  const carried0: Message = {role: 'user', content: 'carried-steer'};
  const userTurn: Message = {
    role: 'user',
    content: 'turn-user',
    attachments: [{mime: 'image/png', name: 'x.png', data: 'AA=='}],
  };
  const step0: Message = {role: 'assistant', content: '', toolCalls: [{id: 's1', name: 'read', input: {path: 'x.ts'}}]};
  const step1: Message = {role: 'tool', toolCallId: 's1', toolName: 'read', content: 'file body'};
  const answerTurn: Message = {role: 'assistant', content: 'done'};
  const noticeAtUser: Message = {role: 'user', content: 'lesson-at-user'};
  const noticeAtStep2A: Message = {role: 'user', content: 'integrity-at-step2'};
  const noticeAtStep2B: Message = {role: 'user', content: 'recall-at-step2'};

  recordTurnAnchoredNotices({
    sessionProjections: anchorProj,
    user: userTurn,
    steps: [step0, step1],
    runtimeNotices: [
      {afterStep: 0, message: noticeAtUser, persist: {kind: 'lesson'}},
      {afterStep: 2, message: noticeAtStep2A, persist: {kind: 'integrity'}},
      {
        afterStep: 2,
        message: noticeAtStep2B,
        persist: {kind: 'prune_recall', recall: {keys: ['k'], archiveIds: [ARCHIVE_ID_1]}},
      },
      {afterStep: 2, message: {role: 'user', content: 'transient-should-skip'}},
    ],
    priorVisibleLength: 1,
    carriedCount: 1,
    snapshotThroughRevision: 3,
  });
  expect(anchorProj.anchoredNoticeCount).toBe(3);

  // user durable trong SQLite không có attachments nhưng messageAnchorHash vẫn khớp hoàn toàn
  const {attachments: _att, ...durableUser} = userTurn;
  const nextPrior = [prior0, carried0, durableUser, step0, step1, answerTurn];
  const resolved = anchorProj.resolveAnchoredNotices(nextPrior, 3, new Set([ARCHIVE_ID_1]));
  expect(resolved).toHaveLength(3);
  const interleaved = interleavePriorNotices(nextPrior, resolved);
  expect(interleaved.messages).toEqual([
    prior0,
    carried0,
    durableUser,
    noticeAtUser,
    step0,
    step1,
    noticeAtStep2A,
    noticeAtStep2B,
    answerTurn,
  ]);

  // Nếu một mốc giữa bị sửa (rewind/chỉnh sửa), resolveAnchoredNotices dừng ngay tại mốc lệch đó
  const mutatedPrior = [prior0, carried0, durableUser, step0, {...step1, content: 'mutated'}, answerTurn];
  const halted = anchorProj.resolveAnchoredNotices(mutatedPrior, 3, new Set([ARCHIVE_ID_1]));
  expect(halted.map(n => n.message)).toEqual([noticeAtUser]);

  // Nếu snapshot revision thay đổi, dọn sạch anchoredNotices thuộc snapshot cũ
  expect(anchorProj.resolveAnchoredNotices(nextPrior, 4, new Set([ARCHIVE_ID_1]))).toEqual([]);
  expect(anchorProj.anchoredNoticeCount).toBe(0);
});
