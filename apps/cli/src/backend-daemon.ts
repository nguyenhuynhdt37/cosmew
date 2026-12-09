import {dlopen, read} from 'bun:ffi';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  type Stats,
} from 'node:fs';
import {createConnection} from 'node:net';
import {dirname, resolve} from 'node:path';
import {CosmewError} from '@cosmew/contracts';
import {
  connectUnixSocketClient,
  deserializeError,
  ensurePrivateRunDirectory,
  REMOTE_IPC_PROTOCOL_VERSION,
  RemoteBackendError,
  RemoteCosmewClient,
  serializeError,
  type BackendExitedEvent,
  type RemoteBackendMessage,
} from '@cosmew/sdk';
import {defaultStateDirectory} from './bootstrap/paths';
import {parsePermissionFlags, permissionFlagsToCliArgs} from './bootstrap/permission-flags';
import {
  DEFAULT_CLOSE_TIMEOUT_MS,
  isCompiledBunfsPath,
  type BackendProcessHandle,
  type SpawnBackendProcessOptions,
} from './backend-host';

export const DEFAULT_IDLE_TIMEOUT_MS = 300_000;
const HANDSHAKE_TIMEOUT_MS = 15_000;
const RETRY_DELAY_MS = 30;
const SOCKET_PROBE_TIMEOUT_MS = 100;
const STARTUP_ERROR_PREFIX = 'COSMEW_BACKEND_STARTUP_ERROR ';

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'EPERM';
  }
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
 * Directly probe whether any listener accepts connections on `socketPath` (owned by the current user).
 * Used only while holding the launch flock to distinguish a live daemon in the brief listen->chmod
 * window from a dead stale socket left behind after a crash before `chmodSync(0o600)`.
 */
