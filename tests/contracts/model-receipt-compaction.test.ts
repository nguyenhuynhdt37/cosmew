import {afterEach, expect, test} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  FutrynError,
  isCommentaryOnlyReplay,
  type ModelEvent,
  type ModelPort,
  type ModelRequest,
  type ProviderReplay,
  type ToolCall,
  type ToolPort,
  type ToolResult,
} from '@cosmew/contracts';
import {Conversation} from '@cosmew/core';
import {openPrivateDatabase, SqliteConversations} from '@cosmew/persistence';
import {compactFileChangeReceiptForModel, compactModelVisibleHistory} from '../../packages/core/src/context/builder';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const clean of cleanups.splice(0).reverse()) clean();
});

const usage = {inputTokens: 40, outputTokens: 20, costUSD: null};
const selection = {accountId: crypto.randomUUID(), modelId: 'fixture'};

test('model receipt compaction keeps bounded diagnostics and marks omissions deterministically', () => {
  const diagnostics = [
    'src/a.ts:3:9: error: unknown symbol',
    'src/a.ts:4:9: error: ' + 'x'.repeat(2000),
    ...Array.from({length: 40}, (_, index) => `src/b.ts:${index + 1}:1: error: invalid type`),
  ];
  const raw = buildReceipt('src/a.ts', 'update', 100, 15, {diagnostics});
  const [message] = compactModelVisibleHistory([{role: 'tool', toolName: 'edit', toolCallId: 'e1', content: raw}]);
  const parsed = JSON.parse(message!.content);
  expect(parsed.diagnostics[0]).toBe(diagnostics[0]);
  expect(parsed.diagnostics[1]).toStartWith('src/a.ts:4:9: error: ');
  expect(parsed.diagnostics[1].length).toBeLessThan(1100);
  expect(Buffer.byteLength(parsed.diagnostics[1], 'utf8')).toBeLessThanOrEqual(1024);
  expect(parsed.diagnostics.length).toBe(32);
  expect(parsed.diagnostics.length).toBeLessThan(diagnostics.length);
  expect(parsed.diagnosticsOmitted).toBe(diagnostics.length - 32);
  expect(compactFileChangeReceiptForModel(message!.content)).toBe(message!.content);
});

function createStore() {
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-receipt-compact-'));
  const db = openPrivateDatabase(dir);
  cleanups.push(() => {
    db.close();
    rmSync(dir, {recursive: true, force: true});
  });
  return {dir, db, store: new SqliteConversations(db)};
}

function buildLargeUnifiedDiff(path: string, addedLines: number, deletedLines: number): string {
  const lines: string[] = [`--- a/${path}`, `+++ b/${path}`, `@@ -1,${deletedLines} +1,${addedLines} @@`];
  for (let i = 0; i < deletedLines; i++) {
    lines.push(`-const removedLine_${i} = '${'x'.repeat(56)}';`);
  }
  for (let i = 0; i < addedLines; i++) {
    lines.push(`+export const addedLine_${i} = '${'y'.repeat(56)}';`);
  }
  return lines.join('\n') + '\n';
}

function buildReceipt(
  path: string,
  action: 'add' | 'update' | 'delete',
  addedLines: number,
  deletedLines: number,
  extra: Record<string, unknown> = {},
): string {
  const diff = buildLargeUnifiedDiff(path, addedLines, deletedLines);
  return JSON.stringify({
    status: 'applied',
    changes: [
      {
        path,
        action,
        beforeMode: action === 'add' ? null : 0o100644,
        afterMode: action === 'delete' ? null : 0o100644,
        beforeHash: action === 'add' ? null : 'a'.repeat(64),
        afterHash: action === 'delete' ? null : 'b'.repeat(64),
        diff,
      },
    ],
    createdDirectories: [],
    remaining: [],
    diffsOmitted: false,
    ...extra,
  });
}

