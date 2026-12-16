import {afterEach, beforeEach, expect, test} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  SAMPLED_PROMPT,
  type Message,
  type ModelPort,
  type ModelRequest,
  type SampledPromptEvent,
  type ToolDescriptor,
  type ToolPort,
} from '@cosmew/contracts';
import {Conversation} from '@cosmew/core';
import {openPrivateDatabase, SqliteConversations} from '@cosmew/persistence';

const keys = ['COSMEW_OPT_CACHE_PRUNE', 'COSMEW_OPT_PRUNE_RECALL', 'COSMEW_OPT_OUTPUT_FOLD'] as const;
let saved: (string | undefined)[];
beforeEach(() => {
  saved = keys.map(key => process.env[key]);
});
afterEach(() => {
  for (const [i, key] of keys.entries()) {
    if (saved[i] === undefined) delete process.env[key];
    else process.env[key] = saved[i];
  }
});

const archiveId = 'dde421be-d614-452c-9c56-5fdca60dce42';
const reference = `[tool_output output_id=${archiveId}; use tool_output to retrieve archived evidence]`;
const economics = {readRate: 0.1, writeRate: 1.25, ttlMs: 300_000};
const descriptor = (name: string, capability: ToolDescriptor['capability'] = 'fs.read'): ToolDescriptor => ({
  name,
  capability,
  description: name,
  inputSchema: {type: 'object'},
});
const page = Array.from(
  {length: 700},
  (_, i) =>
    `${String(i + 1).padStart(3)}\t${i + 1 === 12 ? 'export function computeTotal() { /* NEEDLE-12 */ }' : `// filler ${i + 1} ${'x'.repeat(30)}`}`,
).join('\n');

async function run(recall: 'on' | 'off') {
  process.env.COSMEW_OPT_CACHE_PRUNE = 'on';
  process.env.COSMEW_OPT_PRUNE_RECALL = recall;
  process.env.COSMEW_OPT_OUTPUT_FOLD = 'off';
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-prune-recall-'));
  const db = openPrivateDatabase(dir);
  try {
    const store = new SqliteConversations(db);
    const selection = {accountId: '11111111-1111-4111-8111-111111111111', modelId: 'cache-fixture'};
    const requests: ModelRequest[] = [];
    const model: ModelPort = {
      async generate() {
        throw new Error('Unexpected generation');
      },
      async *stream(request) {
        const round = requests.push(structuredClone(request)) - 1;
        if (round < 4)
          yield {
            type: 'toolCallComplete',
            call: {id: `read-${round}`, name: 'read', input: {path: round === 0 ? 'src/a.ts' : `src/x${round}.ts`}},
          };
        else yield {type: 'textDelta', text: 'Done.'};
        const event: SampledPromptEvent = {
          type: 'completed',
          finishReason: round < 4 ? 'tool_calls' : 'stop',
          usage: {inputTokens: 20_500, outputTokens: 5, cacheReadTokens: 10_000, costUSD: null},
          [SAMPLED_PROMPT]: {replay: {...selection, replayReasoning: false}, cache: economics},
        };
        yield event;
      },
    };
    const tools: ToolPort = {
      descriptors: () => [descriptor('read'), descriptor('tool_output', 'agent.state')],
      outputArchiveAvailable: (id: string) => id === archiveId,
      async invoke(call) {
        const base = {callId: call.id, name: call.name, status: 'ok' as const};
        if (call.id === 'read-0') return {...base, content: page + '\n\n' + reference, evidenceOutputId: archiveId};
        if (call.id === 'read-1')
          return {...base, content: 'TypeError: bad total\n    at computeTotal (src/a.ts:12:3)'};
        return {...base, content: 'ok'};
      },
    };
    const conversation = new Conversation(selection, model, store, undefined, tools, undefined, undefined, {
      contextLimit: () => 26_000,
      autoCompact: () => false,
    });
    const events = await Array.fromAsync(conversation.send('Fix the total'));
    expect(events.at(-1)?.type).toBe('completed');
    return requests;
  } finally {
    db.close();
    rmSync(dir, {recursive: true, force: true});
  }
}

const text = (messages: readonly Message[]) => messages.map(m => m.content);

test('recall lands at the end of the request and leaves the cached prefix byte-identical', async () => {
  const off = await run('off');
  const on = await run('on');
  expect(off).toHaveLength(on.length);

  const lastOff = off[3]!.messages;
  const lastOn = on[3]!.messages;
  expect(lastOff.find(m => m.toolCallId === 'read-0')?.content).toStartWith('[pruned earlier read output');
  // Baseline: the pruned read carries no content, so the line the TypeError points at is gone.
  expect(text(lastOff).join('\n')).not.toContain('NEEDLE-12');

  // Treatment: same prefix, one extra message at the end that carries the dependent lines.
  expect(lastOn.slice(0, lastOff.length)).toEqual(lastOff);
  expect(lastOn).toHaveLength(lastOff.length + 1);
  const notice = lastOn.at(-1)!;
  expect(notice.role).toBe('user');
  expect(notice.content).toContain('prune recall');
  expect(notice.content).toContain('NEEDLE-12');
  expect(notice.content).toContain(archiveId);

  // The anchored notice keeps its position and is not added twice in later rounds.
  const next = on[4]!.messages;
  expect(next.slice(0, lastOn.length)).toEqual(lastOn);
  expect(next.filter(m => m.content.includes('prune recall'))).toHaveLength(1);
  expect(on[4]!.messages.length - off[4]!.messages.length).toBe(1);

  // Rounds before pruning are untouched, so no earlier prefix cache entry is invalidated.
  for (const round of [0, 1, 2]) expect(on[round]!.messages).toEqual(off[round]!.messages);
});

test('flag off restores the previous request exactly', async () => {
  const first = await run('off');
  const second = await run('off');
  expect(second.map(r => r.messages)).toEqual(first.map(r => r.messages));
  expect(text(first[3]!.messages).join('\n')).not.toContain('prune recall');
});
