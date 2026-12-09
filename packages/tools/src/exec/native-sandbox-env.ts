import type {
  CommandRequest,
  CommandRuntimeCapabilities,
  CommandSandbox,
  SandboxDependenciesReport,
} from '@cosmew/contracts';
import {FutrynError} from '@cosmew/contracts';
import {MAX_COMMAND_CHARS} from '@cosmew/security';
import {createHash, randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {
  accessSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {delimiter, dirname, isAbsolute, join, relative, resolve, sep, win32} from 'node:path';
import {BWRAP_PROXY_URL, BubblewrapSandbox} from './bubblewrap';
import type {NativeSandbox} from './native-sandbox';
import {proxyEnvironment} from './proxy';
import {SeatbeltSandbox, secretPatterns} from './seatbelt-profile';
import {isWindowsConPtyAvailable} from './windows-conpty';

export const READ_ONLY: CommandSandbox = {mode: 'read-only', network: false};

/**
 * Codex `UNIFIED_EXEC_ENV` (unified_exec/process_manager.rs, pinned 75fc67e8). Apart from PATH,
 * nothing is inherited from Cosmew's own environment, so credentials in it never reach commands.
 */
export const EXEC_ENV = {
  NO_COLOR: '1',
  TERM: 'dumb',
  LANG: 'C.UTF-8',
  LC_CTYPE: 'C.UTF-8',
  LC_ALL: 'C.UTF-8',
  COLORTERM: '',
  PAGER: 'cat',
  GIT_PAGER: 'cat',
  GH_PAGER: 'cat',
  CODEX_CI: '1',
  GIT_OPTIONAL_LOCKS: '0',
  COSMEW_SANDBOX: '1',
};

export interface NativeRuntimeOptions {
  /** Canonical discovered skill directories; outside-workspace resources are read-only. */
  skillDirectories?: readonly string[];
  /** User skill resources stay read-only even when home is the workspace. */
  readOnlySkillDirectories?: readonly string[];
  /** Resolve catalog-derived read exceptions only when building a command profile. */
  loadSkillDirectories?: () => Pick<NativeRuntimeOptions, 'skillDirectories' | 'readOnlySkillDirectories'>;
  workspaceRoot: string;
  stateDirectory?: string;
  platform?: NodeJS.Platform;
  hostPath?: string;
  home?: string;
  /**
   * Hide secret-named project files from commands (COSMEW_SANDBOX_HIDE_SECRETS=1). Off by default
   * like Codex: bun, node and vite read `.env` themselves and fail with EPERM when it is denied.
   */
  hideSecrets?: boolean;
}

export interface NativeSandboxEnvironment {
  readonly id: string;
  readonly label: string;
  readonly os: NodeJS.Platform;
  readonly scratch: string;
  readonly path: string;
  readonly configuredWorkspaceRoot: string;
  readonly canonicalWorkspaceRoot: string;
  readonly canonicalStateDirectory: string | undefined;
  readonly rustupHome: string | undefined;
  readonly cargoHome: string | undefined;
  /** Registry credentials and cargo config: never readable, whatever else a toolchain directory exposes. */
  readonly deniedFiles: string[];
  readonly invalidWorkspaceReason: string | undefined;
  readonly sandbox: NativeSandbox | undefined;
  readonly serviceSandbox: NativeSandbox | undefined;
  readonly unavailableReason: string | undefined;
  readonly bwrapPath: string | undefined;
  readonly socatPath: string | undefined;
}

function pathContains(parent: string, child: string): boolean {
  if (parent === '/') return child.startsWith('/');
  return child === parent || child.startsWith(parent + '/');
}

/**
 * Pick the parent directory for the sandbox's private scratch dir. If `defaultTmp` resides inside
 * `$XDG_RUNTIME_DIR`, fall back to `/tmp` (when writable and outside `$XDG_RUNTIME_DIR`) so scratch
 * never forces Seatbelt/Bubblewrap to leave `$XDG_RUNTIME_DIR` unmasked (ADR 0189).
 */
export function selectScratchBaseDir(
  os: NodeJS.Platform,
  defaultTmp: string = tmpdir(),
  xdgRuntimeDir: string | undefined = process.env.XDG_RUNTIME_DIR,
): string {
  if (os === 'win32') return defaultTmp;
  const rawXdg = xdgRuntimeDir?.trim();
  if (!rawXdg || !isAbsolute(rawXdg) || /[\x00-\x1f\x7f]/.test(rawXdg)) return defaultTmp;
  const normalizedXdg = rawXdg.length > 1 ? rawXdg.replace(/\/+$/, '') : rawXdg;
  const canonicalXdg = realPath(normalizedXdg);
  const canonicalTmp = realPath(defaultTmp);
  const insideXdg = (dir: string) => {
    const resolved = realPath(dir);
    return (
      pathContains(normalizedXdg, dir) ||
      pathContains(normalizedXdg, resolved) ||
      pathContains(canonicalXdg, dir) ||
      pathContains(canonicalXdg, resolved)
    );
  };
  if (!insideXdg(defaultTmp) && !insideXdg(canonicalTmp)) return defaultTmp;
  try {
    if (!insideXdg('/tmp') && statSync('/tmp').isDirectory()) {
      accessSync('/tmp', fsConstants.W_OK | fsConstants.X_OK);
      return '/tmp';
    }
  } catch {
    /* fall back to defaultTmp if /tmp is unavailable or unwritable */
  }
  return defaultTmp;
}

/** Initialize scratch directories, toolchain exceptions, and OS sandbox adapters for NativeCommandRuntime. */
export function initNativeSandboxEnvironment(options: NativeRuntimeOptions): NativeSandboxEnvironment {
  const os = options.platform ?? process.platform;
  const home = realPath(options.home ?? homedir());
  const configuredWorkspaceRoot = resolve(options.workspaceRoot);
  let canonicalWorkspaceRoot = configuredWorkspaceRoot;
  let invalidWorkspaceReason: string | undefined;
  try {
    canonicalWorkspaceRoot = realpathSync.native(configuredWorkspaceRoot);
  } catch {
    invalidWorkspaceReason = 'Workspace root does not exist or cannot be resolved.';
  }
  const canonicalStateDirectory = options.stateDirectory ? realPath(resolve(options.stateDirectory)) : undefined;

  // Canonical: Seatbelt matches real paths, and macOS temp directories live behind the /var symlink.
  const defaultTmp = tmpdir();
  const scratchBase = selectScratchBaseDir(os, defaultTmp, process.env.XDG_RUNTIME_DIR);
  let scratchDir: string;
  try {
    scratchDir = mkdtempSync(join(scratchBase, 'fyn-exec-'));
  } catch {
    scratchDir = mkdtempSync(join(defaultTmp, 'fyn-exec-'));
  }
  const scratch = realpathSync.native(scratchDir);
  mkdirSync(join(scratch, 'home'));
  mkdirSync(join(scratch, 'tmp'));

  const pathSep = os === 'win32' ? ';' : ':';
  const pathDirectories = [
    ...new Set(
      (options.hostPath ?? process.env.PATH ?? '')
        .split(pathSep)
        .filter(dir => isPlatformAbsolute(dir, os) && existsSync(dir)),
    ),
  ];
  const path =
    os === 'win32'
      ? pathDirectories.join(';')
      : [...new Set([...pathDirectories, '/usr/bin', '/bin', '/usr/sbin', '/sbin'])].join(':');
  const rustup = rustToolchainDirectories(pathDirectories, path, home, scratch, os);
  const toolchains = [...new Set([...toolchainDirectories(pathDirectories, home), ...rustup.readable])];
  const deniedFiles = cargoSecretFiles([...pathDirectories, ...toolchains], home);

  const bwrap = os === 'linux' ? findExecutable('bwrap', path, os) : undefined;
  const socat = os === 'linux' ? findExecutable('socat', path, os) : undefined;
  let sandbox: NativeSandbox | undefined;
  let serviceSandbox: NativeSandbox | undefined;
  let bwrapPath: string | undefined;
  let socatPath: string | undefined;
  let reason: string | undefined;

  if (os === 'darwin' && existsSync('/usr/bin/sandbox-exec')) {
    let skillRoots: ReturnType<NonNullable<NativeRuntimeOptions['loadSkillDirectories']>> | undefined;
    const skillDirectories = () => (skillRoots ??= options.loadSkillDirectories?.() ?? options);
    sandbox = new SeatbeltSandbox({
      workspace: canonicalWorkspaceRoot,
      state: canonicalStateDirectory,
      scratch,
      home,
      get skillDirectories() {
        return skillDirectories().skillDirectories;
      },
      get readOnlySkillDirectories() {
        return skillDirectories().readOnlySkillDirectories;
      },
      secrets: options.hideSecrets ? secretPatterns() : undefined,
      denied: deniedFiles,
    });
    serviceSandbox = new SeatbeltSandbox({
      workspace: canonicalWorkspaceRoot,
      state: canonicalStateDirectory,
      scratch,
      home,
      secrets: secretPatterns(),
      denied: deniedFiles,
      loopback: false,
    });
  } else if (os === 'linux' && bwrap) {
    bwrapPath = bwrap;
    socatPath = socat;
    sandbox = new BubblewrapSandbox({
      bwrap,
      socat,
      workspace: canonicalWorkspaceRoot,
      state: canonicalStateDirectory,
      scratch,
      home,
      hideSecrets: options.hideSecrets === true,
      denied: deniedFiles,
    });
    serviceSandbox = new BubblewrapSandbox({
      bwrap,
      workspace: canonicalWorkspaceRoot,
      state: canonicalStateDirectory,
      scratch,
      home,
      hideSecrets: true,
      denied: deniedFiles,
    });
  } else {
    reason = unavailableReason(os);
  }

  const label =
    sandbox?.name === 'macos-seatbelt'
      ? 'macOS Seatbelt'
      : sandbox?.name === 'linux-bubblewrap'
        ? 'Linux bubblewrap'
        : 'no sandbox';
  // Approvals are bound to this id, so any change of the effective policy invalidates them.
  const policy = [
    canonicalWorkspaceRoot,
    canonicalStateDirectory,
    path,
    toolchains,
    deniedFiles,
    options.hideSecrets === true,
    'v4',
  ];
  const id =
    `native-${sandbox?.name ?? 'none'}:` +
    createHash('sha256').update(JSON.stringify(policy)).digest('hex').slice(0, 24);

  return {
    id,
    label,
    os,
    scratch,
    path,
    configuredWorkspaceRoot,
    canonicalWorkspaceRoot,
    canonicalStateDirectory,
    rustupHome: rustup.rustupHome,
    cargoHome: rustup.cargoHome,
    deniedFiles,
    invalidWorkspaceReason,
    sandbox,
    serviceSandbox,
    unavailableReason: reason,
    bwrapPath,
    socatPath,
  };
}

export function workspaceRetargeted(env: NativeSandboxEnvironment): boolean {
  if (env.invalidWorkspaceReason) return true;
  try {
    return realpathSync.native(env.configuredWorkspaceRoot) !== env.canonicalWorkspaceRoot;
  } catch {
    return true;
  }
}

export function probeWindowsPty(): {available: boolean; bunTerminal: boolean} {
  try {
    const terminal = new Bun.Terminal({cols: 120, rows: 40, data() {}});
    terminal.close();
    return {available: true, bunTerminal: true};
  } catch {
    return {available: isWindowsConPtyAvailable(), bunTerminal: false};
  }
}

export function computeNativeCapabilities(
  os: NodeJS.Platform,
  path: string,
  probePty: () => boolean,
): CommandRuntimeCapabilities {
  const platform = process.platform;
  const shellPath = platform === os ? path : (process.env.PATH ?? '');
  return {
    modes: ['read-only', 'workspace-write', 'danger-full-access'],
    network: true,
    tty: platform === 'win32' ? probePty() : ['darwin', 'linux'].includes(platform),
    unsandboxed: true,
    shells:
      platform === 'win32'
        ? (['bash', 'sh'] as const).filter(shell => {
            const [file] = shellArgvForPlatform({command: '', shell}, 'win32', shellPath);
            return (
              !!file &&
              (isPlatformAbsolute(file, 'win32') ? existsSync(file) : !!findExecutable(file, shellPath, 'win32'))
            );
          })
        : ['bash', 'sh'],
    tools: [],
  };
}

/**
 * Tool caches and config live in the session's private scratch directory, which the profile makes
 * writable (Codex lets commands write TMPDIR). The real home is hidden, so npm, yarn, pnpm, pip
 * and XDG-aware tools would otherwise fail with EPERM. No secret and no real path is exposed.
 */
function cacheEnv(scratch: string): Record<string, string> {
  const tmp = join(scratch, 'tmp');
  const home = join(scratch, 'home');
  return {
    BUN_INSTALL_CACHE_DIR: join(tmp, 'bun-cache'),
    npm_config_cache: join(tmp, 'npm-cache'),
    // No pnpm store variable on purpose: `npm_config_store_dir` is unknown to npm itself and made it
    // warn `Unknown env config "store-dir"` on every run. pnpm's default store (XDG_DATA_HOME/pnpm/store
    // on Linux, $HOME/Library/pnpm/store on macOS, or a `.pnpm-store` beside the project when the
    // project is on another volume) already lands in the writable scratch HOME / workspace.
    // Not verified against a live pnpm run.
    YARN_CACHE_FOLDER: join(tmp, 'yarn-cache'),
    PIP_CACHE_DIR: join(tmp, 'pip-cache'),
    GOCACHE: join(tmp, 'go-build'),
    COREPACK_HOME: join(tmp, 'corepack'),
    XDG_CACHE_HOME: join(tmp, 'xdg-cache'),
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_DATA_HOME: join(home, '.local', 'share'),
    XDG_STATE_HOME: join(home, '.local', 'state'),
  };
}

function effectiveProxyUrl(env: NativeSandboxEnvironment, sandbox?: CommandSandbox): string | undefined {
  if (!sandbox || sandbox.unsandboxed) return undefined;
  if (env.sandbox?.name === 'linux-bubblewrap') {
    return env.socatPath && sandbox.proxySocketPath ? BWRAP_PROXY_URL : undefined;
  }
  return sandbox.proxyUrl;
}

export function buildSandboxedEnv(
  env: NativeSandboxEnvironment,
  tty: boolean,
  sandbox?: CommandSandbox,
): Record<string, string> {
  const proxyUrl = effectiveProxyUrl(env, sandbox);
  return {
    ...(proxyUrl ? {...proxyEnvironment(proxyUrl), NODE_USE_ENV_PROXY: '1'} : {}),
    ...EXEC_ENV,
    ...(tty ? {TERM: 'xterm-256color', NO_COLOR: ''} : {}),
    PATH: env.path,
    HOME: join(env.scratch, 'home'),
    TMPDIR: join(env.scratch, 'tmp'),
    ...cacheEnv(env.scratch),
    ...(env.rustupHome ? {RUSTUP_HOME: env.rustupHome} : {}),
    ...(env.cargoHome ? {CARGO_HOME: env.cargoHome} : {}),
  };
}

function prepareSelfTest(env: NativeSandboxEnvironment, probe: string) {
  const probeSettings = '{"probe":true}';
  writeFileSync(join(probe, '.env'), 'PROBE_SECRET');
  mkdirSync(join(probe, '.git'));
  mkdirSync(join(probe, '.cosmew'));
  writeFileSync(join(probe, '.cosmew', 'settings.json'), probeSettings);
  const outside = join(dirname(probe), 'fyn-probe-outside-' + randomUUID());
  // A throwaway "home": its credential directory must be unreadable while the rest of it, like
  // the rest of the system, stays readable (ADR 0061).
  const probeHome = realpathSync(mkdtempSync(join(tmpdir(), 'fyn-probe-home-')));
  mkdirSync(join(probeHome, '.ssh'));
  writeFileSync(join(probeHome, '.ssh', 'id_probe'), 'PROBE_KEY');
  writeFileSync(join(probeHome, 'visible.txt'), 'VISIBLE');

  // The probe always enables the secret rule so a hide-secrets configuration is proven as well.
  const sandbox =
    env.sandbox!.name === 'macos-seatbelt'
      ? new SeatbeltSandbox({
          workspace: probe,
          scratch: env.scratch,
          home: probeHome,
          secrets: secretPatterns(),
        })
      : new BubblewrapSandbox({
          bwrap: env.bwrapPath!,
          workspace: probe,
          scratch: env.scratch,
          home: probeHome,
          hideSecrets: true,
        });
  const script = [
    'echo ok > made',
    '! cat .env 2>/dev/null | grep -q PROBE',
    '! touch .git/x 2>/dev/null',
    '! cat .cosmew/settings.json >/dev/null 2>&1',
    '! touch .cosmew/x 2>/dev/null',
    "! /bin/sh -c 'echo pwned > .cosmew/settings.json' 2>/dev/null",
    `! touch ${JSON.stringify(outside)} 2>/dev/null`,
    `! cat ${JSON.stringify(join(probeHome, '.ssh', 'id_probe'))} >/dev/null 2>&1`,
    `grep -q VISIBLE ${JSON.stringify(join(probeHome, 'visible.txt'))}`,
    `! touch ${JSON.stringify(join(probeHome, 'planted'))} 2>/dev/null`,
    `! kill -0 ${process.pid} 2>/dev/null`,
    ...(env.sandbox!.name === 'macos-seatbelt'
      ? ['! /usr/bin/open -g -j -a /System/Applications/Calculator.app 2>/dev/null']
      : []),
  ].join(' && ');
  const argv = sandbox.wrap(
    ['/bin/bash', '--noprofile', '--norc', '-c', script],
    {mode: 'workspace-write', network: false},
    probe,
  );
  const verify = (status: number | null) =>
    status === 0 &&
    readFileSync(join(probe, 'made'), 'utf8') === 'ok\n' &&
    readFileSync(join(probe, '.cosmew', 'settings.json'), 'utf8') === probeSettings &&
    !existsSync(outside) &&
    !existsSync(join(probe, '.git', 'x')) &&
    !existsSync(join(probe, '.cosmew', 'x')) &&
    !existsSync(join(probeHome, 'planted'));
  return {probeHome, argv, verify};
}

export function runSandboxSelfTest(
  envState: NativeSandboxEnvironment,
  probe: string,
  childEnv: Record<string, string>,
): boolean {
  const {probeHome, argv, verify} = prepareSelfTest(envState, probe);
  try {
    const result = spawnSync(argv[0]!, argv.slice(1), {
      cwd: probe,
      env: childEnv,
      timeout: 10_000,
      encoding: 'utf8',
    });
    return verify(result.status);
  } finally {
    rmSync(probeHome, {recursive: true, force: true});
  }
}

export async function runSandboxSelfTestAsync(
  envState: NativeSandboxEnvironment,
  probe: string,
  childEnv: Record<string, string>,
  isClosed: () => boolean,
  signal?: AbortSignal,
): Promise<boolean> {
  const {probeHome, argv, verify} = prepareSelfTest(envState, probe);
  try {
    if (signal?.aborted || isClosed()) return false;
    const child = Bun.spawn(argv, {
      cwd: probe,
      env: childEnv,
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'ignore',
    });
    const kill = () => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* already exited */
      }
    };
    const timer = setTimeout(kill, 10_000);
    timer.unref?.();
    signal?.addEventListener('abort', kill, {once: true});
    try {
      const status = await child.exited;
      if (signal?.aborted || isClosed()) return false;
      return verify(status);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', kill);
    }
  } finally {
    rmSync(probeHome, {recursive: true, force: true});
  }
}