test('compactFileChangeReceiptForModel shrinks 22 KB receipt to < 300 bytes deterministically and preserves non-JSON verbatim', () => {
  const raw = buildReceipt('src/generated/large-module.ts', 'add', 280, 0);
  const rawBytes = Buffer.byteLength(raw);
  expect(rawBytes).toBeGreaterThan(22_000);

  const compacted = compactFileChangeReceiptForModel(raw);
  const compactedBytes = Buffer.byteLength(compacted);
  expect(compactedBytes).toBeLessThan(300);

  // Deterministic and idempotent across repeated invocations.
  expect(compactFileChangeReceiptForModel(compacted)).toBe(compacted);

  const parsed = JSON.parse(compacted) as {
    status: string;
    changes: Array<Record<string, unknown>>;
    diffsOmitted?: boolean;
    createdDirectories?: string[];
    remaining?: string[];
  };
  expect(parsed).toEqual({
    status: 'applied',
    changes: [
      {
        path: 'src/generated/large-module.ts',
        action: 'add',
        additions: 280,
        deletions: 0,
      },
    ],
    diffsOmitted: true,
  });
  expect(parsed.createdDirectories).toBeUndefined();
  expect(parsed.remaining).toBeUndefined();

  // Preserves non-empty createdDirectories, remaining, failureCode, precomputed stats, and file/kind/status aliases.
  const partialRaw = JSON.stringify({
    status: 'partial',
    failureCode: 'WRITE_FAILED',
    changes: [
      {
        file: 'src/a.ts',
        kind: 'update',
        status: 'modified',
        additions: 12,
        deletions: 3,
        beforeHash: '1'.repeat(64),
        afterHash: '2'.repeat(64),
        beforeMode: 420,
        afterMode: 420,
        diff: '--- a/src/a.ts\n+++ b/src/a.ts\n-old\n+new\n',
      },
    ],
    createdDirectories: ['src/new-dir'],
    remaining: ['src/b.ts'],
    diffsOmitted: false,
  });
  expect(JSON.parse(compactFileChangeReceiptForModel(partialRaw))).toEqual({
    status: 'partial',
    failureCode: 'WRITE_FAILED',
    changes: [{file: 'src/a.ts', kind: 'update', status: 'modified', additions: 12, deletions: 3}],
    createdDirectories: ['src/new-dir'],
    remaining: ['src/b.ts'],
    diffsOmitted: true,
  });

  // Plain text refusals/errors and non-receipt JSON stay 100% verbatim.
  const plainRefusal = '[denied: DENIED] Access denied: the path is outside the approved workspace.';
  expect(compactFileChangeReceiptForModel(plainRefusal)).toBe(plainRefusal);
  const plainError = 'Patch rejected by the workspace write boundary (PROTECTED_PATH). No changes were made.';
  expect(compactFileChangeReceiptForModel(plainError)).toBe(plainError);
  const nonReceiptJson = JSON.stringify({ok: true, message: 'not a file change receipt'});
  expect(compactFileChangeReceiptForModel(nonReceiptJson)).toBe(nonReceiptJson);
  const minimalEmpty = JSON.stringify({status: 'applied', changes: []});
  expect(compactFileChangeReceiptForModel(minimalEmpty)).toBe(minimalEmpty);
});

test('compactModelVisibleHistory compacts only file-change tools and leaves other tools intact', () => {
  const rawWrite = buildReceipt('src/app.ts', 'update', 260, 40);
  const largeRead = 'export const data = ' + JSON.stringify('z'.repeat(25_000)) + ';';
  const messages = [
    {role: 'user' as const, content: 'Update app.ts'},
    {role: 'tool' as const, toolCallId: 'c1', toolName: 'write', content: rawWrite},
    {role: 'tool' as const, toolCallId: 'c2', toolName: 'read', content: largeRead},
  ];

  const compacted = compactModelVisibleHistory(messages);
  expect(Buffer.byteLength(compacted[1]!.content)).toBeLessThan(300);
  expect(compacted[2]!.content).toBe(largeRead);
  // Original message array objects are never mutated.
  expect(messages[1]!.content).toBe(rawWrite);
});

