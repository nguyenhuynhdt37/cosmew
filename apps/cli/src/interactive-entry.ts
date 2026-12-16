import {CosmewError, readOptimizationFlags} from '@cosmew/contracts';
import type {DisplayMode} from '@cosmew/sdk';
import {resolve} from 'node:path';
import {connectOrSpawnDetachedBackend, type DetachedBackendHandle} from './backend/daemon';
import {spawnBackendProcess, type BackendProcessHandle, type SpawnBackendProcessOptions} from './backend/main';
import {checkForUpdateQuietly, peekCachedUpdate} from './updater/check';
import {runSelfUpdate} from './updater/install';

const BACKEND_SHUTDOWN_MS = 900;

export interface BackendTuiOptions {
  permissionArgs?: readonly string[];
  initialCommand?: string;
  account?: string;
  model?: string;
  displayMode?: DisplayMode;
  continueLatest?: boolean;
  standalone?: boolean;
}

/** Tiến trình cha chỉ quản lý IPC + giao diện terminal; quá trình khởi động/lắp ráp nằm ở tiến trình con. */
export async function runTuiWithBackendProcess(options: BackendTuiOptions = {}): Promise<void> {
  const controller = new AbortController();
  const connect: (options: SpawnBackendProcessOptions) => Promise<BackendProcessHandle | DetachedBackendHandle> =
    options.standalone || process.env.COSMEW_STANDALONE === '1' || process.platform === 'win32'
      ? spawnBackendProcess
      : connectOrSpawnDetachedBackend;
  let connected: Awaited<ReturnType<typeof connect>> | undefined;
  let hangup = false;
  const onSignal = () => controller.abort();
  const onHangup = () => {
    hangup = true;
    controller.abort();
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  process.on('SIGHUP', onHangup);
  const prepare = async () => {
    connected = await connect({
      workspace: resolve('.'),
      permissionArgs: options.permissionArgs,
      connectMcp: true,
      signal: controller.signal,
    });
    const {client} = connected;
    if (options.account) await client.call('useAccount', options.account);
    if (options.model) await client.call('selectModel', options.model);
    let initialCommand = options.initialCommand;
    if (!initialCommand && options.continueLatest && !client.activeSession()) {
      const latest = client.listSessions()[0];
      if (latest) initialCommand = `/resume ${latest.id}`;
    }
    if (controller.signal.aborted) throw new CosmewError('CANCELLED');
    return {
      client,
      ...(options.displayMode ? {displayMode: options.displayMode} : {}),
      initialCommand,
      signal: controller.signal,
      detachOnExit: 'detached' in connected && connected.detached,
      initialUpdateCheck: peekCachedUpdate(),
      checkForUpdate: (opts?: {force?: boolean; signal?: AbortSignal}) =>
        checkForUpdateQuietly({force: opts?.force, signal: opts?.signal}),
      runUpdate: (opts?: {targetVersion?: string; force?: boolean; signal?: AbortSignal}) =>
        runSelfUpdate({
          targetVersion: opts?.targetVersion,
          force: opts?.force,
          signal: opts?.signal,
        }),
    };
  };
  const runtime = readOptimizationFlags().runtime;
  const ready = prepare();
  // Cả lỗi import lẫn lỗi kết nối đều được ghi nhận. Handle đã lấy sẽ được đóng ở bên dưới.
  void ready.catch(() => {});
  try {
    if (!runtime) await ready;
    const {runPendingSolidTui} = await import('@cosmew/tui');
    await runPendingSolidTui(ready);
  } catch (error) {
    if (controller.signal.aborted) throw new CosmewError('CANCELLED');
    if (
      error instanceof CosmewError &&
      'remoteCode' in error &&
      (error.remoteCode === 'PROTOCOL_MISMATCH' || error.remoteCode === 'REMOTE_DISCONNECTED')
    ) {
      process.stderr.write(error.message + '\n');
    }
    throw error;
  } finally {
    try {
      await ready.catch(() => {});
      if (connected && 'detached' in connected && (hangup || controller.signal.aborted)) connected.detach();
      else await connected?.close(BACKEND_SHUTDOWN_MS);
    } finally {
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
      process.off('SIGHUP', onHangup);
    }
  }
}
