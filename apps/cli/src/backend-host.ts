import {dirname, resolve} from 'node:path';
import {mkdir} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {FutrynError} from '@cosmew/contracts';
import {killMcpChildren} from '@cosmew/mcp';
import {
  CosmewIpcHost,
  createUnixSocketServer,
  ensurePrivateRunDirectory,
  REMOTE_IPC_PROTOCOL_VERSION,
  RemoteCosmewClient,
  serializeError,
  type BackendExitedEvent,
  type RemoteBackendMessage,
  type RemoteClientMessage,
  type RemoteClientTransport,
  type RemoteHostTransport,
} from '@cosmew/sdk';
import {daemonPaths, DEFAULT_IDLE_TIMEOUT_MS, writeDaemonMetadata, writeDetachedStartupError} from './backend-daemon';
import {sendOsDesktopNotification} from './bootstrap/desktop-notifier';
import {defaultStateDirectory} from './bootstrap/paths';
import {permissionFlagsToCliArgs} from './bootstrap/permission-flags';

const PARENT_POLL_INTERVAL_MS = 500;
const STDERR_TAIL_LIMIT = 4096;
export const CHILD_SHUTDOWN_TIMEOUT_MS = 2_500;
export const DEFAULT_CLOSE_TIMEOUT_MS = 3_000;
const POST_ACK_EXIT_WAIT_MS = 100;
const SIGTERM_WAIT_MS = 200;
const SIGKILL_WAIT_MS = 150;

function settleWithin(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
    void work.finally(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

function awaitWithAbort(work: Promise<unknown>, signal?: AbortSignal): Promise<void> {
  if (!signal) return work.then(() => undefined);
  if (signal.aborted) return Promise.reject(new FutrynError('CANCELLED'));
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => reject(new FutrynError('CANCELLED'));
    signal.addEventListener('abort', onAbort, {once: true});
    work.then(
      () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      },
      error => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

async function initializeBackend(argv: string[]) {
  const {PERMISSION_CLI_OPTIONS, resolvePermissionFlags, startup} = await import('./bootstrap/startup');
  const {closeApplication} = await import('./bootstrap/app-lifecycle');
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: false,
      strict: true,
      options: {
        workspace: {type: 'string'},
        'connect-mcp': {type: 'boolean'},
        socket: {type: 'string'},
        'idle-timeout-ms': {type: 'string'},
        ...PERMISSION_CLI_OPTIONS,
      },
    });
  } catch {
    throw new FutrynError('INVALID_INPUT');
  }

  const workspace = resolve(typeof parsed.values.workspace === 'string' ? parsed.values.workspace : '.');
  const connectMcp = parsed.values['connect-mcp'] === true;
  const socket = parsed.values.socket;
  const idleTimeoutMs = Number(parsed.values['idle-timeout-ms'] ?? DEFAULT_IDLE_TIMEOUT_MS);
  if (!Number.isSafeInteger(idleTimeoutMs) || idleTimeoutMs <= 0 || idleTimeoutMs > 2 ** 31 - 1) {
    throw new FutrynError('INVALID_INPUT');
  }
  const stateDirectory = defaultStateDirectory();
  const launchPermissions = resolvePermissionFlags(
    parsed.values as Record<string, string | string[] | boolean | undefined>,
  );
  if (socket) {
    const fingerprint = JSON.stringify(permissionFlagsToCliArgs(launchPermissions));
    if (socket !== daemonPaths(stateDirectory, workspace, fingerprint).socketPath)
      throw new FutrynError('INVALID_INPUT');
  }

  const app = startup(stateDirectory, {permissions: launchPermissions});
  try {
    await app.migrationCleanup;
    const mcpAbort = new AbortController();
    const mcpConnect = connectMcp ? app.connectMcp(mcpAbort.signal).catch(() => undefined) : Promise.resolve(undefined);
    const client = app.createFutrynClient(
      workspace,
      {},
      {
        deferWorkspaceDiscovery: true,
        ...(connectMcp ? {waitForMcp: signal => awaitWithAbort(mcpConnect, signal)} : {}),
      },
    );
    return {app, client, mcpAbort, mcpConnect, socket, idleTimeoutMs};
  } catch (error) {
    try {
      await closeApplication(app);
    } catch {
      // The process is exiting. Keep the original startup error if cleanup also fails.
    }
    throw error;
  }
}

