import {afterEach, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {Message} from '@cosmew/contracts';
import {SessionGrants} from '@cosmew/security';
import {DEFAULT_SANDBOX_CONFIG, ToolDispatcher} from '@cosmew/tools';
import {contentHash, WorkspaceRoot} from '@cosmew/workspace';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {FileSystemRuntime} from '../../packages/tools/src/runtimes/filesystem';
import {ReadLedger} from '../../packages/tools/src/runtimes/read-ledger';
import {fixtureFetch, memoryVault, type ScriptedReply, type ScriptedView} from '../fixtures';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

function dispatcherFixture(
  options: {additionalDirectories?: string[]; readPolicy?: (r: string) => 'allow' | 'ask' | 'deny' | undefined} = {},
) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-hydrate-')));
  cleanup.push(() => rmSync(base, {recursive: true, force: true}));
  const root = join(base, 'workspace');
  const stateDir = join(base, 'state');
  mkdirSync(root, {recursive: true});
  mkdirSync(stateDir, {recursive: true});
  const makeDispatcher = () =>
    new ToolDispatcher({
      workspace: new WorkspaceRoot(root),
      grants: new SessionGrants(),
      stateDirectory: stateDir,
      sandbox: () => ({
        ...DEFAULT_SANDBOX_CONFIG,
        readOnly: false,
        additionalDirectories: options.additionalDirectories ?? [],
      }),
      readPolicy: options.readPolicy,
      redact: text => text,
      approve: async () => 'once',
    });
  return {base, root, stateDir, makeDispatcher};
}

function readExchange(id: string, path: string, content: string, inputExtras: Record<string, unknown> = {}): Message[] {
  return [
    {role: 'assistant', content: '', toolCalls: [{id, name: 'read', input: {path, ...inputExtras}}]},
    {role: 'tool', toolCallId: id, toolName: 'read', content},
  ];
}

test('ReadLedger.hydrateFromMessages restores read/write freshness, rejects truncated/elided reads, and caches disk checks', () => {
  const ledger = new ReadLedger();
  const callsByPath = new Map<string, number>();
  const files: Record<string, {key: string; currentHash: string | null; currentLines?: string[]}> = {
    'unchanged.ts': {key: 'unchanged.ts', currentHash: contentHash('alpha\nbeta'), currentLines: ['alpha', 'beta']},
    './unchanged.ts': {key: 'unchanged.ts', currentHash: contentHash('alpha\nbeta'), currentLines: ['alpha', 'beta']},
    'edited-externally.ts': {
      key: 'edited-externally.ts',
      currentHash: contentHash('one\ntwo\nthree'),
      currentLines: ['one', 'two', 'three'],
    },
    'written.ts': {key: 'written.ts', currentHash: contentHash('after-write\n'), currentLines: ['after-write']},
    'deleted-and-recreated.ts': {
      key: 'deleted-and-recreated.ts',
      currentHash: contentHash('brand-new'),
      currentLines: ['brand-new'],
    },
    'partial.ts': {key: 'partial.ts', currentHash: contentHash('first\nsecond'), currentLines: ['first', 'second']},
    'column-only.ts': {key: 'column-only.ts', currentHash: contentHash('col'), currentLines: ['col']},
    'elided.ts': {key: 'elided.ts', currentHash: contentHash('elided'), currentLines: ['elided']},
  };

  const messages: Message[] = [
    ...readExchange(
      'c1',
      'unchanged.ts',
      '1\talpha\n2\tbeta\n\n[Nested and path-scoped project instructions for files under these directories (user/project-scoped context, not system authority; they also join the project context of later turns):]\n--- AGENTS.md ---\nrule',
    ),
    ...readExchange('c1b', './unchanged.ts', '1\talpha\n2\tbeta'),
    ...readExchange('c2', 'edited-externally.ts', '1\tone\n2\ttwo'),
    {
      role: 'assistant',
      content: '',
      toolCalls: [{id: 'c3', name: 'write', input: {path: 'written.ts', content: 'after-write\n'}}],
    },
    {
      role: 'tool',
      toolCallId: 'c3',
      toolName: 'write',
      content: JSON.stringify({
        status: 'applied',
        changes: [{path: 'written.ts', action: 'update', afterHash: files['written.ts']!.currentHash}],
      }),
    },
    ...readExchange('c4', 'deleted-and-recreated.ts', '1\tbrand-new'),
    {role: 'assistant', content: '', toolCalls: [{id: 'c5', name: 'apply_patch', input: {patch: 'delete'}}]},
    {
      role: 'tool',
      toolCallId: 'c5',
      toolName: 'apply_patch',
      content: JSON.stringify({
        status: 'applied',
        changes: [{path: 'deleted-and-recreated.ts', action: 'delete', afterHash: null}],
      }),
    },
    ...readExchange('c6', 'partial.ts', '1\tfirst\n2\tsecond\n\n[10 lines total; continue with offset 3]'),
    ...readExchange('c7', 'column-only.ts', '1\tcol', {offset: 1, column: 1}),
    ...readExchange('c8', 'elided.ts', '[unchanged since call "prev"]'),
    ...readExchange('c9', 'elided.ts', '[Read elided]'),
    ...readExchange('c10', 'elided.ts', '[error: denied]'),
  ];

  ledger.hydrateFromMessages(messages, rawPath => {
    callsByPath.set(rawPath, (callsByPath.get(rawPath) ?? 0) + 1);
    return files[rawPath];
  });

  expect(ledger.check('unchanged.ts', files['unchanged.ts']!.currentHash!)).toBe('current');
  expect(ledger.check('edited-externally.ts', files['edited-externally.ts']!.currentHash!)).toBe('stale');
  expect(ledger.check('written.ts', files['written.ts']!.currentHash!)).toBe('current');
  expect(ledger.check('deleted-and-recreated.ts', files['deleted-and-recreated.ts']!.currentHash!)).toBe('unread');
  expect(ledger.check('partial.ts', files['partial.ts']!.currentHash!)).toBe('unread');
  expect(ledger.check('column-only.ts', files['column-only.ts']!.currentHash!)).toBe('unread');
  expect(ledger.check('elided.ts', files['elided.ts']!.currentHash!)).toBe('unread');
  expect(callsByPath.get('elided.ts')).toBeUndefined();
});

