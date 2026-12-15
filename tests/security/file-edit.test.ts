import {afterEach, expect, test} from 'bun:test';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {permissionRuleDecision} from '@cosmew/contracts';
import {ToolDispatcher, DEFAULT_SANDBOX_CONFIG, type ApprovalDecision, type ApprovalRequest} from '@cosmew/tools';
import {WorkspaceRoot, listWorkspaceFiles, locateWriteTarget} from '@cosmew/workspace';
import {SessionGrants} from '@cosmew/security';
import {candidateFiles} from '../../packages/tools/src/builtin/search';
import {replaceText} from '../../packages/tools/src/handlers/fs/file-edit';

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const f of cleanup.splice(0).reverse()) f();
});

function fixture(approve: (r: ApprovalRequest) => Promise<ApprovalDecision> = async () => 'once') {
  const root = mkdtempSync(join(tmpdir(), 'futryn-edit-'));
  cleanup.push(() => rmSync(root, {recursive: true, force: true}));
  const requests: ApprovalRequest[] = [];
  const tools = new ToolDispatcher({
    workspace: new WorkspaceRoot(root),
    grants: new SessionGrants(),
    stateDirectory: join(realpathSync.native(root), 'state'),
    sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, readOnly: false}),
    redact: s => s,
    approve: async r => {
      requests.push(r);
      return approve(r);
    },
  });
  const call = (name: string, input: Record<string, unknown>) => tools.invoke({id: crypto.randomUUID(), name, input});
  return {root, tools, requests, call, file: (p: string) => readFileSync(join(root, p), 'utf8')};
}

test('edit and write are offered as write tools beside apply_patch', () => {
  const {tools} = fixture();
  const byName = new Map(tools.descriptors().map(d => [d.name, d]));
  expect(byName.get('edit')?.capability).toBe('fs.write');
  expect(byName.get('write')?.capability).toBe('fs.write');
  expect(byName.get('edit')?.parallel).toBeUndefined();
});

test('edit replaces one exact match after approval showing the diff, and keeps $ literal', async () => {
  const f = fixture();
  writeFileSync(join(f.root, 'a.ts'), 'const a = 1;\nconst b = 2;\n');
  await f.call('read', {path: 'a.ts'});
  const result = await f.call('edit', {path: 'a.ts', old_string: 'const b = 2;', new_string: "const b = '$&$1';"});
  expect(result.status).toBe('ok');
  expect(f.file('a.ts')).toBe("const a = 1;\nconst b = '$&$1';\n");
  expect(f.requests).toHaveLength(1);
  expect(f.requests[0]!.tool).toBe('edit');
  expect(f.requests[0]!.capability).toBe('fs.write');
  expect(f.requests[0]!.diffPreview).toContain("+const b = '$&$1';");
  expect(JSON.parse(result.content).changes[0]).toMatchObject({path: 'a.ts', action: 'update'});
});

test('edit refuses blind, stale, ambiguous, missing and no-op edits without asking or writing', async () => {
  const f = fixture();
  writeFileSync(join(f.root, 'a.ts'), 'x\nx\n');
  expect((await f.call('edit', {path: 'a.ts', old_string: 'x', new_string: 'y'})).code).toBe('READ_REQUIRED');
  await f.call('read', {path: 'a.ts'});
  expect((await f.call('edit', {path: 'a.ts', old_string: 'x', new_string: 'y'})).code).toBe('EDIT_AMBIGUOUS');
  expect((await f.call('edit', {path: 'a.ts', old_string: 'zz', new_string: 'y'})).code).toBe('EDIT_NO_MATCH');
  expect((await f.call('edit', {path: 'a.ts', old_string: 'x', new_string: 'x'})).code).toBe('EDIT_NO_CHANGE');
  expect((await f.call('edit', {path: 'new.ts', old_string: 'x', new_string: 'y'})).code).toBe('NOT_FOUND');
  writeFileSync(join(f.root, 'a.ts'), 'x\nchanged elsewhere\n');
  expect((await f.call('edit', {path: 'a.ts', old_string: 'changed', new_string: 'y'})).code).toBe(
    'FILE_CHANGED_SINCE_READ',
  );
  expect(f.requests).toHaveLength(0);
  expect(f.file('a.ts')).toBe('x\nchanged elsewhere\n');
});

