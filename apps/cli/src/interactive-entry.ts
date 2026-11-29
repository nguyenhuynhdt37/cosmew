import {resolve} from 'node:path';
import {CosmewError} from '@cosmew/contracts';
import {spawnBackendProcess, type BackendProcessHandle} from './backend-host';

const FAILED_STARTUP_SHUTDOWN_MS = 500;

export interface BackendTuiOptions {
  permissionArgs?: readonly string[];
  initialCommand?: string;
  account?: string;
  model?: string;
  continueLatest?: boolean;
}

/** The parent owns only IPC + terminal UI; startup/composition stays in the child. */
export async function runTuiWithBackendProcess(options: BackendTuiOptions = {}): Promise<void> {
  const controller = new AbortController();
  let connected: BackendProcessHandle | undefined;
  let failed = true;
  const onSignal = () => controller.abort();
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  try {
    connected = await spawnBackendProcess({
      workspace: resolve('.'),
      permissionArgs: options.permissionArgs,
      connectMcp: true,
      signal: controller.signal,
    });
    const {client} = connected;
    if (options.account) await client.call('useAccount', options.account);
    if (options.model) await client.call('selectModel', options.model);
    let initialCommand = options.initialCommand;
    if (!initialCommand && options.continueLatest) {
      const latest = client.listSessions()[0];
      if (latest) initialCommand = `/resume ${latest.id}`;
    }
    if (controller.signal.aborted) throw new CosmewError('CANCELLED');
    const {runPendingSolidTui} = await import('@cosmew/tui');
    await runPendingSolidTui(Promise.resolve({client, initialCommand, signal: controller.signal}));
    failed = false;
  } catch (error) {
    throw controller.signal.aborted ? new CosmewError('CANCELLED') : error;
  } finally {
    try {
      await connected?.close(failed ? FAILED_STARTUP_SHUTDOWN_MS : undefined);
    } finally {
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
    }
  }
}
