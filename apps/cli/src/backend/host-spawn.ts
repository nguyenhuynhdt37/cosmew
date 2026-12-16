import {mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {
  RemoteCosmewClient,
  type BackendExitedEvent,
  type RemoteBackendMessage,
  type RemoteClientMessage,
  type RemoteClientTransport,
} from '@cosmew/sdk';
import {
  DEFAULT_CLOSE_TIMEOUT_MS,
  isCompiledBunfsPath,
  settleWithin,
  type BackendProcessHandle,
  type SpawnBackendProcessOptions,
} from './shared';

const STDERR_TAIL_LIMIT = 4096;
const POST_ACK_EXIT_WAIT_MS = 100;
const SIGTERM_WAIT_MS = 200;
const SIGKILL_WAIT_MS = 150;

/** Tạo danh sách đối số khởi chạy để spawn `__backend` từ mã nguồn hoặc từ binary Bun đã biên dịch. */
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
  const cliEntryPath = options.cliEntryPath ?? resolve(import.meta.dir, '..', 'index.ts');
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

function createExitTracker(exitListeners: Set<(event: BackendExitedEvent) => void>) {
  let exitedEvent: BackendExitedEvent | null = null;
  let resolveExited!: (event: BackendExitedEvent) => void;
  const exited = new Promise<BackendExitedEvent>(resolvePromise => {
    resolveExited = resolvePromise;
  });
  let stderrTail = '';
  return {
    exited,
    getExitedEvent: () => exitedEvent,
    appendStderr(chunk: string) {
      stderrTail = (stderrTail + chunk).slice(-STDERR_TAIL_LIMIT);
    },
    notifyExit(exitCode: number | null, signalCode: string | null, reason?: string) {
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
          // Bỏ qua lỗi của listener.
        }
      }
    },
  };
}

function drainChildStderr(stderr: ReadableStream<Uint8Array>, appendStderr: (chunk: string) => void) {
  // Xả stderr bất đồng bộ để tiến trình con không bao giờ bị treo do pipe stderr đầy.
  const reader = stderr.getReader();
  const drained = (async () => {
    const decoder = new TextDecoder();
    try {
      while (true) {
        const {value, done} = await reader.read();
        if (done) break;
        appendStderr(decoder.decode(value, {stream: true}));
      }
    } catch {
      // Bỏ qua lỗi khi đóng stream.
    } finally {
      reader.releaseLock();
    }
  })();
  return {drained, cancel: () => reader.cancel().catch(() => {})};
}

function createChildIpcTransport(
  child: ReturnType<typeof Bun.spawn>,
  messageListeners: Set<(message: RemoteBackendMessage) => void>,
  exitListeners: Set<(event: BackendExitedEvent) => void>,
  getExitedEvent: () => BackendExitedEvent | null,
): RemoteClientTransport {
  let disconnected = false;
  return {
    send(message: RemoteClientMessage) {
      child.send(message);
    },
    onMessage(listener) {
      messageListeners.add(listener);
      return () => messageListeners.delete(listener);
    },
    onExit(listener) {
      exitListeners.add(listener);
      const exitedEvent = getExitedEvent();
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
}

function createChildCloser(params: {
  client: RemoteCosmewClient;
  transport: RemoteClientTransport;
  exited: Promise<BackendExitedEvent>;
  getExitedEvent: () => BackendExitedEvent | null;
  sendSignal: (signal: NodeJS.Signals) => void;
  stderr: {drained: Promise<void>; cancel: () => Promise<void>};
}) {
  let closing: Promise<void> | undefined;
  const runClose = async (timeoutMs: number) => {
    try {
      await settleWithin(params.client.shutdown(timeoutMs), timeoutMs);
    } finally {
      params.transport.close();
      if (!params.getExitedEvent()) await settleWithin(params.exited, POST_ACK_EXIT_WAIT_MS);
      if (!params.getExitedEvent()) {
        params.sendSignal('SIGTERM');
        await settleWithin(params.exited, SIGTERM_WAIT_MS);
      }
      if (!params.getExitedEvent()) {
        params.sendSignal('SIGKILL');
        await settleWithin(params.exited, SIGKILL_WAIT_MS);
      }
      await params.stderr.cancel();
      await settleWithin(params.stderr.drained, 50);
    }
  };
  return (timeoutMs = DEFAULT_CLOSE_TIMEOUT_MS) => (closing ??= runClose(timeoutMs));
}

async function connectChildClient(params: {
  transport: RemoteClientTransport;
  handshakeTimeoutMs?: number;
  signal?: AbortSignal;
  killBackend: () => void;
  exited: Promise<BackendExitedEvent>;
  stderr: {drained: Promise<void>; cancel: () => Promise<void>};
}): Promise<RemoteCosmewClient> {
  try {
    return await RemoteCosmewClient.connect(params.transport, {
      handshakeTimeoutMs: params.handshakeTimeoutMs,
      immutableSnapshotReads: true,
    });
  } catch (error) {
    params.killBackend();
    params.transport.close();
    await params.exited;
    // Tiến trình cháu có thể vẫn kế thừa stderr. Dừng đọc sau khi tiến trình con trực tiếp đã được thu dọn.
    await params.stderr.cancel();
    await params.stderr.drained;
    throw error;
  } finally {
    params.signal?.removeEventListener('abort', params.killBackend);
  }
}

/**
 * Khởi chạy backend Cosmew trong một tiến trình con Bun riêng biệt qua Bun IPC
 * và trả về một `RemoteCosmewClient` đã kết nối.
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
  const tracker = createExitTracker(exitListeners);
  const child = Bun.spawn(args, {
    cwd: workspace,
    env,
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'pipe',
    ipc(message) {
      if (!message || typeof message !== 'object' || !('type' in message)) return;
      const msg = message as RemoteBackendMessage;
      for (const listener of messageListeners) listener(msg);
    },
    onExit(_proc, exitCode, signalCode, error) {
      tracker.notifyExit(exitCode ?? null, signalCode == null ? null : String(signalCode), error?.message);
    },
  });

  const sendSignal = (signal: NodeJS.Signals) => {
    if (tracker.getExitedEvent()) return;
    try {
      child.kill(signal);
    } catch {
      /* Tiến trình con đã thoát. */
    }
  };
  const killBackend = () => sendSignal('SIGKILL');
  options.signal?.addEventListener('abort', killBackend, {once: true});
  if (options.signal?.aborted) killBackend();

  const stderr = drainChildStderr(child.stderr, tracker.appendStderr);
  const transport = createChildIpcTransport(child, messageListeners, exitListeners, tracker.getExitedEvent);
  const client = await connectChildClient({
    transport,
    handshakeTimeoutMs: options.handshakeTimeoutMs,
    signal: options.signal,
    killBackend,
    exited: tracker.exited,
    stderr,
  });

  return {
    client,
    pid: child.pid,
    exited: tracker.exited,
    kill: signal => child.kill(signal),
    close: createChildCloser({
      client,
      transport,
      exited: tracker.exited,
      getExitedEvent: tracker.getExitedEvent,
      sendSignal,
      stderr,
    }),
  };
}
