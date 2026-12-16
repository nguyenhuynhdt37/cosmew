import {dirname} from 'node:path';
import {FutrynError} from '@cosmew/contracts';
import {CosmewIpcHost, createUnixSocketServer, ensurePrivateRunDirectory} from '@cosmew/sdk';
import {sendOsDesktopNotification} from '../shared/desktop-notifier';
import {closeBackend, initializeBackend, type InitializedBackend} from './host-lifecycle';
import {writeDaemonMetadata} from './shared';

function isClientBusy(client: InitializedBackend['client']): boolean {
  return (
    client.isSending() ||
    client.listPendingPermissions().length > 0 ||
    client.listPendingQuestions().length > 0 ||
    client.pendingPlanApproval() !== null ||
    client.goal()?.status === 'active' ||
    client.scheduledJobs().some(job => job.status === 'active' || job.status === 'running') ||
    client.backgroundTasks().some(task => task.status === 'running')
  );
}

function createIdleController(idleTimeoutMs: number, isBusy: () => boolean, onIdle: () => void) {
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let clients = 0;
  let stopping = false;

  const clear = () => {
    clearTimeout(idleTimer);
    idleTimer = undefined;
  };
  const checkIdle = () => {
    if (stopping || clients > 0 || isBusy()) {
      clear();
    } else {
      idleTimer ??= setTimeout(() => {
        idleTimer = undefined;
        if (!clients && !isBusy()) onIdle();
      }, idleTimeoutMs);
    }
  };

  return {
    checkIdle,
    setClients(count: number) {
      clients = count;
      checkIdle();
    },
    markStopping() {
      stopping = true;
      clear();
    },
    isStopping: () => stopping,
  };
}

export async function runDetachedBackend(argv: string[]): Promise<void> {
  // UI khởi chạy sẽ đóng pipe chẩn đoán khởi động ngay sau khi kết nối thành công.
  process.stderr.on('error', () => {});
  const initialized = await initializeBackend(argv);
  const {app, client, idleTimeoutMs, socket} = initialized;
  let removeMetadata: (() => void) | undefined;
  let server: Awaited<ReturnType<typeof createUnixSocketServer>> | undefined;
  let resolveDone!: () => void;
  let rejectDone!: (error: unknown) => void;
  const done = new Promise<void>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });

  const busy = () => isClientBusy(client);
  let host!: CosmewIpcHost;
  const stop = () => {
    if (idle.isStopping()) return;
    idle.markStopping();
    void host.dispose().catch(rejectDone);
  };
  const idle = createIdleController(idleTimeoutMs, busy, stop);

  host = new CosmewIpcHost(client, undefined, {
    detachOnDisconnect: true,
    redactPrompt: prompt => app.redactor.text(prompt),
    onBackgroundNotification: notification => void sendOsDesktopNotification(notification),
    onClientsChanged: count => idle.setClients(count),
    onSnapshotChanged: idle.checkIdle,
    isBusy: busy,
    onIdleProtocolMismatch: stop,
    onShutdown: async shutdownOpts => {
      idle.markStopping();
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
        if (idle.isStopping()) transport.close?.();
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
    idle.checkIdle();
    await done;
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
  // Daemon vẫn nắm giữ các tài nguyên backend ngay cả khi mọi client đã đóng.
  process.exit(0);
}
