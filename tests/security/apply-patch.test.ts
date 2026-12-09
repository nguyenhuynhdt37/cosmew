import {afterEach, expect, test} from 'bun:test';
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  existsSync,
  realpathSync,
  symlinkSync,
  linkSync,
  mkdirSync,
  readdirSync,
  renameSync,
  statSync,
  chmodSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ToolDispatcher, DEFAULT_SANDBOX_CONFIG, type ApprovalRequest, type ApprovalDecision} from '@cosmew/tools';
import {WorkspaceRoot} from '@cosmew/workspace';
import {SessionGrants} from '@cosmew/security';
import type {CheckpointFile} from '@cosmew/contracts';
import {parsePatch, updateFile} from '../../packages/tools/src/patch/parser';
import {ApplyPatchRuntime} from '../../packages/tools/src/runtimes/apply-patch';
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const f of cleanup.splice(0).reverse()) f();
});
const patch = (...lines: string[]) => '*** Begin Patch\n' + lines.join('\n') + '\n*** End Patch';
function fixture(approve: (r: ApprovalRequest) => Promise<ApprovalDecision> = async () => 'once') {
  const root = mkdtempSync(join(tmpdir(), 'hannes-patch-'));
  cleanup.push(() => rmSync(root, {recursive: true, force: true}));
  const grants = new SessionGrants(),
    requests: ApprovalRequest[] = [];
  const tools = new ToolDispatcher({
    workspace: new WorkspaceRoot(root),
    grants,
    stateDirectory: join(realpathSync.native(root), 'state'),
    sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, readOnly: false}),
    redact: s => s,
    approve: async r => {
      requests.push(r);
      return approve(r);
    },
  });
  return {
    root,
    tools,
    grants,
    requests,
    run: (text: string, signal?: AbortSignal) =>
      tools.invoke({id: crypto.randomUUID(), name: 'apply_patch', input: {patch: text}}, signal),
  };
}
test('parser handles contextual multi-hunks, EOF, whitespace matching and rejects malformed patches', () => {
  const parsed = parsePatch(
    patch('*** Update File: a', '@@ function f()', '-old', '+new', '@@', ' tail', '+last', '*** End of File'),
  );
  expect(parsed).toHaveLength(1);
  const update = parsed[0]!;
  if (update.kind !== 'update') throw new Error();
  expect(updateFile('function f()\r\nold\r\ntail\r\n', update.chunks)).toBe('function f()\r\nnew\r\ntail\r\nlast\r\n');
  expect(() => parsePatch('bad')).toThrow();
  expect(() => parsePatch(patch('*** Update File: a'))).toThrow();
});
test('Add Update Delete Move and multi-file patches apply only after showing the verified diff', async () => {
  const f = fixture(async request => {
    expect(request.capability).toBe('fs.write');
    expect(request.diffPreview).toContain('---');
    expect(existsSync(join(f.root, 'nested/new'))).toBe(false);
    return 'once';
  });
  writeFileSync(join(f.root, 'old'), 'old\n');
  writeFileSync(join(f.root, 'remove'), 'remove\n');
  const result = await f.run(
    patch(
      '*** Add File: nested/new',
      '+added',
      '*** Update File: old',
      '*** Move to: moved',
      '@@',
      '-old',
      '+new',
      '*** Delete File: remove',
    ),
  );
  expect(result.status).toBe('ok');
  expect(readFileSync(join(f.root, 'nested/new'), 'utf8')).toBe('added\n');
  expect(readFileSync(join(f.root, 'moved'), 'utf8')).toBe('new\n');
  expect(existsSync(join(f.root, 'old'))).toBe(false);
  expect(existsSync(join(f.root, 'remove'))).toBe(false);
  expect(f.requests).toHaveLength(1);
  expect(result.content).toContain('moved');
});
test('denial, invalid hunks and stale content make no patch writes', async () => {
  const f = fixture(async () => 'deny');
  writeFileSync(join(f.root, 'file'), 'old\n');
  expect(await f.run(patch('*** Update File: file', '@@', '-old', '+new'))).toMatchObject({status: 'denied'});
  expect(readFileSync(join(f.root, 'file'), 'utf8')).toBe('old\n');
  expect((await f.run(patch('*** Update File: file', '@@', '-missing', '+new'))).status).toBe('error');
  expect(f.requests).toHaveLength(1);
  const g = fixture(async () => {
    writeFileSync(join(g.root, 'file'), 'external\n');
    return 'once';
  });
  writeFileSync(join(g.root, 'file'), 'old\n');
  expect(await g.run(patch('*** Update File: file', '@@', '-old', '+new'))).toMatchObject({
    status: 'error',
    code: 'STALE_CONTENT',
  });
  expect(readFileSync(join(g.root, 'file'), 'utf8')).toBe('external\n');
});
test('protected paths, symlink parents and hardlinks are denied without prompting', async () => {
  const f = fixture();
  mkdirSync(join(f.root, 'state'));
  mkdirSync(join(f.root, '.git'));
  writeFileSync(join(f.root, 'source'), 'original');
  const outside = mkdtempSync(join(tmpdir(), 'hannes-patch-out-'));
  cleanup.push(() => rmSync(outside, {recursive: true, force: true}));
  writeFileSync(join(outside, 'target'), 'outside');
  symlinkSync(outside, join(f.root, 'link'));
  linkSync(join(outside, 'target'), join(f.root, 'hard'));
  for (const path of ['.git/config', 'state/file', '.cosmew/.env', 'link/new', 'hard']) {
    const cmd = path === 'hard' ? patch('*** Delete File: hard') : patch('*** Add File: ' + path, '+changed');
    const result = await f.run(cmd);
    expect(result.status).toBe('denied');
  }
  expect(readFileSync(join(outside, 'target'), 'utf8')).toBe('outside');
  expect(f.requests).toHaveLength(0);
});