test('write and apply_patch 22 KB diffs are compacted in ModelRequest while UI events, SQLite journal, and prefix cache stay intact', async () => {
  const {store} = createStore();
  const seenRequests: ModelRequest[] = [];
  const toolResultEvents: ToolResult[] = [];

  const writeReceipt = buildReceipt('src/widget.ts', 'add', 280, 0);
  const diagnostics = ['src/widget.ts:40:5: error: unknown symbol'];
  const patchReceipt = buildReceipt('src/widget.ts', 'update', 200, 100, {diagnostics});
  expect(Buffer.byteLength(writeReceipt)).toBeGreaterThan(22_000);
  expect(Buffer.byteLength(patchReceipt)).toBeGreaterThan(22_000);

  let round = 0;
  const model: ModelPort = {
    generate: async () => {
      throw new FutrynError('UNSUPPORTED');
    },
    async *stream(request): AsyncGenerator<ModelEvent> {
      seenRequests.push(structuredClone(request));
      const idx = round++;
      if (idx === 0) {
        yield {
          type: 'toolCallComplete',
          call: {id: 'w1', name: 'write', input: {path: 'src/widget.ts', content: '...'}},
        };
        yield {type: 'completed', finishReason: 'tool_calls', usage};
        return;
      }
      if (idx === 1) {
        yield {type: 'toolCallComplete', call: {id: 'p1', name: 'apply_patch', input: {patch: '...'}}};
        yield {type: 'completed', finishReason: 'tool_calls', usage};
        return;
      }
      if (idx === 2) {
        yield {type: 'toolCallComplete', call: {id: 'r1', name: 'read', input: {path: 'src/widget.ts'}}};
        yield {type: 'completed', finishReason: 'tool_calls', usage};
        return;
      }
      yield {type: 'textDelta', text: 'Created and updated src/widget.ts.'};
      yield {type: 'completed', finishReason: 'stop', usage};
    },
  };

  const tools: ToolPort = {
    descriptors: () => [
      {name: 'write', description: 'Write file', capability: 'fs.write', inputSchema: {type: 'object'}},
      {name: 'apply_patch', description: 'Patch file', capability: 'fs.write', inputSchema: {type: 'object'}},
      {name: 'read', description: 'Read file', capability: 'fs.read', inputSchema: {type: 'object'}},
    ],
    invoke: async (call: ToolCall): Promise<ToolResult> => {
      if (call.name === 'write') return {callId: call.id, name: call.name, status: 'ok', content: writeReceipt};
      if (call.name === 'apply_patch') return {callId: call.id, name: call.name, status: 'ok', content: patchReceipt};
      return {callId: call.id, name: call.name, status: 'ok', content: 'export const widget = true;'};
    },
  };

  const conv = new Conversation(selection, model, store, undefined, tools);
  for await (const ev of conv.send('Create and refine src/widget.ts')) {
    if (ev.type === 'toolResult') toolResultEvents.push(ev.result);
  }

  expect(seenRequests).toHaveLength(4);
  const [req0, req1, req2, req3] = seenRequests as [ModelRequest, ModelRequest, ModelRequest, ModelRequest];

  // 1) ModelRequest tool messages for write & apply_patch are compacted to < 300 bytes with exact stats.
  const writeMsgInReq3 = req3.messages.find(m => m.role === 'tool' && m.toolCallId === 'w1');
  const patchMsgInReq3 = req3.messages.find(m => m.role === 'tool' && m.toolCallId === 'p1');
  expect(writeMsgInReq3).toBeDefined();
  expect(patchMsgInReq3).toBeDefined();
  expect(Buffer.byteLength(writeMsgInReq3!.content)).toBeLessThan(300);
  expect(Buffer.byteLength(patchMsgInReq3!.content)).toBeLessThan(300);

  expect(JSON.parse(writeMsgInReq3!.content)).toEqual({
    status: 'applied',
    changes: [{path: 'src/widget.ts', action: 'add', additions: 280, deletions: 0}],
    diffsOmitted: true,
  });
  expect(JSON.parse(patchMsgInReq3!.content)).toEqual({
    status: 'applied',
    changes: [{path: 'src/widget.ts', action: 'update', additions: 200, deletions: 100}],
    diffsOmitted: true,
    diagnostics,
  });

  // 2) Prefix cache stays 100% byte-identical across consecutive rounds.
  expect(JSON.stringify(req1.messages.slice(0, req0.messages.length))).toBe(JSON.stringify(req0.messages));
  expect(JSON.stringify(req2.messages.slice(0, req1.messages.length))).toBe(JSON.stringify(req1.messages));
  expect(JSON.stringify(req3.messages.slice(0, req2.messages.length))).toBe(JSON.stringify(req2.messages));

  // 3) UI toolResult events keep 100% original diff, beforeHash, afterHash, beforeMode, afterMode.
  const uiWrite = toolResultEvents.find(r => r.callId === 'w1');
  const uiPatch = toolResultEvents.find(r => r.callId === 'p1');
  expect(uiWrite?.content).toBe(writeReceipt);
  expect(uiPatch?.content).toBe(patchReceipt);

  // 4) Durable SQLite messages and execution journal keep 100% full receipt verbatim.
  const recovered = store.recover(conv.id);
  const storedWrite = recovered.messages.find(m => m.role === 'tool' && m.toolCallId === 'w1');
  const storedPatch = recovered.messages.find(m => m.role === 'tool' && m.toolCallId === 'p1');
  expect(storedWrite?.content).toBe(writeReceipt);
  expect(storedPatch?.content).toBe(patchReceipt);

  const journalToolResults = recovered.turns[0]!.events.filter(e => e.data.type === 'tool.result').map(
    e => (e.data as {type: 'tool.result'; result: ToolResult}).result,
  );
  expect(journalToolResults.find(r => r.callId === 'w1')?.content).toBe(writeReceipt);
  expect(journalToolResults.find(r => r.callId === 'p1')?.content).toBe(patchReceipt);

  const parsedStoredPatch = JSON.parse(storedPatch!.content);
  expect(parsedStoredPatch.changes[0].diff).toContain('+export const addedLine_0');
  expect(parsedStoredPatch.changes[0].beforeHash).toBe('a'.repeat(64));
  expect(parsedStoredPatch.changes[0].afterHash).toBe('b'.repeat(64));
});

