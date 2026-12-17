import {createHash} from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import {resolve} from 'node:path';
import {CONTRACT_VERSION, CosmewError} from '@cosmew/contracts';
import {
  REMOTE_IPC_PROTOCOL_VERSION,
  RemoteBackendError,
  serializeError,
  type BackendExitedEvent,
  type RemoteBackendMessage,
  type RemoteCosmewClient,
} from '@cosmew/sdk';
import {version as CLI_VERSION} from '../../package.json';

export const DEFAULT_CLOSE_TIMEOUT_MS = 3_000;
export const DEFAULT_IDLE_TIMEOUT_MS = 300_000;
export const STARTUP_ERROR_PREFIX = 'COSMEW_BACKEND_STARTUP_ERROR ';

export interface SpawnBackendProcessOptions {
  workspace: string;
  env?: Record<string, string | undefined>;
  cliEntryPath?: string;
  permissionArgs?: readonly string[];
  connectMcp?: boolean;
  handshakeTimeoutMs?: number;
  signal?: AbortSignal;
}

export interface BackendProcessHandle {
  readonly client: RemoteCosmewClient;
  readonly pid: number;
  readonly exited: Promise<BackendExitedEvent>;
  kill(signal?: number | NodeJS.Signals): void;
  close(timeoutMs?: number): Promise<void>;
}

export interface DaemonMetadata {
  pid: number;
  protocolVersion: number;
  dev: number;
  ino: number;
  appVersion?: string;
  contractVersion?: string;
  runtimeFingerprint?: string;
}

export function settleWithin(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise(resolvePromise => {
    const timer = setTimeout(resolvePromise, ms);
    timer.unref?.();
    void work.finally(() => {
      clearTimeout(timer);
      resolvePromise();
    });
  });
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

/** Trả về true khi `modulePath` nằm trong hệ thống file ảo của `Bun.build({compile})` (`/$bunfs/` trên Unix, `B:\~BUN\` trên Windows). */
export function isCompiledBunfsPath(modulePath: string = import.meta.path): boolean {
  return (
    modulePath.startsWith('/$bunfs/') ||
    modulePath.includes('/$bunfs/') ||
    /^[A-Za-z]:[\\/]~BUN(?:[\\/]|$)/i.test(modulePath) ||
    modulePath.includes('\\~BUN\\') ||
    modulePath.includes('/~BUN/')
  );
}

/**
 * Dấu vân tay phiên bản & nguồn thực thi của backend daemon để tách biệt hoàn toàn socket giữa:
 * - các bản phát hành khác phiên bản / khác `CONTRACT_VERSION` (tránh nối nhầm daemon cũ giữ schema cũ trong RAM),
 * - binary đã biên dịch (`compiled`) và bản chạy từ mã nguồn (`source`, phân biệt theo đường dẫn entrypoint từng repo).
 */
export function daemonRuntimeFingerprint(entryPath?: string): string {
  if (!entryPath && isCompiledBunfsPath()) {
    return `compiled\0${REMOTE_IPC_PROTOCOL_VERSION}\0${CONTRACT_VERSION}\0${CLI_VERSION}`;
  }
  const target = resolve(entryPath ?? resolve(import.meta.dir, '..', 'index.ts'));
  let canonicalEntry = target;
  try {
    canonicalEntry = realpathSync.native(target);
  } catch {
    // Cho phép kiểm thử truyền đường dẫn entry giả chưa tồn tại trên đĩa.
  }
  return `source\0${canonicalEntry}\0${REMOTE_IPC_PROTOCOL_VERSION}\0${CONTRACT_VERSION}\0${CLI_VERSION}`;
}

export function daemonPaths(
  stateDirectory: string,
  workspace: string,
  permissionFingerprint: string,
  runtimeFingerprint = daemonRuntimeFingerprint(),
) {
  const canonicalWorkspace = realpathSync.native(resolve(workspace));
  const resolvedState = resolve(stateDirectory);
  const hash = createHash('sha256')
    .update(canonicalWorkspace + '\0' + permissionFingerprint + '\0' + runtimeFingerprint)
    .digest('hex')
    .slice(0, 16);
  const preferred = resolve(resolvedState, 'run', 'backend-' + hash + '.sock');
  const maxBytes = process.platform === 'darwin' || process.platform.endsWith('bsd') ? 103 : 107;
  const candidate =
    process.platform === 'darwin' && /^\/private\/(tmp|var)\//.test(preferred)
      ? preferred.slice('/private'.length)
      : preferred;
  if (Buffer.byteLength(candidate) <= maxBytes) {
    return {socketPath: preferred, metadataPath: preferred.replace(/\.sock$/, '.json')};
  }
  const scopedHash = createHash('sha256')
    .update(resolvedState + '\0' + canonicalWorkspace + '\0' + permissionFingerprint + '\0' + runtimeFingerprint)
    .digest('hex')
    .slice(0, 16);
  const shortDir = resolve('/tmp', `cosmew-run-${process.getuid?.() ?? 'user'}`);
  const prefix = resolve(shortDir, 'b-' + scopedHash);
  return {socketPath: prefix + '.sock', metadataPath: prefix + '.json'};
}

export function readDaemonMetadata(path: string): DaemonMetadata | undefined {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw new CosmewError('STORAGE');
  }
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.uid !== process.getuid?.() ||
      (stat.mode & 0o777) !== 0o600 ||
      stat.size > 2048
    ) {
      throw new CosmewError('STORAGE');
    }
    const value = JSON.parse(readFileSync(fd, 'utf8')) as Partial<DaemonMetadata> | null;
    if (
      !value ||
      typeof value.pid !== 'number' ||
      !Number.isSafeInteger(value.pid) ||
      value.pid <= 1 ||
      !Number.isSafeInteger(value.protocolVersion) ||
      typeof value.dev !== 'number' ||
      typeof value.ino !== 'number' ||
      (value.appVersion !== undefined && (typeof value.appVersion !== 'string' || !value.appVersion)) ||
      (value.contractVersion !== undefined && (typeof value.contractVersion !== 'string' || !value.contractVersion)) ||
      (value.runtimeFingerprint !== undefined &&
        (typeof value.runtimeFingerprint !== 'string' || !value.runtimeFingerprint))
    ) {
      throw new CosmewError('STORAGE');
    }
    return value as DaemonMetadata;
  } catch {
    throw new CosmewError('STORAGE');
  } finally {
    closeSync(fd);
  }
}

