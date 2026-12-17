import {dlopen, read} from 'bun:ffi';
import {spawn} from 'node:child_process';
import {closeSync, constants, existsSync, fstatSync, lstatSync, openSync, unlinkSync, type Stats} from 'node:fs';
import {createConnection} from 'node:net';
import {resolve} from 'node:path';
import {CosmewError} from '@cosmew/contracts';
import {deserializeError, RemoteBackendError, type BackendExitedEvent, type RemoteBackendMessage} from '@cosmew/sdk';
import {
  DEFAULT_IDLE_TIMEOUT_MS,
  isCompiledBunfsPath,
  readDaemonMetadata,
  STARTUP_ERROR_PREFIX,
  type SpawnBackendProcessOptions,
} from './shared';

export const RETRY_DELAY_MS = 30;
const SOCKET_PROBE_TIMEOUT_MS = 100;

export type DetachedBackendOptions = SpawnBackendProcessOptions & {stateDirectory?: string; idleTimeoutMs?: number};

export interface DaemonLaunchContext {
  socketPath: string;
  metadataPath: string;
  runtimeFingerprint: string;
  workspace: string;
  state: string;
  env: Record<string, string | undefined>;
  permissionArgs: string[];
  options: DetachedBackendOptions;
  deadline: number;
}

export interface SpawnedDaemonState {
  child?: ReturnType<typeof spawn>;
  exited: boolean;
  failure?: Error;
  exitPromise?: Promise<BackendExitedEvent>;
  stderr: string;
}

function probeSocketAddress(socketPath: string): string {
  const maxBytes = process.platform === 'darwin' || process.platform.endsWith('bsd') ? 103 : 107;
  if (
    process.platform === 'darwin' &&
    Buffer.byteLength(socketPath) > maxBytes &&
    /^\/private\/(tmp|var)\//.test(socketPath)
  ) {
    return socketPath.slice('/private'.length);
  }
  return socketPath;
}

/**
 * Kiểm tra trực tiếp xem có listener nào đang nhận kết nối trên `socketPath` (thuộc sở hữu người dùng hiện tại) hay không.
 * Chỉ dùng khi đang giữ khóa launch flock để phân biệt daemon đang chạy trong khoảng ngắn giữa listen->chmod
 * với socket cũ đã chết còn sót lại sau sự cố trước khi gọi `chmodSync(0o600)`.
 */
export function probeUnixSocket(
  socketPath: string,
  timeoutMs = SOCKET_PROBE_TIMEOUT_MS,
): Promise<'refused' | 'alive' | 'unknown'> {
  return new Promise(resolveProbe => {
    const socket = createConnection({path: probeSocketAddress(socketPath)});
    let settled = false;
    const finish = (result: 'refused' | 'alive' | 'unknown') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolveProbe(result);
    };
    const timer = setTimeout(() => finish('unknown'), timeoutMs);
    timer.unref?.();
    socket.once('connect', () => finish('alive'));
    socket.once('error', error => {
      const code = (error as NodeJS.ErrnoException)?.code;
      finish(code === 'ECONNREFUSED' || code === 'ENOENT' ? 'refused' : 'unknown');
    });
  });
}

export function reclaimStaleSocket(socketPath: string, metadataPath: string, before: Stats): boolean {
  const current = lstatSync(socketPath, {throwIfNoEntry: false});
  if (
    !current?.isSocket() ||
    current.uid !== process.getuid?.() ||
    current.dev !== before.dev ||
    current.ino !== before.ino
  ) {
    return false;
  }
  // Bind thành công sẽ giữ quyền sở hữu inode này cho tới khi đóng. Chỉ thu hồi endpoint đã chết
  // vẫn mang đúng danh tính vừa kiểm tra. Xóa metadata của nó trước khi công khai tên socket.
  const metadata = readDaemonMetadata(metadataPath);
  if (metadata?.dev === before.dev && metadata.ino === before.ino) {
    try {
      unlinkSync(metadataPath);
    } catch (failure) {
      if ((failure as NodeJS.ErrnoException).code !== 'ENOENT') throw failure;
    }
  }
  try {
    unlinkSync(socketPath);
  } catch (failure) {
    if ((failure as NodeJS.ErrnoException).code !== 'ENOENT') throw failure;
  }
  return true;
}

