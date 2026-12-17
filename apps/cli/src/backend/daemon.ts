import {lstatSync, realpathSync, type Stats} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {CONTRACT_VERSION, CosmewError} from '@cosmew/contracts';
import {
  connectUnixSocketClient,
  ensurePrivateRunDirectory,
  RemoteBackendError,
  RemoteCosmewClient,
  type BackendExitedEvent,
  type RemoteClientTransport,
} from '@cosmew/sdk';
import {version as CLI_VERSION} from '../../package.json';
import {parsePermissionFlags, permissionFlagsToCliArgs} from '../bootstrap/permission-flags';
import {defaultStateDirectory} from '../shared/paths';
import {
  lockLaunch,
  parseDaemonStartupError,
  probeUnixSocket,
  reclaimStaleSocket,
  RETRY_DELAY_MS,
  startDaemonProcess,
  type DaemonLaunchContext,
  type DetachedBackendOptions,
  type SpawnedDaemonState,
} from './daemon-helpers';
import {
  daemonPaths,
  daemonRuntimeFingerprint,
  DEFAULT_CLOSE_TIMEOUT_MS,
  DEFAULT_IDLE_TIMEOUT_MS,
  isProcessAlive,
  readDaemonMetadata,
  writeDaemonMetadata,
  writeDetachedStartupError,
  type BackendProcessHandle,
  type DaemonMetadata,
} from './shared';

export {daemonPaths, daemonRuntimeFingerprint, DEFAULT_IDLE_TIMEOUT_MS, writeDaemonMetadata, writeDetachedStartupError};

const HANDSHAKE_TIMEOUT_MS = 15_000;

export interface DetachedBackendHandle extends BackendProcessHandle {
  readonly detached: true;
  readonly reattached: boolean;
  detach(): void;
}

async function openDaemonTransport(
  ctx: DaemonLaunchContext,
  before: Stats,
  spawned: SpawnedDaemonState,
): Promise<RemoteClientTransport | undefined> {
  try {
    return await connectUnixSocketClient(ctx.socketPath, {timeoutMs: Math.max(1, ctx.deadline - Date.now())});
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return undefined;
    if (code === 'ECONNREFUSED') {
      reclaimStaleSocket(ctx.socketPath, ctx.metadataPath, before);
      return undefined;
    }
    // Nếu daemon trước bị sập giữa `listen()` (mode 0700 hoặc umask mặc định) và `chmodSync(0600)`,
    // `connectUnixSocketClient` sẽ báo `EAGAIN` hoặc lỗi mode không mong đợi. Khi đang giữ launch flock,
    // cần xác minh quyền sở hữu socket + PID đã chết/listener từ chối trước khi thu hồi để không bao giờ deadlock.
    const ownSocket = before.isSocket() && before.uid === process.getuid?.();
    const nonPrivateMode = ownSocket && (before.mode & 0o777) !== 0o600;
    if ((code !== 'EAGAIN' && !nonPrivateMode) || !ownSocket) throw error;
    if (code === 'EAGAIN' && Boolean(spawned.child && !spawned.exited)) return undefined;
    const metadata = readDaemonMetadata(ctx.metadataPath);
    const liveMetadataOwner =
      metadata !== undefined &&
      metadata.dev === before.dev &&
      metadata.ino === before.ino &&
      isProcessAlive(metadata.pid);
    if (!liveMetadataOwner && (await probeUnixSocket(ctx.socketPath)) === 'refused') {
      reclaimStaleSocket(ctx.socketPath, ctx.metadataPath, before);
      return undefined;
    }
    if (code === 'EAGAIN') return undefined;
    throw error;
  }
}