test('parent symlink swaps, occupied destinations and revoked grants fail closed', async () => {
  const f = fixture(async () => {
    rmSync(join(f.root, 'dir'), {recursive: true});
    symlinkSync(outside, join(f.root, 'dir'));
    return 'once';
  });
  const outside = mkdtempSync(join(tmpdir(), 'hannes-patch-race-'));
  cleanup.push(() => rmSync(outside, {recursive: true, force: true}));
  mkdirSync(join(f.root, 'dir'));
  expect((await f.run(patch('*** Add File: dir/new', '+unsafe'))).status).toBe('error');
  expect(existsSync(join(outside, 'new'))).toBe(false);
  const g = fixture(async () => {
    writeFileSync(join(g.root, 'new'), 'external');
    return 'once';
  });
  expect(await g.run(patch('*** Add File: new', '+new'))).toMatchObject({code: 'STALE_CONTENT'});
  expect(readFileSync(join(g.root, 'new'), 'utf8')).toBe('external');
});
test('cancellation while awaiting approval creates nothing and caches no grants', async () => {
  let resolve!: (value: ApprovalDecision) => void;
  const f = fixture(
      () =>
        new Promise(r => {
          resolve = r;
        }),
    ),
    controller = new AbortController();
  const pending = f.run(patch('*** Add File: new', '+new'), controller.signal);
  controller.abort();
  resolve('session');
  await expect(pending).rejects.toMatchObject({code: 'CANCELLED'});
  expect(existsSync(join(f.root, 'new'))).toBe(false);
  expect(f.grants.list()).toEqual([]);
});
test('session approval binds exact patch, original content and targets; changed patches ask again', async () => {
  const f = fixture(async () => 'session');
  writeFileSync(join(f.root, 'file'), 'old\n');
  const text = patch('*** Update File: file', '@@', '-old', '+new');
  expect((await f.run(text)).status).toBe('ok');
  const scope = f.requests[0]!.scopeKey;
  expect(scope).toStartWith('patch:');
  expect((await f.run(patch('*** Update File: file', '@@', '-new', '+other'))).status).toBe('ok');
  expect(f.requests).toHaveLength(2);
  expect(f.requests[1]!.scopeKey).not.toBe(scope);
});
test('partial failure reports completed OS changes, remaining files and failure cause', async () => {
  const {ApplyPatchRuntime} = await import('../../packages/tools/src/runtimes/apply-patch');
  const f = fixture();
  writeFileSync(join(f.root, 'a'), 'old\n');
  writeFileSync(join(f.root, 'b'), 'old\n');
  const runtime = new ApplyPatchRuntime({
    workspace: new WorkspaceRoot(f.root),
    grants: f.grants,
    approve: async () => 'once',
    sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, readOnly: false}),
    redact: s => s,
  });
  const plan = runtime.verify(
    parsePatch(patch('*** Update File: a', '@@', '-old', '+new', '*** Update File: b', '@@', '-old', '+new')),
  );
  const apply = plan.files.apply.bind(plan.files);
  plan.files.apply = (file, content) => {
    apply(file, content);
    if (file.path === 'a') writeFileSync(join(f.root, 'b'), 'external\n');
  };
  const result = runtime.apply(plan);
  expect(result).toMatchObject({status: 'error', code: 'PARTIAL_APPLY'});
  const receipt = JSON.parse(result.content);
  expect(receipt.changes.map((c: any) => c.path)).toEqual(['a']);
  expect(receipt.remaining).toEqual(['b']);
  expect(receipt.failureCode).toBe('STALE_CONTENT');
  expect(readFileSync(join(f.root, 'a'), 'utf8')).toBe('new\n');
  expect(readFileSync(join(f.root, 'b'), 'utf8')).toBe('external\n');
});
test('parser preserves untouched context, rejects overlapping paths and supports pure insertion at EOF', async () => {
  const parsed = parsePatch(patch('*** Update File: a', '@@', ' context', '-old', '+new'))[0]!;
  if (parsed.kind !== 'update') throw new Error();
  expect(updateFile(' context  \nold', parsed.chunks)).toBe(' context  \nnew');
  const f = fixture();
  expect((await f.run(patch('*** Add File: x', '+one', '*** Add File: x', '+two'))).status).toBe('error');
  expect(f.requests).toHaveLength(0);
});