test('plain-text errors and refusals from file-change tools remain 100% verbatim in ModelRequest', async () => {
  const {store} = createStore();
  const seenRequests: ModelRequest[] = [];
  let round = 0;

  const model: ModelPort = {
    generate: async () => {
      throw new FutrynError('UNSUPPORTED');
    },
    async *stream(request): AsyncGenerator<ModelEvent> {
      seenRequests.push(structuredClone(request));
      const idx = round++;
      if (idx === 0) {
        yield {type: 'toolCallComplete', call: {id: 'e1', name: 'edit', input: {path: 'src/missing.ts'}}};
        yield {type: 'completed', finishReason: 'tool_calls', usage};
        return;
      }
      if (idx === 1) {
        yield {type: 'toolCallComplete', call: {id: 'w1', name: 'write', input: {path: '/etc/passwd'}}};
        yield {type: 'completed', finishReason: 'tool_calls', usage};
        return;
      }
      yield {type: 'textDelta', text: 'Reported the error and refusal.'};
      yield {type: 'completed', finishReason: 'stop', usage};
    },
  };

  const tools: ToolPort = {
    descriptors: () => [
      {name: 'edit', description: 'Edit file', capability: 'fs.write', inputSchema: {type: 'object'}},
      {name: 'write', description: 'Write file', capability: 'fs.write', inputSchema: {type: 'object'}},
    ],
    invoke: async (call: ToolCall): Promise<ToolResult> => {
      if (call.name === 'edit') {
        return {
          callId: call.id,
          name: call.name,
          status: 'error',
          code: 'NOT_FOUND',
          content: 'src/missing.ts does not exist. Use write to create a new file.',
        };
      }
      return {
        callId: call.id,
        name: call.name,
        status: 'denied',
        code: 'DENIED',
        content: 'Access denied: the path is outside the approved workspace.',
      };
    },
  };

  const conv = new Conversation(selection, model, store, undefined, tools);
  for await (const _ of conv.send('Edit missing file')) {
    /* drain */
  }

  expect(seenRequests).toHaveLength(3);
  const [req0, req1, req2] = seenRequests as [ModelRequest, ModelRequest, ModelRequest];
  const errMsg = req2.messages.find(m => m.role === 'tool' && m.toolCallId === 'e1');
  const deniedMsg = req2.messages.find(m => m.role === 'tool' && m.toolCallId === 'w1');

  expect(errMsg?.content).toBe('[error: NOT_FOUND] src/missing.ts does not exist. Use write to create a new file.');
  expect(deniedMsg?.content).toBe('[denied: DENIED] Access denied: the path is outside the approved workspace.');
  expect(JSON.stringify(req1.messages.slice(0, req0.messages.length))).toBe(JSON.stringify(req0.messages));
  expect(JSON.stringify(req2.messages.slice(0, req1.messages.length))).toBe(JSON.stringify(req1.messages));
});

