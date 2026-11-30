import {afterEach, expect, test} from 'bun:test';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {SessionGrants} from '@cosmew/security';
import {ToolDispatcher} from '@cosmew/tools';
import {WorkspaceRoot} from '@cosmew/workspace';
import {ripgrepSearch} from '../../packages/tools/src/builtin/ripgrep';
import {clipLineAroundMatch, formatGrep, grepQuery} from '../../packages/tools/src/builtin/search';
import {LIMITS} from '../../packages/tools/src/limits';

const rg = Bun.which('rg');
const needle = 'NEEDLE_TOKEN_999';
const prefix = 'x'.repeat(2400) + 'Tiếng Việt 🚀🔥';
const needleStart = 3000;
const minifiedLine = prefix.padEnd(needleStart, 'x') + needle + 'y'.repeat(6000 - needleStart - needle.length);
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, {recursive: true, force: true});
});

function fixture(contents: string | Uint8Array) {
  const root = mkdtempSync(join(tmpdir(), 'cosmew-grep-window-'));
  roots.push(root);
  const path = 'fixture.txt';
  writeFileSync(join(root, path), contents);
  return {workspace: new WorkspaceRoot(root), path};
}

function fallbackGrep(workspace: WorkspaceRoot, input: Record<string, unknown>) {
  const tools = new ToolDispatcher({
    workspace,
    grants: new SessionGrants(),
    approve: async () => 'deny',
    redact: text => text,
    ripgrep: null,
  });
  return tools.invoke({id: crypto.randomUUID(), name: 'grep', input});
}

async function ripgrep(workspace: WorkspaceRoot, input: Parameters<typeof grepQuery>[0] & {path: string}) {
  const result = await ripgrepSearch({
    rg: rg!,
    workspace,
    base: workspace.resolve(input.path),
    query: grepQuery(input),
    deadline: Date.now() + 5000,
  });
  if ('error' in result) throw new Error(result.error);
  return result.files;
}

test('clipping preserves short lines and lines exactly at the limit', () => {
  const text = 'Tiếng Việt 🚀';
  expect(clipLineAroundMatch(text, text.length + 1)).toEqual({text, clipped: false});
  expect(clipLineAroundMatch(text, text.length)).toEqual({text, clipped: false});
});

test('clipping keeps the prefix for missing, invalid, and early spans', () => {
  const text = 'abc'.repeat(1000);
  const max = LIMITS.lineChars;
  const expected = {text: text.slice(0, max) + '…', clipped: true};
  for (const submatch of [
    undefined,
    {start: 12, end: 15},
    {start: -1, end: 2500},
    {start: 2600, end: 2500},
    {start: 2500, end: text.length + 1},
    {start: 2500.5, end: 2600},
  ]) {
    expect(clipLineAroundMatch(text, max, submatch)).toEqual(expected);
  }
});

test('a distant match appears in the center with context and ellipses on both sides', () => {
  const text = 'a'.repeat(2500) + needle + 'b'.repeat(2500);
  const max = LIMITS.lineChars;
  const side = (max - needle.length) / 2;
  expect(clipLineAroundMatch(text, max, {start: 2500, end: 2500 + needle.length})).toEqual({
    text: `…${'a'.repeat(side)}${needle}${'b'.repeat(side)}…`,
    clipped: true,
  });
});

test('an end-of-line match uses the final window with a leading ellipsis', () => {
  const text = 'x'.repeat(5000 - needle.length) + needle;
  const max = LIMITS.lineChars;
  expect(clipLineAroundMatch(text, max, {start: text.length - needle.length, end: text.length})).toEqual({
    text: '…' + text.slice(-max),
    clipped: true,
  });
});

test('a match wider than the window still shows its beginning and leading context', () => {
  const text = 'a'.repeat(2500) + 'START' + 'm'.repeat(3000) + 'END' + 'z'.repeat(500);
  const result = clipLineAroundMatch(text, LIMITS.lineChars, {start: 2500, end: 5508});
  expect(result.clipped).toBe(true);
  expect(result.text).toMatch(/^…a+STARTm+…$/);
  expect(result.text).toHaveLength(LIMITS.lineChars + 2);
});