test('plus-only patch hunks insert after their anchor and unanchored hunks still append', async () => {
  const f = fixture();
  writeFileSync(join(f.root, 'notes'), 'one\r\ntwo\r\nthree');
  const result = await f.run(
    patch('*** Update File: notes', '@@ one', '+between', '@@ two', '+another', '@@', '+last'),
  );
  expect(result.status).toBe('ok');
  expect(readFileSync(join(f.root, 'notes'), 'utf8')).toBe('one\r\nbetween\r\ntwo\r\nanother\r\nthree\r\nlast');
});

test('case-only patch moves preserve file mode, update content and change the directory entry spelling', async () => {
  const f = fixture();
  writeFileSync(join(f.root, 'Widget.ts'), 'old\n');
  chmodSync(join(f.root, 'Widget.ts'), 0o755);
  const result = await f.run(patch('*** Update File: Widget.ts', '*** Move to: widget.ts', '@@', '-old', '+new'));
  expect(result.status).toBe('ok');
  expect(f.requests).toHaveLength(1);
  expect(f.requests[0]!.target).toContain('Widget.ts');
  expect(f.requests[0]!.target).toContain('widget.ts');
  expect(readdirSync(f.root)).toEqual(['widget.ts']);
  expect(readFileSync(join(f.root, 'widget.ts'), 'utf8')).toBe('new\n');
  expect(statSync(join(f.root, 'widget.ts')).mode & 0o777).toBe(0o755);
  expect(JSON.parse(result.content).changes).toEqual([
    expect.objectContaining({path: 'widget.ts', action: 'add'}),
    expect.objectContaining({path: 'Widget.ts', action: 'delete'}),
  ]);
});

test('absolute case-only moves use the requested spelling and their checkpoints can reverse the rename', () => {
  const f = fixture();
  const original = join(new WorkspaceRoot(f.root).root, 'Widget.ts');
  const destination = join(new WorkspaceRoot(f.root).root, 'widget.ts');
  writeFileSync(original, 'old\n');
  chmodSync(original, 0o755);
  let entries: CheckpointFile[] = [];
  const runtime = new ApplyPatchRuntime({
    workspace: new WorkspaceRoot(f.root),
    grants: f.grants,
    approve: async () => 'once',
    sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, readOnly: false}),
    redact: text => text,
    checkpoints: {capture: changes => (entries = changes), restore: () => ({changes: entries})},
  });
  const plan = runtime.verify(
    parsePatch(patch(`*** Update File: ${original}`, `*** Move to: ${destination}`, '@@', '-old', '+new')),
  );
  expect(runtime.apply(plan).status).toBe('ok');
  expect(readdirSync(f.root)).toEqual(['widget.ts']);
  expect(entries.map(({path, before, afterHash}) => [path, before, afterHash === null])).toEqual([
    ['widget.ts', null, false],
    ['Widget.ts', 'old\n', true],
  ]);
  expect(runtime.apply(runtime.verifyRestore(entries)).status).toBe('ok');
  expect(readdirSync(f.root)).toEqual(['Widget.ts']);
  expect(readFileSync(original, 'utf8')).toBe('old\n');
  expect(statSync(original).mode & 0o777).toBe(0o755);
});