test('subsequent turns recovered from SQLite keep compacted receipts and accurate token estimates before compaction', async () => {
  const {store} = createStore();
  const writeReceipt = buildReceipt('src/large-view.tsx', 'add', 280, 0);
  expect(Buffer.byteLength(writeReceipt)).toBeGreaterThan(22_000);

  const turn1Requests: ModelRequest[] = [];
  let turn1Round = 0;
  const turn1Model: ModelPort = {
    generate: async () => {
      throw new FutrynError('UNSUPPORTED');
    },
    async *stream(request): AsyncGenerator<ModelEvent> {
      turn1Requests.push(structuredClone(request));
      if (turn1Round++ === 0) {
        yield {type: 'toolCallComplete', call: {id: 'w-large', name: 'write', input: {path: 'src/large-view.tsx'}}};
        yield {type: 'completed', finishReason: 'tool_calls', usage};
        return;
      }
      yield {type: 'textDelta', text: 'Wrote src/large-view.tsx.'};
      yield {type: 'completed', finishReason: 'stop', usage};
    },
  };

  const tools: ToolPort = {
    descriptors: () => [
      {name: 'write', description: 'Write file', capability: 'fs.write', inputSchema: {type: 'object'}},
    ],
    invoke: async call => ({callId: call.id, name: call.name, status: 'ok', content: writeReceipt}),
  };

  // Context window of 4 000 tokens: raw 22 KB diff alone would exceed ~7 500 tokens and blow up CONTEXT_LIMIT,
  // whereas compacted receipt fits comfortably without needing compaction or failing.
  const conv1 = new Conversation(selection, turn1Model, store, undefined, tools, undefined, undefined, {
    contextLimit: () => 4000,
    autoCompact: () => false,
  });
  for await (const _ of conv1.send('Write src/large-view.tsx')) {
    /* drain */
  }
  expect(turn1Requests).toHaveLength(2);

  // Turn 2 on a fresh Conversation instance recovering durable SQLite history (which still holds the 22 KB diff).
  const turn2Requests: ModelRequest[] = [];
  const turn2Model: ModelPort = {
    generate: async () => {
      throw new FutrynError('UNSUPPORTED');
    },
    async *stream(request): AsyncGenerator<ModelEvent> {
      turn2Requests.push(structuredClone(request));
      yield {type: 'textDelta', text: 'Follow-up completed using compacted history.'};
      yield {type: 'completed', finishReason: 'stop', usage};
    },
  };
  const conv2 = new Conversation(
    selection,
    turn2Model,
    store,
    {id: conv1.id, messages: store.recover(conv1.id).messages},
    tools,
    undefined,
    undefined,
    {
      contextLimit: () => 4000,
      autoCompact: () => false,
    },
  );
  for await (const _ of conv2.send('Summarize what was written')) {
    /* drain */
  }

  expect(turn2Requests).toHaveLength(1);
  const turn2WriteMsg = turn2Requests[0]!.messages.find(m => m.role === 'tool' && m.toolCallId === 'w-large');
  expect(turn2WriteMsg).toBeDefined();
  expect(Buffer.byteLength(turn2WriteMsg!.content)).toBeLessThan(300);
  // Byte-identical with Turn 1 round 1's compacted tool message.
  const turn1WriteMsg = turn1Requests[1]!.messages.find(m => m.role === 'tool' && m.toolCallId === 'w-large');
  expect(turn2WriteMsg!.content).toBe(turn1WriteMsg!.content);

  // Durable SQLite record still retains full 22 KB diff.
  const stored = store.recover(conv1.id).messages.find(m => m.role === 'tool' && m.toolCallId === 'w-large');
  expect(stored?.content).toBe(writeReceipt);
});