async function handshakeAndVerifyDaemon(
  ctx: DaemonLaunchContext,
  transport: RemoteClientTransport,
  before: Stats,
): Promise<{client: RemoteCosmewClient; metadata: DaemonMetadata} | undefined> {
  let client: RemoteCosmewClient;
  const abortHandshake = () => transport.close();
  ctx.options.signal?.addEventListener('abort', abortHandshake, {once: true});
  try {
    if (ctx.options.signal?.aborted) throw new CosmewError('CANCELLED');
    client = await RemoteCosmewClient.connect(transport, {
      handshakeTimeoutMs: Math.max(1, ctx.deadline - Date.now()),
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
    // Server có thể đang chủ động ngừng hoạt động, hoặc đóng kết nối giữa lúc connect và hello.
    if (error instanceof RemoteBackendError && error.remoteCode === 'BACKEND_EXITED') return undefined;
    throw error;
  } finally {
    ctx.options.signal?.removeEventListener('abort', abortHandshake);
  }
  let metadata: DaemonMetadata | undefined;
  let after: Stats | undefined;
  try {
    metadata = readDaemonMetadata(ctx.metadataPath);
    after = lstatSync(ctx.socketPath, {throwIfNoEntry: false});
  } catch (error) {
    client.detach();
    throw error;
  }
  if (ctx.options.signal?.aborted) {
    client.detach();
    throw new CosmewError('CANCELLED');
  }
  if (
    !metadata ||
    !after ||
    metadata.dev !== before.dev ||
    metadata.ino !== before.ino ||
    after.dev !== before.dev ||
    after.ino !== before.ino ||
    (metadata.appVersion !== undefined && metadata.appVersion !== CLI_VERSION) ||
    (metadata.contractVersion !== undefined && metadata.contractVersion !== CONTRACT_VERSION) ||
    (metadata.runtimeFingerprint !== undefined && metadata.runtimeFingerprint !== ctx.runtimeFingerprint)
  ) {
    client.detach();
    return undefined;
  }
  return {client, metadata};
}

function createDetachedHandle(
  client: RemoteCosmewClient,
  metadata: DaemonMetadata,
  spawned: SpawnedDaemonState,
): DetachedBackendHandle {
  const isOwnChild = spawned.child?.pid === metadata.pid;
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
    reattached: !isOwnChild,
    exited: (isOwnChild && spawned.exitPromise) || socketExit,
    kill(signal) {
      if (isOwnChild) spawned.child?.kill(signal);
      else if (connected) process.kill(metadata.pid, signal);
    },
    detach,
    async close(timeoutMs = DEFAULT_CLOSE_TIMEOUT_MS) {
      try {
        await client.shutdown(timeoutMs);
      } catch {
        // Fallback sang tách kết nối gọn gàng nếu quá trình tắt bị timeout hoặc ngắt kết nối.
      } finally {
        detach();
      }
    },
  };
}

async function connectExistingDaemon(
  ctx: DaemonLaunchContext,
  spawned: SpawnedDaemonState,
): Promise<DetachedBackendHandle | undefined> {
  const before = lstatSync(ctx.socketPath, {throwIfNoEntry: false});
  if (!before) return undefined;
  const transport = await openDaemonTransport(ctx, before, spawned);
  if (!transport) return undefined;
  const verified = await handshakeAndVerifyDaemon(ctx, transport, before);
  if (!verified) return undefined;
  return createDetachedHandle(verified.client, verified.metadata, spawned);
}

async function spawnAndWaitForDaemon(ctx: DaemonLaunchContext): Promise<DetachedBackendHandle> {
  const spawned: SpawnedDaemonState = {exited: false, stderr: ''};
  const releaseLaunch = await lockLaunch(ctx.socketPath.replace(/\.sock$/, '.lock'), ctx.deadline, ctx.options.signal);
  try {
    let retryAfter = 0;
    while (Date.now() < ctx.deadline) {
      if (ctx.options.signal?.aborted) throw new CosmewError('CANCELLED');
      const connected = await connectExistingDaemon(ctx, spawned);
      if (connected) return connected;
      if (!spawned.child && !lstatSync(ctx.socketPath, {throwIfNoEntry: false})) startDaemonProcess(ctx, spawned);
      if (spawned.failure) throw spawned.failure;
      if (spawned.exited) {
        const startupError = parseDaemonStartupError(spawned.stderr);
        if (startupError) throw startupError;
        // Một tiến trình khởi chạy đồng thời có thể đã bind socket trong lúc tiến trình con này đang khởi động.
        retryAfter ||= Date.now() + 200;
        if (Date.now() >= retryAfter && !lstatSync(ctx.socketPath, {throwIfNoEntry: false})) break;
      }
      await Bun.sleep(RETRY_DELAY_MS);
    }
    throw new RemoteBackendError(
      'REMOTE_DISCONNECTED',
      'Could not start the workspace backend over a Unix socket. Launch with --standalone to use Bun IPC.',
    );
  } finally {
    spawned.child?.stderr?.destroy();
    spawned.child?.unref();
    releaseLaunch();
  }
}

export async function connectOrSpawnDetachedBackend(options: DetachedBackendOptions): Promise<DetachedBackendHandle> {
  if (options.signal?.aborted) throw new CosmewError('CANCELLED');
  const workspace = realpathSync.native(resolve(options.workspace));
  const env = {...(options.env ?? process.env)};
  const state = resolve(options.stateDirectory ?? defaultStateDirectory(env));
  const permissionArgs = permissionFlagsToCliArgs(parsePermissionFlags([...(options.permissionArgs ?? [])]));
  const runtimeFingerprint = daemonRuntimeFingerprint(options.cliEntryPath);
  const {socketPath, metadataPath} = daemonPaths(state, workspace, JSON.stringify(permissionArgs), runtimeFingerprint);
  try {
    ensurePrivateRunDirectory(state);
    ensurePrivateRunDirectory(dirname(socketPath));
  } catch {
    throw new CosmewError('STORAGE');
  }
  const deadline = Date.now() + (options.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS);
  return spawnAndWaitForDaemon({
    socketPath,
    metadataPath,
    runtimeFingerprint,
    workspace,
    state,
    env,
    permissionArgs,
    options,
    deadline,
  });
}