test('case-only rename aborts if its paths change while awaiting approval', async () => {
  const f = fixture(async () => {
    renameSync(join(f.root, 'Widget.ts'), join(f.root, 'widget.ts'));
    writeFileSync(join(f.root, 'widget.ts'), 'external\n');
    return 'once';
  });
  writeFileSync(join(f.root, 'Widget.ts'), 'old\n');
  const result = await f.run(patch('*** Update File: Widget.ts', '*** Move to: widget.ts', '@@', '-old', '+new'));
  expect(result).toMatchObject({status: 'error', code: 'STALE_CONTENT'});
  expect(readdirSync(f.root)).toEqual(['widget.ts']);
  expect(readFileSync(join(f.root, 'widget.ts'), 'utf8')).toBe('external\n');
});

test('BOM and mixed line endings retain truthful hashes and preserved context bytes', async () => {
  const f = fixture();
  const before = '\uFEFFfirst\r\nold\ncontext\r\n';
  writeFileSync(join(f.root, 'bom'), before);
  const result = await f.run(patch('*** Update File: bom', '@@', '-old', '+new', ' context'));
  expect(result.status).toBe('ok');
  expect(readFileSync(join(f.root, 'bom'), 'utf8')).toBe('\uFEFFfirst\r\nnew\r\ncontext\r\n');
  const {createHash} = await import('node:crypto');
  expect(JSON.parse(result.content).changes[0].beforeHash).toBe(
    createHash('sha256').update(Buffer.from(before)).digest('hex'),
  );
});

test('Move retains executable permissions without granting overwrite of an existing destination', async () => {
  const {chmodSync, statSync} = await import('node:fs');
  const f = fixture();
  writeFileSync(join(f.root, 'run'), 'old\n');
  chmodSync(join(f.root, 'run'), 0o755);
  expect((await f.run(patch('*** Update File: run', '*** Move to: renamed', '@@', '-old', '+new'))).status).toBe('ok');
  expect(statSync(join(f.root, 'renamed')).mode & 0o777).toBe(0o755);
  writeFileSync(join(f.root, 'occupied'), 'external');
  expect(
    (await f.run(patch('*** Update File: renamed', '*** Move to: occupied', '@@', '-new', '+changed'))).status,
  ).toBe('error');
  expect(readFileSync(join(f.root, 'occupied'), 'utf8')).toBe('external');
});

test('read grants do not authorize writes, and revoking an exact patch grant before launch wins', async () => {
  const f = fixture(async () => 'session');
  f.grants.grant('fs.read', new WorkspaceRoot(f.root).root);
  const grant = f.grants.grant.bind(f.grants);
  f.grants.grant = (capability, target) => {
    grant(capability, target);
    if (capability === 'fs.write') queueMicrotask(() => f.grants.clear());
  };
  expect(await f.run(patch('*** Add File: new', '+new'))).toMatchObject({status: 'denied'});
  expect(f.requests).toHaveLength(1);
  expect(existsSync(join(f.root, 'new'))).toBe(false);
});
test('a failed Move source deletion reports the created destination without claiming the source was removed', async () => {
  const f = fixture();
  writeFileSync(join(f.root, 'source'), 'old\n');
  const runtime = new ApplyPatchRuntime({
    workspace: new WorkspaceRoot(f.root),
    grants: f.grants,
    approve: async () => 'once',
    sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, readOnly: false}),
    redact: s => s,
  });
  const plan = runtime.verify(
    parsePatch(patch('*** Update File: source', '*** Move to: destination', '@@', '-old', '+new')),
  );
  const apply = plan.files.apply.bind(plan.files);
  plan.files.apply = (file, content, mode) => {
    apply(file, content, mode);
    if (file.path === 'destination') writeFileSync(join(f.root, 'source'), 'external\n');
  };
  const result = runtime.apply(plan),
    receipt = JSON.parse(result.content);
  expect(result.code).toBe('PARTIAL_APPLY');
  expect(receipt.changes.map((c: any) => [c.path, c.action])).toEqual([['destination', 'add']]);
  expect(receipt.remaining).toEqual(['source']);
  expect(readFileSync(join(f.root, 'destination'), 'utf8')).toBe('new\n');
  expect(readFileSync(join(f.root, 'source'), 'utf8')).toBe('external\n');
});

