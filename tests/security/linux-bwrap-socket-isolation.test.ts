/**
 * ADR 0189: Linux `bwrap` & macOS Seatbelt daemon Unix domain socket isolation.
 *
 * Verifies:
 * 1. `BubblewrapSandbox` argv & mount ordering on all platforms (`--tmpfs /tmp` after `--ro-bind / /`
 *    and before submounts under `/tmp`, `--remount-ro /tmp` after submounts, read-only state and
 *    `$XDG_RUNTIME_DIR` masks, and explicit `/tmp/cosmew-run-*` masks when a root exposes `/tmp`).
 * 2. Live macOS Seatbelt (`/usr/bin/sandbox-exec`) execution blocking `stat`, `readdir`, `readFile`,
 *    and AF_UNIX `connect()` to both `/tmp/cosmew-run-<uid>/...` and `<stateDir>/run/...` while
 *    preserving workspace read/write and TCP loopback (dev servers & HTTP/CONNECT sandbox proxy).
 * 3. Live Linux `bwrap` execution (when running on Linux with working unprivileged user namespaces,
 *    and strictly required when `COSMEW_REQUIRE_LIVE_BWRAP=1` in CI) proving host `/tmp/cosmew-run-*`,
 *    state, and `$XDG_RUNTIME_DIR` sockets are unreachable and `/tmp` is non-writable while a
 *    `/tmp/...` workspace and private `$TMPDIR` remain usable.
 */
import {afterEach, describe, expect, test} from 'bun:test';
import {spawnSync} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {createServer, type Server} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BWRAP_PROXY_SOCKET_GUEST, BubblewrapSandbox, NativeCommandRuntime, findExecutable} from '@cosmew/tools';
import {SeatbeltSandbox} from '../../packages/tools/src/exec/sandbox/seatbelt-profile';