export function writeDaemonMetadata(socketPath: string): () => void {
  const metadataPath = socketPath.replace(/\.sock$/, '.json');
  const {dev, ino} = lstatSync(socketPath);
  const metadata: DaemonMetadata = {
    pid: process.pid,
    protocolVersion: REMOTE_IPC_PROTOCOL_VERSION,
    dev,
    ino,
    appVersion: CLI_VERSION,
    contractVersion: CONTRACT_VERSION,
    runtimeFingerprint: daemonRuntimeFingerprint(),
  };
  const temp = `${metadataPath}.${crypto.randomUUID()}.tmp`;
  writeFileSync(temp, JSON.stringify(metadata), {flag: 'wx', mode: 0o600});
  try {
    renameSync(temp, metadataPath);
  } catch (error) {
    unlinkSync(temp);
    throw error;
  }
  return () => {
    const current = readDaemonMetadata(metadataPath);
    if (current?.pid === process.pid && current.dev === dev && current.ino === ino) unlinkSync(metadataPath);
  };
}

function serializeStartupError(error: unknown) {
  return serializeError(
    error instanceof CosmewError
      ? error
      : new RemoteBackendError(
          'REMOTE_DISCONNECTED',
          'Could not listen on the workspace Unix socket. Use --standalone to start a private backend.',
        ),
  );
}

export function writeDetachedStartupError(error: unknown): void {
  const failure: RemoteBackendMessage = {
    type: 'startup-error',
    protocolVersion: REMOTE_IPC_PROTOCOL_VERSION,
    error: serializeStartupError(error),
  };
  process.stderr.write(STARTUP_ERROR_PREFIX + JSON.stringify(failure) + '\n');
}
