import {resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {FutrynError} from '@cosmew/contracts';
import {killMcpChildren} from '@cosmew/mcp';
import {defaultStateDirectory} from '../shared/paths';
import {permissionFlagsToCliArgs} from '../bootstrap/permission-flags';
import {daemonPaths, DEFAULT_IDLE_TIMEOUT_MS, settleWithin} from './shared';

export const CHILD_SHUTDOWN_TIMEOUT_MS = 2_500;

function awaitWithAbort(work: Promise<unknown>, signal?: AbortSignal): Promise<void> {
  if (!signal) return work.then(() => undefined);
  if (signal.aborted) return Promise.reject(new FutrynError('CANCELLED'));
  return new Promise<void>((resolvePromise, rejectPromise) => {
    const onAbort = () => rejectPromise(new FutrynError('CANCELLED'));
    signal.addEventListener('abort', onAbort, {once: true});
    work.then(
      () => {
        signal.removeEventListener('abort', onAbort);
        resolvePromise();
      },
      error => {
        signal.removeEventListener('abort', onAbort);
        rejectPromise(error);
      },
    );
  });
}

export async function initializeBackend(argv: string[]) {
  const {PERMISSION_CLI_OPTIONS, resolvePermissionFlags, startup} = await import('../bootstrap/startup');
  const {closeApplication} = await import('../app/app-lifecycle');
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: false,
      strict: true,
      options: {
        workspace: {type: 'string'},
        'connect-mcp': {type: 'boolean'},
        socket: {type: 'string'},
        'idle-timeout-ms': {type: 'string'},
        ...PERMISSION_CLI_OPTIONS,
      },
    });
  } catch {
    throw new FutrynError('INVALID_INPUT');
  }

  const workspace = resolve(typeof parsed.values.workspace === 'string' ? parsed.values.workspace : '.');
  const connectMcp = parsed.values['connect-mcp'] === true;
  const socket = parsed.values.socket;
  const idleTimeoutMs = Number(parsed.values['idle-timeout-ms'] ?? DEFAULT_IDLE_TIMEOUT_MS);
  if (!Number.isSafeInteger(idleTimeoutMs) || idleTimeoutMs <= 0 || idleTimeoutMs > 2 ** 31 - 1) {
    throw new FutrynError('INVALID_INPUT');
  }
  const stateDirectory = defaultStateDirectory();
  const launchPermissions = resolvePermissionFlags(
    parsed.values as Record<string, string | string[] | boolean | undefined>,
  );
  if (socket) {
    const fingerprint = JSON.stringify(permissionFlagsToCliArgs(launchPermissions));
    if (socket !== daemonPaths(stateDirectory, workspace, fingerprint).socketPath)
      throw new FutrynError('INVALID_INPUT');
  }

  const app = startup(stateDirectory, {permissions: launchPermissions});
  try {
    await app.migrationCleanup;
    const mcpAbort = new AbortController();
    const mcpConnect = connectMcp ? app.connectMcp(mcpAbort.signal).catch(() => undefined) : Promise.resolve(undefined);
    const client = app.createFutrynClient(
      workspace,
      {},
      {
        deferWorkspaceDiscovery: true,
        ...(connectMcp ? {waitForMcp: signal => awaitWithAbort(mcpConnect, signal)} : {}),
      },
    );
    return {app, client, mcpAbort, mcpConnect, socket, idleTimeoutMs};
  } catch (error) {
    try {
      await closeApplication(app);
    } catch {
      // Tiến trình đang thoát. Giữ lại lỗi khởi động gốc nếu bước dọn dẹp cũng thất bại.
    }
    throw error;
  }
}

export type InitializedBackend = Awaited<ReturnType<typeof initializeBackend>>;

export async function closeBackend(
  {app, mcpAbort, mcpConnect}: InitializedBackend,
  options: {ignoreDbCloseError?: boolean; timeoutMs?: number} = {},
) {
  mcpAbort.abort();
  const requestedBudget =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.max(150, Math.floor(options.timeoutMs) - 150)
      : CHILD_SHUTDOWN_TIMEOUT_MS;
  const budgetMs = Math.min(CHILD_SHUTDOWN_TIMEOUT_MS, requestedBudget);
  try {
    await settleWithin(
      Promise.allSettled([mcpConnect, Promise.resolve().then(() => app.shutdownCommands())]),
      budgetMs,
    );
  } finally {
    // Thu dọn mọi tiến trình con/nhóm tiến trình MCP stdio cứng đầu còn sống vượt hạn mức tắt trước khi ack/thoát.
    killMcpChildren();
    if (options.ignoreDbCloseError) {
      try {
        app.db.close();
      } catch {
        /* Bỏ qua lỗi đóng hai lần khi tắt cưỡng bức. */
      }
    } else {
      app.db.close();
    }
  }
}
