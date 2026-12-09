import {afterEach, expect, test} from 'bun:test';
import {fstatSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WorkspaceDenied, WorkspaceRoot} from '@cosmew/workspace';
import {runRead} from '../../packages/tools/src/builtin/read';
import {LIMITS} from '../../packages/tools/src/limits';

const MiB = 1024 * 1024;
const cleanup: string[] = [];
afterEach(() => {
  for (const directory of cleanup.splice(0)) rmSync(directory, {recursive: true, force: true});
});

function tempDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'cosmew-large-read-'));
  cleanup.push(directory);
  return directory;
}

function fixture(content: string | Buffer, path = 'sample.txt') {
  const workspace = new WorkspaceRoot(tempDirectory());
  const absolute = join(workspace.root, path);
  writeFileSync(absolute, content);
  return {
    workspace,
    absolute,
    read: (offset?: number, limit?: number) => runRead(workspace, workspace.resolve(path), {path, offset, limit}),
  };
}

test('pages large UTF-8 text at the start, beyond 8 MiB, and from EOF', () => {
  const row = 'préfixe 🌍 xxxxxxxxxxxxxxxxxxxxxxx';
  const {read} = fixture(
    'one\ntwo\nthree\nfour\nfive\n' + (row + '\n').repeat(275_000) + 'six\nseven\neight\nnine\nten\n',
  );
  expect(read(1, 5)).toEqual({
    ok: true,
    content: '1\tone\n2\ttwo\n3\tthree\n4\tfour\n5\tfive\n\n[continue with offset 6]',
    truncated: true,
  });
  expect(read(275_005, 2)).toEqual({
    ok: true,
    content: `275005\t${row}\n275006\tsix\n\n[continue with offset 275007]`,
    truncated: true,
  });
  expect(read(-5)).toEqual({
    ok: true,
    content: '-5\tsix\n-4\tseven\n-3\teight\n-2\tnine\n-1\tten\n\n[line numbers relative to EOF]',
    truncated: false,
  });
  expect(read(-5, 2)).toEqual({
    ok: true,
    content: '-5\tsix\n-4\tseven\n\n[line numbers relative to EOF; continue with offset -3]',
    truncated: true,
  });
});

test('handles CRLF and UTF-8 code points split across 64 KiB chunks', () => {
  const first = 'first\n';
  const second = 'x'.repeat(65_535 - first.length) + '\r\n';
  const third = 'y'.repeat(65_533) + '\n';
  const {read} = fixture(first + second + third + '🌍\n' + 'padding\n'.repeat(1_150_000));
  expect(read(2, 3)).toEqual({
    ok: true,
    content:
      `2\t${'x'.repeat(LIMITS.lineChars)}… [line truncated]\n` +
      `3\t${'y'.repeat(LIMITS.lineChars)}… [line truncated]\n` +
      '4\t🌍\n\n[continue with offset 5]',
    truncated: true,
  });
});

test('strips CRLF at a chunk boundary even when the line itself fits', () => {
  const first = 'x'.repeat(65_529) + '\n';
  const {read} = fixture(first + 'café\r\nnext\n' + 'padding\n'.repeat(1_150_000));
  expect(read(2, 2)).toMatchObject({ok: true, content: '2\tcafé\n3\tnext\n\n[continue with offset 4]'});
});

test('clips a single huge line without splitting a surrogate pair', () => {
  const prefix = 'é'.repeat(LIMITS.lineChars - 1);
  const {read} = fixture(prefix + '🌍' + 'x'.repeat(9 * MiB));
  expect(read()).toEqual({ok: true, content: `1\t${prefix}… [line truncated]`, truncated: true});
  expect(read(2)).toEqual({ok: true, content: '[file has 1 lines; offset 2 is past the end]', truncated: false});
});

test('pages whole lines at the byte budget and resumes at the first omitted line', () => {
  const line = '界'.repeat(2_000);
  const {read} = fixture((line + '\n').repeat(1_600));
  expect(read(1, 9)).toEqual({
    ok: true,
    content: Array.from({length: 8}, (_, index) => `${index + 1}\t${line}`).join('\n') + '\n\n[continue with offset 9]',
    truncated: true,
  });
  expect(read(9, 1)).toMatchObject({ok: true, content: `9\t${line}\n\n[continue with offset 10]`});
});

test('caps forward scans when the requested start is beyond 128 MiB', () => {
  const {read, absolute} = fixture('start\n' + 'x'.repeat(8192));
  truncateSync(absolute, 129 * MiB);
  expect(read(3, 1)).toMatchObject({ok: false, code: 'FILE_TOO_LARGE', message: expect.stringContaining('128 MiB')});
});

test('tail cap reports a partial window and keeps only complete UTF-8 lines', () => {
  const {read} = fixture('🌍'.repeat(2_400_000) + '\r\nlast 🌍');
  expect(read(-2)).toEqual({
    ok: true,
    content: '-1\tlast 🌍\n\n[line numbers relative to EOF; tail scan limited to 8 MiB]',
    truncated: true,
  });
  expect(read(-1)).toEqual({
    ok: true,
    content: '-1\tlast 🌍\n\n[line numbers relative to EOF]',
    truncated: false,
  });
});

