import {describe, expect, test} from 'bun:test';
import type {ToolCall, ToolResult} from '@cosmew/contracts';
import type {TranscriptItem} from './model';
import {
  describeActiveProgress,
  formatSingleToolProgress,
  formatTurnFileChanges,
  summarizeTurnFileChanges,
} from './progress';

function makeResult(call: ToolCall, content: string, extra: Partial<ToolResult> = {}): ToolResult {
  return {
    callId: call.id,
    name: call.name,
    status: 'ok',
    content,
    ...extra,
  };
}

describe('describeActiveProgress', () => {
  test('reports truthful tool-specific progress for pending calls and summarizes parallel tools', () => {
    const readCall: ToolCall = {
      id: 'c1',
      name: 'read',
      input: {path: 'packages/core/src/runtime/deep/nested/dispatcher.ts'},
    };
    const grepCall: ToolCall = {id: 'c2', name: 'grep', input: {pattern: 'DisplayMode'}};
    const mcpCall: ToolCall = {id: 'c3', name: 'mcp__github__list_issues', input: {}};

    expect(
      describeActiveProgress(
        {id: 'a1', role: 'assistant', content: '', streaming: true, toolCalls: [readCall], toolResults: []},
        'tool',
        false,
      ),
    ).toEqual({verb: 'Reading …/nested/dispatcher.ts', activeTools: 1});

    expect(
      describeActiveProgress(
        {
          id: 'a2',
          role: 'assistant',
          content: '',
          streaming: true,
          toolCalls: [readCall, grepCall, mcpCall],
          toolResults: [makeResult(readCall, 'ok')],
        },
        'tool',
        false,
      ),
    ).toEqual({verb: 'Searching DisplayMode (+1 more)', activeTools: 2});

    expect(
      describeActiveProgress(
        {
          id: 'a3',
          role: 'assistant',
          content: '',
          streaming: true,
          toolCalls: [mcpCall],
          toolResults: [],
        },
        'tool',
        false,
      ),
    ).toEqual({verb: 'Running github:list_issues', activeTools: 1});
  });

  test('falls back to truthful provider phases when no tool calls are pending', () => {
    const completedCall: ToolCall = {id: 'c1', name: 'read', input: {path: 'a.ts'}};
    const settledItem: TranscriptItem = {
      id: 'a1',
      role: 'assistant',
      content: 'Hi',
      streaming: true,
      toolCalls: [completedCall],
      toolResults: [makeResult(completedCall, 'done')],
    };
    expect(describeActiveProgress(settledItem, 'streaming', false)).toEqual({verb: 'Responding', activeTools: 0});
    expect(describeActiveProgress(settledItem, 'reasoning', false)).toEqual({verb: 'Thinking', activeTools: 0});
    expect(describeActiveProgress(settledItem, undefined, true)).toEqual({verb: 'Thinking', activeTools: 0});
    expect(describeActiveProgress(settledItem, 'tool', false)).toEqual({verb: 'Running tools', activeTools: 0});
    expect(describeActiveProgress(undefined, undefined, false)).toEqual({verb: 'Working', activeTools: 0});
  });

  test('sanitizes control sequences from tool arguments', () => {
    const dirty: ToolCall = {
      id: 'c1',
      name: 'exec_command',
      input: {cmd: 'echo \x1b[31mhi\x1b[0m\nsecond'},
    };
    const progress = describeActiveProgress(
      {id: 'a1', role: 'assistant', content: '', streaming: true, toolCalls: [dirty], toolResults: []},
      'tool',
      false,
    );
    expect(progress.verb).not.toContain('\x1b');
    expect(progress.verb).not.toContain('\n');
    expect(progress.verb).toContain('Running echo');
  });

  test('formats generate_image progress concisely in English and Vietnamese', () => {
    const shortCall: ToolCall = {id: 'img1', name: 'generate_image', input: {path: 'public/hero.png', prompt: 'neon'}};
    const deepCall: ToolCall = {
      id: 'img2',
      name: 'generate_image',
      input: {path: 'apps/web/public/assets/hero/banner.png', prompt: 'neon'},
    };
    const noPathCall: ToolCall = {id: 'img3', name: 'generate_image', input: {prompt: 'neon skyline'}};

    expect(formatSingleToolProgress(shortCall, 'en')).toBe('Generating image public/hero.png');
    expect(formatSingleToolProgress(shortCall, 'vi')).toBe('Đang tạo ảnh public/hero.png');
    expect(formatSingleToolProgress(deepCall, 'en')).toBe('Generating image …/hero/banner.png');
    expect(formatSingleToolProgress(deepCall, 'vi')).toBe('Đang tạo ảnh …/hero/banner.png');
    expect(formatSingleToolProgress(noPathCall, 'en')).toBe('Generating image');
    expect(formatSingleToolProgress(noPathCall, 'vi')).toBe('Đang tạo ảnh');

    expect(
      describeActiveProgress(
        {id: 'a-img', role: 'assistant', content: '', streaming: true, toolCalls: [shortCall], toolResults: []},
        'tool',
        false,
        'vi',
      ),
    ).toEqual({verb: 'Đang tạo ảnh public/hero.png', activeTools: 1});
  });
});