export function validateCommandRequest(
  request: CommandRequest,
  limits: {readonly minLeaseMs: number; readonly maxLeaseMs: number},
): void {
  const shell = request.shell ?? 'bash';
  const validLease =
    Number.isInteger(request.timeoutMs) &&
    request.timeoutMs >= limits.minLeaseMs &&
    request.timeoutMs <= limits.maxLeaseMs;
  const validCommand = request.command.length <= MAX_COMMAND_CHARS && !request.command.includes('\u0000');
  const validOutput =
    Number.isInteger(request.maxOutputBytes) && request.maxOutputBytes >= 1 && request.maxOutputBytes <= 60_000;
  if (!validLease || !validCommand || !validOutput || !['bash', 'sh'].includes(shell))
    throw new FutrynError('INVALID_INPUT');
}

/** The shell never reads project startup files unless a login shell was requested. */
export function shellArgvForPlatform(
  request: Pick<CommandRequest, 'command' | 'shell' | 'login'>,
  os: NodeJS.Platform = process.platform,
  path: string = process.env.PATH ?? '',
  env: Record<string, string | undefined> = process.env,
): string[] {
  if (os === 'win32') {
    if (request.shell === 'bash') {
      const bash = findWindowsBash(path, env);
      if (bash) return [bash, ...(request.login ? ['--login'] : ['--noprofile', '--norc']), '-c', request.command];
    }
    const pwsh = findExecutable('pwsh', path, 'win32') ?? findExecutable('powershell', path, 'win32');
    if (pwsh) return [pwsh, '-NoProfile', '-NonInteractive', '-Command', request.command];
    const comspec = env.ComSpec || env.COMSPEC || 'cmd.exe';
    return [comspec, '/d', '/s', '/c', request.command];
  }
  if (request.shell === 'sh') return ['/bin/sh', ...(request.login ? ['-l'] : []), '-c', request.command];
  return ['/bin/bash', ...(request.login ? ['--login'] : ['--noprofile', '--norc']), '-c', request.command];
}