/** Giữ lại inode khóa sau khi thoát. Kernel sẽ tự giải phóng khóa ngay cả khi tiến trình khởi chạy bị kill. */
export async function lockLaunch(path: string, deadline: number, signal?: AbortSignal): Promise<() => void> {
  const mac = process.platform === 'darwin';
  const library = mac
    ? '/usr/lib/libSystem.B.dylib'
    : [
        `/lib/${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-linux-gnu/libc.so.6`,
        '/lib64/libc.so.6',
        '/lib/libc.so.6',
      ].find(candidate => existsSync(candidate));
  if (!library) {
    throw new RemoteBackendError(
      'REMOTE_DISCONNECTED',
      'Local daemon locking is unavailable. Launch with --standalone.',
    );
  }
  const native = dlopen(library, {
    flock: {args: ['i32', 'i32'], returns: 'i32'},
    ...(mac ? {__error: {args: [], returns: 'ptr'} as const} : {__errno_location: {args: [], returns: 'ptr'} as const}),
  });
  let fd: number | undefined;
  const release = () => {
    if (fd !== undefined) closeSync(fd);
    native.close();
  };
  try {
    const closeOnExec = mac ? 0x1000000 : 0x80000;
    fd = openSync(
      path,
      constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK | closeOnExec,
      0o600,
    );
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o600)
      throw new CosmewError('STORAGE');
    while (native.symbols.flock(fd, 2 | 4) !== 0) {
      const symbols = native.symbols;
      const error = read.i32(('__error' in symbols ? symbols.__error : symbols.__errno_location)()!);
      if (signal?.aborted) throw new CosmewError('CANCELLED');
      if (error !== (mac ? 35 : 11) && error !== 4) throw new CosmewError('STORAGE');
      if (Date.now() >= deadline)
        throw new RemoteBackendError('REMOTE_DISCONNECTED', 'Workspace backend startup timed out.');
      await Bun.sleep(RETRY_DELAY_MS);
    }
    return release;
  } catch (error) {
    release();
    throw error;
  }
}

export function startDaemonProcess(ctx: DaemonLaunchContext, spawned: SpawnedDaemonState): void {
  const entry = ctx.options.cliEntryPath ?? resolve(import.meta.dir, '..', 'index.ts');
  // Khởi chạy từ mã nguồn phải bỏ qua các tệp preload và tệp môi trường Bun do repo kiểm soát.
  const executableArgs =
    !ctx.options.cliEntryPath && isCompiledBunfsPath(import.meta.path)
      ? []
      : ['--config=/dev/null', '--no-env-file', entry];
  const processHandle = spawn(
    process.execPath,
    [
      ...executableArgs,
      '__backend',
      '--socket',
      ctx.socketPath,
      '--workspace',
      ctx.workspace,
      '--idle-timeout-ms',
      String(ctx.options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS),
      ...(ctx.options.connectMcp ? ['--connect-mcp'] : []),
      ...ctx.permissionArgs,
    ],
    {
      cwd: ctx.workspace,
      env: {...ctx.env, COSMEW_HOME: ctx.state},
      detached: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    },
  );
  processHandle.stderr?.setEncoding('utf8');
  processHandle.stderr?.on('data', (chunk: string) => {
    spawned.stderr = (spawned.stderr + chunk).slice(-4096);
  });
  spawned.exitPromise = new Promise(resolveExit => {
    processHandle.once('error', error => {
      spawned.failure = error;
    });
    processHandle.once('close', (exitCode, signalCode) => {
      spawned.exited = true;
      resolveExit({exitCode, signalCode, reason: 'Detached backend process exited.'});
    });
  });
  spawned.child = processHandle;
}

export function parseDaemonStartupError(stderr: string): Error | undefined {
  const diagnostic = stderr.split('\n').find(line => line.startsWith(STARTUP_ERROR_PREFIX));
  if (!diagnostic) return undefined;
  const failure = JSON.parse(diagnostic.slice(STARTUP_ERROR_PREFIX.length)) as Extract<
    RemoteBackendMessage,
    {type: 'startup-error'}
  >;
  return deserializeError(failure.error);
}
