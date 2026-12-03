import {afterEach, beforeEach, expect, test} from 'bun:test';
import {mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {ToolResult} from '@cosmew/contracts';
import {SessionGrants} from '@cosmew/security';
import {DEFAULT_SANDBOX_CONFIG, ToolDispatcher} from '@cosmew/tools';
import {contentHash, WorkspaceRoot} from '@cosmew/workspace';
import {FileSystemRuntime} from '../../packages/tools/src/runtimes/filesystem';

const roots: string[] = [];
let previousReadElision: string | undefined;
beforeEach(() => {
  previousReadElision = process.env.COSMEW_OPT_READ_ELISION;
  process.env.COSMEW_OPT_READ_ELISION = 'on';
});
afterEach(() => {
  if (previousReadElision === undefined) delete process.env.COSMEW_OPT_READ_ELISION;
  else process.env.COSMEW_OPT_READ_ELISION = previousReadElision;
  for (const root of roots.splice(0)) rmSync(root, {recursive: true, force: true});
});

function fixture({
  withVisibility = true,
  redact = (s: string) => s,
  retain = (_ids: readonly string[]): boolean => true,
} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cosmew-p02-'));
  roots.push(root);
  const workspace = new WorkspaceRoot(root);
  let scope = {};
  let session = 'main-session';
  const visible = new Map<string, {hash: string; outputId?: string}>();
  const options = {
    workspace,
    sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, readOnly: false}),
    grants: new SessionGrants(),
    approve: async () => 'once' as const,
    redact,
    sessionId: () => session,
    ...(withVisibility && {
      readVisibility: (currentCall: string, sessionId: string) => {
        if (sessionId !== session) return undefined;
        return {
          scope,
          retain,
          visible: (callId: string, hash: string) => {
            const entry = visible.get(callId);
            return callId !== currentCall && hash === entry?.hash ? {outputId: entry.outputId} : undefined;
          },
        };
      },
    }),
  };
  const dispatcher = new ToolDispatcher(options);
  const call = (name: string, input: unknown, signal?: AbortSignal) =>
    dispatcher.invoke({id: crypto.randomUUID(), name, input}, signal);
  return {
    workspace,
    options,
    dispatcher,
    read: (input: Record<string, unknown> = {}) => call('read', {path: 'story.txt', ...input}),
    call,
    show: (result: Pick<ToolResult, 'callId' | 'content'>, outputId?: string) =>
      visible.set(result.callId, {hash: contentHash(result.content), outputId}),
    clear: () => visible.clear(),
    newScope: () => (scope = {}),
    newSession: () => (session = 'child-session'),
    write: (text: string | Buffer, path = 'story.txt') => writeFileSync(join(root, path), text),
  };
}
const line = (n: number) => `line ${n} ${'abcdef'.repeat(26)}`;
const story = (count = 12) => Array.from({length: count}, (_, n) => line(n + 1)).join('\n') + '\n';

test('deduplicates exact, nested and overlapping ranges through canonical paths', async () => {
  const f = fixture();
  f.write(story());
  symlinkSync('story.txt', join(f.workspace.root, 'alias.txt'));
  const first = await f.read({offset: 2, limit: 5});
  f.show(first, 'archive-test');
  for (const input of [
    {offset: 2, limit: 5},
    {path: './alias.txt', offset: 3, limit: 2},
  ]) {
    const result = await f.read(input);
    expect(result.content).toContain(first.callId);
    expect(result.content).toContain('output_id=archive-test');
    expect(result.content).toContain('force');
    expect(result.content).not.toContain(line(3));
  }
  const overlap = await f.read({offset: 4, limit: 5});
  expect(overlap.content).toContain('lines 4–6');
  expect(overlap.content).not.toContain(line(6));
  expect(overlap.content).toContain(`7\t${line(7)}`);
  expect(overlap.content).toContain(`8\t${line(8)}`);
  expect(overlap.content).toContain('offset 9');
  f.show(overlap);
  f.clear();
  f.show(overlap);
  const pruned = await f.read({offset: 4, limit: 5});
  expect(pruned.content).toContain(`4\t${line(4)}`);
  const forced = await f.read({offset: 3, limit: 2, force: true});
  expect(forced.content).toContain(`3\t${line(3)}`);
});