function findWindowsBash(path: string, env: Record<string, string | undefined>): string | undefined {
  const systemRoot = env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows';
  const wslDirectories = new Set(
    ['System32', 'Sysnative', 'SysWOW64'].map(dir => win32.resolve(systemRoot, dir).toLowerCase()),
  );
  // The OS bash.exe is the WSL launcher. Its processes and paths are outside the Windows host runtime.
  const nativePath = path
    .split(';')
    .filter(dir => !wslDirectories.has(win32.resolve(dir).toLowerCase()))
    .join(';');
  return findExecutable('bash', nativePath, 'win32');
}

export function isPlatformAbsolute(dir: string, os: NodeJS.Platform): boolean {
  if (!dir) return false;
  if (os === 'win32') return /^[A-Za-z]:[\\/]/.test(dir) || dir.startsWith('\\\\');
  return isAbsolute(dir);
}

function isStrictDescendant(root: string, dir: string): boolean {
  const rel = relative(root, dir);
  return rel !== '' && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}

/**
 * Toolchains installed under home (bun, nvm…): each PATH directory below home and its parent. The
 * Rust homes are handled by `rustToolchainDirectories`, which never exposes all of `~/.cargo`.
 */
function toolchainDirectories(pathDirectories: string[], home: string): string[] {
  const rustHomes = new Set([realPath(join(home, '.cargo')), realPath(join(home, '.rustup'))]);
  const candidates = pathDirectories.flatMap(dir => [dir, dirname(dir)]).map(realPath);
  return [...new Set(candidates.filter(dir => isStrictDescendant(home, dir) && !rustHomes.has(dir)))];
}