function probeUnixSocket(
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

function reclaimStaleSocket(socketPath: string, metadataPath: string, before: Stats): boolean {
  const current = lstatSync(socketPath, {throwIfNoEntry: false});
  if (
    !current?.isSocket() ||
    current.uid !== process.getuid?.() ||
    current.dev !== before.dev ||
    current.ino !== before.ino
  ) {
    return false;
  }
  // A successful bind owns this inode until close. Reclaim only a dead endpoint
  // that still has the identity we probed. Remove its metadata before exposing the name.
  const metadata = readMetadata(metadataPath);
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

/** Keep the lock inode across exits. The kernel releases it even if a launcher is killed. */
async function lockLaunch(path: string, deadline: number, signal?: AbortSignal): Promise<() => void> {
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

interface DaemonMetadata {
  pid: number;
  protocolVersion: number;
  dev: number;
  ino: number;
}

export function daemonPaths(stateDirectory: string, workspace: string, permissionFingerprint: string) {
  const canonicalWorkspace = realpathSync.native(resolve(workspace));
  const resolvedState = resolve(stateDirectory);
  const hash = createHash('sha256')
    .update(canonicalWorkspace + '\0' + permissionFingerprint)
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
    .update(resolvedState + '\0' + canonicalWorkspace + '\0' + permissionFingerprint)
    .digest('hex')
    .slice(0, 16);
  const shortDir = resolve('/tmp', `cosmew-run-${process.getuid?.() ?? 'user'}`);
  const prefix = resolve(shortDir, 'b-' + scopedHash);
  return {socketPath: prefix + '.sock', metadataPath: prefix + '.json'};
}

function readMetadata(path: string): DaemonMetadata | undefined {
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
      stat.size > 1024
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
      typeof value.ino !== 'number'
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
  const metadata: DaemonMetadata = {pid: process.pid, protocolVersion: REMOTE_IPC_PROTOCOL_VERSION, dev, ino};
  const temp = `${metadataPath}.${crypto.randomUUID()}.tmp`;
  writeFileSync(temp, JSON.stringify(metadata), {flag: 'wx', mode: 0o600});
  try {
    renameSync(temp, metadataPath);
  } catch (error) {
    unlinkSync(temp);
    throw error;
  }
  return () => {
    const current = readMetadata(metadataPath);
    if (current?.pid === process.pid && current.dev === dev && current.ino === ino) unlinkSync(metadataPath);
  };
}

export function writeDetachedStartupError(error: unknown): void {
  const failure: RemoteBackendMessage = {
    type: 'startup-error',
    protocolVersion: REMOTE_IPC_PROTOCOL_VERSION,
    error: serializeStartupError(error),
  };
  process.stderr.write(STARTUP_ERROR_PREFIX + JSON.stringify(failure) + '\n');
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

export interface DetachedBackendHandle extends BackendProcessHandle {
  readonly detached: true;
  readonly reattached: boolean;
  detach(): void;
}

export async function connectOrSpawnDetachedBackend(
  options: SpawnBackendProcessOptions & {stateDirectory?: string; idleTimeoutMs?: number},
): Promise<DetachedBackendHandle> {
  if (options.signal?.aborted) throw new CosmewError('CANCELLED');
  const workspace = realpathSync.native(resolve(options.workspace));
  const env = {...(options.env ?? process.env)};
  const state = resolve(options.stateDirectory ?? defaultStateDirectory(env));
  const permissionArgs = permissionFlagsToCliArgs(parsePermissionFlags([...(options.permissionArgs ?? [])]));
  const {socketPath, metadataPath} = daemonPaths(state, workspace, JSON.stringify(permissionArgs));
  try {
    ensurePrivateRunDirectory(state);
    ensurePrivateRunDirectory(dirname(socketPath));
  } catch {
    throw new CosmewError('STORAGE');
  }

  let child: ReturnType<typeof spawn> | undefined;
  let childExited = false;
  let childFailure: Error | undefined;
  let childExit: Promise<BackendExitedEvent> | undefined;
  let stderr = '';
  const deadline = Date.now() + (options.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS);

  const connect = async (): Promise<DetachedBackendHandle | undefined> => {
    const before = lstatSync(socketPath, {throwIfNoEntry: false});
    if (!before) return;
    let transport;
    try {
      transport = await connectUnixSocketClient(socketPath, {timeoutMs: Math.max(1, deadline - Date.now())});
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return;
      if (code === 'ECONNREFUSED') {
        reclaimStaleSocket(socketPath, metadataPath, before);
        return;
      }
      // If a prior daemon crashed between `listen()` (mode 0700 or default umask) and `chmodSync(0600)`,
      // `connectUnixSocketClient` reports `EAGAIN` or an unexpected-mode error. Under the launch flock,
      // verify socket ownership + dead PID/refused listener before reclaiming so we never deadlock.
      const ownSocket = before.isSocket() && before.uid === process.getuid?.();
      const nonPrivateMode = ownSocket && (before.mode & 0o777) !== 0o600;
      if (code === 'EAGAIN' || nonPrivateMode) {
        if (!ownSocket) throw error;
        const childRunning = Boolean(child && !childExited);
        if (code === 'EAGAIN' && childRunning) return;
        const metadata = readMetadata(metadataPath);
        const liveMetadataOwner =
          metadata !== undefined &&
          metadata.dev === before.dev &&
          metadata.ino === before.ino &&
          isProcessAlive(metadata.pid);
        if (!liveMetadataOwner && (await probeUnixSocket(socketPath)) === 'refused') {
          reclaimStaleSocket(socketPath, metadataPath, before);
          return;
        }
        if (code === 'EAGAIN') return;
      }
      throw error;
    }

    let client: RemoteCosmewClient;
    const abortHandshake = () => transport.close();
    options.signal?.addEventListener('abort', abortHandshake, {once: true});
    try {
      if (options.signal?.aborted) throw new CosmewError('CANCELLED');
      client = await RemoteCosmewClient.connect(transport, {
        handshakeTimeoutMs: Math.max(1, deadline - Date.now()),
        immutableSnapshotReads: true,
        restartWhenIdle: true,
      });
    } catch (error) {
      transport.close();
      if (error instanceof RemoteBackendError && error.remoteCode === 'PROTOCOL_MISMATCH') {
        throw new RemoteBackendError(
          'PROTOCOL_MISMATCH',
          'An older Cosmew backend may still be running work for this workspace. Wait for it to finish or launch with --standalone.',
        );
      }
      // The server may be retiring on purpose, or closing between connect and hello.
      if (error instanceof RemoteBackendError && error.remoteCode === 'BACKEND_EXITED') return;
      throw error;
    } finally {
      options.signal?.removeEventListener('abort', abortHandshake);
    }
    let metadata;
    let after;
    try {
      metadata = readMetadata(metadataPath);
      after = lstatSync(socketPath, {throwIfNoEntry: false});
    } catch (error) {
      client.detach();
      throw error;
    }
    if (options.signal?.aborted) {
      client.detach();
      throw new CosmewError('CANCELLED');
    }
    if (
      !metadata ||
      !after ||
      metadata.dev !== before.dev ||
      metadata.ino !== before.ino ||
      after.dev !== before.dev ||
      after.ino !== before.ino
    ) {
      client.detach();
      return;
    }

    const spawned = child?.pid === metadata.pid;
    let connected = true;
    const socketExit = new Promise<BackendExitedEvent>(resolveExit => {
      client.onBackendExited(event => {
        connected = false;
        resolveExit(event);
      });
    });
    const detach = () => client.detach();
    return {
      client,
      pid: metadata.pid,
      detached: true,
      reattached: !spawned,
      exited: (spawned && childExit) || socketExit,
      kill(signal) {
        if (spawned) child?.kill(signal);
        else if (connected) process.kill(metadata.pid, signal);
      },
      detach,
      async close(timeoutMs = DEFAULT_CLOSE_TIMEOUT_MS) {
        try {
          await client.shutdown(timeoutMs);
        } catch {
          // Fall back to detaching cleanly if shutdown times out or disconnects.
        } finally {
          detach();
        }
      },
    };
  };

  const start = () => {
    const entry = options.cliEntryPath ?? resolve(import.meta.dir, 'index.ts');
    // Source launches must ignore repo-controlled Bun preloads and environment files.
    const executableArgs =
      !options.cliEntryPath && isCompiledBunfsPath(import.meta.path)
        ? []
        : ['--config=/dev/null', '--no-env-file', entry];
    const processHandle = spawn(
      process.execPath,
      [
        ...executableArgs,
        '__backend',
        '--socket',
        socketPath,
        '--workspace',
        workspace,
        '--idle-timeout-ms',
        String(options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS),
        ...(options.connectMcp ? ['--connect-mcp'] : []),
        ...permissionArgs,
      ],
      {cwd: workspace, env: {...env, COSMEW_HOME: state}, detached: true, stdio: ['ignore', 'ignore', 'pipe']},
    );
    processHandle.stderr?.setEncoding('utf8');
    processHandle.stderr?.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-4096);
    });
    childExit = new Promise(resolveExit => {
      processHandle.once('error', error => {
        childFailure = error;
      });
      processHandle.once('close', (exitCode, signalCode) => {
        childExited = true;
        resolveExit({exitCode, signalCode, reason: 'Detached backend process exited.'});
      });
    });
    return processHandle;
  };

  const releaseLaunch = await lockLaunch(socketPath.replace(/\.sock$/, '.lock'), deadline, options.signal);
  try {
    let retryAfter = 0;
    while (Date.now() < deadline) {
      if (options.signal?.aborted) throw new CosmewError('CANCELLED');
      const connected = await connect();
      if (connected) return connected;
      if (!child && !lstatSync(socketPath, {throwIfNoEntry: false})) child = start();
      if (childFailure) throw childFailure;
      if (childExited) {
        const diagnostic = stderr.split('\n').find(line => line.startsWith(STARTUP_ERROR_PREFIX));
        if (diagnostic) {
          const failure = JSON.parse(diagnostic.slice(STARTUP_ERROR_PREFIX.length)) as Extract<
            RemoteBackendMessage,
            {type: 'startup-error'}
          >;
          throw deserializeError(failure.error);
        }
        // A simultaneous launcher may have bound the socket while this child was starting.
        retryAfter ||= Date.now() + 200;
        if (Date.now() >= retryAfter && !lstatSync(socketPath, {throwIfNoEntry: false})) break;
      }
      await Bun.sleep(RETRY_DELAY_MS);
    }
    throw new RemoteBackendError(
      'REMOTE_DISCONNECTED',
      'Could not start the workspace backend over a Unix socket. Launch with --standalone to use Bun IPC.',
    );
  } finally {
    child?.stderr?.destroy();
    child?.unref();
    releaseLaunch();
  }
}
