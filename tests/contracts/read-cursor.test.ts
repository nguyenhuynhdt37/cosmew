import {afterEach, expect, test} from 'bun:test';
import {closeSync, mkdtempSync, openSync, renameSync, rmSync, symlinkSync, writeFileSync, writeSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {ToolResult} from '@cosmew/contracts';
import {Redactor, SessionGrants} from '@cosmew/security';
import {DEFAULT_SANDBOX_CONFIG, ToolDispatcher, type ToolDispatcherOptions} from '@cosmew/tools';
import {WorkspaceRoot} from '@cosmew/workspace';

const large = 8 * 1024 * 1024;
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, {recursive: true, force: true});
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'cosmew-read-cursor-'));
  roots.push(root);
  const target = join(root, 'fixture.txt');
  let session = 'main';
  let policy: 'deny' | 'ask' | undefined;
  let onApproval: () => void = () => {};
  const redactor = new Redactor();
  const grants = new SessionGrants();
  const options: ToolDispatcherOptions = {
    workspace: new WorkspaceRoot(root),
    grants,
    sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, readOnly: false}),
    redact: value => redactor.text(value),
    redactStream: () => redactor.scopedStream(),
    sessionId: () => session,
    readPolicy: () => policy,
    approve: async () => {
      onApproval();
      return 'session';
    },
  };
  const dispatcher = new ToolDispatcher(options);
  const call = (name: string, input: unknown, signal?: AbortSignal) =>
    dispatcher.invoke({id: crypto.randomUUID(), name, input}, signal);
  const read = (input: object, signal?: AbortSignal) => call('read', {path: 'fixture.txt', ...input}, signal);
  return {
    call,
    read,
    redactor,
    grants,
    root,
    target,
    session: (id: string) => {
      session = id;
    },
    policy: (next: typeof policy, beforeReturn?: () => void) => {
      policy = next;
      onApproval = beforeReturn ?? (() => {});
    },
  };
}

const cursorFooter = /\n\n\[continue line \d+ with read cursor ([\da-f-]+)\]$/;
function cursor(result: ToolResult): string | undefined {
  return cursorFooter.exec(result.content)?.[1];
}

test('large selected lines can reach a marker past 8 MiB without exposing a split credential', async () => {
  const f = fixture();
  const prefix = 'select this line ';
  const syntheticValue = 'dummy-payload-'.repeat(Math.ceil(large / 14));
  const line = prefix + 'Bearer ' + syntheticValue + ' near-EOF 🔑';
  // Put CRLF on different input chunks while keeping the selected line a single raw line.
  const pad = 'x'.repeat(8191 - (Buffer.byteLength(line) % 8192));
  const selected = line + pad;
  writeFileSync(f.target, selected + '\r\nskip this next line');
  const parts: string[] = [];
  let result = await f.read({column: 1});
  let calls = 0;
  let progressOnly = false;
  for (;;) {
    expect(result.status).toBe('ok');
    const visible = result.content.replace(cursorFooter, '').replace(/^1\t/, '');
    parts.push(visible);
    const next = cursor(result);
    expect(result.truncated).toBe(next ? true : undefined);
    if (!next) break;
    progressOnly ||= visible.length === 0;
    if (++calls > 25) throw new Error('Read cursor did not make progress');
    result = await f.read({cursor: next});
  }
  expect(progressOnly).toBe(true);
  expect(parts.join('')).toBe(f.redactor.text(selected));
  expect(parts.join('')).toContain('near-EOF 🔑');
});

test('cursor rejects another path, a new conversation, stale granted authority, and changed redaction', async () => {
  const f = fixture();
  writeFileSync(f.target, 'x'.repeat(large) + ' marker');
  writeFileSync(join(f.root, 'other.txt'), 'other path');
  const initial = async () => cursor(await f.read({column: 1}))!;
  const first = await initial();
  expect(await f.read({path: 'other.txt', cursor: first})).toMatchObject({code: 'READ_CURSOR_UNAVAILABLE'});
  f.session('other');
  expect(await f.read({cursor: first})).toMatchObject({code: 'READ_CURSOR_UNAVAILABLE'});
  f.session('main');
  expect(await f.read({cursor: first, column: 1})).toMatchObject({code: 'INVALID_INPUT'});
  f.redactor.register('dummy-new-secret');
  expect(await f.read({cursor: first})).toMatchObject({code: 'READ_CURSOR_UNAVAILABLE'});
  f.policy('ask');
  const granted = await initial();
  f.grants.revoke('fs.read', f.target);
  expect(await f.read({cursor: granted})).toMatchObject({code: 'READ_CURSOR_UNAVAILABLE'});
  const denied = await initial();
  f.policy('deny');
  expect(await f.read({cursor: denied})).toMatchObject({status: 'denied'});
});