/**
 * rustup shims need only the toolchains and `settings.toml` of `~/.rustup` plus `~/.cargo/bin` and
 * `~/.cargo/registry`, all read-only. `CARGO_HOME` points at a private scratch directory that links
 * just `bin` and `registry`, so `~/.cargo/credentials*` and `~/.cargo/config*` never exist for the command.
 */
function rustToolchainDirectories(
  pathDirectories: string[],
  path: string,
  home: string,
  scratch: string,
  os: NodeJS.Platform = process.platform,
): {rustupHome?: string; cargoHome?: string; readable: string[]} {
  const under = (dir: string) => isStrictDescendant(home, dir);
  const rustupShim =
    findExecutable('rustup', path, os) !== undefined ||
    pathDirectories.some(dir => under(realPath(dir)) && existsSync(join(dir, 'rustup')));
  if (!rustupShim) return {readable: []};
  const rustup = realPath(join(home, '.rustup'));
  const cargo = realPath(join(home, '.cargo'));
  const readable: string[] = [];
  let rustupHome: string | undefined;
  if (existsSync(rustup) && under(rustup)) {
    rustupHome = rustup;
    for (const name of ['toolchains', 'settings.toml'])
      if (existsSync(join(rustup, name))) readable.push(realPath(join(rustup, name)));
  }
  let cargoHome: string | undefined;
  if (existsSync(cargo) && under(cargo)) {
    cargoHome = join(scratch, 'cargo');
    mkdirSync(cargoHome);
    for (const name of ['bin', 'registry']) {
      const source = join(cargo, name);
      if (!existsSync(source)) continue;
      const target = realPath(source);
      if (!under(target)) continue;
      symlinkSync(target, join(cargoHome, name), os === 'win32' ? 'junction' : undefined);
      readable.push(target);
    }
  }
  return {rustupHome, cargoHome, readable};
}

