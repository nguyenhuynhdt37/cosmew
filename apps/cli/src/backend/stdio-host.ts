import {FutrynError} from '@cosmew/contracts';
import {
  CosmewIpcHost,
  REMOTE_IPC_PROTOCOL_VERSION,
  serializeError,
  type RemoteBackendMessage,
  type RemoteClientMessage,
  type RemoteHostTransport,
} from '@cosmew/sdk';
import {sendOsDesktopNotification} from '../shared/desktop-notifier';
import {closeBackend, initializeBackend} from './host-lifecycle';
import {isProcessAlive} from './shared';

const PARENT_POLL_INTERVAL_MS = 500;

async function reportIpcStartupError(error: unknown): Promise<void> {
  process.exitCode = 1;
  const failure: RemoteBackendMessage = {
    type: 'startup-error',
    protocolVersion: REMOTE_IPC_PROTOCOL_VERSION,
    error: serializeError(error instanceof FutrynError ? error : new FutrynError('INVALID_INPUT')),
  };
  // Giữ kênh IPC mở cho tới khi tiến trình cha nhận được lỗi và đóng hoặc kill tiến trình con này.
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
  // Nếu tiến trình cha bị timeout hoặc biến mất, kênh IPC không được giữ tiến trình con này sống mãi.
  if (process.connected) process.disconnect?.();
}

function createProcessIpcTransport(
  messageListeners: Set<(message: RemoteClientMessage) => void>,
  disconnectListeners: Set<() => void>,
): RemoteHostTransport {
  return {
    send(message: RemoteBackendMessage) {
      if (typeof process.send === 'function') process.send(message);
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
}

function watchParentProcess(parentPid: number, onParentGone: () => void): ReturnType<typeof setInterval> | undefined {
  if (parentPid <= 1) return undefined;
  const interval = setInterval(() => {
    if (process.ppid !== parentPid || !isProcessAlive(parentPid)) onParentGone();
  }, PARENT_POLL_INTERVAL_MS);
  interval.unref?.();
  return interval;
}

/**
 * Chạy backend Cosmew qua Bun IPC với tiến trình cha.
 * Thoát gọn gàng khi tiến trình cha chết, ngắt kết nối hoặc yêu cầu tắt.
 */
export async function runBackendHost(argv: string[]): Promise<void> {
  if (typeof process.send !== 'function') {
    process.stderr.write('cosmew __backend requires a Bun IPC parent channel.\n');
    process.exitCode = 1;
    return;
  }
  const initialized = await initializeBackend(argv).catch(async error => {
    await reportIpcStartupError(error);
    return undefined;
  });
  if (!initialized) return;

  const messageListeners = new Set<(message: RemoteClientMessage) => void>();
  const disconnectListeners = new Set<() => void>();
  const onProcessMessage = (raw: unknown) => {
    if (!raw || typeof raw !== 'object' || !('type' in raw)) return;
    const message = raw as RemoteClientMessage;
    for (const listener of messageListeners) listener(message);
  };

  let shuttingDown = false;
  let resolveDone!: () => void;
  const done = new Promise<void>(resolvePromise => {
    resolveDone = resolvePromise;
  });
  let parentWatch: ReturnType<typeof setInterval> | undefined;
  let host!: CosmewIpcHost;

  const detachProcessListeners = () => {
    if (parentWatch) clearInterval(parentWatch);
    process.removeListener('message', onProcessMessage);
    process.removeListener('disconnect', onDisconnect);
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
  };
  const shutdown = async (exitCode: number) => {
    if (shuttingDown) return;
    shuttingDown = true;
    detachProcessListeners();
    try {
      await host.dispose();
    } finally {
      resolveDone();
      // Thoát tường minh để các timer/handle đã unref không thể giữ một backend mồ côi sống sót.
      queueMicrotask(() => process.exit(exitCode));
    }
  };
  const onDisconnect = () => {
    for (const listener of disconnectListeners) listener();
    void shutdown(0);
  };
  const onSignal = () => {
    void shutdown(0);
  };

  const transport = createProcessIpcTransport(messageListeners, disconnectListeners);
  host = new CosmewIpcHost(initialized.client, transport, {
    onBackgroundNotification: notification => void sendOsDesktopNotification(notification),
    onShutdown: async shutdownOpts => {
      await closeBackend(initialized, {ignoreDbCloseError: true, timeoutMs: shutdownOpts?.timeoutMs});
      if (shuttingDown) return;
      shuttingDown = true;
      detachProcessListeners();
      resolveDone();
      // Để host gửi `shutdown-ack` đồng bộ trước khi thoát.
      setTimeout(() => process.exit(0), 20).unref?.();
    },
  });

  process.on('message', onProcessMessage);
  process.once('disconnect', onDisconnect);
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  // Phòng ngừa tiến trình cha chết đột ngột (ví dụ SIGKILL) ngay cả khi sự kiện ngắt IPC bị trễ.
  parentWatch = watchParentProcess(process.ppid, onDisconnect);
  await done;
}
