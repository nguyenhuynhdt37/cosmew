import {afterEach, expect, test} from 'bun:test';
import {linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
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

function fixture(root = directory()) {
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
      sessions.set(sessionId, {cwd: request.cwd, command: request.command, tty: true, sandbox: request.sandbox});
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
    sandbox: () => ({
      ...config,
      hasReadRestrictions: [...rules.ask, ...rules.deny].some(rule => /^Read(?:\(|$)/.test(rule)),
    }),
    redact: s => s,
    audit: record => audit.push(record),
    commandPolicy: request => permissionRuleDecision(rules, request),
    readPolicy: relative => permissionRuleDecision(rules, {tool: 'Read', target: relative}),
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
  'uniq a',
  'uniq -- file',
  'wc file',
  'which ls',
  'whoami',
  'find . -name "*.ts"',
  'rg --files .',
  'rg token file',
  'git status --short; ls -a',
  'git log -n 1',
  'git diff -- file',
  'git show HEAD',
  'git branch --list',
  `git branch --list --format '%(refname:short)'`,
  'sed -n 1,5p file',
  'base64 -i file',
  'false || true && ls | head',
])('auto-allows known-safe command in default, acceptEdits and plan: %s', async cmd => {
  const f = fixture();
  writeFileSync(join(f.root, 'file'), 'token\n');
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
  'find -XL .',
  'find -XLf. -print',
  'grep -rS token .',
  'rg --pre x foo',
  'rg -iz foo',
  'git -c core.pager=x log',
  'git diff --output=f',
  'git log --format -- --output=f',
  'git branch --sort --list new',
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
  'base64 -i -- -o out',
  'uniq a b',
  'uniq -- a b',
  'uniq - b',
  'tail -F file',
  'wc --files0-from paths',
  'bash -lc "ls"',
  'rg -f/etc/passwd',
])('asks for unsafe look-alike: %s', async cmd => {
  const f = fixture();
  await f.exec(cmd);
  expect(f.prompts).toHaveLength(1);
});

test.each(['ask', 'deny'] as const)('recursive reads ask with a Read %s rule', async effect => {
  const f = fixture();
  mkdirSync(join(f.root, 'secret'));
  writeFileSync(join(f.root, 'secret/x'), '');
  writeFileSync(join(f.root, 'README.md'), '');
  f.rules[effect].push('Read(secret/**)');
  const recursive = [
    'rg token',
    'rg token .',
    'rg -f README.md',
    'rg --files',
    'grep -r token .',
    'grep --recursive token .',
    'grep -R token .',
    'grep -d recurse token .',
    'grep --directories=recurse token .',
    'find .',
    'ls -R',
    'ls --recursive',
    'git diff --no-index . .',
  ];
  for (const cmd of recursive) await f.exec(cmd);
  expect(f.prompts).toHaveLength(recursive.length);

  for (const cmd of ['cat README.md', 'rg -n token README.md', 'rg -e token README.md']) {
    expect((await f.exec(cmd)).status).toBe('ok');
  }
  expect(f.prompts).toHaveLength(recursive.length);

  expect((await f.exec('cat secret/x')).status).toBe(effect === 'deny' ? 'denied' : 'ok');
  expect(f.prompts).toHaveLength(recursive.length + (effect === 'ask' ? 1 : 0));
});

test.each(['.env', 'id_rsa', 'cert.pem'])('explicit secret file operands ask: %s', async file => {
  const f = fixture();
  writeFileSync(join(f.root, file), '');
  await f.exec(`cat ${file}`);
  expect(f.prompts).toEqual(['known-safe-command-ask']);
});

test.each([
  'git show --pretty HEAD:.env',
  'git show --format HEAD:.env',
  'git log --sort HEAD:.env',
  'git show --pretty -- .env',
])('git value-style options never hide a secret revspec or path: %s', async cmd => {
  const f = fixture();
  writeFileSync(join(f.root, '.env'), '');
  const result = await f.exec(cmd);
  expect(f.prompts.length).toBeGreaterThan(0);
  expect(f.audit.some(record => record.callId === result.callId && record.decision === 'allow')).toBe(false);
});

test('secret hiding makes implicit recursive reads ask', async () => {
  const f = fixture();
  const original = process.env.COSMEW_SANDBOX_HIDE_SECRETS;
  process.env.COSMEW_SANDBOX_HIDE_SECRETS = '1';
  try {
    for (const cmd of ['rg token', 'grep -r token .', 'find .', 'ls -R']) await f.exec(cmd);
    expect(f.prompts).toHaveLength(4);
  } finally {
    if (original === undefined) delete process.env.COSMEW_SANDBOX_HIDE_SECRETS;
    else process.env.COSMEW_SANDBOX_HIDE_SECRETS = original;
  }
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
  mkdirSync(join(f.root, 'src'));
  for (const file of ['src/menu.ts', 'app.py', 'x.js', 'x.php', 'x.rb', 'x.pl', 'x.R', 'inspect', 'watch']) {
    writeFileSync(join(f.root, file), '');
  }
  writeFileSync(join(f.root, 'app'), '', {mode: 0o755});
  symlinkSync('/bin/sh', join(f.root, 'shell'));
  const automatic = [
    'bun src/menu.ts',
    'bun run src/menu.ts',
    'python app.py',
    'python3.12 app.py',
    'node x.js',
    'deno run x.js',
    'ruby x.rb',
    'perl x.pl',
    'php -f x.php',
    'Rscript x.R',
    'tsx src/menu.ts',
    'ts-node src/menu.ts',
  ];
  for (const command of [
    ...automatic,
    'vim x',
    'nano x',
    'less x',
    'more x',
    'man sh',
    'gdb ./a',
    'lldb ./a',
    'git rebase -i',
    'top',
    'bun',
    'bun run menu',
    'node inspect x.js',
    'tsx watch x.js',
    'python3 -i app.py',
    './app',
    './app --inspect-brk=9229',
    './shell',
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
    if (automatic.includes(command)) {
      expect(f.prompts).toHaveLength(before);
      expect(
        f.audit.some(record => record.callId === written.callId && record.reason === 'stdin-approved-program'),
      ).toBe(true);
    } else {
      expect(f.prompts.slice(before)).toEqual(['stdin-unsandboxed']);
    }
  }
});

test('unattested, revoked and sandbox-incompatible launches keep their existing stdin gate', async () => {
  const f = fixture();
  mkdirSync(join(f.root, 'src'));
  writeFileSync(join(f.root, 'src/menu.ts'), '');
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

test('bun run can reuse stdin approval when the operand bypasses package-script resolution', async () => {
  const f = fixture();
  writeFileSync(join(f.root, 'package.json'), JSON.stringify({scripts: {'menu.ts': 'echo package script'}}));
  writeFileSync(join(f.root, 'menu.ts'), '');
  const packageLaunch = await f.exec('bun run menu.ts', {tty: true});
  await f.stdin(packageLaunch.sessionId!, 'x');
  expect(f.prompts.at(-1)).toBe('stdin-unsandboxed');
  const fileLaunch = await f.exec('bun run ./menu.ts', {tty: true});
  const before = f.prompts.length;
  expect((await f.stdin(fileLaunch.sessionId!, 'x')).status).toBe('ok');
  expect(f.prompts).toHaveLength(before);
});

test.each([
  ['matching script in workspace root', '{"scripts":{"src/menu.ts":"bash"}}', true],
  ['unrelated script in workspace root', '{"scripts":{"other":"echo package script"}}', false],
  ['malformed workspace manifest', '{', true],
])('Bun stdin approval with %s', async (_description, manifest, review) => {
  const parent = directory();
  const root = join(parent, 'workspace');
  mkdirSync(join(root, 'nested/src'), {recursive: true});
  const f = fixture(root);
  writeFileSync(join(parent, 'package.json'), '{');
  writeFileSync(join(root, 'package.json'), manifest);
  writeFileSync(join(root, 'nested/package.json'), '{}');
  writeFileSync(join(root, 'nested/src/menu.ts'), '');

  for (const cmd of ['bun src/menu.ts', 'bun run src/menu.ts']) {
    const launch = await f.exec(cmd, {tty: true, workdir: 'nested'});
    expect(launch.sessionId).toBeDefined();
    const before = f.prompts.length;
    for (const input of ['x', 'y']) expect((await f.stdin(launch.sessionId!, input)).status).toBe('ok');
    expect(f.prompts.slice(before)).toEqual(review ? ['stdin-unsandboxed', 'stdin-unsandboxed'] : []);
  }
});

test('stdin approval requires a regular script with one link inside a trusted working directory', async () => {
  const f = fixture();
  const outside = directory();
  const script = join(outside, 'external.js');
  writeFileSync(script, '');
  writeFileSync(join(f.root, 'original.js'), '');
  linkSync(join(f.root, 'original.js'), join(f.root, 'linked.js'));
  mkdirSync(join(f.root, 'directory.js'));
  symlinkSync(script, join(f.root, 'alias.js'));

  for (const cmd of ['node linked.js', 'node directory.js', `node '${script}'`, 'node alias.js']) {
    const launch = await f.exec(cmd, {tty: true});
    expect(launch.sessionId).toBeDefined();
    const before = f.prompts.length;
    expect((await f.stdin(launch.sessionId!, 'x')).status).toBe('ok');
    expect(f.prompts.slice(before)).toEqual(['stdin-unsandboxed']);
  }

  f.config.additionalDirectories = [outside];
  const launch = await f.exec('node alias.js', {tty: true});
  expect(launch.sessionId).toBeDefined();
  const before = f.prompts.length;
  expect((await f.stdin(launch.sessionId!, 'x')).status).toBe('ok');
  expect(f.prompts).toHaveLength(before);
});