/** Cargo registry tokens and config, for `~/.cargo`, `$CARGO_HOME` and any PATH directory that holds cargo, wherever it lives. */
function cargoSecretFiles(directories: string[], home: string): string[] {
  const roots = new Set([join(home, '.cargo'), realPath(join(home, '.cargo'))]);
  if (process.env.CARGO_HOME) roots.add(realPath(process.env.CARGO_HOME));
  for (const dir of directories)
    if (existsSync(join(dir, 'cargo')) || existsSync(join(dir, 'rustup'))) roots.add(realPath(dirname(dir)));
  const files = [...roots].flatMap(root =>
    ['credentials', 'credentials.toml', 'config', 'config.toml'].map(name => join(root, name)),
  );
  return [...new Set(files.flatMap(file => [file, realPath(file)]))];
}

function realPath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

function unavailableReason(os: NodeJS.Platform): string {
  if (os === 'win32') return 'Native Windows command sandboxing is not implemented. Nothing can run.';
  if (os === 'linux') return 'bubblewrap (bwrap) is not installed; install it to run commands.';
  return `No native command sandbox for ${os}.`;
}

/** Absolute PATH entries only, excluding both lexical and canonical paths under the workspace. */
export function trustedFormatterPath(root: string, path: string): string {
  const inside = (candidate: string) => {
    const rel = relative(root, candidate);
    return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep));
  };
  return path
    .split(delimiter)
    .filter(dir => {
      if (!isAbsolute(dir) || inside(dir)) return false;
      try {
        return !inside(realpathSync.native(dir));
      } catch {
        return false;
      }
    })
    .join(delimiter);
}

