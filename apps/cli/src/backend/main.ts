import {dirname} from 'node:path';
import {FutrynError} from '@cosmew/contracts';
import {
  CosmewIpcHost,
  createUnixSocketServer,
  ensurePrivateRunDirectory,
  REMOTE_IPC_PROTOCOL_VERSION,
  serializeError,
  type RemoteBackendMessage,
  type RemoteClientMessage,
  type RemoteHostTransport,
} from '@cosmew/sdk';
import {sendOsDesktopNotification} from '../shared/desktop-notifier';
import {CHILD_SHUTDOWN_TIMEOUT_MS, closeBackend, initializeBackend} from './host-lifecycle';
import {buildBackendSpawnArgs, spawnBackendProcess} from './host-spawn';
import {
  DEFAULT_CLOSE_TIMEOUT_MS,
  isCompiledBunfsPath,
  isProcessAlive,
  writeDaemonMetadata,
  writeDetachedStartupError,
  type BackendProcessHandle,
  type SpawnBackendProcessOptions,
} from './shared';

export {
  buildBackendSpawnArgs,
  CHILD_SHUTDOWN_TIMEOUT_MS,
  DEFAULT_CLOSE_TIMEOUT_MS,
  isCompiledBunfsPath,
  spawnBackendProcess,
  type BackendProcessHandle,
  type SpawnBackendProcessOptions,
};

const PARENT_POLL_INTERVAL_MS = 500;

async function runDetachedBackend(argv: string[]): Promise<void> {
  // The launching UI closes the startup diagnostics pipe once connected.
  process.stderr.on('error', () => {});
  const initialized = await initializeBackend(argv);
  const {app, client, idleTimeoutMs, socket} = initialized;
  let removeMetadata: (() => void) | undefined;
  let server: Awaited<ReturnType<typeof createUnixSocketServer>> | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let clients = 0;
  let stopping = false;
  let resolveDone!: () => void;
  let rejectDone!: (error: unknown) => void;
  const done = new Promise<void>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  const busy = () =>
    client.isSending() ||
    client.listPendingPermissions().length > 0 ||
    client.listPendingQuestions().length > 0 ||
    client.pendingPlanApproval() !== null ||
    client.goal()?.status === 'active' ||
    client.scheduledJobs().some(job => job.status === 'active' || job.status === 'running') ||
    client.backgroundTasks().some(task => task.status === 'running');

  const stop = () => {
    if (stopping) return;
    stopping = true;
    void host.dispose().catch(rejectDone);
  };
  const checkIdle = () => {
    if (stopping || clients > 0 || busy()) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    } else {
      idleTimer ??= setTimeout(() => {
        idleTimer = undefined;
        if (!clients && !busy()) stop();
      }, idleTimeoutMs);
    }
  };

  const host = new CosmewIpcHost(client, undefined, {
    detachOnDisconnect: true,
    redactPrompt: prompt => app.redactor.text(prompt),
    onBackgroundNotification: notification => void sendOsDesktopNotification(notification),
    onClientsChanged: count => {
      clients = count;
      checkIdle();
    },
    onSnapshotChanged: checkIdle,
    isBusy: busy,
    onIdleProtocolMismatch: stop,
    onShutdown: async shutdownOpts => {
      stopping = true;
      clearTimeout(idleTimer);
      try {
        await closeBackend(initialized, {timeoutMs: shutdownOpts?.timeoutMs});
      } finally {
        try {
          removeMetadata?.();
        } finally {
          await server?.close();
        }
      }
      resolveDone();
    },
  });

  try {
    if (!socket) throw new FutrynError('INVALID_INPUT');
    ensurePrivateRunDirectory(dirname(socket));
    server = await createUnixSocketServer(socket, {
      onConnection: transport => {
        if (stopping) transport.close?.();
        else host.attachTransport(transport);
      },
    });
    removeMetadata = writeDaemonMetadata(socket);
  } catch (error) {
    await host.dispose();
    throw error;
  }
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    checkIdle();
    await done;
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
  // The daemon owns its backend resources even when every client has closed.
  process.exit(0);
}

/**
 * Hidden child-process entry (`bun apps/cli/src/index.ts __backend`).
 * Runs the full Cosmew composition root (`startup()`) and serves one workspace's
 * `FutrynClient` over Bun IPC. Exits cleanly when the parent dies or requests shutdown.
 */