test('approval renders literal control bytes and refuses misleading bidi paths', async () => {
  const f = fixture(async request => {
    expect(request.diffPreview).toContain('\\u001b[31m');
    return 'once';
  });
  expect((await f.run(patch('*** Add File: controls', '+\x1b[31mtext'))).status).toBe('ok');
  expect(readFileSync(join(f.root, 'controls'), 'utf8')).toBe('\x1b[31mtext\n');
  expect((await f.run(patch('*** Add File: evil\u202Etxt', '+bad'))).status).toBe('denied');
  expect(f.requests).toHaveLength(1);
});
test('partial receipts do not label completed no-op operations as remaining', async () => {
  const {ApplyPatchRuntime} = await import('../../packages/tools/src/runtimes/apply-patch');
  const f = fixture();
  for (const name of ['a', 'b', 'c']) writeFileSync(join(f.root, name), 'old\n');
  const runtime = new ApplyPatchRuntime({
    workspace: new WorkspaceRoot(f.root),
    grants: f.grants,
    approve: async () => 'once',
    sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, readOnly: false}),
    redact: s => s,
  });
  const plan = runtime.verify(
    parsePatch(
      patch(
        '*** Update File: a',
        '@@',
        '-old',
        '+old',
        '*** Update File: b',
        '@@',
        '-old',
        '+new',
        '*** Update File: c',
        '@@',
        '-old',
        '+new',
      ),
    ),
  );
  const apply = plan.files.apply.bind(plan.files);
  plan.files.apply = (file, content, mode) => {
    apply(file, content, mode);
    if (file.path === 'b') writeFileSync(join(f.root, 'c'), 'external\n');
  };
  expect(JSON.parse(runtime.apply(plan).content).remaining).toEqual(['c']);
});

test('a patch that writes a whole large file is accepted with no size ceiling, as on Codex (was 64 KiB)', () => {
  const body = Array.from({length: 6000}, (_, i) => `+<div class="row-${i}">line ${i} of a generated page</div>`);
  const large = patch('*** Add File: page.html', ...body);
  expect(Buffer.byteLength(large)).toBeGreaterThan(256 * 1024);
  expect(parsePatch(large)).toHaveLength(1);
});

test('P0-1: secret files outside working roots are hard-denied in both prepare and revalidate without prompting', async () => {
  const outside = realpathSync.native(mkdtempSync(join(tmpdir(), 'hannes-patch-ext-secret-')));
  cleanup.push(() => rmSync(outside, {recursive: true, force: true}));
  const extEnv = join(outside, '.env');
  writeFileSync(extEnv, 'SECRET_KEY=super-secret-value\n');
  const f = fixture(async () => 'once');
  const denied = await f.run(patch(`*** Update File: ${extEnv}`, '@@', '-SECRET_KEY=super-secret-value', '+LEAKED'));
  expect(denied).toMatchObject({status: 'denied', code: 'DENIED'});
  expect(denied.content).toContain('PROTECTED_PATH');
  expect(f.requests).toHaveLength(0);
  expect(readFileSync(extEnv, 'utf8')).toBe('SECRET_KEY=super-secret-value\n');

  // Even if `outside` was granted when verified, revoking it before revalidate() hard-denies the secret write.
  let additional: string[] = [outside];
  const revokingRuntime = new ApplyPatchRuntime({
    workspace: new WorkspaceRoot(f.root),
    grants: f.grants,
    approve: async () => 'once',
    sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, readOnly: false, additionalDirectories: additional}),
    redact: s => s,
  });
  const plan = revokingRuntime.verify(
    parsePatch(patch(`*** Update File: ${extEnv}`, '@@', '-SECRET_KEY=super-secret-value', '+CHANGED')),
  );
  additional = [];
  expect(() => revokingRuntime.revalidate(plan)).toThrow('PROTECTED_PATH');
});

