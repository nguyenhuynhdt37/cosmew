import {resolve} from 'node:path';
import {FutrynError} from '@cosmew/contracts';
import {permissionFlagsToCliArgs, resolvePermissionFlags} from '../../bootstrap/permission-flags';
import type {Application} from '../../bootstrap/startup';
import {runTuiWithBackendProcess as runRemoteTui, type BackendTuiOptions} from '../../interactive-entry';
import {checkForUpdateQuietly, peekCachedUpdate, runSelfUpdate} from '../../updater';
import type {CliOptions} from './main-options';

/**
 * Interactive TUI opens immediately while user MCP servers connect in the background.
 * Avoids blocking the alternate screen on slow remote servers and avoids writing raw stderr over Ink.
 */
export async function runTuiWithBackgroundMcp(
  app: Application,
  signal: AbortSignal,
  options: Omit<BackendTuiOptions, 'permissionArgs'> = {},
): Promise<void> {
  const mcpAbort = new AbortController();
  const abortMcp = () => mcpAbort.abort();
  signal.addEventListener('abort', abortMcp, {once: true});
  const mcpConnect = app.connectMcp(mcpAbort.signal).catch(() => undefined);
  const client = app.createFutrynClient(
    resolve('.'),
    {},
    {
      deferWorkspaceDiscovery: true,
      waitForMcp: waitSignal => {
        if (!waitSignal) return mcpConnect.then(() => undefined);
        if (waitSignal.aborted) return Promise.reject(new FutrynError('CANCELLED'));
        return new Promise<void>((resolveWait, rejectWait) => {
          const onAbort = () => rejectWait(new FutrynError('CANCELLED'));
          waitSignal.addEventListener('abort', onAbort, {once: true});
          mcpConnect.then(
            () => {
              waitSignal.removeEventListener('abort', onAbort);
              resolveWait();
            },
            error => {
              waitSignal.removeEventListener('abort', onAbort);
              rejectWait(error);
            },
          );
        });
      },
    },
  );
  if (options.account) client.useAccount(options.account);
  if (options.model) client.selectModel(options.model);
  let initialCommand = options.initialCommand;
  if (!initialCommand && options.continueLatest) {
    const latest = client.listSessions()[0];
    if (latest) initialCommand = `/resume ${latest.id}`;
  }
  try {
    const {runInteractiveTui} = await import('@cosmew/tui');
    await runInteractiveTui({
      client,
      ...(options.displayMode ? {displayMode: options.displayMode} : {}),
      initialCommand,
      initialUpdateCheck: peekCachedUpdate(),
      checkForUpdate: opts => checkForUpdateQuietly({force: opts?.force, signal: opts?.signal}),
      runUpdate: opts =>
        runSelfUpdate({
          targetVersion: opts?.targetVersion,
          force: opts?.force,
          signal: opts?.signal,
        }),
    });
  } finally {
    mcpAbort.abort();
    signal.removeEventListener('abort', abortMcp);
    await mcpConnect;
  }
}

function permissionCliArgs(options: CliOptions): string[] {
  return permissionFlagsToCliArgs(resolvePermissionFlags(options));
}

/**
 * Default split-process interactive TUI (`COSMEW_BACKEND_PROCESS=0` opts out; ADR 0129 §2.2).
 * Connects the UI to the local workspace backend or to a standalone Bun IPC child.
 */
export async function runTuiWithBackendProcess(
  options: CliOptions,
  tuiOptions: Omit<BackendTuiOptions, 'permissionArgs'> = {},
): Promise<void> {
  return runRemoteTui({
    ...tuiOptions,
    permissionArgs: permissionCliArgs(options),
    standalone: options.standalone === true,
  });
}