test('cursor refuses same-size replacement and obeys approval cancellation', async () => {
  const f = fixture();
  const content = 'x'.repeat(large) + ' marker';
  writeFileSync(f.target, content);
  const initial = async () => cursor(await f.read({column: 1}))!;
  const replaced = await initial();
  const replacement = join(f.root, 'replacement');
  writeFileSync(replacement, content);
  renameSync(replacement, f.target);
  expect(await f.read({cursor: replaced})).toMatchObject({status: 'error', code: 'READ_CURSOR_UNAVAILABLE'});
  f.policy('ask');
  const active = await initial();
  f.grants.clear('fs.read');
  const abort = new AbortController();
  f.policy('ask', () => abort.abort());
  await expect(f.read({cursor: active}, abort.signal)).rejects.toMatchObject({code: 'CANCELLED'});
  expect(await f.read({cursor: active})).toMatchObject({code: 'READ_CURSOR_UNAVAILABLE'});
});

test('a large file can page a short line and small numeric column reads retain their form', async () => {
  const f = fixture();
  writeFileSync(f.target, 'line 1\r\n' + 'x'.repeat(large));
  const result = await f.read({column: 2});
  expect(result).toMatchObject({status: 'ok', content: '1\tine 1'});
  expect(cursor(result)).toBeUndefined();
  writeFileSync(f.target, 'line 1\r\n');
  const small = await f.read({column: 1});
  expect(small).toMatchObject({status: 'ok', content: '1\tline 1'});
  expect((await f.call('edit', {path: 'fixture.txt', old_string: 'line 1', new_string: 'updated'})).code).toBe(
    'READ_REQUIRED',
  );
  const whole = await f.read({});
  expect(whole).toMatchObject({status: 'ok', content: '1\tline 1'});
  expect(cursor(whole)).toBeUndefined();
  expect(await f.call('edit', {path: 'fixture.txt', old_string: 'line 1', new_string: 'updated'})).toMatchObject({
    status: 'ok',
  });
});

test('a selected line past 128 MiB stays reachable through bounded progress calls', async () => {
  const f = fixture();
  const fd = openSync(f.target, 'w');
  try {
    writeSync(fd, 'before'.repeat(1400), 0, 'utf8');
    writeSync(fd, '\nline after the former scan cutoff 🔑\n', 128 * 1024 * 1024 + 1, 'utf8');
  } finally {
    closeSync(fd);
  }
  let result = await f.read({offset: 2, column: 1});
  let calls = 0;
  for (let next = cursor(result); next; next = cursor(result)) {
    expect(result.status).toBe('ok');
    expect(result.content.replace(cursorFooter, '')).toBe('');
    if (++calls > 160) throw new Error('Read cursor did not reach the selected line');
    result = await f.read({cursor: next});
  }
  expect(calls).toBeGreaterThan(1);
  expect(result).toMatchObject({status: 'ok', content: '2\tline after the former scan cutoff 🔑'});
});

test('cursor resumes at the canonical target, consumes a token once, and preserves numeric columns', async () => {
  const f = fixture();
  writeFileSync(f.target, '\uFEFFfirst\r\n\uFEFF🔑first page ' + 'x'.repeat(large) + '\n\n');
  const absoluteAlias = join(f.root, 'alias.txt');
  symlinkSync('fixture.txt', absoluteAlias);
  expect(await f.read({column: 1})).toMatchObject({status: 'ok', content: '1\tfirst'});
  expect(await f.read({offset: 2, column: 3})).toMatchObject({status: 'error', code: 'INVALID_INPUT'});
  const first = await f.read({offset: 2, column: 2});
  expect(first.content.startsWith('2\t🔑first page ')).toBe(true);
  const token = cursor(first)!;
  const next = await f.read({path: './alias.txt', cursor: token});
  expect(next.content.startsWith('2\tx')).toBe(true);
  expect(cursor(next)).not.toBe(token);
  expect(await f.read({cursor: token})).toMatchObject({code: 'READ_CURSOR_UNAVAILABLE'});

  // These checks use a large file with the empty line near the start to avoid a seek loop.
  writeFileSync(f.target, '\n\n' + 'x'.repeat(large));
  expect(await f.read({offset: 2, column: 1})).toMatchObject({status: 'ok', content: '2\t'});
  expect(await f.read({offset: 2, column: 2})).toMatchObject({status: 'error', code: 'INVALID_INPUT'});
  writeFileSync(f.target, 'x'.repeat(large) + '\n\n');
  let last = await f.read({offset: 2, column: 1});
  for (let step = 0; step < 10; step++) {
    const continuation = cursor(last);
    if (!continuation) break;
    last = await f.read({cursor: continuation});
  }
  expect(last).toMatchObject({status: 'ok', content: '2\t'});
});