test('P0-1: plan/readOnly/analysisOnly modes refuse apply_patch before reading disk (no existence/content/hash oracle)', async () => {
  const outside = realpathSync.native(mkdtempSync(join(tmpdir(), 'hannes-patch-plan-oracle-')));
  cleanup.push(() => rmSync(outside, {recursive: true, force: true}));
  const extFile = join(outside, 'secret-data.txt');
  const missingExt = join(outside, 'missing.txt');
  writeFileSync(extFile, 'CANARY=42\n');

  const {createHash} = await import('node:crypto');
  const realHash = createHash('sha256').update('CANARY=42\n').digest('hex');
  const wrongHash = '0'.repeat(64);

  for (const modeConfig of [
    {sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, readOnly: false, permissionMode: 'plan' as const})},
    {sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, readOnly: true, permissionMode: 'default' as const})},
    {
      sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, readOnly: false, permissionMode: 'default' as const}),
      analysisOnly: () => true,
    },
  ]) {
    const root = mkdtempSync(join(tmpdir(), 'hannes-patch-ro-'));
    cleanup.push(() => rmSync(root, {recursive: true, force: true}));
    writeFileSync(join(root, '.env'), 'ENV_SECRET=99\n');
    const requests: ApprovalRequest[] = [];
    const tools = new ToolDispatcher({
      workspace: new WorkspaceRoot(root),
      grants: new SessionGrants(),
      redact: s => s,
      approve: async r => {
        requests.push(r);
        return 'once';
      },
      ...modeConfig,
    });
    const invoke = (input: Record<string, unknown>) =>
      tools.invoke({id: crypto.randomUUID(), name: 'apply_patch', input});

    const responses = await Promise.all([
      invoke({patch: patch(`*** Update File: ${extFile}`, '@@', '-CANARY=42', '+x')}),
      invoke({patch: patch(`*** Update File: ${extFile}`, '@@', '-WRONG_GUESS', '+x')}),
      invoke({patch: patch(`*** Update File: ${missingExt}`, '@@', '-ANY', '+x')}),
      invoke({
        patch: patch(`*** Update File: ${extFile}`, '@@', '-CANARY=42', '+x'),
        expected_files: {[extFile]: realHash},
      }),
      invoke({
        patch: patch(`*** Update File: ${extFile}`, '@@', '-CANARY=42', '+x'),
        expected_files: {[extFile]: wrongHash},
      }),
      invoke({patch: patch('*** Update File: .env', '@@', '-ENV_SECRET=99', '+x')}),
      invoke({patch: patch('*** Update File: .env', '@@', '-WRONG', '+x')}),
    ]);
    for (const res of responses) {
      expect(res).toMatchObject({status: 'denied', code: 'MODE_RESTRICTED'});
    }
    expect(requests).toHaveLength(0);
  }
});