test('replace_all, consecutive edits without rereading, and CRLF files keep their line endings', async () => {
  const f = fixture();
  writeFileSync(join(f.root, 'a.txt'), 'one\r\ntwo\r\none\r\n');
  await f.call('read', {path: 'a.txt'});
  expect((await f.call('edit', {path: 'a.txt', old_string: 'one', new_string: '1', replace_all: true})).status).toBe(
    'ok',
  );
  // The written version counts as seen, so a follow-up edit needs no reread.
  expect((await f.call('edit', {path: 'a.txt', old_string: '1\ntwo', new_string: '1\n2'})).status).toBe('ok');
  expect(f.file('a.txt')).toBe('1\r\n2\r\n1\r\n');
});

test('edit finds ambiguous and replace-all matches across mixed line endings without rewriting their bytes', async () => {
  const f = fixture();
  const before = 'one\r\ntwo\nthree\r\none\ntwo\r\nthree\n';
  writeFileSync(join(f.root, 'a.txt'), before);
  await f.call('read', {path: 'a.txt'});
  const input = {path: 'a.txt', old_string: 'one\ntwo\nthree', new_string: 'first\nsecond\nlast'};
  expect((await f.call('edit', input)).code).toBe('EDIT_AMBIGUOUS');
  expect(f.requests).toHaveLength(0);
  expect((await f.call('edit', {...input, replace_all: true})).status).toBe('ok');
  expect(f.file('a.txt')).toBe('first\r\nsecond\nlast\r\nfirst\nsecond\r\nlast\n');
});

test('write creates files and directories, but overwrites only the version the model read', async () => {
  const f = fixture();
  expect((await f.call('write', {path: 'src/new/file.ts', content: 'export {};\n'})).status).toBe('ok');
  expect(f.file('src/new/file.ts')).toBe('export {};\n');
  writeFileSync(join(f.root, 'old.ts'), 'before\n');
  expect((await f.call('write', {path: 'old.ts', content: 'after\n'})).code).toBe('READ_REQUIRED');
  await f.call('read', {path: 'old.ts'});
  expect((await f.call('write', {path: 'old.ts', content: 'after\n'})).status).toBe('ok');
  expect(f.file('old.ts')).toBe('after\n');
});

test('protected paths are denied and a user denial changes nothing', async () => {
  const f = fixture(async r => (r.capability === 'fs.read' ? 'once' : 'deny'));
  writeFileSync(join(f.root, '.env'), 'TOKEN=1\n');
  await f.call('read', {path: '.env'});
  f.requests.length = 0;
  const env = await f.call('write', {path: '.env', content: 'TOKEN=2\n'});
  expect(env.status).toBe('denied');
  expect(f.requests.map(r => r.reason)).toEqual(['secret-file-write']);
  f.requests.length = 0;
  const git = await f.call('write', {path: '.git/config', content: '[core]\n'});
  expect(git.status).toBe('denied');
  const state = await f.call('write', {path: 'state/x.json', content: '{}'});
  expect(state.status).toBe('denied');
  const outside = await f.call('write', {path: '../escape.txt', content: 'x'});
  expect(outside.status).not.toBe('ok');
  expect(f.requests).toHaveLength(1);
  const denied = await f.call('write', {path: 'ok.ts', content: 'x'});
  expect(denied.status).toBe('denied');
  expect(f.requests).toHaveLength(2);
  expect(existsSync(join(f.root, 'ok.ts'))).toBe(false);
  expect(readFileSync(join(f.root, '.env'), 'utf8')).toBe('TOKEN=1\n');
});

test('a file changed between approval and apply is not overwritten', async () => {
  let root = '';
  const f = fixture(async () => {
    writeFileSync(join(root, 'a.ts'), 'raced\n');
    return 'once';
  });
  root = f.root;
  writeFileSync(join(f.root, 'a.ts'), 'original\n');
  await f.call('read', {path: 'a.ts'});
  const result = await f.call('edit', {path: 'a.ts', old_string: 'original', new_string: 'edited'});
  expect(result.status).toBe('error');
  expect(f.file('a.ts')).toBe('raced\n');
});

test('replaceText is pure string replacement', () => {
  expect(replaceText('a.b.a', {old_string: '.', new_string: '$', replace_all: true})).toBe('a$b$a');
  expect(() => replaceText('abc', {old_string: 'x', new_string: 'y'})).toThrow();
});