test('rejects large binary files and keeps notebooks bounded', () => {
  const bytes = Buffer.alloc(9 * MiB, 'x');
  bytes[8191] = 0;
  const binary = fixture(bytes);
  expect(binary.read(1, 5)).toEqual({ok: false, code: 'BINARY_FILE'});
  expect(binary.read(-5)).toEqual({ok: false, code: 'BINARY_FILE'});
  const notebook = fixture(' '.repeat(9 * MiB), 'large.IPYNB');
  expect(notebook.read(1, 5)).toEqual({ok: false, code: 'FILE_TOO_LARGE'});
});

test('keeps notebook clipping behavior', () => {
  const source = 'x'.repeat(LIMITS.lineChars + 1);
  const {read} = fixture(JSON.stringify({cells: [{cell_type: 'markdown', source}]}), 'sample.ipynb');
  expect(read()).toMatchObject({
    ok: true,
    content: `1\t[1] markdown\n2\t${source.slice(0, LIMITS.lineChars)}… [line truncated]`,
    truncated: false,
  });
});

test('refuses an outside symlink at resolution and after an intermediate directory swap', () => {
  const {workspace} = fixture('local');
  const outside = tempDirectory();
  writeFileSync(join(outside, 'sample.txt'), 'outside');
  symlinkSync(outside, join(workspace.root, 'link'));
  expect(() => workspace.resolve('link/sample.txt')).toThrow(WorkspaceDenied);

  const parent = join(workspace.root, 'parent');
  mkdirSync(parent);
  writeFileSync(join(parent, 'sample.txt'), 'nested');
  const resolved = workspace.resolve('parent/sample.txt');
  renameSync(parent, join(workspace.root, 'moved'));
  symlinkSync(outside, parent);
  expect(() => workspace.openReadVerified(resolved, () => undefined)).toThrow(WorkspaceDenied);
});

test('closes a verified file descriptor when its callback throws', () => {
  const {workspace} = fixture('local');
  const error = new Error('callback failed');
  let opened = -1;
  expect(() =>
    workspace.openReadVerified(workspace.resolve('sample.txt'), (fd, stat) => {
      opened = fd;
      expect(stat.isFile()).toBe(true);
      expect(stat.size).toBe(5);
      throw error;
    }),
  ).toThrow(error);
  expect(() => fstatSync(opened)).toThrow('EBADF');
});

test('small text keeps its original bytes and reports a clipped final line', () => {
  const line = 'x'.repeat(LIMITS.lineChars + 1);
  const {read} = fixture(line);
  expect(read()).toEqual({
    ok: true,
    content: `1\t${'x'.repeat(LIMITS.lineChars)}… [line truncated]`,
    bytes: new Uint8Array(Buffer.from(line)),
    truncated: true,
  });
});

function encodeUtf16(text: string, encoding: 'utf-16le' | 'utf-16be'): Buffer {
  const payload = Buffer.from(text, 'utf16le');
  if (encoding === 'utf-16be') {
    payload.swap16();
    return Buffer.concat([Buffer.from([0xfe, 0xff]), payload]);
  }
  return Buffer.concat([Buffer.from([0xff, 0xfe]), payload]);
}

test('pages large UTF-16LE and UTF-16BE BOM files from start and EOF while rejecting invalid UTF-16', () => {
  const filler = 'héllo 🌍 padding line\r\n'.repeat(200_000);
  const text = `first line\r\nsecond line\r\n${filler}penultimate\r\nfinal line\r\n`;
  for (const encoding of ['utf-16le', 'utf-16be'] as const) {
    const encoded = encodeUtf16(text, encoding);
    expect(encoded.byteLength).toBeGreaterThan(8 * MiB);
    const {read} = fixture(encoded, `large-${encoding}.txt`);
    expect(read(1, 2)).toEqual({
      ok: true,
      content: '1\tfirst line\n2\tsecond line\n\n[continue with offset 3]',
      truncated: true,
    });
    expect(read(-2)).toEqual({
      ok: true,
      content: '-2\tpenultimate\n-1\tfinal line\n\n[line numbers relative to EOF]',
      truncated: false,
    });
  }

  // UTF-32LE BOM (FF FE 00 00) and odd-length UTF-16 files must stay rejected as binary.
  const utf32Like = Buffer.concat([Buffer.from([0xff, 0xfe, 0x00, 0x00]), Buffer.alloc(9 * MiB, 0x41)]);
  expect(fixture(utf32Like, 'utf32.bin').read(1, 2)).toEqual({ok: false, code: 'BINARY_FILE'});
  const oddUtf16 = Buffer.concat([encodeUtf16('a'.repeat(4_500_000), 'utf-16le'), Buffer.from([0x41])]);
  expect(fixture(oddUtf16, 'odd-utf16.bin').read(1, 2)).toEqual({ok: false, code: 'BINARY_FILE'});
});