export async function runBackendHost(argv: string[]): Promise<void> {
  if (argv.some(arg => arg === '--socket' || arg.startsWith('--socket='))) {
    try {
      await runDetachedBackend(argv);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'EADDRINUSE') writeDetachedStartupError(error);
      process.exitCode = 1;
    }
    return;
  }
  if (typeof process.send !== 'function') {
    process.stderr.write('cosmew __backend requires a Bun IPC parent channel.\n');
    process.exitCode = 1;
    return;
  }
  const initialized = await initializeBackend(argv).catch(async error => {
    process.exitCode = 1;
    const failure: RemoteBackendMessage = {
      type: 'startup-error',
      protocolVersion: REMOTE_IPC_PROTOCOL_VERSION,
      error: serializeError(error instanceof FutrynError ? error : new FutrynError('INVALID_INPUT')),
    };
    // Keep IPC open until the parent has received the failure and closes or kills this child.
    await new Promise<void>(resolve => {
      const finish = () => {
        clearTimeout(timer);
        process.off('disconnect', finish);
        resolve();
      };
      const timer = setTimeout(finish, 1_000);
      process.once('disconnect', finish);
      try {
        process.send?.(failure);
      } catch {
        finish();
      }
    });
    // If the parent timed out or disappeared, the IPC channel must not keep this child alive.
    if (process.connected) process.disconnect?.();
    return undefined;
  });
  if (!initialized) return;
  const {client} = initialized;

  const messageListeners = new Set<(message: RemoteClientMessage) => void>();
  const disconnectListeners = new Set<() => void>();

  const onProcessMessage = (raw: unknown) => {
    if (!raw || typeof raw !== 'object' || !('type' in raw)) return;
    const message = raw as RemoteClientMessage;
    for (const listener of messageListeners) {
      listener(message);
    }
  };

  let shuttingDown = false;
  let resolveDone!: () => void;
  const done = new Promise<void>(resolvePromise => {
    resolveDone = resolvePromise;
  });

  const parentPid = process.ppid;
  let parentWatch: ReturnType<typeof setInterval> | undefined;

  const transport: RemoteHostTransport = {
    send(message: RemoteBackendMessage) {
      if (typeof process.send === 'function') {
        process.send(message);
      }
    },
    onMessage(listener) {
      messageListeners.add(listener);
      return () => messageListeners.delete(listener);
    },
    onDisconnect(listener) {
      disconnectListeners.add(listener);
      return () => disconnectListeners.delete(listener);
    },
  };

  let host: CosmewIpcHost;
  const shutdown = async (exitCode: number) => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (parentWatch) clearInterval(parentWatch);
    process.removeListener('message', onProcessMessage);
    process.removeListener('disconnect', onDisconnect);
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    try {
      await host.dispose();
    } finally {
      resolveDone();
      // Exit explicitly so unref'd timers/handles cannot keep an orphaned backend alive.
      queueMicrotask(() => process.exit(exitCode));
    }
  };

  host = new CosmewIpcHost(client, transport, {
    onBackgroundNotification: notification => void sendOsDesktopNotification(notification),
    onShutdown: async shutdownOpts => {
      await closeBackend(initialized, {ignoreDbCloseError: true, timeoutMs: shutdownOpts?.timeoutMs});
      if (!shuttingDown) {
        shuttingDown = true;
        if (parentWatch) clearInterval(parentWatch);
        process.removeListener('message', onProcessMessage);
        process.removeListener('disconnect', onDisconnect);
        process.removeListener('SIGINT', onSignal);
        process.removeListener('SIGTERM', onSignal);
        resolveDone();
        // Let the host send `shutdown-ack` synchronously before exiting.
        setTimeout(() => process.exit(0), 20).unref?.();
      }
    },
  });

  const onDisconnect = () => {
    for (const listener of disconnectListeners) listener();
    void shutdown(0);
  };
  const onSignal = () => {
    void shutdown(0);
  };

  process.on('message', onProcessMessage);
  process.once('disconnect', onDisconnect);
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  // Guard against abrupt parent death (e.g. SIGKILL) even if IPC disconnect lags.
  if (parentPid > 1) {
    parentWatch = setInterval(() => {
      if (process.ppid !== parentPid || !isProcessAlive(parentPid)) {
        onDisconnect();
      }
    }, PARENT_POLL_INTERVAL_MS);
    parentWatch.unref?.();
  }

  await done;
}