test('requires exact visible evidence from the same session and agent context', async () => {
  const f = fixture();
  f.write(story());
  const first = await f.read();
  expect((await f.read()).content).toBe(first.content);
  f.show({...first, content: 'a pruned summary'});
  expect((await f.read()).content).toBe(first.content);
  f.show(first);
  f.newScope();
  const fork = await f.read();
  expect(fork.content).toBe(first.content);
  f.show(fork);
  f.newSession();
  expect((await f.read()).content).toBe(first.content);
  const recovered = new ToolDispatcher(f.options);
  expect((await recovered.invoke({id: 'after-recovery', name: 'read', input: {path: 'story.txt'}})).content).toBe(
    first.content,
  );
});

test('a changed file after a successful edit can use numbered replacements when the base is visible', async () => {
  const f = fixture();
  f.write(story());
  const before = await f.read();
  f.show(before);
  expect((await f.call('edit', {path: 'story.txt', old_string: line(5), new_string: 'replacement'})).status).toBe('ok');
  const delta = await f.read();
  expect(delta.content).toContain(before.callId);
  expect(delta.content).toMatch(/\+ +5\treplacement/);
  expect(delta.content).not.toContain(line(4));
  f.clear();
  const full = await f.read();
  expect(full.content).toContain(line(4));
  expect(full.content).toContain('5\treplacement');
});

test('an external same-size rewrite with restored mtime still returns fresh content and establishes freshness', async () => {
  const f = fixture();
  f.write(story());
  const name = join(f.workspace.root, 'story.txt');
  const timestamp = new Date('2025-01-01T00:00:00Z');
  utimesSync(name, timestamp, timestamp);
  const first = await f.read();
  f.show(first);
  f.write(story().replace('line 5', 'row  5'));
  utimesSync(name, timestamp, timestamp);
  const fresh = await f.read();
  expect(fresh.content).toContain('row  5');
  expect(fresh.content).toContain(line(4));
  expect((await f.call('edit', {path: 'story.txt', old_string: 'row  5', new_string: 'new  5'})).status).toBe('ok');
});

test('reads a small page with bounded disk I/O and does not authorize edits from a partial disk snapshot', async () => {
  const f = fixture({withVisibility: false});
  f.write(story(45_000));
  const runtime = new FileSystemRuntime(f.options);
  const target = f.workspace.resolve('story.txt');
  const outcome = runtime.read(target, {path: 'story.txt', offset: 7, limit: 3});
  expect(outcome).toMatchObject({ok: true, content: expect.stringContaining(line(7))});
  expect(runtime.ledger.readCounters()).toMatchObject({reads: 1, elided: 0, partial: 0});
  expect(runtime.ledger.readCounters().diskBytesSaved).toBeGreaterThan(7_000_000);

  f.write(story(4000));
  await f.read({offset: 7, limit: 3});
  const edit = {path: 'story.txt', old_string: line(7), new_string: 'replacement'};
  expect((await f.call('edit', edit)).code).toBe('READ_REQUIRED');
  expect((await f.read({offset: 7, limit: 3, force: true})).status).toBe('ok');
  expect((await f.call('edit', edit)).status).toBe('ok');
});

test('the master toggle preserves legacy read results and argument validation', async () => {
  const previous = process.env.COSMEW_OPT_MODE;
  process.env.COSMEW_OPT_MODE = 'off';
  delete process.env.COSMEW_OPT_READ_ELISION;
  try {
    const f = fixture();
    f.write(story(3000));
    const first = await f.read({limit: 2});
    expect(first.content).toContain('[3000 lines total; continue with offset 3]');
    f.show(first);
    expect((await f.read({limit: 2})).content).toBe(first.content);
    expect((await f.read({force: true})).code).toBe('INVALID_INPUT');
    expect(f.dispatcher.descriptors().find(d => d.name === 'read')?.inputSchema.properties).not.toHaveProperty('force');
  } finally {
    if (previous === undefined) delete process.env.COSMEW_OPT_MODE;
    else process.env.COSMEW_OPT_MODE = previous;
  }
});