describe('summarizeTurnFileChanges & formatTurnFileChanges', () => {
  test('aggregates deduplicated committed edits and ignores streaming, read-only, or denied results', () => {
    const editA: ToolCall = {id: 'e1', name: 'edit', input: {path: 'src/a.ts'}};
    const editA2: ToolCall = {id: 'e2', name: 'edit', input: {path: 'src/a.ts'}};
    const writeB: ToolCall = {id: 'w1', name: 'write', input: {path: 'src/nested/b.ts'}};
    const deniedC: ToolCall = {id: 'e3', name: 'edit', input: {path: 'src/c.ts'}};
    const readD: ToolCall = {id: 'r1', name: 'read', input: {path: 'src/d.ts'}};

    const receiptA = JSON.stringify({
      changes: [{path: 'src/a.ts', action: 'update', diff: '@@ -1,2 +1,3 @@\n-old\n+new1\n+new2\n ctx'}],
    });
    const receiptA2 = JSON.stringify({
      changes: [{path: 'src/a.ts', action: 'update', diff: '@@ -1,1 +1,1 @@\n-x\n+y'}],
    });
    const receiptB = JSON.stringify({
      changes: [{path: 'src/nested/b.ts', action: 'add', diff: '@@ -0,0 +1,2 @@\n+line1\n+line2'}],
    });
    const receiptDenied = JSON.stringify({
      changes: [{path: 'src/c.ts', action: 'update', diff: '@@ -1,1 +1,1 @@\n-a\n+b'}],
    });

    const base: TranscriptItem = {
      id: 't1',
      role: 'assistant',
      content: 'Done',
      toolCalls: [editA, editA2, writeB, deniedC, readD],
      toolResults: [
        makeResult(editA, receiptA),
        makeResult(editA2, receiptA2),
        makeResult(writeB, receiptB),
        makeResult(deniedC, receiptDenied, {status: 'denied'}),
        makeResult(readD, 'file content'),
      ],
    };

    expect(summarizeTurnFileChanges({...base, streaming: true})).toBeUndefined();

    const summary = summarizeTurnFileChanges(base);
    expect(summary).toEqual({
      files: ['src/a.ts', 'src/nested/b.ts'],
      additions: 5,
      deletions: 2,
    });

    const wide = formatTurnFileChanges(summary!, 100);
    expect(wide).toBe('Changed 2 files (+5 -2): src/a.ts, src/nested/b.ts · /diff to review · /undo to revert');
    expect(Bun.stringWidth(wide)).toBeLessThanOrEqual(100);

    const medium = formatTurnFileChanges(summary!, 56);
    expect(medium).toContain('Changed 2 files (+5 -2)');
    expect(medium).toContain('/diff');
    expect(Bun.stringWidth(medium)).toBeLessThanOrEqual(56);

    const narrow = formatTurnFileChanges(summary!, 36);
    expect(narrow).toContain('Changed 2 files (+5 -2)');
    expect(Bun.stringWidth(narrow)).toBeLessThanOrEqual(36);
  });
});
