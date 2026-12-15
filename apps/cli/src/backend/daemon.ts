import {spawn} from 'node:child_process';
import {lstatSync, realpathSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {CosmewError} from '@cosmew/contracts';
import {
  connectUnixSocketClient,
  deserializeError,
  ensurePrivateRunDirectory,
  RemoteBackendError,
  RemoteCosmewClient,
  type BackendExitedEvent,
  type RemoteBackendMessage,
} from '@cosmew/sdk';
import {defaultStateDirectory} from '../shared/paths';
import {parsePermissionFlags, permissionFlagsToCliArgs} from '../bootstrap/permission-flags';
import {lockLaunch, probeUnixSocket, reclaimStaleSocket, RETRY_DELAY_MS} from './daemon-helpers';
import {
  daemonPaths,
  DEFAULT_CLOSE_TIMEOUT_MS,
  DEFAULT_IDLE_TIMEOUT_MS,
  isCompiledBunfsPath,
  isProcessAlive,
  readDaemonMetadata,
  STARTUP_ERROR_PREFIX,
  writeDaemonMetadata,
  writeDetachedStartupError,
  type BackendProcessHandle,
  type SpawnBackendProcessOptions,
} from './shared';

export {daemonPaths, DEFAULT_IDLE_TIMEOUT_MS, writeDaemonMetadata, writeDetachedStartupError};

const HANDSHAKE_TIMEOUT_MS = 15_000;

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
        const metadata = readDaemonMetadata(metadataPath);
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
      metadata = readDaemonMetadata(metadataPath);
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
    const entry = options.cliEntryPath ?? resolve(import.meta.dir, '..', 'index.ts');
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
