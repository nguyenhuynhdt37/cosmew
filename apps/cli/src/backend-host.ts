import {resolve} from 'node:path';
import {mkdir} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {FutrynError} from '@cosmew/contracts';
import {
  CosmewIpcHost,
  RemoteCosmewClient,
  type BackendExitedEvent,
  type RemoteBackendMessage,
  type RemoteClientMessage,
  type RemoteClientTransport,
  type RemoteHostTransport,
} from '@cosmew/sdk';

const PARENT_POLL_INTERVAL_MS = 500;
const STDERR_TAIL_LIMIT = 4096;

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

/**
 * Hidden child-process entry (`bun apps/cli/src/index.ts __backend`).
 * Runs the full Cosmew composition root (`startup()`) and serves one workspace's
 * `FutrynClient` over Bun IPC. Exits cleanly when the parent dies or requests shutdown.
 */
export async function runBackendHost(argv: string[]): Promise<void> {
  if (typeof process.send !== 'function') {
    process.stderr.write('cosmew __backend requires a Bun IPC parent channel.\n');
    process.exitCode = 1;
    return;
  }

  const {PERMISSION_CLI_OPTIONS, resolvePermissionFlags, startup} = await import('./bootstrap/startup');
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: false,
      strict: true,
      options: {
        workspace: {type: 'string'},
        'connect-mcp': {type: 'boolean'},
        ...PERMISSION_CLI_OPTIONS,
      },
    });
  } catch {
    throw new FutrynError('INVALID_INPUT');
  }

  const workspace = resolve(typeof parsed.values.workspace === 'string' ? parsed.values.workspace : '.');
  const connectMcp = parsed.values['connect-mcp'] === true;
  const launchPermissions = resolvePermissionFlags(
    parsed.values as Record<string, string | string[] | boolean | undefined>,
  );

  const app = startup(undefined, {permissions: launchPermissions});
  await app.migrationCleanup;
  const client = app.createFutrynClient(workspace);

  const mcpAbort = new AbortController();
  const mcpConnect = connectMcp ? app.connectMcp(mcpAbort.signal).catch(() => undefined) : Promise.resolve(undefined);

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

  const flushAndClose = async () => {
    mcpAbort.abort();
    await mcpConnect;
    try {
      await app.shutdownCommands();
    } finally {
      app.db.close();
    }
  };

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
    onShutdown: async () => {
      await flushAndClose();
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

/**
 * Spawns the Cosmew backend in a separate Bun child process over Bun IPC
 * and returns a connected `RemoteCosmewClient`.
 */
export async function spawnBackendProcess(options: SpawnBackendProcessOptions): Promise<BackendProcessHandle> {
  const workspace = resolve(options.workspace);
  const cliEntryPath = options.cliEntryPath ?? resolve(import.meta.dir, 'index.ts');
  const env = options.env ?? process.env;
  const profileDirectory = env.COSMEW_BACKEND_CPU_PROF && resolve(workspace, env.COSMEW_BACKEND_CPU_PROF);
  if (profileDirectory) await mkdir(profileDirectory, {recursive: true, mode: 0o700});
  const args = [
    process.execPath,
    ...(profileDirectory ? ['--cpu-prof', `--cpu-prof-dir=${profileDirectory}`] : []),
    cliEntryPath,
    '__backend',
    '--workspace',
    workspace,
    ...(options.connectMcp ? ['--connect-mcp'] : []),
    ...(options.permissionArgs ?? []),
  ];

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

  const abortStartup = () => {
    try {
      child.kill('SIGTERM');
    } catch {
      /* Child already exited. */
    }
  };
  options.signal?.addEventListener('abort', abortStartup, {once: true});
  if (options.signal?.aborted) abortStartup();
  void child.exited.then(() => options.signal?.removeEventListener('abort', abortStartup));

  // Drain stderr asynchronously so the child never blocks on a full stderr pipe.
  if (child.stderr && typeof child.stderr !== 'number') {
    const reader = child.stderr.getReader();
    const decoder = new TextDecoder();
    void (async () => {
      try {
        while (true) {
          const {value, done} = await reader.read();
          if (done) break;
          if (value) appendStderr(decoder.decode(value, {stream: true}));
        }
      } catch {
        // Ignore stream close errors.
      }
    })();
  }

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
      messageListeners.clear();
      exitListeners.clear();
    },
  };

  let client: RemoteCosmewClient;
  try {
    client = await RemoteCosmewClient.connect(transport, {
      handshakeTimeoutMs: options.handshakeTimeoutMs,
      immutableSnapshotReads: true,
    });
  } catch (error) {
    try {
      child.kill();
    } catch {
      // Child already exited.
    }
    throw error;
  }

  return {
    client,
    pid: child.pid,
    exited,
    kill(signal) {
      child.kill(signal);
    },
    async close(timeoutMs = 5_000) {
      await client.shutdown(timeoutMs);
      if (!exitedEvent) {
        await Promise.race([
          exited,
          new Promise<void>(resolveTimeout => {
            setTimeout(
              () => {
                if (!exitedEvent) {
                  try {
                    child.kill('SIGTERM');
                  } catch {
                    // Already exited.
                  }
                }
                resolveTimeout();
              },
              Math.min(timeoutMs, 2_000),
            );
          }),
        ]);
      }
    },
  };
}