test('an approved write to a secret-named file is applied, and a rule that turns deny before apply is honored', async () => {
  let denyNow = false;
  let denyAfterApproval = false;
  const root = mkdtempSync(join(tmpdir(), 'futryn-edit-secret-'));
  cleanup.push(() => rmSync(root, {recursive: true, force: true}));
  const requests: ApprovalRequest[] = [];
  const tools = new ToolDispatcher({
    workspace: new WorkspaceRoot(root),
    grants: new SessionGrants(),
    sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, readOnly: false}),
    redact: s => s,
    writePolicy: () => (denyNow ? 'deny' : undefined),
    approve: async r => {
      requests.push(r);
      denyNow = denyAfterApproval;
      return 'once';
    },
  });
  const call = (input: Record<string, unknown>) => tools.invoke({id: crypto.randomUUID(), name: 'write', input});
  const ok = await call({path: '.npmrc', content: 'include=dev\n'});
  expect(ok.status).toBe('ok');
  expect(readFileSync(join(root, '.npmrc'), 'utf8')).toBe('include=dev\n');
  expect(requests.map(r => r.reason)).toEqual(['secret-file-write']);
  denyAfterApproval = true;
  const swapped = await call({path: '.netrc', content: 'machine x\n'});
  expect(swapped).toMatchObject({status: 'error', code: 'PROTECTED_PATH'});
  expect(existsSync(join(root, '.netrc'))).toBe(false);
});

test('P0-1: edit/multiedit/write refuse read-only modes and gate unread outside/secret files before revealing existence', async () => {
  const outside = realpathSync.native(mkdtempSync(join(tmpdir(), 'futryn-edit-ext-')));
  cleanup.push(() => rmSync(outside, {recursive: true, force: true}));
  const existingOut = join(outside, 'exists.txt');
  const missingOut = join(outside, 'missing.txt');
  writeFileSync(existingOut, 'SECRET_BODY\n');

  // 1. Plan mode returns MODE_RESTRICTED before touching disk (never NOT_FOUND or READ_REQUIRED).
  const planRoot = mkdtempSync(join(tmpdir(), 'futryn-edit-plan-'));
  cleanup.push(() => rmSync(planRoot, {recursive: true, force: true}));
  writeFileSync(join(planRoot, '.env'), 'KEY=1\n');
  const planRequests: ApprovalRequest[] = [];
  const planTools = new ToolDispatcher({
    workspace: new WorkspaceRoot(planRoot),
    grants: new SessionGrants(),
    sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, readOnly: false, permissionMode: 'plan'}),
    redact: s => s,
    approve: async r => {
      planRequests.push(r);
      return 'once';
    },
  });
  const runPlan = (name: string, input: Record<string, unknown>) =>
    planTools.invoke({id: crypto.randomUUID(), name, input});

  for (const [name, input] of [
    ['edit', {path: existingOut, old_string: 'SECRET_BODY', new_string: 'x'}],
    ['edit', {path: missingOut, old_string: 'SECRET_BODY', new_string: 'x'}],
    ['multiedit', {path: existingOut, edits: [{old_string: 'SECRET_BODY', new_string: 'x'}]}],
    ['write', {path: existingOut, content: 'overwrite'}],
    ['write', {path: missingOut, content: 'new'}],
    ['write', {path: '.env', content: 'overwrite'}],
    ['edit', {path: '.env', old_string: 'KEY=1', new_string: 'KEY=2'}],
  ] as const) {
    expect(await runPlan(name, {...input})).toMatchObject({status: 'denied', code: 'MODE_RESTRICTED'});
  }
  expect(planRequests).toHaveLength(0);

  // 2. Denied write/edit on unread outside or secret files cannot distinguish existing vs missing.
  const root = mkdtempSync(join(tmpdir(), 'futryn-edit-oracle-'));
  cleanup.push(() => rmSync(root, {recursive: true, force: true}));
  writeFileSync(join(root, '.env'), 'KEY=1\n');
  mkdirSync(join(root, 'private'));
  writeFileSync(join(root, 'private', 'secret.txt'), 'HIDDEN\n');
  const requests: ApprovalRequest[] = [];
  const tools = new ToolDispatcher({
    workspace: new WorkspaceRoot(root),
    grants: new SessionGrants(),
    sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, readOnly: false, permissionMode: 'default'}),
    readPolicy: rel => (rel.startsWith('private/') ? 'deny' : undefined),
    redact: s => s,
    approve: async r => {
      requests.push(r);
      return 'deny';
    },
  });
  const call = (name: string, input: Record<string, unknown>) => tools.invoke({id: crypto.randomUUID(), name, input});

  const wExisting = await call('write', {path: existingOut, content: 'x'});
  const wMissing = await call('write', {path: missingOut, content: 'x'});
  expect(wExisting).toMatchObject({status: 'denied', code: 'DENIED'});
  expect(wMissing).toMatchObject({status: 'denied', code: 'DENIED'});
  expect(wExisting.content).toBe(wMissing.content);

  const eExisting = await call('edit', {path: existingOut, old_string: 'SECRET_BODY', new_string: 'x'});
  const eMissing = await call('edit', {path: missingOut, old_string: 'SECRET_BODY', new_string: 'x'});
  expect(eExisting).toMatchObject({status: 'denied', code: 'DENIED'});
  expect(eMissing).toMatchObject({status: 'denied', code: 'DENIED'});
  expect(eExisting.content).toBe(eMissing.content);

  const wSecretExisting = await call('write', {path: '.env', content: 'x'});
  const wSecretMissing = await call('write', {path: '.npmrc', content: 'x'});
  expect(wSecretExisting).toMatchObject({status: 'denied', code: 'DENIED'});
  expect(wSecretMissing).toMatchObject({status: 'denied', code: 'DENIED'});
  expect(wSecretExisting.content).toBe(wSecretMissing.content);

  // Read-denied path is refused with zero prompts and zero disk reads.
  const beforeCount = requests.length;
  expect(await call('edit', {path: 'private/secret.txt', old_string: 'HIDDEN', new_string: 'x'})).toMatchObject({
    status: 'denied',
    code: 'DENIED',
  });
  expect(requests).toHaveLength(beforeCount);
});