test('compactFileChangeReceiptForModel keeps small post-format diffs intact without marking diffsOmitted', () => {
  const smallDiff = [
    '--- a/src/formatted.ts',
    '+++ b/src/formatted.ts',
    '@@ -1,2 +1,4 @@',
    '-const a=1',
    '-const b=2',
    '+const a = 1;',
    '+const b = 2;',
    '+export const sum = a + b;',
    '+export const diff = a - b;',
    '',
  ].join('\n');
  expect(Buffer.byteLength(smallDiff, 'utf8')).toBeLessThanOrEqual(4096);

  const raw = JSON.stringify({
    status: 'applied',
    format: 'prettier',
    changes: [
      {
        path: 'src/formatted.ts',
        action: 'update',
        beforeMode: 0o100644,
        afterMode: 0o100644,
        beforeHash: 'a'.repeat(64),
        afterHash: 'b'.repeat(64),
        diff: smallDiff,
      },
    ],
    createdDirectories: [],
    remaining: [],
    diffsOmitted: false,
  });

  const compacted = compactFileChangeReceiptForModel(raw);
  const parsed = JSON.parse(compacted) as {
    status: string;
    format?: string;
    diffsOmitted?: boolean;
    changes: Array<Record<string, unknown>>;
  };
  expect(parsed).toEqual({
    status: 'applied',
    format: 'prettier',
    changes: [
      {
        path: 'src/formatted.ts',
        action: 'update',
        additions: 4,
        deletions: 2,
        diff: smallDiff,
      },
    ],
  });
  expect(parsed.diffsOmitted).toBeUndefined();
  expect(compactFileChangeReceiptForModel(compacted)).toBe(compacted);

  // Whitespace-only format value does not trigger post-format diff preservation.
  const blankFormatRaw = JSON.stringify({
    status: 'applied',
    format: '   ',
    changes: [{path: 'src/formatted.ts', action: 'update', diff: smallDiff}],
    diffsOmitted: false,
  });
  const blankFormatParsed = JSON.parse(compactFileChangeReceiptForModel(blankFormatRaw)) as {
    diffsOmitted?: boolean;
    changes: Array<Record<string, unknown>>;
  };
  expect(blankFormatParsed.changes[0]!.diff).toBeUndefined();
  expect(blankFormatParsed.diffsOmitted).toBe(true);
});