test('P0-1: denied apply_patch on outside or secret files leaks neither existence, hunk match nor hash/mode', async () => {
  const outside = realpathSync.native(mkdtempSync(join(tmpdir(), 'hannes-patch-ext-oracle-')));
  cleanup.push(() => rmSync(outside, {recursive: true, force: true}));
  const extFile = join(outside, 'notes.txt');
  const missingExt = join(outside, 'does-not-exist.txt');
  writeFileSync(extFile, 'TOP_SECRET_LINE\n');
  const {createHash} = await import('node:crypto');
  const realHash = createHash('sha256').update('TOP_SECRET_LINE\n').digest('hex');
  const wrongHash = 'f'.repeat(64);

  const root = mkdtempSync(join(tmpdir(), 'hannes-patch-oracle-ws-'));
  cleanup.push(() => rmSync(root, {recursive: true, force: true}));
  writeFileSync(join(root, '.env'), 'API_TOKEN=alpha\n');

  let decision: ApprovalDecision = 'deny';
  const requests: ApprovalRequest[] = [];
  const tools = new ToolDispatcher({
    workspace: new WorkspaceRoot(root),
    grants: new SessionGrants(),
    sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, readOnly: false, permissionMode: 'acceptEdits'}),
    redact: s => s,
    approve: async r => {
      requests.push(r);
      return decision;
    },
  });
  const invoke = (input: Record<string, unknown>) =>
    tools.invoke({id: crypto.randomUUID(), name: 'apply_patch', input});

  // When denied, matching hunk, wrong hunk, missing file and matching/wrong expected_files are indistinguishable.
  const deniedOutside = await Promise.all([
    invoke({patch: patch(`*** Update File: ${extFile}`, '@@', '-TOP_SECRET_LINE', '+edited')}),
    invoke({patch: patch(`*** Update File: ${extFile}`, '@@', '-WRONG_GUESS', '+edited')}),
    invoke({patch: patch(`*** Update File: ${missingExt}`, '@@', '-TOP_SECRET_LINE', '+edited')}),
    invoke({
      patch: patch(`*** Update File: ${extFile}`, '@@', '-TOP_SECRET_LINE', '+edited'),
      expected_files: {[extFile]: realHash},
    }),
    invoke({
      patch: patch(`*** Update File: ${extFile}`, '@@', '-TOP_SECRET_LINE', '+edited'),
      expected_files: {[extFile]: wrongHash},
    }),
  ]);
  for (const res of deniedOutside) {
    expect(res).toMatchObject({status: 'denied', code: 'DENIED'});
  }
  expect(new Set(deniedOutside.map(r => r.content)).size).toBe(1);

  // Same for an unread secret file inside the workspace even in acceptEdits.
  const deniedSecret = await Promise.all([
    invoke({patch: patch('*** Update File: .env', '@@', '-API_TOKEN=alpha', '+API_TOKEN=beta')}),
    invoke({patch: patch('*** Update File: .env', '@@', '-API_TOKEN=wrong', '+API_TOKEN=beta')}),
    invoke({patch: patch('*** Add File: .env', '+NEW')}),
  ]);
  for (const res of deniedSecret) {
    expect(res).toMatchObject({status: 'denied', code: 'DENIED'});
  }
  expect(new Set(deniedSecret.map(r => r.content)).size).toBe(1);
  expect(readFileSync(extFile, 'utf8')).toBe('TOP_SECRET_LINE\n');
  expect(readFileSync(join(root, '.env'), 'utf8')).toBe('API_TOKEN=alpha\n');

  // Once the user approves, the real hunk verification & write succeed normally.
  decision = 'once';
  const approved = await invoke({patch: patch(`*** Update File: ${extFile}`, '@@', '-TOP_SECRET_LINE', '+APPROVED')});
  expect(approved.status).toBe('ok');
  expect(readFileSync(extFile, 'utf8')).toBe('APPROVED\n');
});

test('multi-file patch prioritizes secret-file-write over outside-writable-roots, keeps outsideWorkspace review, and honors comma filenames', async () => {
  const outside = realpathSync.native(mkdtempSync(join(tmpdir(), 'hannes-patch-multi-')));
  cleanup.push(() => rmSync(outside, {recursive: true, force: true}));
  const extFile = join(outside, 'ext.txt');
  const root = mkdtempSync(join(tmpdir(), 'hannes-patch-multi-ws-'));
  cleanup.push(() => rmSync(root, {recursive: true, force: true}));
  mkdirSync(join(root, 'secrets'), {recursive: true});

  const rules = {allow: [], ask: [], deny: ['Edit(secrets/*.txt)']};
  const requests: ApprovalRequest[] = [];
  const tools = new ToolDispatcher({
    workspace: new WorkspaceRoot(root),
    grants: new SessionGrants(),
    sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, readOnly: false, permissionMode: 'default'}),
    permissionRules: () => rules,
    redact: s => s,
    approve: async r => {
      requests.push(r);
      return 'deny';
    },
  });

  // Outside target listed BEFORE workspace secret file: secret-file-write must still win with outsideWorkspace review flag.
  const first = await tools.invoke({
    id: crypto.randomUUID(),
    name: 'apply_patch',
    input: {patch: patch(`*** Add File: ${extFile}`, '+ext', '*** Add File: .npmrc', '+token=1')},
  });
  expect(first.status).toBe('denied');
  expect(requests).toHaveLength(1);
  expect(requests[0]!.reason).toBe('secret-file-write');
  expect(requests[0]!.review).toEqual({outsideWorkspace: true});

  // File containing `", "` in its name must be matched intact against `Edit(secrets/*.txt)` deny rule.
  const commaDenied = await tools.invoke({
    id: crypto.randomUUID(),
    name: 'apply_patch',
    input: {patch: patch('*** Add File: secrets/a, b.txt', '+blocked')},
  });
  expect(commaDenied).toMatchObject({status: 'denied', code: 'DENIED'});
  expect(requests).toHaveLength(1);
  expect(existsSync(join(root, 'secrets', 'a, b.txt'))).toBe(false);
});
