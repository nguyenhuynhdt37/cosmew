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

test('a changed file after a successful edit always returns a contiguous full page', async () => {
  const f = fixture();
  f.write(story());
  const before = await f.read();
  f.show(before);
  expect((await f.call('edit', {path: 'story.txt', old_string: line(5), new_string: 'replacement'})).status).toBe('ok');
  const reread = await f.read();
  expect(reread.content).toContain(line(4));
  expect(reread.content).toContain('5\treplacement');
  expect(reread.content).not.toContain(before.callId);
  expect(reread.content).not.toMatch(/^\+ +5\treplacement/m);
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

test('reads a page with bounded disk I/O past 1 MiB and authorizes edits for ranged reads up to 1 MiB', async () => {
  const f = fixture({withVisibility: false});
  f.write(story(45_000));
  const runtime = new FileSystemRuntime(f.options);
  const target = f.workspace.resolve('story.txt');
  const outcome = runtime.read(target, {path: 'story.txt', offset: 7, limit: 3});
  expect(outcome).toMatchObject({ok: true, content: expect.stringContaining(line(7))});
  expect(runtime.ledger.readCounters()).toMatchObject({reads: 1, elided: 0, partial: 0});
  expect(runtime.ledger.readCounters().diskBytesSaved).toBeGreaterThan(7_000_000);
  expect(outcome.ok && outcome.bytes).toBeUndefined();
  expect(runtime.ledger.check(target.relative, contentHash(story(45_000)))).toBe('unread');

  f.write(story(4000));
  await f.read({offset: 7, limit: 3});
  const edit = {path: 'story.txt', old_string: line(7), new_string: 'replacement'};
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
    expect((await f.read({offset: 2, column: 6})).content).toBe(`2\t2 ${'abcdef'.repeat(26)}`);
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
  f.write('x'.repeat(8_185) + '\n' + 'café\r\n' + '🌍\n' + 'padding\n'.repeat(135_000));
  const result = await f.read({offset: 2, limit: 2});
  expect(result.content).toBe('2\tcafé\n3\t🌍\n\n[continue with offset 4]');
  expect((await f.read({offset: 1, limit: 2})).content).toContain('… [line truncated]\n2\tcafé');
});

test('read pages within a clipped line through the dispatcher without granting edit freshness', async () => {
  const f = fixture({redact: text => text.replaceAll('private-fixture-value', '[REDACTED]')});
  const prefix = 'é'.repeat(1999);
  const content = `header\n${prefix}🌍private-fixture-value tail\r\n${'padding\n'.repeat(25_000)}`;
  f.write(content);
  const preview = await f.read({offset: 2, limit: 1});
  expect(preview.content).toContain('line truncated');
  f.write(content, 'clipped.txt');
  const first = await f.read({path: 'clipped.txt', offset: 2, column: 1});
  expect(first).toMatchObject({status: 'ok', truncated: true});
  expect(first.content).toContain(`2\t${prefix}\n\n[continue this line with offset 2, column 2000]`);
  const second = await f.read({path: 'clipped.txt', offset: 2, column: 2000});
  expect(second).toMatchObject({status: 'ok', content: '2\t🌍[REDACTED] tail'});
  expect(second.content).not.toContain('private-fixture-value');
  expect((await f.read({path: 'clipped.txt', offset: 2, column: 2001})).code).toBe('INVALID_INPUT');
  expect((await f.call('edit', {path: 'clipped.txt', old_string: 'header', new_string: 'changed'})).code).toBe(
    'READ_REQUIRED',
  );
});

test('column reads reject oversized lines and honor the read policy', async () => {
  const f = fixture();
  f.write('x'.repeat(8 * 1024 * 1024 + 1));
  expect(await f.read({column: 1})).toMatchObject({status: 'error', code: 'FILE_TOO_LARGE'});
  const denied = new ToolDispatcher({...f.options, readPolicy: () => 'deny'});
  expect(await denied.invoke({id: 'denied-column', name: 'read', input: {path: 'story.txt', column: 1}})).toMatchObject(
    {status: 'denied'},
  );
});

test('column reads redact before splitting a long line across output pages', async () => {
  const f = fixture({redact: text => text.replaceAll('private-fixture-value', '[REDACTED]')});
  const prefix = 'x'.repeat(1_995);
  f.write(`${prefix}private-fixture-value${'y'.repeat(70_000)}last evidence`);
  const first = await f.read({column: 1});
  const second = await f.read({column: 2_001});
  expect(first.content).toContain(`${prefix}[REDA\n\n[continue this line with offset 1, column 2001]`);
  expect(second.content).toStartWith(`1\tCTED]${'y'.repeat(1_995)}`);
  expect(await f.read({column: 72_006})).toMatchObject({status: 'ok', content: '1\tlast evidence'});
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

test('summarizes exported and referenced symbols in truncated source pages while skipping non-source and redacted names', async () => {
  const f = fixture({redact: text => text.replaceAll('secretMethod', '[REDACTED]')});
  f.write('export const ok = 1;\n', 'small.ts');
  expect((await f.read({path: 'small.ts'})).content).toBe('1\texport const ok = 1;');

  f.write(story(3000), 'notes.txt');
  const txtPage = await f.read({path: 'notes.txt'});
  expect(txtPage.content).toContain('[3000 lines total; continue with offset');
  expect(txtPage.content).not.toContain('symbols in lines');

  const largePolicy =
    Array.from({length: 3000}, (_, index) =>
      index === 2317
        ? 'const recordWindow = (candidate: number, ceiling: number) => candidate < ceiling;'
        : `const ${['acceptWindow', 'capacity', 'maxRecords', 'admit', 'recordLimit'][index % 5]}${index} = (n: number) => Math.max(0, n - ${index % 11});`,
    ).join('\n') +
    '\nexport const canReserve = (used: number, requested: number, limit: number) => recordWindow(used + requested, limit);\n';
  f.write(largePolicy, 'policy.ts');
  const policyPage = await f.read({path: 'policy.ts'});
  const policyFooter = policyPage.content.split('\n').at(-1)!;
  expect(policyFooter).toContain('[3001 lines total; continue with offset');
  expect(policyFooter).toContain('symbols in lines ');
  expect(policyFooter).toContain('L2318 recordWindow');
  expect(policyFooter).toContain('L3001 export canReserve');
  expect(policyFooter).not.toContain('acceptWindow');

  const secretTail =
    Array.from({length: 2050}, (_, index) => `const filler${index} = ${index};`).join('\n') +
    '\nexport function secretMethod() { return 1; }\n';
  f.write(secretTail, 'secret.ts');
  const secretPage = await f.read({path: 'secret.ts'});
  expect(secretPage.content.split('\n').at(-1)).toMatch(/^\[2051 lines total; continue with offset \d+\]$/);
  expect(secretPage.content).not.toContain('symbols in lines');
  expect(secretPage.content).not.toContain('secretMethod');
});