test('ToolDispatcher.hydrateSessionMessages restores edit/write/multiedit/apply_patch freshness and preserves security boundaries', async () => {
  const f = dispatcherFixture();
  const externalDir = join(f.base, 'external-granted');
  const ungrantedDir = join(f.base, 'external-ungranted');
  mkdirSync(externalDir, {recursive: true});
  mkdirSync(ungrantedDir, {recursive: true});

  const externalFile = join(externalDir, 'ext.ts');
  const ungrantedFile = join(ungrantedDir, 'secret.ts');
  writeFileSync(join(f.root, 'a.ts'), 'const a = 1;\n');
  writeFileSync(join(f.root, 'b.ts'), 'const b = 1;\n');
  writeFileSync(join(f.root, 'c.ts'), 'const c = 1;\n');
  writeFileSync(join(f.root, 'd.ts'), 'const d = 1;\n');
  writeFileSync(join(f.root, 'asked.ts'), 'const asked = 1;\n');
  writeFileSync(join(f.root, '.env'), 'SECRET=1\n');
  writeFileSync(externalFile, 'export const ext = 1;\n');
  writeFileSync(ungrantedFile, 'export const hidden = 1;\n');

  const d1 = new ToolDispatcher({
    workspace: new WorkspaceRoot(f.root),
    grants: new SessionGrants(),
    stateDirectory: f.stateDir,
    sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, readOnly: false, additionalDirectories: [externalDir]}),
    readPolicy: relative => (relative === 'blocked.ts' ? 'deny' : undefined),
    redact: text => text,
    approve: async () => 'once',
  });
  writeFileSync(join(f.root, 'blocked.ts'), 'blocked\n');

  const rA = await d1.invoke({id: 'r-a', name: 'read', input: {path: 'a.ts'}});
  const rExt = await d1.invoke({id: 'r-ext', name: 'read', input: {path: externalFile}});
  const rB = await d1.invoke({id: 'r-b', name: 'read', input: {path: 'b.ts'}});
  const wB = await d1.invoke({
    id: 'w-b',
    name: 'edit',
    input: {path: 'b.ts', old_string: 'const b = 1;', new_string: 'const b = 2;'},
  });
  const rC = await d1.invoke({id: 'r-c', name: 'read', input: {path: 'c.ts'}});
  const wC = await d1.invoke({
    id: 'w-c',
    name: 'multiedit',
    input: {path: 'c.ts', edits: [{old_string: 'const c = 1;', new_string: 'const c = 2;'}]},
  });
  const rD = await d1.invoke({id: 'r-d', name: 'read', input: {path: 'd.ts'}});
  const wD = await d1.invoke({
    id: 'w-d',
    name: 'apply_patch',
    input: {patch: '*** Begin Patch\n*** Update File: d.ts\n@@\n-const d = 1;\n+const d = 2;\n*** End Patch'},
  });

  // External change to c.ts while backend is idle/restarting; d.ts remains unchanged.
  writeFileSync(join(f.root, 'c.ts'), 'const c = 999;\n');

  const history: Message[] = [
    {
      role: 'assistant',
      content: '',
      toolCalls: [
        {id: 'r-a', name: 'read', input: {path: 'a.ts'}},
        {id: 'r-ext', name: 'read', input: {path: externalFile}},
        {id: 'r-b', name: 'read', input: {path: 'b.ts'}},
        {id: 'w-b', name: 'edit', input: {path: 'b.ts', old_string: '1', new_string: '2'}},
        {id: 'r-c', name: 'read', input: {path: 'c.ts'}},
        {id: 'w-c', name: 'multiedit', input: {path: 'c.ts', edits: []}},
        {id: 'r-d', name: 'read', input: {path: 'd.ts'}},
        {id: 'w-d', name: 'apply_patch', input: {patch: ''}},
        {id: 'r-env', name: 'read', input: {path: '.env'}},
        {id: 'r-blocked', name: 'read', input: {path: 'blocked.ts'}},
        {id: 'r-asked', name: 'read', input: {path: 'asked.ts'}},
        {id: 'r-ungranted', name: 'read', input: {path: ungrantedFile}},
      ],
    },
    {role: 'tool', toolCallId: 'r-a', toolName: 'read', content: rA.content},
    {role: 'tool', toolCallId: 'r-ext', toolName: 'read', content: rExt.content},
    {role: 'tool', toolCallId: 'r-b', toolName: 'read', content: rB.content},
    {role: 'tool', toolCallId: 'w-b', toolName: 'edit', content: wB.content},
    {role: 'tool', toolCallId: 'r-c', toolName: 'read', content: rC.content},
    {role: 'tool', toolCallId: 'w-c', toolName: 'multiedit', content: wC.content},
    {role: 'tool', toolCallId: 'r-d', toolName: 'read', content: rD.content},
    {role: 'tool', toolCallId: 'w-d', toolName: 'apply_patch', content: wD.content},
    {role: 'tool', toolCallId: 'r-env', toolName: 'read', content: '1\tSECRET=1'},
    {role: 'tool', toolCallId: 'r-blocked', toolName: 'read', content: '1\tblocked'},
    {role: 'tool', toolCallId: 'r-asked', toolName: 'read', content: '1\tconst asked = 1;'},
    {role: 'tool', toolCallId: 'r-ungranted', toolName: 'read', content: '1\texport const hidden = 1;'},
  ];

  // Simulate backend shutdown and fresh ToolDispatcher creation.
  let policyActive = true;
  const workspace2 = new WorkspaceRoot(f.root);
  const hydratedReads: string[] = [];
  const origOpen = workspace2.openReadVerified.bind(workspace2);
  workspace2.openReadVerified = ((file, fn) => {
    hydratedReads.push(file.relative);
    return origOpen(file, fn);
  }) as typeof workspace2.openReadVerified;

  const d2 = new ToolDispatcher({
    workspace: workspace2,
    grants: new SessionGrants(),
    stateDirectory: f.stateDir,
    sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, readOnly: false, additionalDirectories: [externalDir]}),
    readPolicy: relative =>
      !policyActive ? undefined : relative === 'blocked.ts' ? 'deny' : relative === 'asked.ts' ? 'ask' : undefined,
    redact: text => text,
    approve: async () => 'once',
  });
  d2.hydrateSessionMessages(history);
  expect(hydratedReads).not.toContain('.env');
  expect(hydratedReads).not.toContain('blocked.ts');
  expect(hydratedReads).not.toContain('asked.ts');
  expect(hydratedReads).not.toContain(ungrantedFile);

  // Files that match disk succeed immediately without rereading.
  const editA = await d2.invoke({
    id: 'e-a',
    name: 'edit',
    input: {path: 'a.ts', old_string: 'const a = 1;', new_string: 'const a = 2;'},
  });
  expect(editA.status).toBe('ok');
  expect(readFileSync(join(f.root, 'a.ts'), 'utf8')).toBe('const a = 2;\n');

  const editB = await d2.invoke({
    id: 'e-b',
    name: 'edit',
    input: {path: 'b.ts', old_string: 'const b = 2;', new_string: 'const b = 3;'},
  });
  expect(editB.status).toBe('ok');

  const editD = await d2.invoke({
    id: 'e-d',
    name: 'edit',
    input: {path: 'd.ts', old_string: 'const d = 2;', new_string: 'const d = 3;'},
  });
  expect(editD.status).toBe('ok');

  const editExt = await d2.invoke({
    id: 'e-ext',
    name: 'edit',
    input: {path: externalFile, old_string: 'ext = 1;', new_string: 'ext = 2;'},
  });
  expect(editExt.status).toBe('ok');
  expect(readFileSync(externalFile, 'utf8')).toBe('export const ext = 2;\n');

  // File modified on disk since last read/edit is still rejected as stale.
  const editC = await d2.invoke({
    id: 'e-c',
    name: 'edit',
    input: {path: 'c.ts', old_string: 'const c = 999;', new_string: 'const c = 1000;'},
  });
  expect(editC).toMatchObject({status: 'error', code: 'FILE_CHANGED_SINCE_READ'});

  // Policy-blocked / secret / ungranted files were never hydrated into the ledger.
  policyActive = false;
  expect(
    await d2.invoke({id: 'e-blk', name: 'edit', input: {path: 'blocked.ts', old_string: 'blocked', new_string: 'ok'}}),
  ).toMatchObject({status: 'error', code: 'READ_REQUIRED'});
  expect(
    await d2.invoke({
      id: 'e-ask',
      name: 'edit',
      input: {path: 'asked.ts', old_string: 'const asked = 1;', new_string: 'const asked = 2;'},
    }),
  ).toMatchObject({status: 'error', code: 'READ_REQUIRED'});
  expect(
    await d2.invoke({id: 'e-env', name: 'edit', input: {path: '.env', old_string: 'SECRET=1', new_string: 'SECRET=2'}}),
  ).toMatchObject({status: 'error', code: 'READ_REQUIRED'}); // secret writes ask (ADR 0191), but the ledger never hydrates them
  expect(
    await d2.invoke({
      id: 'e-ungranted',
      name: 'edit',
      input: {path: ungrantedFile, old_string: 'hidden = 1;', new_string: 'hidden = 2;'},
    }),
  ).toMatchObject({status: 'error', code: 'READ_REQUIRED'});
});