test('locateWriteTarget canonicalizes existing on-disk casing for Edit deny rules while preserving new leaf casing', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'futryn-casing-')));
  cleanup.push(() => rmSync(root, {recursive: true, force: true}));
  mkdirSync(join(root, 'secrets'));
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'config.ts'), 'export const safe = true;\n');

  const caseInsensitive = existsSync(join(root, 'SECRETS')) && existsSync(join(root, 'SRC', 'CONFIG.TS'));
  const workspace = new WorkspaceRoot(root);
  if (caseInsensitive) {
    expect(locateWriteTarget(workspace, 'SECRETS/NewFile.txt').relative).toBe('secrets/NewFile.txt');
    expect(locateWriteTarget(workspace, 'SRC/Config.ts').relative).toBe('src/config.ts');

    const rules = {allow: [], ask: [], deny: ['Edit(secrets/**)', 'Edit(src/config.ts)']};
    const requests: ApprovalRequest[] = [];
    const tools = new ToolDispatcher({
      workspace,
      grants: new SessionGrants(),
      sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, readOnly: false, permissionMode: 'acceptEdits'}),
      permissionRules: () => rules,
      writePolicy: rel => permissionRuleDecision(rules, {tool: 'Edit', target: rel}),
      redact: s => s,
      approve: async r => {
        requests.push(r);
        return 'once';
      },
    });
    const call = (name: string, input: Record<string, unknown>) => tools.invoke({id: crypto.randomUUID(), name, input});

    expect(await call('write', {path: 'SECRETS/new.txt', content: 'leaked'})).toMatchObject({
      status: 'denied',
      code: 'DENIED',
    });
    expect(await call('write', {path: 'src/Config.ts', content: 'hacked'})).toMatchObject({
      status: 'denied',
      code: 'DENIED',
    });
    expect(requests).toHaveLength(0);
    expect(existsSync(join(root, 'secrets', 'new.txt'))).toBe(false);
    expect(readFileSync(join(root, 'src', 'config.ts'), 'utf8')).toBe('export const safe = true;\n');
  }

  // Case-insensitive `.git` filtering in non-git walk and search candidateFiles.
  const nonGit = realpathSync.native(mkdtempSync(join(tmpdir(), 'futryn-dotgit-case-')));
  cleanup.push(() => rmSync(nonGit, {recursive: true, force: true}));
  mkdirSync(join(nonGit, '.Git'));
  writeFileSync(join(nonGit, '.Git', 'config'), '[core]\n');
  writeFileSync(join(nonGit, 'visible.txt'), 'ok\n');
  const ws = new WorkspaceRoot(nonGit);
  expect(listWorkspaceFiles(ws).files).toEqual(['visible.txt']);
  expect(candidateFiles(ws, ws.resolve('.'), '**/*', Date.now() + 5000).files).toEqual(['visible.txt']);
});
