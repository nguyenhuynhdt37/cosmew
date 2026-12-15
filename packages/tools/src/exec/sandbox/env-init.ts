import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import type {CommandSandbox} from '@cosmew/contracts';
import {BWRAP_PROXY_URL, BubblewrapSandbox} from './bubblewrap';
import {
  EXEC_ENV,
  findExecutable,
  isPlatformAbsolute,
  isStrictDescendant,
  realPath,
  selectScratchBaseDir,
  type NativeRuntimeOptions,
} from './env-paths';
import type {NativeSandbox} from './native-sandbox';
import {proxyEnvironment} from './proxy';
import {SeatbeltSandbox, secretPatterns} from './seatbelt-profile';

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

function unavailableReason(os: NodeJS.Platform): string {
  if (os === 'win32') return 'Native Windows command sandboxing is not implemented. Nothing can run.';
  if (os === 'linux') return 'bubblewrap (bwrap) is not installed; install it to run commands.';
  return `No native command sandbox for ${os}.`;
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
