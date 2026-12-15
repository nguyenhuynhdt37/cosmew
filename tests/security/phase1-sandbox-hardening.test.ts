import {afterEach, describe, expect, test} from 'bun:test';
import {spawnSync} from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {createServer, request as httpRequest, type Server} from 'node:http';
import {connect} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {CommandOutcome, CommandRequest, CommandRuntime, PermissionSettingsSnapshot} from '@cosmew/contracts';
import {SessionGrants} from '@cosmew/security';
import {
  BubblewrapSandbox,
  DEFAULT_SANDBOX_CONFIG,
  HookExecutor,
  NativeCommandRuntime,
  SandboxProxy,
  ToolDispatcher,
  type ProxyEvent,
} from '@cosmew/tools';
import {WorkspaceRoot} from '@cosmew/workspace';
import {guardedShellScript, reviewKnownSafePaths} from '../../packages/tools/src/exec/shell/known-safe';
import {initNativeSandboxEnvironment} from '../../packages/tools/src/exec/sandbox/env-init';
import {selectScratchBaseDir} from '../../packages/tools/src/exec/sandbox/env-paths';
import {sbplRegexLiteral, SeatbeltSandbox} from '../../packages/tools/src/exec/sandbox/seatbelt-profile';

const cleanups: (() => void | Promise<void>)[] = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function makeTempDir(prefix = 'cosmew-p1c-', base = realpathSync(tmpdir())): string {
  const dir = mkdtempSync(join(base, prefix));
  cleanups.push(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

function indexOfArgSequence(argv: readonly string[], sequence: readonly string[]): number {
  outer: for (let i = 0; i <= argv.length - sequence.length; i++) {
    for (let j = 0; j < sequence.length; j++) {
      if (argv[i + j] !== sequence[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function hasArgSequence(argv: readonly string[], sequence: readonly string[]): boolean {
  return indexOfArgSequence(argv, sequence) !== -1;
}

const canApplySeatbelt =
  process.platform === 'darwin' &&
  existsSync('/usr/bin/sandbox-exec') &&
  spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)', '/usr/bin/true']).status === 0;

describe('Phase 1C — Seatbelt SBPL regex escaping & writableRoots hardening', () => {
  test('sbplRegexLiteral preserves raw #"..." for clean regexes and falls back to Scheme string literal for quotes/controls', () => {
    expect(sbplRegexLiteral('^/Users/dev/app/(.*/)?\\.[gG][iI][tT](/|$)')).toBe(
      '#"^/Users/dev/app/(.*/)?\\.[gG][iI][tT](/|$)"',
    );
    const injected = sbplRegexLiteral('^/tmp/ws"(allow default)/secret\\.txt$');
    expect(injected.startsWith('"')).toBe(true);
    expect(injected.startsWith('#"')).toBe(false);
    expect(injected).toContain('\\"');
    expect(injected).toContain('\\\\.');
    expect(sbplRegexLiteral('^/tmp/a\nb\x01c$')).toBe('"^/tmp/a\\nb\\x01c$"');
  });

  test('SeatbeltSandbox.writableRoots filters .git/.cosmew/.futryn/.hannes, state paths, and symlinks to them', () => {
    const base = makeTempDir('cosmew-sb-roots-');
    const ws = join(base, 'ws');
    const state = join(base, 'state');
    const okExtra = join(base, 'extra');
    const gitDir = join(ws, '.git');
    const cosmewDir = join(ws, '.cosmew');
    const stateSub = join(state, 'sub');
    const linkToGit = join(base, 'link-git');
    const linkToState = join(base, 'link-state');
    for (const dir of [ws, stateSub, okExtra, gitDir, cosmewDir]) mkdirSync(dir, {recursive: true});
    symlinkSync(gitDir, linkToGit);
    symlinkSync(stateSub, linkToState);

    const profile = new SeatbeltSandbox({
      workspace: ws,
      scratch: join(base, 'scratch'),
      home: join(base, 'home'),
      state,
      xdgRuntimeDir: '',
    }).profile({
      mode: 'workspace-write',
      network: false,
      writableRoots: [
        okExtra,
        gitDir,
        join(ws, '.GIT'),
        cosmewDir,
        join(ws, 'nested', '.COSMEW'),
        join(ws, '.futryn'),
        join(ws, '.hannes'),
        state,
        stateSub,
        linkToGit,
        linkToState,
      ],
    });

    const allowWriteLine = profile.split('\n').find(line => line.startsWith(`(allow file-write* (subpath "${ws}")`));
    expect(allowWriteLine).toBeDefined();
    expect(allowWriteLine).toContain(`(subpath "${okExtra}")`);
    expect(allowWriteLine).not.toContain('.git');
    expect(allowWriteLine).not.toContain('.GIT');
    expect(allowWriteLine).not.toContain('.cosmew');
    expect(allowWriteLine).not.toContain('.COSMEW');
    expect(allowWriteLine).not.toContain('.futryn');
    expect(allowWriteLine).not.toContain('.hannes');
    expect(allowWriteLine).not.toContain(state);
    expect(allowWriteLine).not.toContain(linkToGit);
    expect(allowWriteLine).not.toContain(linkToState);
  });

  test.skipIf(!canApplySeatbelt)(
    'live macOS sandbox-exec compiles and enforces denyRead, denyWrite, .git, and .cosmew when paths contain quotes and SBPL-like payloads',
    () => {
      const base = makeTempDir('cosmew-sb-quote-');
      const ws = join(base, 'ws"quote(allow default)');
      const scratch = join(base, 'scratch');
      const home = join(base, 'home');
      const state = join(base, 'state');
      const privDir = join(ws, 'priv"secret');
      const lockDir = join(ws, 'lock"ro');
      const linkToGit = join(base, 'git-alias');
      for (const dir of [
        ws,
        join(ws, '.git'),
        join(ws, '.cosmew'),
        privDir,
        lockDir,
        join(scratch, 'home'),
        join(scratch, 'tmp'),
        home,
        state,
      ]) {
        mkdirSync(dir, {recursive: true});
      }
      symlinkSync(join(ws, '.git'), linkToGit);
      writeFileSync(join(ws, 'ok.txt'), 'OK_CONTENT');
      writeFileSync(join(privDir, 'secret.txt'), 'TOP_SECRET');
      writeFileSync(join(ws, '.cosmew', 'settings.json'), '{"secret":true}');

      const sandbox = new SeatbeltSandbox({
        workspace: ws,
        scratch,
        home,
        state,
        xdgRuntimeDir: '',
      });

      const script = [
        'const fs = require("node:fs");',
        'const [ws, privFile, lockFile, gitFile, gitAliasFile, cosmewFile, createdFile] = process.argv.slice(1);',
        'const tryOp = fn => { try { return {ok: true, value: fn()}; } catch (e) { return {ok: false, code: e && e.code ? String(e.code) : "ERR"}; } };',
        'const report = {',
        '  readOk: tryOp(() => fs.readFileSync(ws + "/ok.txt", "utf8")),',
        '  writeOk: tryOp(() => { fs.writeFileSync(createdFile, "WROTE"); return "WROTE"; }),',
        '  readDenied: tryOp(() => fs.readFileSync(privFile, "utf8")),',
        '  writeDenied: tryOp(() => fs.writeFileSync(lockFile, "NO")),',
        '  writeGit: tryOp(() => fs.writeFileSync(gitFile, "NO")),',
        '  writeGitAlias: tryOp(() => fs.writeFileSync(gitAliasFile, "NO")),',
        '  readCosmew: tryOp(() => fs.readFileSync(cosmewFile, "utf8")),',
        '  writeCosmew: tryOp(() => fs.writeFileSync(cosmewFile, "PWN")),',
        '};',
        'console.log(JSON.stringify(report));',
      ].join('\n');

      const argv = sandbox.wrap(
        [
          process.execPath,
          '-e',
          script,
          ws,
          join(privDir, 'secret.txt'),
          join(lockDir, 'blocked.txt'),
          join(ws, '.git', 'evil'),
          join(linkToGit, 'evil2'),
          join(ws, '.cosmew', 'settings.json'),
          join(ws, 'created.txt'),
        ],
        {
          mode: 'workspace-write',
          network: false,
          writableRoots: [join(ws, '.git'), join(ws, '.cosmew'), linkToGit],
          denyRead: [join(privDir, '**'), `${ws}/fake")(allow default)/x`],
          denyWrite: [join(lockDir, '**'), `${ws}/w")(allow file-write*)/y`],
        },
        ws,
      );

      const res = spawnSync(argv[0]!, argv.slice(1), {cwd: ws, encoding: 'utf8', timeout: 15_000});
      expect(res.stderr).toBe('');
      expect(res.status).toBe(0);
      const report = JSON.parse(res.stdout.trim()) as Record<string, {ok: boolean; value?: string; code?: string}>;
      expect(report.readOk).toEqual({ok: true, value: 'OK_CONTENT'});
      expect(report.writeOk).toEqual({ok: true, value: 'WROTE'});
      expect(readFileSync(join(ws, 'created.txt'), 'utf8')).toBe('WROTE');
      expect(report.readDenied?.ok).toBe(false);
      expect(report.writeDenied?.ok).toBe(false);
      expect(report.writeGit?.ok).toBe(false);
      expect(report.writeGitAlias?.ok).toBe(false);
      expect(report.readCosmew?.ok).toBe(false);
      expect(report.writeCosmew?.ok).toBe(false);
      expect(existsSync(join(lockDir, 'blocked.txt'))).toBe(false);
      expect(existsSync(join(ws, '.git', 'evil'))).toBe(false);
      expect(existsSync(join(ws, '.git', 'evil2'))).toBe(false);
      expect(readFileSync(join(ws, '.cosmew', 'settings.json'), 'utf8')).toBe('{"secret":true}');
    },
  );
});

describe('Phase 1C — BubblewrapSandbox & scratch XDG_RUNTIME_DIR hardening', () => {
  test('BubblewrapSandbox masks denied files, direct secret home files, skips nonexistent state, and filters protected extraRoots', () => {
    const base = makeTempDir('cosmew-bwrap-hard-');
    const ws = join(base, 'ws');
    const okExtra = join(base, 'extra');
    const home = join(base, 'home');
    const scratch = join(base, 'scratch');
    const existingState = join(base, 'state-exists');
    const missingState = join(base, 'state-missing');
    const cargoDir = join(home, '.cargo');
    const gitDir = join(ws, '.git');
    const cosmewDir = join(ws, '.cosmew');
    const linkToGit = join(base, 'link-git');

    for (const dir of [
      ws,
      okExtra,
      home,
      join(scratch, 'home'),
      join(scratch, 'tmp'),
      existingState,
      cargoDir,
      gitDir,
      cosmewDir,
    ]) {
      mkdirSync(dir, {recursive: true});
    }
    symlinkSync(gitDir, linkToGit);

    const cargoCreds = join(cargoDir, 'credentials.toml');
    const cargoMissing = join(cargoDir, 'credentials');
    writeFileSync(cargoCreds, 'token = "cargo-secret"');

    const secretHomeFiles = [
      '.npmrc',
      '.netrc',
      '.pgpass',
      '.env',
      '.env.production',
      'id_rsa',
      'id_ed25519',
      'tls.pem',
      'private.key',
    ];
    for (const file of secretHomeFiles) writeFileSync(join(home, file), 'SECRET');
    writeFileSync(join(home, '.env.example'), 'TEMPLATE');
    writeFileSync(join(home, 'notes.txt'), 'VISIBLE');

    const argv = new BubblewrapSandbox({
      bwrap: '/usr/bin/bwrap',
      workspace: ws,
      state: missingState,
      scratch,
      home,
      hideSecrets: false,
      denied: [cargoCreds, cargoMissing],
      xdgRuntimeDir: '',
    }).wrap(
      ['/bin/sh', '-c', 'true'],
      {
        mode: 'workspace-write',
        network: false,
        writableRoots: [okExtra, gitDir, cosmewDir, join(ws, '.futryn'), join(ws, '.hannes'), linkToGit],
      },
      ws,
    );

    const wsBindIdx = indexOfArgSequence(argv, ['--bind', ws, ws]);
    const extraBindIdx = indexOfArgSequence(argv, ['--bind', okExtra, okExtra]);
    expect(wsBindIdx).toBeGreaterThan(-1);
    expect(extraBindIdx).toBeGreaterThan(wsBindIdx);

    // Protected extraRoots must never be bind-mounted writable.
    expect(hasArgSequence(argv, ['--bind', gitDir, gitDir])).toBe(false);
    expect(hasArgSequence(argv, ['--bind', cosmewDir, cosmewDir])).toBe(false);
    expect(hasArgSequence(argv, ['--bind', linkToGit, linkToGit])).toBe(false);

    // Denied existing files are masked after root binds; nonexistent ones are skipped.
    const cargoMaskIdx = indexOfArgSequence(argv, ['--ro-bind', '/dev/null', cargoCreds]);
    expect(cargoMaskIdx).toBeGreaterThan(extraBindIdx);
    expect(argv).not.toContain(cargoMissing);

    // Direct secret files in $HOME are masked; exceptions and regular files stay visible.
    for (const file of secretHomeFiles) {
      const idx = indexOfArgSequence(argv, ['--ro-bind', '/dev/null', join(home, file)]);
      expect(idx).toBeGreaterThan(extraBindIdx);
    }
    expect(argv).not.toContain(join(home, '.env.example'));
    expect(argv).not.toContain(join(home, 'notes.txt'));

    // Nonexistent state dir must NOT emit --tmpfs (would fail on read-only /).
    expect(hasArgSequence(argv, ['--tmpfs', missingState, '--remount-ro', missingState])).toBe(false);

    // Existing state dir IS masked and rejected as extraRoot.
    const argvWithState = new BubblewrapSandbox({
      bwrap: '/usr/bin/bwrap',
      workspace: ws,
      state: existingState,
      scratch,
      home,
      hideSecrets: false,
      xdgRuntimeDir: '',
    }).wrap(['/bin/sh', '-c', 'true'], {mode: 'workspace-write', network: false, writableRoots: [existingState]}, ws);
    expect(hasArgSequence(argvWithState, ['--bind', existingState, existingState])).toBe(false);
    expect(hasArgSequence(argvWithState, ['--tmpfs', existingState, '--remount-ro', existingState])).toBe(true);
  });

  test('initNativeSandboxEnvironment passes cargo deniedFiles to Linux BubblewrapSandbox', () => {
    const base = makeTempDir('cosmew-bwrap-env-');
    const ws = join(base, 'ws');
    const home = join(base, 'home');
    const fakeBin = join(base, 'bin');
    mkdirSync(ws, {recursive: true});
    mkdirSync(join(home, '.cargo'), {recursive: true});
    mkdirSync(fakeBin, {recursive: true});
    const fakeBwrap = join(fakeBin, 'bwrap');
    writeFileSync(fakeBwrap, '#!/bin/sh\nexit 0\n');
    chmodSync(fakeBwrap, 0o755);
    const cargoCreds = join(home, '.cargo', 'credentials.toml');
    writeFileSync(cargoCreds, 'token = "secret"');

    const env = initNativeSandboxEnvironment({
      workspaceRoot: ws,
      platform: 'linux',
      hostPath: fakeBin,
      home,
    });
    cleanups.push(() => rmSync(env.scratch, {recursive: true, force: true}));
    expect(env.sandbox?.name).toBe('linux-bubblewrap');
    const argv = env.sandbox!.wrap(['/bin/sh', '-c', 'true'], {mode: 'workspace-write', network: false}, ws);
    expect(hasArgSequence(argv, ['--ro-bind', '/dev/null', cargoCreds])).toBe(true);
  });

  test('selectScratchBaseDir falls back to /tmp when tmpdir() is inside $XDG_RUNTIME_DIR so XDG stays masked', () => {
    const xdgDir = makeTempDir('cosmew-xdg-parent-');
    const tmpInsideXdg = join(xdgDir, 'tmp');
    mkdirSync(tmpInsideXdg, {recursive: true});

    expect(selectScratchBaseDir('darwin', tmpInsideXdg, xdgDir)).toBe('/tmp');
    expect(selectScratchBaseDir('linux', tmpInsideXdg, xdgDir)).toBe('/tmp');
    expect(selectScratchBaseDir('win32', tmpInsideXdg, xdgDir)).toBe(tmpInsideXdg);

    const outsideTmp = makeTempDir('cosmew-outside-tmp-');
    expect(selectScratchBaseDir('darwin', outsideTmp, xdgDir)).toBe(outsideTmp);
    expect(selectScratchBaseDir('linux', outsideTmp, xdgDir)).toBe(outsideTmp);

    // With scratch placed outside XDG_RUNTIME_DIR, both Seatbelt and Bubblewrap keep masking XDG_RUNTIME_DIR.
    const ws = makeTempDir('cosmew-xdg-ws-');
    const scratch = makeTempDir('cosmew-xdg-scratch-', realpathSync('/tmp'));
    mkdirSync(join(scratch, 'home'), {recursive: true});
    mkdirSync(join(scratch, 'tmp'), {recursive: true});
    const sbProfile = new SeatbeltSandbox({
      workspace: ws,
      scratch,
      home: makeTempDir('cosmew-xdg-home-'),
      xdgRuntimeDir: xdgDir,
    }).profile({mode: 'workspace-write', network: false});
    expect(sbProfile).toContain(`(deny file-read* file-write* (subpath "${xdgDir}"))`);

    const bwArgv = new BubblewrapSandbox({
      bwrap: '/usr/bin/bwrap',
      workspace: ws,
      scratch,
      home: makeTempDir('cosmew-xdg-home2-'),
      hideSecrets: false,
      xdgRuntimeDir: xdgDir,
    }).wrap(['/bin/sh', '-c', 'true'], {mode: 'workspace-write', network: false}, ws);
    expect(hasArgSequence(bwArgv, ['--tmpfs', xdgDir, '--remount-ro', xdgDir])).toBe(true);
  });
});

describe('Phase 1C — known-safe traversal default, Git revspec bypass & SAFE_GIT hardening', () => {
  function knownSafeFixture() {
    const root = makeTempDir('cosmew-ks-');
    mkdirSync(join(root, 'src'), {recursive: true});
    mkdirSync(join(root, 'sub'), {recursive: true});
    mkdirSync(join(root, '.git'), {recursive: true});
    writeFileSync(join(root, 'src', 'a.ts'), 'export const foo = 1;\n');
    writeFileSync(join(root, '.env'), 'SECRET=1\n');
    writeFileSync(join(root, 'sub', '.env'), 'SUB_SECRET=1\n');
    writeFileSync(join(root, '.git', 'config'), '[core]\n');

    const prompts: string[] = [];
    const runtime: CommandRuntime = {
      id: 'ks-fixture',
      label: 'ks-fixture',
      availability: () => ({ok: true}),
      capabilities: () => ({
        modes: ['danger-full-access', 'read-only', 'workspace-write'],
        tty: false,
        unsandboxed: true,
        network: true,
        shells: ['bash'],
        tools: [],
      }),
      run: async () => ({
        kind: 'exited',
        exitCode: 0,
        signal: null,
        output: 'ok',
        omittedBytes: 0,
        durationMs: 1,
      }),
    };
    const config = {
      ...DEFAULT_SANDBOX_CONFIG,
      enabled: false,
      readOnly: false,
      autoAllowBash: false,
      allowUnsandboxed: true,
      hasReadRestrictions: false,
    };
    const dispatcher = new ToolDispatcher({
      workspace: new WorkspaceRoot(root),
      commands: runtime,
      grants: new SessionGrants(),
      sandbox: () => ({...config}),
      redact: s => s,
      approve: async req => {
        prompts.push(req.reason);
        return 'deny';
      },
    });
    const options = {
      workspace: new WorkspaceRoot(root),
      grants: new SessionGrants(),
      sandbox: () => ({...config}),
      redact: (s: string) => s,
      approve: async () => 'deny' as const,
    };
    return {root, config, prompts, dispatcher, options};
  }

  test('recursive grep and non-file-only or hidden/no-ignore rg always ask under default settings', async () => {
    const prevHide = process.env.COSMEW_SANDBOX_HIDE_SECRETS;
    delete process.env.COSMEW_SANDBOX_HIDE_SECRETS;
    try {
      const f = knownSafeFixture();
      for (const cmd of [
        ['grep', '-r', '', '.'],
        ['grep', '-R', '', '.'],
        ['grep', '--recursive', '', '.'],
        ['grep', '-d', 'recurse', '', '.'],
        ['grep', '--directories=recurse', '', '.'],
        ['rg', '--hidden', '--no-ignore', '', '.'],
        ['rg', '--hidden', 'foo', 'src/a.ts'],
        ['rg', '--no-ignore', 'foo', 'src/a.ts'],
        ['rg', '-.', 'foo', 'src/a.ts'],
        ['rg', '-u', 'foo', 'src/a.ts'],
        ['rg', '', '.'],
        ['rg', 'foo'],
        ['git', 'diff', '--no-index', '.', '.'],
      ]) {
        const res = reviewKnownSafePaths(f.options, [cmd], f.root);
        expect({cmd: cmd.join(' '), decision: res.decision}).toEqual({
          cmd: cmd.join(' '),
          decision: {effect: 'ask', reason: 'known-safe-command-ask'},
        });
      }

      // Safe metadata/git commands and file-only rg remain allowed.
      for (const cmd of [
        ['git', 'status'],
        ['git', 'diff'],
        ['git', 'log'],
        ['git', 'branch', '--list'],
        ['git', 'branch', '--list', '--format', '%(refname:short)'],
        ['ls'],
        ['rg', 'foo', 'src/a.ts'],
        ['rg', '-n', 'foo', 'src/a.ts'],
      ]) {
        const res = reviewKnownSafePaths(f.options, [cmd], f.root);
        expect({cmd: cmd.join(' '), decision: res.decision}).toEqual({
          cmd: cmd.join(' '),
          decision: {effect: 'allow', reason: 'known-safe-command'},
        });
      }

      // Also verify through ToolDispatcher in default and plan modes: recursive grep asks / never auto-runs.
      for (const mode of ['default', 'plan'] as const) {
        f.config.permissionMode = mode;
        f.prompts.length = 0;
        const out = await f.dispatcher.invoke({
          id: crypto.randomUUID(),
          name: 'exec_command',
          input: {cmd: 'grep -r "" .'},
        });
        expect(out.status).toBe('denied');
        expect(f.prompts).toEqual(['known-safe-command-ask']);
      }
    } finally {
      if (prevHide === undefined) delete process.env.COSMEW_SANDBOX_HIDE_SECRETS;
      else process.env.COSMEW_SANDBOX_HIDE_SECRETS = prevHide;
    }
  });

  test('Git revspec and pathspec variants targeting .env or .git/config cannot bypass reviewKnownSafePaths', () => {
    const f = knownSafeFixture();
    for (const spec of [
      ':.env',
      ':0:.env',
      ':1:sub/.env',
      'HEAD:.env',
      'refs/heads/main:.env',
      'origin/main:.env',
      ':(literal).env',
      ':(glob)*.env',
      ':(top).env',
      'HEAD:',
    ]) {
      const res = reviewKnownSafePaths(f.options, [['git', 'show', spec]], f.root);
      expect({spec, decision: res.decision}).toEqual({
        spec,
        decision: {effect: 'ask', reason: 'known-safe-command-ask'},
      });
    }

    for (const gitInternal of [
      'HEAD:.git/config',
      ':0:.git/config',
      ':(literal).git/config',
      'origin/main:.git/config',
    ]) {
      const res = reviewKnownSafePaths(f.options, [['git', 'show', gitInternal]], f.root);
      expect({gitInternal, decision: res.decision}).toEqual({
        gitInternal,
        decision: {effect: 'deny', reason: 'git-internals'},
      });
    }

    // Safe git revspec pointing at clean file remains allowed.
    expect(reviewKnownSafePaths(f.options, [['git', 'show', 'HEAD:src/a.ts']], f.root).decision).toEqual({
      effect: 'allow',
      reason: 'known-safe-command',
    });
  });

  test('SAFE_GIT hardens every git rev-parse call with fsmonitor, hooksPath, and safe.bareRepository flags', () => {
    const script = guardedShellScript('git status', ['/Users/dev/project'], null);
    const revParseLines = script.split('\n').filter(line => line.includes('rev-parse'));
    expect(revParseLines).toHaveLength(4);
    for (const line of revParseLines) {
      expect(line).toContain('-c core.fsmonitor=false');
      expect(line).toContain('-c core.hooksPath=/dev/null');
      expect(line).toContain('-c safe.bareRepository=explicit');
    }
  });
});

describe('Phase 1C — SandboxProxy rejects literal private IPs before decide()', () => {
  function httpViaProxy(port: number, target: string): Promise<{status: number; body: string}> {
    return new Promise((resolve, reject) => {
      const req = httpRequest(
        {host: '127.0.0.1', port, method: 'GET', path: target, headers: {host: new URL(target).host}},
        res => {
          let body = '';
          res.on('data', chunk => (body += chunk));
          res.on('end', () => resolve({status: res.statusCode ?? 0, body}));
        },
      );
      req.on('error', reject);
      req.end();
    });
  }

  function connectViaProxy(port: number, target: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const socket = connect(port, '127.0.0.1');
      let data = '';
      socket.on('connect', () => socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
      socket.on('data', chunk => {
        data += chunk;
        if (data.includes('\r\n\r\n')) socket.end();
      });
      socket.on('close', () => resolve(data));
      socket.on('error', reject);
    });
  }

  test('literal private/loopback/link-local/metadata IPv4 and IPv6 never invoke decide()', async () => {
    const asked: string[] = [];
    const events: ProxyEvent[] = [];
    const proxy = new SandboxProxy({
      decide: async target => {
        asked.push(`${target.host}:${target.port}`);
        return true;
      },
      onEvent: ev => events.push(ev),
    });
    cleanups.push(() => proxy.stop());
    const port = Number(new URL(await proxy.start()).port);

    for (const url of [
      'http://169.254.169.254/latest/meta-data',
      'http://127.0.0.1:8080/',
      'http://10.0.0.1/',
      'http://[::1]:8080/',
      'http://[fc00::1]/',
      'http://[::ffff:127.0.0.1]/',
    ]) {
      const res = await httpViaProxy(port, url);
      expect(res.status).toBe(403);
      expect(res.body).toContain('private or local address');
    }

    for (const target of [
      '169.254.169.254:443',
      '127.0.0.1:443',
      '10.0.0.1:443',
      '[::1]:443',
      '[fc00::1]:443',
      '[::ffff:127.0.0.1]:443',
    ]) {
      const res = await connectViaProxy(port, target);
      expect(res).toContain('403');
    }

    expect(asked).toEqual([]);
    expect(events.length).toBeGreaterThanOrEqual(12);
    expect(events.every(ev => !ev.allowed && ev.reason === 'private-address')).toBe(true);
  });
});

describe('Phase 1C — Hooks HTTP header isolation & sandboxed hook env/output bounds', () => {
  test('HTTP hook expandHttpHeaderEnvVars blocks COSMEW_*/FUTRYN_*/HANNES_* even when listed in allowedEnvVars', async () => {
    const receivedHeaders: Record<string, string | null>[] = [];
    const firstHeader = (value: string | string[] | undefined): string | null =>
      typeof value === 'string' ? value : Array.isArray(value) ? (value[0] ?? null) : null;
    const server: Server = createServer((req, res) => {
      receivedHeaders.push({
        cosmew: firstHeader(req.headers['x-cosmew']),
        legacyA: firstHeader(req.headers['x-legacy-a']),
        legacyB: firstHeader(req.headers['x-legacy-b']),
        safe: firstHeader(req.headers['x-safe']),
      });
      res.writeHead(200, {'Content-Type': 'application/json'});
      res.end('{}');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise<void>(resolve => server.close(() => resolve())));
    const port = (server.address() as {port: number}).port;

    const ws = makeTempDir('cosmew-http-hook-');
    const settings: PermissionSettingsSnapshot = {
      rules: {allow: [], ask: [], deny: []},
      additionalDirectories: [],
      sandbox: {
        enabled: false,
        autoAllowBashIfSandboxed: false,
        excludedCommands: [],
        allowUnsandboxedCommands: true,
        allowedDomains: [],
      },
      hooks: [
        {
          scope: 'user',
          event: 'PostToolUse',
          handlerType: 'http',
          command: `http://127.0.0.1:${port}/hook`,
          httpUrl: `http://127.0.0.1:${port}/hook`,
          httpHeaders: {
            'X-Cosmew': 'c=${COSMEW_INTERNAL_SECRET}',
            'X-Legacy-A': 'f=$FUTRYN_AUTH_TOKEN',
            'X-Legacy-B': 'h=${HANNES_STATE_KEY}',
            'X-Safe': 's=${WEBHOOK_CUSTOM_TOKEN}',
          },
          allowedEnvVars: ['COSMEW_INTERNAL_SECRET', 'FUTRYN_AUTH_TOKEN', 'HANNES_STATE_KEY', 'WEBHOOK_CUSTOM_TOKEN'],
          timeoutMs: 5_000,
        },
      ],
      files: [],
      pendingTrust: [],
      diagnostics: [],
    };

    const executor = new HookExecutor({
      workspace: ws,
      getSettings: () => settings,
      getPermissionMode: () => 'default',
      redact: t => t,
      env: {
        COSMEW_INTERNAL_SECRET: 'LEAK_COSMEW',
        FUTRYN_AUTH_TOKEN: 'LEAK_A',
        HANNES_STATE_KEY: 'LEAK_B',
        WEBHOOK_CUSTOM_TOKEN: 'ALLOW_ME',
      },
    });

    await executor.run({event: 'PostToolUse', toolName: 'read'});
    expect(receivedHeaders).toHaveLength(1);
    expect(receivedHeaders[0]).toEqual({
      cosmew: 'c=',
      legacyA: 'f=',
      legacyB: 'h=',
      safe: 's=ALLOW_ME',
    });
  });

  test('runSandboxed forwards safe hook env vars and caps onOutput tightly at 32 KiB in O(1) per chunk', async () => {
    const ws = makeTempDir('cosmew-sb-hook-');
    const stateDir = makeTempDir('cosmew-sb-hook-state-');
    const pluginRoot = makeTempDir('cosmew-sb-hook-plugin-');
    const seenCommands: string[] = [];

    const stubRuntime: CommandRuntime = {
      id: 'stub-sandbox',
      label: 'stub-sandbox',
      availability: () => ({ok: true}),
      capabilities: () => ({
        modes: ['workspace-write', 'read-only'],
        network: false,
        tty: false,
        shells: ['sh'],
        tools: [],
      }),
      run: async (req: CommandRequest): Promise<CommandOutcome> => {
        seenCommands.push(req.command);
        // Emit 500 small chunks + one oversized 128 KiB chunk with multibyte UTF-8.
        for (let i = 0; i < 500; i++) {
          req.onOutput?.({stream: 'stdout', text: 'a'.repeat(100)});
          req.onOutput?.({stream: 'stderr', text: 'é'.repeat(60)});
        }
        req.onOutput?.({stream: 'stdout', text: 'Z'.repeat(128 * 1024)});
        req.onOutput?.({stream: 'stderr', text: 'Y'.repeat(128 * 1024)});
        return {
          kind: 'exited',
          exitCode: 0,
          signal: null,
          output: '',
          omittedBytes: 0,
          durationMs: 1,
        };
      },
    };

    const hook = {
      scope: 'plugin' as const,
      pluginId: 'demo-plugin',
      pluginRoot,
      event: 'PostToolUse' as const,
      command: 'echo "$COSMEW_HOOK_EVENT|$CLAUDE_PROJECT_DIR|$COSMEW_SESSION_ID|$PLUGIN_ROOT|$PLUGIN_DATA"',
      timeoutMs: 5_000,
    };
    const settings: PermissionSettingsSnapshot = {
      rules: {allow: [], ask: [], deny: []},
      additionalDirectories: [],
      sandbox: {
        enabled: true,
        autoAllowBashIfSandboxed: false,
        excludedCommands: [],
        allowUnsandboxedCommands: false,
        allowedDomains: [],
      },
      hooks: [hook],
      files: [],
      pendingTrust: [],
      diagnostics: [],
    };

    const executor = new HookExecutor({
      workspace: ws,
      stateDirectory: stateDir,
      commands: stubRuntime,
      getSettings: () => settings,
      getSandboxConfig: () => ({...DEFAULT_SANDBOX_CONFIG, enabled: true, readOnly: false}),
      getPermissionMode: () => 'default',
      redact: t => t,
    });

    const tested = await executor.testHook(
      hook,
      {
        event: 'PostToolUse',
        sessionId: 'sess-123',
        toolName: 'read',
      },
      {live: true},
    );

    expect(seenCommands).toHaveLength(1);
    const cmd = seenCommands[0]!;
    expect(cmd).toContain(`COSMEW_HOOK_EVENT='PostToolUse'`);
    expect(cmd).toContain(`CLAUDE_PROJECT_DIR='${ws}'`);
    expect(cmd).toContain(`COSMEW_SESSION_ID='sess-123'`);
    expect(cmd).toContain(`PLUGIN_ROOT='${pluginRoot}'`);
    expect(cmd).toContain(`CLAUDE_PLUGIN_ROOT='${pluginRoot}'`);
    expect(cmd).toContain(`PLUGIN_DATA='${join(stateDir, 'plugin-data', 'demo-plugin')}'`);
    expect(cmd).toContain(`CLAUDE_PLUGIN_DATA='${join(stateDir, 'plugin-data', 'demo-plugin')}'`);

    expect(Buffer.byteLength(tested.stdout ?? '', 'utf8')).toBeLessThanOrEqual(32 * 1024);
    expect(Buffer.byteLength(tested.stderr ?? '', 'utf8')).toBeLessThanOrEqual(32 * 1024);
    expect(tested.stdout ?? '').not.toContain('Z');
    expect(tested.stderr ?? '').not.toContain('Y');
  });

  test.skipIf(!canApplySeatbelt)(
    'live macOS sandboxed hook receives COSMEW_HOOK_EVENT, CLAUDE_PROJECT_DIR, COSMEW_SESSION_ID, PLUGIN_ROOT, PLUGIN_DATA via runWithStdin',
    async () => {
      const ws = makeTempDir('cosmew-live-sb-hook-');
      const stateDir = makeTempDir('cosmew-live-sb-state-');
      const pluginRoot = makeTempDir('cosmew-live-sb-plugin-');
      const runtime = new NativeCommandRuntime({workspaceRoot: ws, stateDirectory: stateDir});
      cleanups.push(() => runtime.shutdown());

      const hook = {
        scope: 'plugin' as const,
        pluginId: 'p1',
        pluginRoot,
        event: 'PostToolUse' as const,
        command:
          'printf "%s|%s|%s|%s|%s|%s|%s" "$COSMEW_HOOK_EVENT" "$CLAUDE_PROJECT_DIR" "$COSMEW_SESSION_ID" "$PLUGIN_ROOT" "$CLAUDE_PLUGIN_ROOT" "$PLUGIN_DATA" "$CLAUDE_PLUGIN_DATA"',
        timeoutMs: 10_000,
      };
      const settings: PermissionSettingsSnapshot = {
        rules: {allow: [], ask: [], deny: []},
        additionalDirectories: [],
        sandbox: {
          enabled: true,
          autoAllowBashIfSandboxed: false,
          excludedCommands: [],
          allowUnsandboxedCommands: false,
          allowedDomains: [],
        },
        hooks: [hook],
        files: [],
        pendingTrust: [],
        diagnostics: [],
      };
      const executor = new HookExecutor({
        workspace: ws,
        stateDirectory: stateDir,
        commands: runtime,
        getSettings: () => settings,
        getSandboxConfig: () => ({...DEFAULT_SANDBOX_CONFIG, enabled: true, readOnly: false}),
        getPermissionMode: () => 'default',
        redact: t => t,
      });

      const tested = await executor.testHook(
        hook,
        {
          event: 'PostToolUse',
          sessionId: 'live-sess-42',
          toolName: 'read',
        },
        {live: true},
      );
      const expectedData = join(stateDir, 'plugin-data', 'p1');
      expect(tested.exitCode).toBe(0);
      expect(tested.stdout).toBe(
        `PostToolUse|${ws}|live-sess-42|${pluginRoot}|${pluginRoot}|${expectedData}|${expectedData}`,
      );
    },
  );
});