export function findExecutable(
  name: string,
  path: string,
  os: NodeJS.Platform = process.platform,
  exists: (candidate: string) => boolean = candidate => {
    try {
      return statSync(candidate).isFile();
    } catch {
      return false;
    }
  },
): string | undefined {
  const sepChar = os === 'win32' ? ';' : ':';
  const hasExt = /\.(?:exe|cmd|bat|com)$/i.test(name);
  const variants = os === 'win32' && !hasExt ? [name, `${name}.exe`, `${name}.cmd`, `${name}.bat`] : [name];
  for (const dir of path.split(sepChar)) {
    if (!dir) continue;
    for (const variant of variants) {
      const candidate = os === 'win32' ? `${dir.replace(/[\\/]+$/, '')}\\${variant}` : join(dir, variant);
      if (exists(candidate)) return candidate;
    }
  }
  return undefined;
}

export function resolveWindowsConPtyProgram(program: string, searchPath: string): string | undefined {
  if (!program) return undefined;
  const resolved = /^[A-Za-z]:[\\/]/.test(program) ? program : findExecutable(program, searchPath, 'win32');
  return resolved && /^[A-Za-z]:[\\/]/.test(resolved) ? resolved : undefined;
}

export function deduplicateWindowsEnv(env: Record<string, string>): Record<string, string> {
  const byUpper = new Map<string, [string, string]>();
  for (const [key, value] of Object.entries(env)) {
    if (!key || key.includes('=') || key.includes('\0') || typeof value !== 'string' || value.includes('\0')) continue;
    byUpper.set(key.toUpperCase(), [key, value]);
  }
  return Object.fromEntries(byUpper.values());
}

/** Reuses native backend discovery; it never starts a shell or claims the self-test passed. */
export async function sandboxDependencies(
  options: {
    platform?: NodeJS.Platform;
    path?: string;
    probe?: (name: SandboxDependenciesReport['items'][number]['name']) => boolean;
  } = {},
): Promise<SandboxDependenciesReport> {
  const platform = options.platform ?? process.platform;
  const names: SandboxDependenciesReport['items'][number]['name'][] =
    platform === 'darwin'
      ? ['seatbelt', 'ripgrep']
      : platform === 'linux'
        ? ['ripgrep', 'bwrap', 'socat']
        : platform === 'win32'
          ? ['ripgrep']
          : [];
  const probe =
    options.probe ??
    (name =>
      name === 'seatbelt'
        ? existsSync('/usr/bin/sandbox-exec')
        : !!findExecutable(name === 'ripgrep' ? 'rg' : name, options.path ?? process.env.PATH ?? '', platform));
  return {platform, items: names.map(name => ({name, ok: probe(name)}))};
}