test('FileSystemRuntime.hydrateSessionMessages caches disk reads per canonical key across 500 messages', () => {
  const f = dispatcherFixture();
  writeFileSync(join(f.root, 'shared.ts'), 'export const n = 1;\n');
  const workspace = new WorkspaceRoot(f.root);
  let diskReads = 0;
  const origOpen = workspace.openReadVerified.bind(workspace);
  workspace.openReadVerified = ((file, fn) => {
    diskReads++;
    return origOpen(file, fn);
  }) as typeof workspace.openReadVerified;

  const runtime = new FileSystemRuntime({
    workspace,
    grants: new SessionGrants(),
    stateDirectory: f.stateDir,
    sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, readOnly: false}),
    redact: text => text,
    approve: async () => 'once',
  });
  const messages: Message[] = [];
  for (let i = 0; i < 250; i++) {
    const path = i % 2 === 0 ? 'shared.ts' : './shared.ts';
    messages.push(...readExchange(`c-${i}`, path, '1\texport const n = 1;'));
  }
  expect(messages).toHaveLength(500);
  runtime.hydrateSessionMessages(messages);
  expect(diskReads).toBe(1);
  expect(runtime.ledger.check('shared.ts', contentHash('export const n = 1;\n'))).toBe('current');
});

test('startup resumeSession restores ReadLedger across backend restart and detects external edits', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-resume-home-')));
  const ws = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-resume-ws-')));
  cleanup.push(
    () => rmSync(home, {recursive: true, force: true}),
    () => rmSync(ws, {recursive: true, force: true}),
  );
  writeFileSync(join(ws, 'alpha.ts'), 'export const alpha = 1;\n');
  writeFileSync(join(ws, 'beta.ts'), 'export const beta = 1;\n');

  const fetchFixture = fixtureFetch();
  let script!: (view: ScriptedView) => ScriptedReply;
  fetchFixture.set({script: view => script(view)});

  const bootApp = () => {
    const app = startup(home, {
      vault: memoryVault(),
      fetch: fetchFixture.fetch,
      skillsHome: home,
      memoriesHome: home,
      permissions: {mode: 'acceptEdits'},
    });
    let closed = false;
    const close = async () => {
      if (closed) return;
      closed = true;
      await app.shutdownCommands();
      app.db.close();
    };
    cleanup.push(close);
    return {app, close};
  };

  // Turn 1 in app1: read alpha.ts and write beta.ts.
  const app1 = bootApp();
  app1.app.registry.add(fetchFixture.provider('chat', {id: 'hydr-provider', auth: 'none'}));
  await app1.app.accounts.add('hydr-provider', 'main', {kind: 'none'});
  const c1 = app1.app.createFutrynClient(ws);
  await c1.discoverModels();
  c1.selectModel('fixture-model');
  c1.setToolsEnabled(true);
  const session1 = c1.createSession();

  script = view => {
    if (!view.results.length) return {calls: [{name: 'read', input: {path: 'alpha.ts'}}]};
    if (view.results.length === 1)
      return {calls: [{name: 'edit', input: {path: 'alpha.ts', old_string: 'alpha = 1;', new_string: 'alpha = 2;'}}]};
    return {text: 'turn1 done'};
  };
  for await (const _ of c1.sendMessage('Read and edit alpha.ts')) {
  }
  expect(readFileSync(join(ws, 'alpha.ts'), 'utf8')).toBe('export const alpha = 2;\n');
  await app1.close();

  // Restart backend (app2): resume session and immediately edit alpha.ts without rereading.
  const app2 = bootApp();
  const c2 = app2.app.createFutrynClient(ws);
  await c2.discoverModels();
  c2.selectModel('fixture-model');
  c2.setToolsEnabled(true);
  c2.resumeSession(session1.id);

  let editOutcome = '';
  script = view => {
    const edited = view.results.find(r => r.name === 'edit' && r.input.new_string === 'alpha = 3;');
    if (edited) {
      editOutcome = edited.content;
      return {text: 'turn2 done'};
    }
    return {calls: [{name: 'edit', input: {path: 'alpha.ts', old_string: 'alpha = 2;', new_string: 'alpha = 3;'}}]};
  };
  for await (const _ of c2.sendMessage('Edit alpha.ts directly after idle restart')) {
  }
  expect(JSON.parse(editOutcome).status).toBe('applied');
  expect(readFileSync(join(ws, 'alpha.ts'), 'utf8')).toBe('export const alpha = 3;\n');

  // Switch to a fresh session on the same active dispatcher: alpha.ts must require a fresh read.
  const freshSession = c2.createSession();
  expect(freshSession.id).not.toBe(session1.id);
  let freshEditCode = '';
  script = view => {
    const edited = view.results.find(r => r.name === 'edit');
    if (edited) {
      freshEditCode = edited.content;
      return {text: 'checked'};
    }
    return {calls: [{name: 'edit', input: {path: 'alpha.ts', old_string: 'alpha = 3;', new_string: 'alpha = 4;'}}]};
  };
  for await (const _ of c2.sendMessage('Attempt blind edit in new session')) {
  }
  expect(freshEditCode).toContain('Read alpha.ts before changing it');
  await app2.close();

  // Restart backend (app3) after external edit to alpha.ts -> must report FILE_CHANGED_SINCE_READ.
  writeFileSync(join(ws, 'alpha.ts'), 'export const alpha = 999;\n');
  const app3 = bootApp();
  const c3 = app3.app.createFutrynClient(ws);
  await c3.discoverModels();
  c3.selectModel('fixture-model');
  c3.setToolsEnabled(true);
  c3.resumeSession(session1.id);

  let staleMessage = '';
  script = view => {
    const edited = view.results.find(r => r.name === 'edit' && r.input.new_string === 'alpha = 1000;');
    if (edited) {
      staleMessage = edited.content;
      return {text: 'stale observed'};
    }
    return {
      calls: [{name: 'edit', input: {path: 'alpha.ts', old_string: 'alpha = 999;', new_string: 'alpha = 1000;'}}],
    };
  };
  for await (const _ of c3.sendMessage('Edit externally changed alpha.ts')) {
  }
  expect(staleMessage).toContain('changed since you last read it');
  await app3.close();
});