async function closeBackend(
  {app, mcpAbort, mcpConnect}: Awaited<ReturnType<typeof initializeBackend>>,
  options: {ignoreDbCloseError?: boolean; timeoutMs?: number} = {},
) {
  mcpAbort.abort();
  const requestedBudget =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.max(150, Math.floor(options.timeoutMs) - 150)
      : CHILD_SHUTDOWN_TIMEOUT_MS;
  const budgetMs = Math.min(CHILD_SHUTDOWN_TIMEOUT_MS, requestedBudget);
  try {
    await settleWithin(
      Promise.allSettled([mcpConnect, Promise.resolve().then(() => app.shutdownCommands())]),
      budgetMs,
    );
  } finally {
    // Reap any stubborn MCP stdio child/process-group that outlived the shutdown budget before ack/exit.
    killMcpChildren();
    if (options.ignoreDbCloseError) {
      try {
        app.db.close();
      } catch {
        /* Ignore double-close on forced shutdown. */
      }
    } else {
      app.db.close();
    }
  }
}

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

/** True when `modulePath` resides inside a `Bun.build({compile})` virtual filesystem (`/$bunfs/` on Unix, `B:\~BUN\` on Windows). */
export function isCompiledBunfsPath(modulePath: string = import.meta.path): boolean {
  return (
    modulePath.startsWith('/$bunfs/') ||
    modulePath.includes('/$bunfs/') ||
    /^[A-Za-z]:[\\/]~BUN(?:[\\/]|$)/i.test(modulePath) ||
    modulePath.includes('\\~BUN\\') ||
    modulePath.includes('/~BUN/')
  );
}

/** Build launcher arguments for spawning `__backend` from either source or a compiled Bun binary. */
export function buildBackendSpawnArgs(options: {
  execPath?: string;
  cliEntryPath?: string;
  modulePath?: string;
  profileDirectory?: string;
  workspace: string;
  connectMcp?: boolean;
  permissionArgs?: readonly string[];
}): string[] {
  const execPath = options.execPath ?? process.execPath;
  const modulePath = options.modulePath ?? import.meta.path;
  const isCompiledBinary = !options.cliEntryPath && isCompiledBunfsPath(modulePath);
  const cliEntryPath = options.cliEntryPath ?? resolve(import.meta.dir, 'index.ts');
  return [
    execPath,
    ...(isCompiledBinary
      ? []
      : [
          ...(options.profileDirectory ? ['--cpu-prof', `--cpu-prof-dir=${options.profileDirectory}`] : []),
          '--config=/dev/null',
          '--no-env-file',
          cliEntryPath,
        ]),
    '__backend',
    '--workspace',
    resolve(options.workspace),
    ...(options.connectMcp ? ['--connect-mcp'] : []),
    ...(options.permissionArgs ?? []),
  ];
}

/**
 * Spawns the Cosmew backend in a separate Bun child process over Bun IPC
 * and returns a connected `RemoteCosmewClient`.
 */