test('collects byte and projection counters without giving elisions edit authority', () => {
  const f = fixture();
  f.write(story());
  const runtime = new FileSystemRuntime(f.options);
  const file = f.workspace.resolve('story.txt');
  const args = {path: 'story.txt', offset: 1, limit: 8};
  const first = runtime.read(file, args, 'first');
  if (!first.ok) throw new Error(first.code);
  f.show({callId: 'first', content: first.content});

  runtime.ledger.forget(file.relative);
  const exact = runtime.read(file, args, 'exact');
  if (!exact.ok) throw new Error(exact.code);
  expect(exact.bytes).toBeUndefined();
  expect(runtime.ledger.check(file.relative, contentHash(story()))).toBe('unread');

  const overlap = runtime.read(file, {...args, offset: 5}, 'overlap');
  if (!overlap.ok) throw new Error(overlap.code);
  expect(overlap.content).toContain(line(9));
  expect(overlap.bytes).toBeUndefined();
  expect(runtime.ledger.check(file.relative, contentHash(story()))).toBe('unread');
  expect(runtime.ledger.readCounters()).toMatchObject({reads: 3, elided: 1, partial: 1, diskBytesSaved: 0});
  expect(runtime.ledger.readCounters().bytesSaved).toBeGreaterThan(1000);
});

test('a QA attestation still returns the real page and the structured path', async () => {
  const f = fixture();
  f.write(story());
  const first = await f.read();
  f.show(first);
  const qa = await f.dispatcher.invoke(
    {id: 'qa-read', name: 'read', input: {path: 'story.txt'}},
    undefined,
    undefined,
    undefined,
    {propose: async () => false, qaReadPaths: true},
  );
  expect(qa.content).toBe(first.content);
  expect(qa.verification?.readPaths).toEqual(['story.txt']);
});

test('redacted text, clipped lines and notebook or PDF evidence fall back to a regular read', async () => {
  let hide = false;
  const f = fixture({redact: s => (hide ? s.replaceAll('secret-value', '[REDACTED]') : s)});
  f.write(story().replace('line 5', 'secret-value'));
  const first = await f.read();
  f.show(first);
  hide = true;
  const redacted = await f.read();
  expect(redacted.content).toContain('[REDACTED]');
  expect(redacted.content).not.toContain('secret-value');
  expect(redacted.content).not.toContain(first.callId);
  const samples = [
    {path: 'clip.txt', raw: 'x'.repeat(2100)},
    {path: 'sample.ipynb', raw: JSON.stringify({cells: [{cell_type: 'markdown', source: 'notebook body'}]})},
    {path: 'sample.bin', raw: '%PDF-1.0\n%%EOF'},
  ];
  for (const {path, raw} of samples) {
    f.write(raw, path);
    const prior = await f.read({path});
    expect(prior.status).toBe('ok');
    f.show(prior);
    const fresh = await f.read({path});
    expect(fresh.content).toBe(prior.content);
    expect(fresh.attachments).toEqual(prior.attachments);
  }
});

test('approved evidence cannot bypass a later read denial or an abort', async () => {
  const f = fixture();
  f.write(story());
  let deny = false;
  const dispatcher = new ToolDispatcher({...f.options, readPolicy: () => (deny ? 'deny' : undefined)});
  const call = (id: string, signal?: AbortSignal) =>
    dispatcher.invoke({id, name: 'read', input: {path: 'story.txt'}}, signal);
  const first = await call('first');
  f.show(first);
  deny = true;
  const denied = await call('denied');
  expect(denied.status).toBe('denied');
  expect(denied.content).not.toContain(line(1));
  deny = false;
  await expect(call('cancelled', AbortSignal.abort())).rejects.toThrow();
  expect((await call('allowed')).content).toContain('already in context');
});

test('a streamed range preserves UTF-8, CRLF and a wide line without skipping the next row', async () => {
  const f = fixture();
  f.write('x'.repeat(8_185) + '\n' + 'café\r\n' + '🌍\n' + 'padding\n'.repeat(25_000));
  const result = await f.read({offset: 2, limit: 2});
  expect(result.content).toBe('2\tcafé\n3\t🌍\n\n[continue with offset 4]');
  expect((await f.read({offset: 1, limit: 2})).content).toContain('… [line truncated]\n2\tcafé');
});

test('requires a guarantee that the cited page survives into the request containing the notice', async () => {
  const dependencies: string[][] = [];
  const f = fixture({
    retain: ids => {
      dependencies.push([...ids]);
      return false;
    },
  });
  f.write(story());
  const first = await f.read();
  f.show(first);
  const fresh = await f.read();
  expect(dependencies).toEqual([[first.callId]]);
  expect(fresh.content).toBe(first.content);
});