const cleanups: (() => void | Promise<void>)[] = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function makeTempDir(prefix = 'cosmew-sock-iso-', base = realpathSync(tmpdir())): string {
  const dir = mkdtempSync(join(base, prefix));
  cleanups.push(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

function makeFakeDaemonTmpDir(): {logicalDir: string; canonicalDir: string; fakeUid: number} {
  // Never touch the current user's live `/tmp/cosmew-run-<uid>` daemon directory.
  const myUid = process.getuid?.() ?? -1;
  for (let attempt = 0; attempt < 16; attempt++) {
    const fakeUid = 900_000_000 + Math.floor(Math.random() * 90_000_000);
    if (fakeUid === myUid) continue;
    const logicalDir = `/tmp/cosmew-run-${fakeUid}`;
    if (existsSync(logicalDir)) continue;
    mkdirSync(logicalDir, {mode: 0o700});
    cleanups.push(() => rmSync(logicalDir, {recursive: true, force: true}));
    return {logicalDir, canonicalDir: realpathSync(logicalDir), fakeUid};
  }
  throw new Error('Could not allocate an isolated test directory under /tmp/cosmew-run-*');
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

async function listenUnix(socketPath: string): Promise<{server: Server; hits: () => number}> {
  let count = 0;
  const server = createServer(socket => {
    count++;
    socket.end('DAEMON_SECRET_RESPONSE');
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => {
      server.off('error', reject);
      resolve();
    });
  });
  cleanups.push(() => new Promise<void>(resolve => server.close(() => resolve())));
  return {server, hits: () => count};
}

async function listenTcpLoopback(): Promise<{server: Server; port: number}> {
  const server = createServer(socket => {
    socket.end('LOOPBACK_TCP_OK');
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  cleanups.push(() => new Promise<void>(resolve => server.close(() => resolve())));
  return {server, port: (server.address() as {port: number}).port};
}

describe('ADR 0189 — BubblewrapSandbox mount ordering & socket isolation (all platforms)', () => {
  function makeFixture(baseDir?: string) {
    const base = makeTempDir('cosmew-bwrap-iso-', baseDir);
    const workspace = join(base, 'ws');
    const extra = join(base, 'extra');
    const home = join(base, 'home');
    const scratch = join(base, 'scratch');
    const state = join(base, 'state');
    mkdirSync(workspace, {recursive: true});
    mkdirSync(extra, {recursive: true});
    mkdirSync(join(home, '.ssh'), {recursive: true});
    mkdirSync(join(scratch, 'home'), {recursive: true});
    mkdirSync(join(scratch, 'tmp'), {recursive: true});
    mkdirSync(join(state, 'run'), {recursive: true});
    return {base, workspace, extra, home, scratch, state};
  }

  test('mounts private Cargo home after the isolated tmpfs in both scratch modes', () => {
    const f = makeFixture(realpathSync('/tmp'));
    const cargo = join(f.scratch, 'cargo');
    for (const name of ['bin', 'registry']) {
      const target = join(f.home, '.cargo', name);
      mkdirSync(target, {recursive: true});
      mkdirSync(cargo, {recursive: true});
      symlinkSync(target, join(cargo, name));
    }
    const credentials = join(f.home, '.cargo', 'credentials.toml');
    writeFileSync(credentials, 'test-token');
    const sandbox = new BubblewrapSandbox({
      bwrap: '/usr/bin/bwrap',
      workspace: f.workspace,
      scratch: f.scratch,
      home: f.home,
      hideSecrets: true,
      tmpRoot: realpathSync('/tmp'),
      denied: [credentials],
    });
    for (const readOnly of [false, true]) {
      const argv = sandbox.wrap(['/bin/true'], {mode: 'workspace-write', network: false}, f.workspace, readOnly);
      const tmpfs = indexOfArgSequence(argv, ['--tmpfs', realpathSync('/tmp')]);
      expect(tmpfs).toBeGreaterThan(-1);
      const bind = indexOfArgSequence(argv, [readOnly ? '--ro-bind' : '--bind', cargo, cargo]);
      expect(bind).toBeGreaterThan(tmpfs);
      expect(hasArgSequence(argv, ['--ro-bind', f.home, f.home])).toBe(true);
      expect(indexOfArgSequence(argv, ['--ro-bind', '/dev/null', credentials])).toBeGreaterThan(bind);
      expect(bind).toBeLessThan(indexOfArgSequence(argv, ['--remount-ro', realpathSync('/tmp')]));
      expect(hasArgSequence(argv, ['--bind', f.scratch, f.scratch])).toBe(false);
    }
  });

  test('mounts --tmpfs /tmp after --ro-bind / / and before all submounts, then remounts /tmp read-only and masks state read-only', () => {
    const f = makeFixture();
    const proxySocket = join(f.base, 'proxy.sock');
    const sandbox = new BubblewrapSandbox({
      bwrap: '/usr/bin/bwrap',
      socat: '/usr/bin/socat',
      workspace: f.workspace,
      state: f.state,
      scratch: f.scratch,
      home: f.home,
      hideSecrets: true,
      xdgRuntimeDir: '',
    });

    const argv = sandbox.wrap(
      ['/bin/bash', '-c', 'true'],
      {mode: 'workspace-write', network: false, writableRoots: [f.extra], proxySocketPath: proxySocket},
      f.workspace,
    );

    const roRootIdx = indexOfArgSequence(argv, ['--ro-bind', '/', '/']);
    const tmpfsTmpIdx = indexOfArgSequence(argv, ['--tmpfs', '/tmp']);
    const scratchHomeIdx = indexOfArgSequence(argv, ['--bind', join(f.scratch, 'home'), join(f.scratch, 'home')]);
    const scratchTmpIdx = indexOfArgSequence(argv, ['--bind', join(f.scratch, 'tmp'), join(f.scratch, 'tmp')]);
    const proxyBindIdx = indexOfArgSequence(argv, ['--bind', proxySocket, BWRAP_PROXY_SOCKET_GUEST]);
    const wsBindIdx = indexOfArgSequence(argv, ['--bind', f.workspace, f.workspace]);
    const extraBindIdx = indexOfArgSequence(argv, ['--bind', f.extra, f.extra]);
    const stateMaskIdx = indexOfArgSequence(argv, ['--tmpfs', f.state, '--remount-ro', f.state]);
    const remountRoTmpIdx = indexOfArgSequence(argv, ['--remount-ro', '/tmp']);
    const chdirIdx = argv.indexOf('--chdir');

    expect(roRootIdx).toBeGreaterThan(-1);
    expect(tmpfsTmpIdx).toBeGreaterThan(roRootIdx);
    expect(scratchHomeIdx).toBeGreaterThan(tmpfsTmpIdx);
    expect(scratchTmpIdx).toBeGreaterThan(tmpfsTmpIdx);
    expect(proxyBindIdx).toBeGreaterThan(scratchTmpIdx);
    expect(wsBindIdx).toBeGreaterThan(tmpfsTmpIdx);
    expect(extraBindIdx).toBeGreaterThan(wsBindIdx);
    expect(stateMaskIdx).toBeGreaterThan(extraBindIdx);
    expect(remountRoTmpIdx).toBeGreaterThan(stateMaskIdx);
    expect(chdirIdx).toBeGreaterThan(remountRoTmpIdx);

    // Nonexistent state directory is skipped so bwrap never attempts to mkdir a mountpoint on ro `/`.
    const missingState = join(f.base, 'does-not-exist-state');
    const withoutMissingState = new BubblewrapSandbox({
      bwrap: '/usr/bin/bwrap',
      workspace: f.workspace,
      state: missingState,
      scratch: f.scratch,
      home: f.home,
      hideSecrets: true,
      xdgRuntimeDir: '',
    }).wrap(['/bin/bash', '-c', 'true'], {mode: 'workspace-write', network: false}, f.workspace);
    expect(hasArgSequence(withoutMissingState, ['--tmpfs', missingState, '--remount-ro', missingState])).toBe(false);
  });

  test('preserves workspace, extraRoots, scratch, proxySocket, and read-only home when they live under /tmp', () => {
    const tmpRoot = realpathSync('/tmp');
    const f = makeFixture(tmpRoot);
    const proxySocket = '/tmp/cmw-px-iso-test/p.sock';
    const sandbox = new BubblewrapSandbox({
      bwrap: '/usr/bin/bwrap',
      socat: '/usr/bin/socat',
      workspace: f.workspace,
      state: f.state,
      scratch: f.scratch,
      home: f.home,
      hideSecrets: true,
      xdgRuntimeDir: '',
    });

    const rwArgv = sandbox.wrap(
      ['/bin/bash', '-c', 'true'],
      {mode: 'workspace-write', network: false, writableRoots: [f.extra], proxySocketPath: proxySocket},
      f.workspace,
    );
    const tmpfsTmpIdx = indexOfArgSequence(rwArgv, ['--tmpfs', '/tmp']);
    const homeRoIdx = indexOfArgSequence(rwArgv, ['--ro-bind', f.home, f.home]);
    const sshMaskIdx = indexOfArgSequence(rwArgv, [
      '--tmpfs',
      join(f.home, '.ssh'),
      '--remount-ro',
      join(f.home, '.ssh'),
    ]);
    const wsBindIdx = indexOfArgSequence(rwArgv, ['--bind', f.workspace, f.workspace]);
    const extraBindIdx = indexOfArgSequence(rwArgv, ['--bind', f.extra, f.extra]);
    const proxyBindIdx = indexOfArgSequence(rwArgv, ['--bind', proxySocket, BWRAP_PROXY_SOCKET_GUEST]);
    const remountRoTmpIdx = indexOfArgSequence(rwArgv, ['--remount-ro', '/tmp']);

    expect(tmpfsTmpIdx).toBeGreaterThan(indexOfArgSequence(rwArgv, ['--ro-bind', '/', '/']));
    // Home under /tmp is exposed read-only before workspace, while ~/.ssh is still masked afterward.
    expect(homeRoIdx).toBeGreaterThan(tmpfsTmpIdx);
    expect(wsBindIdx).toBeGreaterThan(homeRoIdx);
    expect(sshMaskIdx).toBeGreaterThan(wsBindIdx);
    expect(extraBindIdx).toBeGreaterThan(tmpfsTmpIdx);
    expect(proxyBindIdx).toBeGreaterThan(tmpfsTmpIdx);
    expect(remountRoTmpIdx).toBeGreaterThan(sshMaskIdx);

    // In read-only mode, workspace under /tmp is still mounted read-only after --tmpfs /tmp.
    const roArgv = sandbox.wrap(['/bin/bash', '-c', 'true'], {mode: 'read-only', network: false}, f.workspace);
    const roTmpfsIdx = indexOfArgSequence(roArgv, ['--tmpfs', '/tmp']);
    const roWsIdx = indexOfArgSequence(roArgv, ['--ro-bind', f.workspace, f.workspace]);
    expect(roWsIdx).toBeGreaterThan(roTmpfsIdx);
    expect(indexOfArgSequence(roArgv, ['--remount-ro', '/tmp'])).toBeGreaterThan(roWsIdx);
  });

  test('masks $XDG_RUNTIME_DIR with --tmpfs + --remount-ro only when valid and outside workspace/extraRoots/scratch/proxySocket', () => {
    const f = makeFixture();
    const xdgDir = makeTempDir('cosmew-xdg-runtime-');

    const prevXdg = process.env.XDG_RUNTIME_DIR;
    process.env.XDG_RUNTIME_DIR = xdgDir;
    try {
      const masked = new BubblewrapSandbox({
        bwrap: '/usr/bin/bwrap',
        workspace: f.workspace,
        scratch: f.scratch,
        home: f.home,
        hideSecrets: true,
      }).wrap(['/bin/sh', '-c', 'true'], {mode: 'workspace-write', network: false}, f.workspace);
      expect(hasArgSequence(masked, ['--tmpfs', xdgDir, '--remount-ro', xdgDir])).toBe(true);
    } finally {
      if (prevXdg === undefined) delete process.env.XDG_RUNTIME_DIR;
      else process.env.XDG_RUNTIME_DIR = prevXdg;
    }

    // Must NOT mask when XDG_RUNTIME_DIR contains workspace, scratch, or proxySocket.
    const containsWorkspace = new BubblewrapSandbox({
      bwrap: '/usr/bin/bwrap',
      workspace: f.workspace,
      scratch: f.scratch,
      home: f.home,
      hideSecrets: true,
      xdgRuntimeDir: f.base,
    }).wrap(['/bin/sh', '-c', 'true'], {mode: 'workspace-write', network: false}, f.workspace);
    expect(hasArgSequence(containsWorkspace, ['--tmpfs', f.base, '--remount-ro', f.base])).toBe(false);

    const proxyInXdg = join(xdgDir, 'cmw-proxy.sock');
    const containsProxy = new BubblewrapSandbox({
      bwrap: '/usr/bin/bwrap',
      socat: '/usr/bin/socat',
      workspace: f.workspace,
      scratch: f.scratch,
      home: f.home,
      hideSecrets: true,
      xdgRuntimeDir: xdgDir,
    }).wrap(
      ['/bin/sh', '-c', 'true'],
      {mode: 'workspace-write', network: false, proxySocketPath: proxyInXdg},
      f.workspace,
    );
    expect(hasArgSequence(containsProxy, ['--tmpfs', xdgDir, '--remount-ro', xdgDir])).toBe(false);

    // Must ignore nonexistent or relative paths without failing.
    const invalid = new BubblewrapSandbox({
      bwrap: '/usr/bin/bwrap',
      workspace: f.workspace,
      scratch: f.scratch,
      home: f.home,
      hideSecrets: true,
      xdgRuntimeDir: 'relative/xdg/dir',
    }).wrap(['/bin/sh', '-c', 'true'], {mode: 'workspace-write', network: false}, f.workspace);
    expect(invalid.some(arg => arg.includes('relative/xdg/dir'))).toBe(false);
  });

  test('explicitly masks cosmew-run-* directories and symlinks when workspace or extraRoots directly exposes tmpRoot', () => {
    const f = makeFixture();
    const fakeTmp = makeTempDir('cosmew-fake-tmp-root-');
    const uidDir = join(fakeTmp, `cosmew-run-${process.getuid?.() ?? 'user'}`);
    const otherUidDir = join(fakeTmp, 'cosmew-run-4242');
    const symlinkTarget = makeTempDir('cosmew-fake-daemon-target-');
    const symlinkEntry = join(fakeTmp, 'cosmew-run-9999');
    mkdirSync(uidDir, {mode: 0o700});
    mkdirSync(otherUidDir, {mode: 0o700});
    symlinkSync(symlinkTarget, symlinkEntry);
    writeFileSync(join(fakeTmp, 'workspace-file.txt'), 'ok');

    const proxySocket = join(f.base, 'proxy.sock');
    const sandbox = new BubblewrapSandbox({
      bwrap: '/usr/bin/bwrap',
      socat: '/usr/bin/socat',
      workspace: fakeTmp,
      scratch: f.scratch,
      home: f.home,
      hideSecrets: false,
      xdgRuntimeDir: '',
      tmpRoot: fakeTmp,
    });

    const argv = sandbox.wrap(
      ['/bin/sh', '-c', 'true'],
      {mode: 'workspace-write', network: false, proxySocketPath: proxySocket},
      fakeTmp,
    );
    const wsIdx = indexOfArgSequence(argv, ['--bind', fakeTmp, fakeTmp]);
    const proxyIdx = indexOfArgSequence(argv, ['--bind', proxySocket, BWRAP_PROXY_SOCKET_GUEST]);
    expect(wsIdx).toBeGreaterThan(-1);
    // Proxy socket must be bound AFTER the root bind so workspace === /tmp cannot shadow it.
    expect(proxyIdx).toBeGreaterThan(wsIdx);
    // All existing cosmew-run-* directories (including current UID) and symlinks must be masked read-only afterward.
    for (const protectedDir of [uidDir, otherUidDir, symlinkEntry]) {
      const maskIdx = indexOfArgSequence(argv, ['--tmpfs', protectedDir, '--remount-ro', protectedDir]);
      expect(maskIdx).toBeGreaterThan(wsIdx);
    }
    // Workspace === tmpRoot in workspace-write mode must not remount tmpRoot itself read-only.
    expect(hasArgSequence(argv, ['--remount-ro', fakeTmp])).toBe(false);

    // Also verify when tmpRoot is passed via extraRoots (additionalDirectories).
    const viaExtra = new BubblewrapSandbox({
      bwrap: '/usr/bin/bwrap',
      workspace: f.workspace,
      scratch: f.scratch,
      home: f.home,
      hideSecrets: false,
      xdgRuntimeDir: '',
      tmpRoot: fakeTmp,
    }).wrap(
      ['/bin/sh', '-c', 'true'],
      {mode: 'workspace-write', network: false, writableRoots: [fakeTmp]},
      f.workspace,
    );
    const extraIdx = indexOfArgSequence(viaExtra, ['--bind', fakeTmp, fakeTmp]);
    expect(extraIdx).toBeGreaterThan(-1);
    expect(indexOfArgSequence(viaExtra, ['--tmpfs', uidDir, '--remount-ro', uidDir])).toBeGreaterThan(extraIdx);
    expect(indexOfArgSequence(viaExtra, ['--tmpfs', otherUidDir, '--remount-ro', otherUidDir])).toBeGreaterThan(
      extraIdx,
    );
    expect(indexOfArgSequence(viaExtra, ['--tmpfs', symlinkEntry, '--remount-ro', symlinkEntry])).toBeGreaterThan(
      extraIdx,
    );
  });
});

describe('ADR 0189 — SeatbeltSandbox daemon socket isolation (profile & live macOS)', () => {
  test('profile denies file-read*/file-write* and network-outbound unix-socket for /tmp/cosmew-run-* and state without breaking loopback TCP', () => {
    const xdgDir = makeTempDir('cosmew-sb-xdg-');
    const text = new SeatbeltSandbox({
      workspace: '/Users/dev/project',
      scratch: '/var/folders/x/T/fyn-exec-1',
      home: '/Users/dev',
      state: '/Users/dev/.cosmew',
      xdgRuntimeDir: xdgDir,
    }).profile({mode: 'workspace-write', network: false});

    expect(text).toContain('(deny file-read* file-write* (regex #"^(/private)?/tmp/cosmew-run-[0-9]+(/|$)")');
    expect(text).toContain(
      '(deny network-outbound (remote unix-socket (regex #"^(/private)?/tmp/cosmew-run-[0-9]+(/|$)")))',
    );
    expect(text).toContain('(deny network-outbound (remote unix-socket (subpath "/Users/dev/.cosmew")))');
    expect(text).toContain(`(deny file-read* file-write* (subpath ${JSON.stringify(xdgDir)}))`);
    expect(text).toContain(`(deny network-outbound (remote unix-socket (subpath ${JSON.stringify(xdgDir)})))`);
    // Loopback TCP allowances remain intact and precede the explicit unix-socket denials.
    const allowLoopbackIdx = text.indexOf('(allow network-outbound (remote ip "localhost:*"))');
    const denyUnixIdx = text.indexOf(
      '(deny network-outbound (remote unix-socket (regex #"^(/private)?/tmp/cosmew-run-[0-9]+(/|$)")))',
    );
    expect(allowLoopbackIdx).toBeGreaterThan(-1);
    expect(denyUnixIdx).toBeGreaterThan(allowLoopbackIdx);
  });

  const canApplySeatbelt =
    process.platform === 'darwin' &&
    existsSync('/usr/bin/sandbox-exec') &&
    spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)', '/usr/bin/true']).status === 0;

  test.skipIf(!canApplySeatbelt)(
    'live macOS sandbox-exec blocks stat/read/connect to /tmp/cosmew-run-<uid> and <stateDir>/run sockets while preserving workspace R/W and TCP loopback',
    async () => {
      const base = makeTempDir('cosmew-sb-live-');
      const workspace = join(base, 'ws');
      const home = join(base, 'home');
      const scratch = join(base, 'scratch');
      const state = join(base, 'state');
      mkdirSync(workspace, {recursive: true});
      mkdirSync(home, {recursive: true});
      mkdirSync(join(scratch, 'home'), {recursive: true});
      mkdirSync(join(scratch, 'tmp'), {recursive: true});
      mkdirSync(join(state, 'run'), {recursive: true});
      writeFileSync(join(workspace, 'input.txt'), 'WORKSPACE_READ_OK');
      writeFileSync(join(state, 'auth.json'), '{"token":"STATE_SECRET"}');

      const fakeDaemon = makeFakeDaemonTmpDir();
      const tmpSockLogical = join(fakeDaemon.logicalDir, 'probe.sock');
      const tmpSockCanonical = join(fakeDaemon.canonicalDir, 'probe.sock');
      const tmpSockMixedCase = `/tmp/Cosmew-Run-${fakeDaemon.fakeUid}/probe.sock`;
      const tmpMetaFile = join(fakeDaemon.logicalDir, 'b-probe.json');
      writeFileSync(tmpMetaFile, '{"pid":99999}', {mode: 0o600});

      const stateSock = join(state, 'run', 'probe.sock');
      const tmpDaemonListener = await listenUnix(tmpSockLogical);
      const stateDaemonListener = await listenUnix(stateSock);
      const tcpLoopback = await listenTcpLoopback();

      const sandbox = new SeatbeltSandbox({
        workspace,
        home,
        scratch,
        state,
        xdgRuntimeDir: '',
      });

      const probeScript = `
        const fs = require('node:fs');
        const net = require('node:net');
        const [ws, tmpDir, tmpMeta, tmpSock, tmpSockCanon, tmpSockMixed, stateDir, stateAuth, stateSock, tcpPort] = process.argv.slice(1);
        const tryOp = fn => {
          try { fn(); return 'OK'; } catch (e) { return e && e.code ? String(e.code) : 'ERR'; }
        };
        const tryConnectUnix = path => new Promise(resolve => {
          const c = net.connect(path);
          c.on('data', d => { resolve('CONNECTED:' + String(d)); c.destroy(); });
          c.on('error', e => resolve('ERR:' + e.code));
          setTimeout(() => { resolve('TIMEOUT'); c.destroy(); }, 1000);
        });
        const tryConnectTcp = port => new Promise(resolve => {
          const c = net.connect(Number(port), '127.0.0.1');
          c.on('data', d => { resolve('CONNECTED:' + String(d)); c.destroy(); });
          c.on('error', e => resolve('ERR:' + e.code));
          setTimeout(() => { resolve('TIMEOUT'); c.destroy(); }, 1000);
        });
        (async () => {
          const wsRead = fs.readFileSync(ws + '/input.txt', 'utf8');
          fs.writeFileSync(ws + '/output.txt', 'WORKSPACE_WRITE_OK');
          const report = {
            wsRead,
            tmpDirReaddir: tryOp(() => fs.readdirSync(tmpDir)),
            tmpSockStat: tryOp(() => fs.statSync(tmpSock)),
            tmpMetaRead: tryOp(() => fs.readFileSync(tmpMeta, 'utf8')),
            stateDirReaddir: tryOp(() => fs.readdirSync(stateDir)),
            stateAuthRead: tryOp(() => fs.readFileSync(stateAuth, 'utf8')),
            stateSockStat: tryOp(() => fs.statSync(stateSock)),
            connectTmpLogical: await tryConnectUnix(tmpSock),
            connectTmpCanonical: await tryConnectUnix(tmpSockCanon),
            connectTmpMixedCase: await tryConnectUnix(tmpSockMixed),
            connectStateSock: await tryConnectUnix(stateSock),
            connectTcpLoopback: await tryConnectTcp(tcpPort),
          };
          console.log(JSON.stringify(report));
          process.exit(0);
        })();
      `;

      const argv = sandbox.wrap(
        [
          process.execPath,
          '-e',
          probeScript,
          workspace,
          fakeDaemon.logicalDir,
          tmpMetaFile,
          tmpSockLogical,
          tmpSockCanonical,
          tmpSockMixedCase,
          state,
          join(state, 'auth.json'),
          stateSock,
          String(tcpLoopback.port),
        ],
        {mode: 'workspace-write', network: false},
        workspace,
      );

      const proc = Bun.spawn(argv, {cwd: workspace, stdout: 'pipe', stderr: 'pipe'});
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);

      expect(stderr).toBe('');
      expect(exitCode).toBe(0);
      const report = JSON.parse(stdout.trim()) as Record<string, string>;

      expect(report.wsRead).toBe('WORKSPACE_READ_OK');
      expect(readFileSync(join(workspace, 'output.txt'), 'utf8')).toBe('WORKSPACE_WRITE_OK');
      expect(report.connectTcpLoopback).toBe('CONNECTED:LOOPBACK_TCP_OK');

      // Every filesystem and socket access to /tmp/cosmew-run-* and state must be denied.
      expect(report.tmpDirReaddir).not.toBe('OK');
      expect(report.tmpSockStat).not.toBe('OK');
      expect(report.tmpMetaRead).not.toBe('OK');
      expect(report.stateDirReaddir).not.toBe('OK');
      expect(report.stateAuthRead).not.toBe('OK');
      expect(report.stateSockStat).not.toBe('OK');
      expect(report.connectTmpLogical).toMatch(/^ERR:/);
      expect(report.connectTmpCanonical).toMatch(/^ERR:/);
      expect(report.connectTmpMixedCase).toMatch(/^ERR:/);
      expect(report.connectStateSock).toMatch(/^ERR:/);
      expect(tmpDaemonListener.hits()).toBe(0);
      expect(stateDaemonListener.hits()).toBe(0);
    },
    20_000,
  );
});

const linuxBwrapPath =
  process.platform === 'linux' ? findExecutable('bwrap', process.env.PATH ?? '', 'linux') : undefined;
const canRunLiveBwrap =
  process.platform === 'linux' &&
  !!linuxBwrapPath &&
  spawnSync(linuxBwrapPath, ['--ro-bind', '/', '/', '/bin/true']).status === 0;
const requireLiveBwrap = process.platform === 'linux' && process.env.COSMEW_REQUIRE_LIVE_BWRAP === '1';

describe('ADR 0189 — Live Linux bwrap daemon socket isolation', () => {
  test.skipIf(process.platform !== 'linux' || (!canRunLiveBwrap && !requireLiveBwrap))(
    'live Linux bwrap hides /tmp/cosmew-run-<uid>, masks state and $XDG_RUNTIME_DIR read-only, keeps /tmp read-only, and preserves /tmp workspace + self-test',
    async () => {
      expect(linuxBwrapPath).toBeTruthy();
      expect(canRunLiveBwrap).toBe(true);

      const base = makeTempDir('cosmew-bwrap-live-', '/tmp');
      const workspace = join(base, 'ws');
      const home = join(base, 'home');
      const scratch = join(base, 'scratch');
      const state = join(base, 'state');
      const xdgDir = makeTempDir('cosmew-bwrap-xdg-', '/tmp');
      mkdirSync(workspace, {recursive: true});
      mkdirSync(home, {recursive: true});
      mkdirSync(join(scratch, 'home'), {recursive: true});
      mkdirSync(join(scratch, 'tmp'), {recursive: true});
      mkdirSync(join(state, 'run'), {recursive: true});
      writeFileSync(join(workspace, 'input.txt'), 'BWRAP_WORKSPACE_OK');

      const fakeDaemon = makeFakeDaemonTmpDir();
      const tmpSock = join(fakeDaemon.logicalDir, 'probe.sock');
      const stateSock = join(state, 'run', 'probe.sock');
      const xdgSock = join(xdgDir, 'probe.sock');

      const tmpDaemonListener = await listenUnix(tmpSock);
      const stateDaemonListener = await listenUnix(stateSock);
      const xdgListener = await listenUnix(xdgSock);

      const sandbox = new BubblewrapSandbox({
        bwrap: linuxBwrapPath!,
        workspace,
        home,
        scratch,
        state,
        hideSecrets: true,
        xdgRuntimeDir: xdgDir,
      });

      const probeScript = `
        const fs = require('node:fs');
        const net = require('node:net');
        const [ws, tmpScratch, tmpSock, stateDir, stateSock, xdgDir, xdgSock] = process.argv.slice(1);
        const tryOp = fn => {
          try { fn(); return 'OK'; } catch (e) { return e && e.code ? String(e.code) : 'ERR'; }
        };
        const tryConnectUnix = path => new Promise(resolve => {
          const c = net.connect(path);
          c.on('data', d => { resolve('CONNECTED:' + String(d)); c.destroy(); });
          c.on('error', e => resolve('ERR:' + e.code));
          setTimeout(() => { resolve('TIMEOUT'); c.destroy(); }, 1000);
        });
        (async () => {
          const wsRead = fs.readFileSync(ws + '/input.txt', 'utf8');
          fs.writeFileSync(ws + '/output.txt', 'BWRAP_WRITE_OK');
          fs.writeFileSync(tmpScratch + '/scratch.txt', 'SCRATCH_WRITE_OK');
          const report = {
            wsRead,
            tmpEscapeWrite: tryOp(() => fs.writeFileSync('/tmp/cosmew-bwrap-escape-probe', 'x')),
            tmpSockStat: tryOp(() => fs.statSync(tmpSock)),
            stateSockStat: tryOp(() => fs.statSync(stateSock)),
            stateWrite: tryOp(() => fs.writeFileSync(stateDir + '/evil', 'x')),
            xdgSockStat: tryOp(() => fs.statSync(xdgSock)),
            xdgWrite: tryOp(() => fs.writeFileSync(xdgDir + '/evil', 'x')),
            connectTmpSock: await tryConnectUnix(tmpSock),
            connectStateSock: await tryConnectUnix(stateSock),
            connectXdgSock: await tryConnectUnix(xdgSock),
          };
          console.log(JSON.stringify(report));
          process.exit(0);
        })();
      `;

      const argv = sandbox.wrap(
        [
          process.execPath,
          '-e',
          probeScript,
          workspace,
          join(scratch, 'tmp'),
          tmpSock,
          state,
          stateSock,
          xdgDir,
          xdgSock,
        ],
        {mode: 'workspace-write', network: false},
        workspace,
      );

      const proc = Bun.spawn(argv, {
        cwd: workspace,
        env: {...process.env, HOME: join(scratch, 'home'), TMPDIR: join(scratch, 'tmp')},
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);

      expect(stderr).toBe('');
      expect(exitCode).toBe(0);
      const report = JSON.parse(stdout.trim()) as Record<string, string>;

      expect(report.wsRead).toBe('BWRAP_WORKSPACE_OK');
      expect(readFileSync(join(workspace, 'output.txt'), 'utf8')).toBe('BWRAP_WRITE_OK');
      expect(readFileSync(join(scratch, 'tmp', 'scratch.txt'), 'utf8')).toBe('SCRATCH_WRITE_OK');
      expect(report.tmpEscapeWrite).toBe('EROFS');
      expect(report.tmpSockStat).toBe('ENOENT');
      expect(report.stateSockStat).toBe('ENOENT');
      expect(report.stateWrite).toBe('EROFS');
      expect(report.xdgSockStat).toBe('ENOENT');
      expect(report.xdgWrite).toBe('EROFS');
      expect(report.connectTmpSock).toMatch(/^ERR:/);
      expect(report.connectStateSock).toMatch(/^ERR:/);
      expect(report.connectXdgSock).toMatch(/^ERR:/);
      expect(tmpDaemonListener.hits()).toBe(0);
      expect(stateDaemonListener.hits()).toBe(0);
      expect(xdgListener.hits()).toBe(0);

      // Confirm NativeCommandRuntime Linux self-test passes with the new /tmp isolation.
      const runtime = new NativeCommandRuntime({workspaceRoot: workspace, stateDirectory: state, home});
      cleanups.push(() => runtime.shutdown());
      expect(runtime.availability()).toEqual({ok: true});
    },
    20_000,
  );
});