export async function spawnBackendProcess(options: SpawnBackendProcessOptions): Promise<BackendProcessHandle> {
  const workspace = resolve(options.workspace);
  const env = options.env ?? process.env;
  const profileDirectory = env.COSMEW_BACKEND_CPU_PROF && resolve(workspace, env.COSMEW_BACKEND_CPU_PROF);
  if (profileDirectory) await mkdir(profileDirectory, {recursive: true, mode: 0o700});
  const args = buildBackendSpawnArgs({
    cliEntryPath: options.cliEntryPath,
    profileDirectory: profileDirectory || undefined,
    workspace,
    connectMcp: options.connectMcp,
    permissionArgs: options.permissionArgs,
  });

  const messageListeners = new Set<(message: RemoteBackendMessage) => void>();
  const exitListeners = new Set<(event: BackendExitedEvent) => void>();
  let exitedEvent: BackendExitedEvent | null = null;
  let resolveExited!: (event: BackendExitedEvent) => void;
  const exited = new Promise<BackendExitedEvent>(resolvePromise => {
    resolveExited = resolvePromise;
  });

  let stderrTail = '';
  const appendStderr = (chunk: string) => {
    stderrTail = (stderrTail + chunk).slice(-STDERR_TAIL_LIMIT);
  };

  const notifyExit = (exitCode: number | null, signalCode: string | null, reason?: string) => {
    if (exitedEvent) return;
    const detail =
      reason?.trim() ||
      stderrTail.trim() ||
      `Backend process exited (code=${exitCode ?? 'null'}, signal=${signalCode ?? 'null'}).`;
    exitedEvent = {exitCode, signalCode, reason: detail};
    resolveExited(exitedEvent);
    for (const listener of exitListeners) {
      try {
        listener(exitedEvent);
      } catch {
        // Ignore listener errors.
      }
    }
  };

  const child = Bun.spawn(args, {
    cwd: workspace,
    env,
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'pipe',
    ipc(message) {
      if (!message || typeof message !== 'object' || !('type' in message)) return;
      const msg = message as RemoteBackendMessage;
      for (const listener of messageListeners) {
        listener(msg);
      }
    },
    onExit(_proc, exitCode, signalCode, error) {
      notifyExit(exitCode ?? null, signalCode == null ? null : String(signalCode), error?.message);
    },
  });

  const sendSignal = (signal: NodeJS.Signals) => {
    if (exitedEvent) return;
    try {
      child.kill(signal);
    } catch {
      /* Child already exited. */
    }
  };
  const killBackend = () => sendSignal('SIGKILL');
  options.signal?.addEventListener('abort', killBackend, {once: true});
  if (options.signal?.aborted) killBackend();

  // Drain stderr asynchronously so the child never blocks on a full stderr pipe.
  const reader = child.stderr.getReader();
  const drainedStderr = (async () => {
    const decoder = new TextDecoder();
    try {
      while (true) {
        const {value, done} = await reader.read();
        if (done) break;
        appendStderr(decoder.decode(value, {stream: true}));
      }
    } catch {
      // Ignore stream close errors.
    } finally {
      reader.releaseLock();
    }
  })();
  const waitForExit = async () => {
    await exited;
    // A descendant may still have inherited stderr. Stop reading after our child is reaped.
    await reader.cancel().catch(() => {});
    await drainedStderr;
  };

  let disconnected = false;
  const transport: RemoteClientTransport = {
    send(message: RemoteClientMessage) {
      child.send(message);
    },
    onMessage(listener) {
      messageListeners.add(listener);
      return () => messageListeners.delete(listener);
    },
    onExit(listener) {
      exitListeners.add(listener);
      if (exitedEvent) listener(exitedEvent);
      return () => exitListeners.delete(listener);
    },
    close() {
      if (disconnected) return;
      disconnected = true;
      messageListeners.clear();
      exitListeners.clear();
      child.disconnect();
    },
  };

  let client: RemoteCosmewClient;
  try {
    client = await RemoteCosmewClient.connect(transport, {
      handshakeTimeoutMs: options.handshakeTimeoutMs,
      immutableSnapshotReads: true,
    });
  } catch (error) {
    killBackend();
    transport.close();
    await waitForExit();
    throw error;
  } finally {
    options.signal?.removeEventListener('abort', killBackend);
  }

  let closing: Promise<void> | undefined;
  const close = async (timeoutMs: number) => {
    try {
      await settleWithin(client.shutdown(timeoutMs), timeoutMs);
    } finally {
      transport.close();
      if (!exitedEvent) await settleWithin(exited, POST_ACK_EXIT_WAIT_MS);
      if (!exitedEvent) {
        sendSignal('SIGTERM');
        await settleWithin(exited, SIGTERM_WAIT_MS);
      }
      if (!exitedEvent) {
        sendSignal('SIGKILL');
        await settleWithin(exited, SIGKILL_WAIT_MS);
      }
      await reader.cancel().catch(() => {});
      await settleWithin(drainedStderr, 50);
    }
  };
  return {
    client,
    pid: child.pid,
    exited,
    kill(signal) {
      child.kill(signal);
    },
    close(timeoutMs = DEFAULT_CLOSE_TIMEOUT_MS) {
      return (closing ??= close(timeoutMs));
    },
  };
}