test('both window boundaries and the prefix cut preserve surrogate pairs', () => {
  const text = 'a'.repeat(7) + '🚀abcXYdef🔥' + 'z'.repeat(10);
  const windowed = clipLineAroundMatch(text, 10, {start: 12, end: 14});
  const prefixed = clipLineAroundMatch('ab🚀🔥cd', 3);
  for (const result of [windowed, prefixed]) {
    expect(result.clipped).toBe(true);
    expect(result.text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  }
  expect(windowed.text).toBe('…abcXYdef…');
  expect(prefixed.text).toBe('ab…');
});

test('line clipping on an earlier page does not mark the final page as truncated', () => {
  const result = formatGrep(
    [
      {
        path: 'fixture.txt',
        count: 2,
        lines: [
          {line: 1, text: minifiedLine, match: true},
          {line: 2, text: needle, match: true},
        ],
      },
    ],
    {pattern: needle, offset: 1},
    '.',
    [],
  );
  expect(result.content).toBe(`fixture.txt:2:${needle}`);
  expect(result.truncated).toBeUndefined();
});

test.skipIf(!rg)('ripgrep converts UTF-8 byte offsets into UTF-16 spans on a long line', async () => {
  const {workspace, path} = fixture(minifiedLine + '\n');
  const input = {pattern: needle, path};
  const files = await ripgrep(workspace, input);
  const [line] = files[0]!.lines;
  expect(line?.submatch).toEqual({start: needleStart, end: needleStart + needle.length});
  expect(line?.text.slice(line.submatch?.start, line.submatch?.end)).toBe(needle);

  const formatted = formatGrep(files, input, path, []);
  expect(formatted.content).toStartWith(`${path}:1:…`);
  expect(formatted.content).toContain(needle);
  expect(formatted.truncated).toBe(true);
});

const firstLine = 'x'.repeat(3000) + 'Tiếng Việt 🚀 START';
const secondLine = '🔥 FINISH ' + 'y'.repeat(3000);
const multiline = {pattern: 'START\\r\\n🔥 FINISH', multiline: true};

test.skipIf(!rg)('ripgrep maps a multiline CRLF match onto the displayed text of each line', async () => {
  const {workspace, path} = fixture(`${firstLine}\r\n${secondLine}\r\n`);
  const files = await ripgrep(workspace, {...multiline, path});
  expect(files[0]?.lines).toEqual([
    {line: 1, text: firstLine, match: true, submatch: {start: firstLine.length - 5, end: firstLine.length}},
    {line: 2, text: secondLine, match: true, submatch: {start: 0, end: '🔥 FINISH'.length}},
  ]);
});

test.skipIf(!rg)('ripgrep safely skips non-UTF-8 line records', async () => {
  const {workspace, path} = fixture(Buffer.concat([Buffer.from([0xff]), Buffer.from(needle + '\n')]));
  expect(await ripgrep(workspace, {pattern: needle, path})).toEqual([]);
});

test('fallback grep finds and renders long-line matches on consecutive lines', async () => {
  const {workspace, path} = fixture(`${minifiedLine}\n${minifiedLine}\n`);
  const result = await fallbackGrep(workspace, {pattern: needle, path});
  expect(result.status).toBe('ok');
  const lines = result.content.split('\n');
  expect(lines).toHaveLength(2);
  for (const [index, line] of lines.entries()) {
    expect(line).toStartWith(`${path}:${index + 1}:…`);
    expect(line).toContain(needle);
  }
  expect(result.truncated).toBe(true);
});

test('fallback grep renders both sides of a multiline CRLF match', async () => {
  const {workspace, path} = fixture(`${firstLine}\r\n${secondLine}\r\n`);
  const result = await fallbackGrep(workspace, {...multiline, path});
  expect(result.status).toBe('ok');
  expect(result.content.split('\n')).toEqual([
    `${path}:1:…${firstLine.slice(-LIMITS.lineChars)} [line truncated]`,
    `${path}:2:${secondLine.slice(0, LIMITS.lineChars)}… [line truncated]`,
  ]);
  expect(result.truncated).toBe(true);
});

test('fallback worker preserves the rendered window when it bounds a very large line', async () => {
  const text = 'a'.repeat(40_000) + minifiedLine + 'b'.repeat(40_000);
  const {workspace, path} = fixture(text);
  const start = text.indexOf(needle);
  const input = {pattern: needle, path};
  const expected = formatGrep(
    [{path, count: 1, lines: [{line: 1, text, match: true, submatch: {start, end: start + needle.length}}]}],
    input,
    path,
    [],
  );
  const result = await fallbackGrep(workspace, input);
  expect(result.content).toBe(expected.content);
  expect(result.truncated).toBe(true);
});