test('compactFileChangeReceiptForModel truncates large post-format diffs cleanly on UTF-8 boundaries and bounds receipt total', () => {
  const suffix = '\n[... diff truncated ...]';

  // Exercise 4 byte-offset alignments so truncation crosses multibyte Vietnamese and 4-byte emoji characters.
  for (let pad = 0; pad < 4; pad++) {
    const lines = [
      '--- a/src/unicode.ts',
      '+++ b/src/unicode.ts',
      '@@ -1,2 +1,90 @@',
      `-const cũ = '${'x'.repeat(pad)}giá trị ban đầu 🚀';`,
      `-const cũ2 = 'dòng bị xoá ✨';`,
    ];
    for (let i = 0; i < 90; i++) {
      lines.push(`+export const mục_${i} = '${'a'.repeat(pad)}Tiếng Việt có dấu 🚀✨🔥🎉 dòng ${i}';`);
    }
    const largeUtf8Diff = lines.join('\n') + '\n';
    expect(Buffer.byteLength(largeUtf8Diff, 'utf8')).toBeGreaterThan(4096);

    const raw = JSON.stringify({
      status: 'applied',
      format: 'prettier',
      changes: [
        {
          path: 'src/unicode.ts',
          action: 'update',
          beforeHash: 'a'.repeat(64),
          afterHash: 'b'.repeat(64),
          diff: largeUtf8Diff,
        },
      ],
      diffsOmitted: false,
    });

    const compacted = compactFileChangeReceiptForModel(raw);
    const parsed = JSON.parse(compacted) as {
      format?: string;
      diffsOmitted?: boolean;
      changes: Array<{path: string; additions: number; deletions: number; diff?: string}>;
    };
    expect(parsed.format).toBe('prettier');
    expect(parsed.diffsOmitted).toBe(true);
    expect(parsed.changes[0]!.additions).toBe(90);
    expect(parsed.changes[0]!.deletions).toBe(2);
    expect(typeof parsed.changes[0]!.diff).toBe('string');
    const keptDiff = parsed.changes[0]!.diff!;
    expect(Buffer.byteLength(keptDiff, 'utf8')).toBeLessThanOrEqual(4096);
    expect(keptDiff.endsWith(suffix)).toBe(true);
    expect(keptDiff.includes('\uFFFD')).toBe(false);
    // Calling compaction twice stays 100% byte-identical and keeps original line counts.
    expect(compactFileChangeReceiptForModel(compacted)).toBe(compacted);
  }

  // Multi-file receipt with formatter bounds total retained diff bytes across all changes.
  const mediumDiff = (index: number) => {
    const body = Array.from({length: 52}, (_, i) => `+export const v_${index}_${i} = '${'k'.repeat(42)}';`).join('\n');
    return `--- a/src/f${index}.ts\n+++ b/src/f${index}.ts\n@@ -0,0 +1,52 @@\n${body}\n`;
  };
  const d0 = mediumDiff(0);
  const d1 = mediumDiff(1);
  const d2 = mediumDiff(2);
  expect(Buffer.byteLength(d0, 'utf8')).toBeGreaterThan(3000);
  expect(Buffer.byteLength(d0, 'utf8')).toBeLessThanOrEqual(4096);

  const multiRaw = JSON.stringify({
    status: 'applied',
    format: 'prettier',
    changes: [
      {path: 'src/f0.ts', action: 'add', diff: d0},
      {path: 'src/f1.ts', action: 'add', diff: d1},
      {path: 'src/f2.ts', action: 'add', diff: d2},
    ],
    diffsOmitted: false,
  });
  const multiCompacted = compactFileChangeReceiptForModel(multiRaw);
  const multiParsed = JSON.parse(multiCompacted) as {
    format?: string;
    diffsOmitted?: boolean;
    changes: Array<{path: string; additions: number; deletions: number; diff?: string}>;
  };
  expect(multiParsed.format).toBe('prettier');
  expect(multiParsed.diffsOmitted).toBe(true);
  expect(multiParsed.changes[0]!.diff).toBe(d0);
  expect(multiParsed.changes[1]!.diff).toBe(d1);
  expect(multiParsed.changes[2]!.diff).toBeUndefined();
  expect(multiParsed.changes[2]!.additions).toBe(52);
  const totalDiffBytes = multiParsed.changes.reduce(
    (sum, change) => sum + (change.diff ? Buffer.byteLength(change.diff, 'utf8') : 0),
    0,
  );
  expect(totalDiffBytes).toBeLessThanOrEqual(8192);
  expect(compactFileChangeReceiptForModel(multiCompacted)).toBe(multiCompacted);
});

