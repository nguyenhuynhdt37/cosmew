import {afterEach, expect, test} from 'bun:test';
import {mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {permissionRuleDecision, type CommandOutcome, type CommandRuntime} from '@cosmew/contracts';
import {SessionGrants} from '@cosmew/security';
import {DEFAULT_SANDBOX_CONFIG, ToolDispatcher} from '@cosmew/tools';
import type {ToolAuditRecord} from '@cosmew/tools';
import {WorkspaceRoot} from '@cosmew/workspace';

const temporary: string[] = [];
function directory() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-safe-commands-')));
  temporary.push(root);
  return root;
}
afterEach(() => {
  for (const root of temporary.splice(0)) rmSync(root, {recursive: true, force: true});
});

function fixture() {
  const root = directory();
  const grants = new SessionGrants();
  const audit: ToolAuditRecord[] = [];
  const prompts: string[] = [];
  const writes: string[] = [];
  const sessions = new Map<string, NonNullable<ReturnType<NonNullable<CommandRuntime['session']>>>>();
  const exited: CommandOutcome = {
    kind: 'exited',
    exitCode: 0,
    signal: null,
    output: 'fixture result',
    omittedBytes: 0,
    durationMs: 1,
  };
  const runtime: CommandRuntime = {
    id: 'memory',
    label: 'in-memory policy fixture',
    capabilities: () => ({
      modes: ['danger-full-access', 'read-only', 'workspace-write'],
      tty: true,
      unsandboxed: true,
      network: true,
      shells: ['bash'],
      tools: [],
    }),
    availability: () => ({ok: true}),
    run: async request => {
      if (!request.tty) return exited;
      const sessionId = crypto.randomUUID();
      sessions.set(sessionId, {cwd: root, command: request.command, tty: true, sandbox: request.sandbox});
      return {...exited, kind: 'running', sessionId, output: ''};
    },
    session: id => sessions.get(id),
    writeStdin: async (_id, chars) => {
      writes.push(chars);
      return exited;
    },
  };
  const config = {
    ...DEFAULT_SANDBOX_CONFIG,
    enabled: false,
    readOnly: false,
    autoAllowBash: false,
    allowUnsandboxed: true,
  };
  const rules = {allow: [] as string[], ask: [] as string[], deny: [] as string[]};
  const dispatcher = new ToolDispatcher({
    workspace: new WorkspaceRoot(root),
    commands: runtime,
    grants,
    sandbox: () => config,
    redact: s => s,
    audit: record => audit.push(record),
    commandPolicy: request => permissionRuleDecision(rules, request),
    approve: async request => {
      prompts.push(request.reason);
      return 'once';
    },
  });
  const call = (name: string, input: object) => dispatcher.invoke({id: crypto.randomUUID(), name, input});
  return {
    root,
    grants,
    audit,
    prompts,
    writes,
    sessions,
    config,
    rules,
    exec: (cmd: string, extra?: object) => call('exec_command', {cmd, ...extra}),
    stdin: (session_id: string, chars: string) => call('write_stdin', {session_id, chars}),
  };
}

test.each([
  'cat file',
  'cd .',
  'echo hello',
  'false',
  'grep text file',
  'head file',
  'id',
  'ls -a',
  'nl file',
  'paste a b',
  'pwd',
  'rev file',
  'seq 3',
  'stat file',
  'tail file',
  'tr a b',
  'true',
  'uname',
  'uniq file',
  'wc file',
  'which ls',
  'whoami',
  'find . -name "*.ts"',
  'rg --files .',
  'git status --short; ls -a',
  'git log -n 1',
  'git diff -- file',
  'git show HEAD',
  'git branch --list',
  'sed -n 1,5p file',
  'base64 -i file',
  'false || true && ls | head',
])('auto-allows known-safe command in default, acceptEdits and plan: %s', async cmd => {
  const f = fixture();
  for (const mode of ['default', 'acceptEdits', 'plan'] as const) {
    f.config.permissionMode = mode;
    const result = await f.exec(cmd);
    expect(result.status).toBe('ok');
    expect(f.audit.some(record => record.callId === result.callId && record.decision === 'allow')).toBe(true);
    expect(f.audit.some(record => record.callId === result.callId && record.phase === 'completed')).toBe(true);
  }
  expect(f.prompts).toEqual([]);
});

