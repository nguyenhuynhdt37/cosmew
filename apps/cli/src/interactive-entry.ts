import {resolve} from 'node:path';
import {CosmewError, type VerificationMode} from '@cosmew/contracts';
import type {FutrynClient, RemoteCosmewClient} from '@cosmew/sdk';
import {spawnBackendProcess, type BackendProcessHandle} from './backend-host';

const BACKEND_SHUTDOWN_MS = 500;

export interface BackendTuiOptions {
  permissionArgs?: readonly string[];
  initialCommand?: string;
  account?: string;
  model?: string;
  verify?: VerificationMode;
  continueLatest?: boolean;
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
    if (options.verify !== undefined)
      initialCommand = await applyLaunchVerification(client, options.verify, initialCommand);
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
