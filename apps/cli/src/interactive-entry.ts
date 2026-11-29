import {resolve} from 'node:path';
import {CosmewError} from '@cosmew/contracts';
import {spawnBackendProcess, type BackendProcessHandle} from './backend-host';

const BACKEND_SHUTDOWN_MS = 500;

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
  } catch (error) {
    throw controller.signal.aborted ? new CosmewError('CANCELLED') : error;
  } finally {
    try {
      await connected?.close(BACKEND_SHUTDOWN_MS);
    } finally {
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
    }
  }
}
