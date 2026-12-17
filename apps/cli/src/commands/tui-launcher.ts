import {FutrynError} from '@cosmew/contracts';
import {resolve} from 'node:path';
import {permissionFlagsToCliArgs, resolvePermissionFlags} from '../bootstrap/permission-flags';
import type {Application} from '../bootstrap/startup';
import {runTuiWithBackendProcess as runRemoteTui, type BackendTuiOptions} from '../interactive-entry';
import {checkForUpdateQuietly, peekCachedUpdate} from '../updater/check';
import {runSelfUpdate} from '../updater/install';
import type {CliOptions} from './main-options';

function waitForBackgroundMcp(mcpConnect: Promise<unknown>, waitSignal?: AbortSignal): Promise<void> {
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
}

/**
 * TUI tương tác mở ngay lập tức trong lúc các MCP server của người dùng kết nối ngầm.
 * Tránh chặn alternate screen vì server từ xa chậm và tránh ghi stderr thô đè lên Ink.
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
  const client = app.createCosmewClient(
    resolve('.'),
    {},
    {
      deferWorkspaceDiscovery: true,
      waitForMcp: waitSignal => waitForBackgroundMcp(mcpConnect, waitSignal),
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

/**
 * TUI tương tác tách tiến trình mặc định (`COSMEW_BACKEND_PROCESS=0` để tắt; ADR 0129 §2.2).
 * Kết nối UI với backend workspace cục bộ hoặc tiến trình con Bun IPC độc lập.
 */
export async function runTuiWithBackendProcess(
  options: CliOptions,
  tuiOptions: Omit<BackendTuiOptions, 'permissionArgs'> = {},
): Promise<void> {
  return runRemoteTui({
    ...tuiOptions,
    permissionArgs: permissionFlagsToCliArgs(resolvePermissionFlags(options)),
    standalone: options.standalone === true,
  });
}