test.each([
  'find . -delete',
  'find -exec rm {} +',
  'find . -fprint result',
  'rg --pre x foo',
  'rg -iz foo',
  'git -c core.pager=x log',
  'git diff --output=f',
  'git log --ext-diff',
  'git branch -m new',
  'sed -i 1p f',
  'sed -n 1p; rm x',
  'ls $(rm x)',
  'cat > f',
  'ls | sh',
  'echo x > f',
  './ls',
  'ls *.ts',
  'base64 -oout',
  'bash -lc "ls"',
  'rg -f/etc/passwd',
])('asks for unsafe look-alike: %s', async cmd => {
  const f = fixture();
  await f.exec(cmd);
  expect(f.prompts).toHaveLength(1);
});

test('Bash deny and ask, path protection and explicit escape take precedence', async () => {
  const f = fixture();
  f.rules.deny.push('Bash(ls:*)');
  f.rules.ask.push('Bash(ls:*)');
  expect((await f.exec('git status --short; ls -a')).status).toBe('denied');
  expect(f.prompts).toEqual([]);
  f.rules.deny.length = 0;
  await f.exec('ls -a');
  expect(f.prompts).toEqual(['known-safe-command-ask']);
  f.rules.ask.length = 0;

  const external = directory();
  symlinkSync(external, join(f.root, 'external'));
  await f.exec(`ls '${external}'`);
  await f.exec('ls external');
  writeFileSync(join(f.root, '.env'), '');
  await f.exec('cat .env');
  f.config.enabled = true;
  await f.exec('ls', {dangerouslyDisableSandbox: true, justification: 'test protected escalation'});
  expect(f.prompts).toEqual([
    'known-safe-command-ask',
    'outside-command-path',
    'outside-command-path',
    'known-safe-command-ask',
    'unsandboxed-escalation',
  ]);
});

test('stdin reuses dispatcher launch authority for programs and preserves review for shells and opaque commands', async () => {
  const f = fixture();
  for (const command of [
    'bun src/menu.ts',
    'python app.py',
    'node x.js',
    'bash',
    'python',
    'node -i',
    'bash -i',
    'bun src/menu.ts; echo done',
    'env bash',
    'ssh example.invalid',
    'docker exec -it test bash',
    'kubectl exec test -- bash',
  ]) {
    const launch = await f.exec(command, {tty: true});
    expect(launch.sessionId).toBeDefined();
    const before = f.prompts.length;
    const written = await f.stdin(launch.sessionId!, 'x');
    expect(written.status).toBe('ok');
    const automatic = ['bun src/menu.ts', 'python app.py', 'node x.js'].includes(command);
    expect(f.prompts.length - before).toBe(automatic ? 0 : 1);
    if (automatic)
      expect(f.audit.some(record => record.callId === written.callId && record.decision === 'allow')).toBe(true);
  }
});

test('unattested, revoked and sandbox-incompatible launches keep their existing stdin gate', async () => {
  const f = fixture();
  const id = crypto.randomUUID();
  f.sessions.set(id, {
    cwd: f.root,
    command: 'bun src/menu.ts',
    tty: true,
    sandbox: {mode: 'danger-full-access', network: true, unsandboxed: true},
  });
  await f.stdin(id, 'x');
  expect(f.prompts).toEqual(['stdin-unsandboxed']);
  const launch = await f.exec('bun src/menu.ts', {tty: true});
  f.grants.clear();
  await f.stdin(launch.sessionId!, 'x');
  expect(f.prompts.at(-1)).toBe('stdin-unsandboxed');
  expect(f.prompts).toHaveLength(3);
  f.config.enabled = true;
  expect((await f.stdin(launch.sessionId!, 'x')).status).toBe('denied');
  expect((await f.stdin(launch.sessionId!, '\u0003')).status).toBe('ok');
  expect(f.writes).toEqual(['x', 'x', '\u0003']);
  expect(f.prompts).toHaveLength(3);
});