test('isCommentaryOnlyReplay identifies commentary-only Responses API replays', () => {
  const buildReplay = (protocol: ProviderReplay['protocol'], parts: ProviderReplay['parts']): ProviderReplay => ({
    version: 1,
    providerId: 'openai',
    accountId: selection.accountId,
    protocol,
    modelId: 'gpt-5',
    endpointHash: 'a'.repeat(64),
    parts,
  });

  expect(isCommentaryOnlyReplay(undefined)).toBe(false);

  // Responses replay with only commentary text (without or with reasoning part) -> true.
  expect(
    isCommentaryOnlyReplay(
      buildReplay('responses', [{type: 'text', text: 'Inspecting files...', metadata: {phase: 'commentary'}}]),
    ),
  ).toBe(true);
  expect(
    isCommentaryOnlyReplay(
      buildReplay('responses', [
        {type: 'reasoning', text: 'Plan next step', metadata: {itemId: 'rs_1'}},
        {type: 'text', text: 'Running the test suite now.', metadata: {phase: 'commentary', itemId: 'msg_1'}},
      ]),
    ),
  ).toBe(true);

  // Responses replay with both commentary and final_answer -> false.
  expect(
    isCommentaryOnlyReplay(
      buildReplay('responses', [
        {type: 'text', text: 'Checking tests...', metadata: {phase: 'commentary'}},
        {type: 'text', text: 'All tests pass.', metadata: {phase: 'final_answer'}},
      ]),
    ),
  ).toBe(false);
  expect(
    isCommentaryOnlyReplay(
      buildReplay('responses', [
        {type: 'text', text: 'Checking tests...', metadata: {phase: 'commentary'}},
        {type: 'text', text: '', metadata: {phase: 'final_answer'}},
      ]),
    ),
  ).toBe(false);

  // Responses replay with empty or whitespace-only commentary -> false.
  expect(
    isCommentaryOnlyReplay(buildReplay('responses', [{type: 'text', text: '', metadata: {phase: 'commentary'}}])),
  ).toBe(false);
  expect(
    isCommentaryOnlyReplay(
      buildReplay('responses', [{type: 'text', text: '   \n\t  ', metadata: {phase: 'commentary'}}]),
    ),
  ).toBe(false);

  // Responses replay with unphased non-empty text -> false.
  expect(isCommentaryOnlyReplay(buildReplay('responses', [{type: 'text', text: 'Final reply without phase.'}]))).toBe(
    false,
  );
  expect(
    isCommentaryOnlyReplay(
      buildReplay('responses', [
        {type: 'text', text: 'Working on it...', metadata: {phase: 'commentary'}},
        {type: 'text', text: 'Here is the answer.'},
      ]),
    ),
  ).toBe(false);

  // Responses replay with only reasoning -> false.
  expect(isCommentaryOnlyReplay(buildReplay('responses', [{type: 'reasoning', text: 'Thinking only'}]))).toBe(false);

  // Non-responses protocols -> false.
  for (const protocol of ['chat', 'anthropic', 'gemini'] as const) {
    expect(
      isCommentaryOnlyReplay(
        buildReplay(protocol, [{type: 'text', text: 'Commentary on non-responses', metadata: {phase: 'commentary'}}]),
      ),
    ).toBe(false);
  }
});
