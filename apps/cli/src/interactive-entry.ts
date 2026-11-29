import {resolve} from 'node:path';
import {spawnBackendProcess, type BackendProcessHandle} from './backend-host';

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
  // Spawn before importing the renderer/compiler. Both processes initialise concurrently.
  const backend = spawnBackendProcess({
    workspace: resolve('.'),
    permissionArgs: options.permissionArgs,
    connectMcp: true,
    signal: controller.signal,
  }).then(handle => {
    connected = handle;
    return handle;
  });
  const ready = backend.then(async handle => {
    const {client} = handle;
    if (options.account) await client.call('useAccount', options.account);
    if (options.model) await client.call('selectModel', options.model);
    let initialCommand = options.initialCommand;
    if (!initialCommand && options.continueLatest) {
      const latest = client.listSessions()[0];
      if (latest) initialCommand = `/resume ${latest.id}`;
    }
    return {client, initialCommand};
  });
  // Hold failures until the renderer is loaded, without an unhandled rejection.
  void ready.catch(() => {});
  const onSignal = () => {
    if (connected) void connected.close();
    else controller.abort();
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    await import('../../tui/src/solid/plugin');
    const {runPendingSolidTui} = await import('@cosmew/tui');
    await runPendingSolidTui(ready);
  } finally {
    if (!connected) controller.abort();
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    const handle = await backend.catch(() => undefined);
    await handle?.close();
  }
}
