import {resolve} from 'node:path';
import {CosmewError, readOptimizationFlags, type VerificationMode} from '@cosmew/contracts';
import type {DisplayMode, FutrynClient, RemoteCosmewClient} from '@cosmew/sdk';
import {spawnBackendProcess, type BackendProcessHandle, type SpawnBackendProcessOptions} from './backend-host';
import {connectOrSpawnDetachedBackend, type DetachedBackendHandle} from './backend-daemon';
import {checkForUpdateQuietly, runSelfUpdate} from './updater';

const BACKEND_SHUTDOWN_MS = 500;

export interface BackendTuiOptions {
  permissionArgs?: readonly string[];
  initialCommand?: string;
  account?: string;
  model?: string;
  verify?: VerificationMode;
  displayMode?: DisplayMode;
  continueLatest?: boolean;
  standalone?: boolean;
}

export async function applyLaunchVerification(
  client: FutrynClient | RemoteCosmewClient,
  mode: VerificationMode,
  initialCommand?: string,
): Promise<string | undefined> {
  // An override belongs to the active session. Resume before setting it when the launch selected a session.
  const resumeId = initialCommand?.startsWith('/resume ') ? initialCommand.slice('/resume '.length).trim() : '';
  if (resumeId && process.stdin.isTTY && process.stdout.isTTY) {
    if ('call' in client) await client.call('resumeSession', resumeId);
    else client.resumeSession(resumeId);
    initialCommand = undefined;
  }
  if ('call' in client) await client.call('setVerificationMode', mode);
  else client.setVerificationMode(mode);
  return initialCommand;
}

/** The parent owns only IPC + terminal UI; startup/composition stays in the child. */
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
    if (options.verify !== undefined)
      initialCommand = await applyLaunchVerification(client, options.verify, initialCommand);
    if (controller.signal.aborted) throw new CosmewError('CANCELLED');
    return {
      client,
      ...(options.displayMode ? {displayMode: options.displayMode} : {}),
      initialCommand,
      signal: controller.signal,
      detachOnExit: 'detached' in connected && connected.detached,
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
  // Import failures and connection failures are both observed. The acquired handle is closed below.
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
