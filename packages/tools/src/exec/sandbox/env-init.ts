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
  /** Thông tin xác thực registry và cấu hình cargo: không bao giờ đọc được dù thư mục toolchain lộ gì. */
  readonly deniedFiles: string[];
  readonly invalidWorkspaceReason: string | undefined;
  readonly sandbox: NativeSandbox | undefined;
  readonly serviceSandbox: NativeSandbox | undefined;
  readonly unavailableReason: string | undefined;
  readonly bwrapPath: string | undefined;
  readonly socatPath: string | undefined;
}

/**
 * Các toolchain cài dưới home (bun, nvm…): từng thư mục PATH dưới home và thư mục cha của nó.
 * Thư mục Rust do `rustToolchainDirectories` xử lý, không bao giờ lộ toàn bộ `~/.cargo`.
 */
function toolchainDirectories(pathDirectories: string[], home: string): string[] {
  const rustHomes = new Set([realPath(join(home, '.cargo')), realPath(join(home, '.rustup'))]);
  const candidates = pathDirectories.flatMap(dir => [dir, dirname(dir)]).map(realPath);
  return [...new Set(candidates.filter(dir => isStrictDescendant(home, dir) && !rustHomes.has(dir)))];
}

/**
 * Các shim của rustup chỉ cần thư mục toolchains và `settings.toml` của `~/.rustup` cùng `~/.cargo/bin`
 * và `~/.cargo/registry`, đều chỉ đọc. `CARGO_HOME` trỏ tới thư mục tạm riêng chỉ liên kết `bin` và
 * `registry`, để `~/.cargo/credentials*` và `~/.cargo/config*` không bao giờ tồn tại với lệnh.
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

/** Token registry và cấu hình Cargo cho `~/.cargo`, `$CARGO_HOME` và mọi thư mục PATH chứa cargo ở bất kỳ đâu. */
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

/** Khởi tạo thư mục tạm, ngoại lệ toolchain và các adapter OS sandbox cho NativeCommandRuntime. */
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

  // Chuẩn hóa: Seatbelt so khớp đường dẫn thật, còn thư mục tạm macOS nằm sau symlink /var.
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
  // Các lượt duyệt được gắn với id này, nên mọi thay đổi ở policy hiệu lực sẽ làm mất hiệu lực chúng.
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
 * Cache và cấu hình công cụ nằm trong thư mục tạm riêng của session, được profile cho phép ghi
 * (Codex cho lệnh ghi vào TMPDIR). Home thật bị ẩn, nếu không npm, yarn, pnpm, pip và công cụ
 * hỗ trợ XDG sẽ lỗi EPERM. Không có bí mật hay đường dẫn thật nào bị lộ.
 */
function cacheEnv(scratch: string): Record<string, string> {
  const tmp = join(scratch, 'tmp');
  const home = join(scratch, 'home');
  return {
    BUN_INSTALL_CACHE_DIR: join(tmp, 'bun-cache'),
    npm_config_cache: join(tmp, 'npm-cache'),
    // Cố tình không đặt biến store cho pnpm: chính npm không hiểu `npm_config_store_dir` và sẽ cảnh báo
    // `Unknown env config "store-dir"` ở mọi lần chạy. Store mặc định của pnpm (XDG_DATA_HOME/pnpm/store
    // trên Linux, $HOME/Library/pnpm/store trên macOS, hoặc `.pnpm-store` cạnh dự án khi dự án ở phân
    // vùng khác) đã nằm sẵn trong scratch HOME / workspace có quyền ghi.
    // Chưa xác minh với lần chạy pnpm trực tiếp.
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