test('default forward paging completes a wide row before advancing and leaves the file unchanged', async () => {
  const f = fixture();
  const original = 'first\r\n' + 'a'.repeat(4500) + ' tail 🔑\r\nthird\r\nBearer ' + 'b'.repeat(large) + '\r\nfinal';
  writeFileSync(f.target, original);
  const parts: string[] = [];
  let result = await f.read({});
  for (let page = 0; ; page++) {
    expect(result.status).toBe('ok');
    const content = result.content.replace(cursorFooter, '');
    if (content) parts.push(content);
    const next = cursor(result);
    if (!next) break;
    if (page > 20) throw new Error('Forward read did not finish');
    result = await f.read({cursor: next});
  }
  const rows = new Map<number, string>();
  for (const item of parts.flatMap(part => part.split('\n'))) {
    const match = /^(\d+)\t(.*)$/.exec(item)!;
    const line = Number(match[1]);
    expect(line).toBeGreaterThanOrEqual([...rows.keys()].at(-1) ?? 1);
    rows.set(line, (rows.get(line) ?? '') + match[2]);
  }
  expect([...rows.values()].join('\n')).toBe(f.redactor.text(original).replaceAll('\r\n', '\n'));
  expect(await Bun.file(f.target).text()).toBe(original);
});

test('forward numeric pages respect their limit and preserve redaction across CRLF', async () => {
  const f = fixture();
  f.redactor.register('registered-first\r\nregistered-last');
  const original =
    'skip\r\nBearer\r\ndummy-token\r\nregistered-first\r\nregistered-last\r\nkeep\r\nsk-' + 'x'.repeat(large);
  writeFileSync(f.target, original);
  let result = await f.read({offset: 3, limit: 2});
  expect(result.content.replace(cursorFooter, '')).toBe('3\t[REDACTED]\n4\t[REDACTED]');
  result = await f.read({cursor: cursor(result)!});
  expect(result.content.replace(cursorFooter, '')).toBe('5\t\n6\tkeep');
  expect(cursor(result)).toBeDefined();
});

test('a default read finds an unknown later line past 128 MiB using only returned cursors', async () => {
  const f = fixture();
  const fd = openSync(f.target, 'w');
  try {
    writeSync(fd, 'first line\nBearer ' + 'z'.repeat(8192), 0, 'utf8');
    // Zero bytes in the sparse part remain inside the synthetic Bearer value.
    writeSync(fd, '\nlate needle 🔑\nlast line\n', 128 * 1024 * 1024 + 16384, 'utf8');
  } finally {
    closeSync(fd);
  }
  const checksum = async () => {
    const hash = new Bun.CryptoHasher('sha256');
    for await (const bytes of Bun.file(f.target).stream()) hash.update(bytes);
    return hash.digest('hex');
  };
  const before = await checksum();
  let result = await f.read({});
  const seen: string[] = [];
  for (let calls = 0; ; calls++) {
    expect(result.status).toBe('ok');
    const body = result.content.replace(cursorFooter, '');
    if (body) seen.push(body);
    const next = cursor(result);
    if (!next) break;
    if (calls > 160) throw new Error('Forward cursor did not reach late rows');
    result = await f.read({cursor: next});
  }
  expect(seen.join('\n')).toBe('1\tfirst line\n2\tBearer [REDACTED]\n3\tlate needle 🔑\n4\tlast line');
  expect(await checksum()).toBe(before);
});
