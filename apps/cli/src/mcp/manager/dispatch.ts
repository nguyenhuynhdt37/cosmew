import {FutrynError, validMcpServerName, type McpManagementAction, type McpManagementResult} from '@cosmew/contracts';
import {parseMcpConfig, type McpOAuthService, type McpServerSpec} from '@cosmew/mcp';
import type {FileMcpSettings} from '@cosmew/persistence';
import {
  abortPendingLogin,
  loginServer,
  logoutServer,
  mapMcpOperationError,
  reconnectServer,
  updateServerCredentials,
} from './auth-ops';
import {installManagedServer, rollbackManagedServer, updateManagedServer} from './managed-ops';
import {removeServer, setServerEnabled, updateServerValues, upsertServer} from './server-ops';
import {buildMcpSnapshot, runMcpQueryAction} from './snapshot';
import {mergeExtraMcpSpecs} from './store';
import {
  usesGitHubPat,
  type ActionFor,
  type McpManagerContext,
  type McpManagerOptions,
  type NamedAction,
  type NamedActionOutcome,
} from './types';

type NamedActionHandlers = {
  [K in NamedAction['type']]: (
    ctx: McpManagerContext,
    action: ActionFor<NamedAction, K>,
    signal: AbortSignal | undefined,
  ) => Promise<NamedActionOutcome>;
};

const NAMED_ACTION_HANDLERS: NamedActionHandlers = {
  add: (ctx, action, signal) => upsertServer(ctx, action, signal),
  edit: (ctx, action, signal) => upsertServer(ctx, action, signal),
  install: (ctx, action, signal) => installManagedServer(ctx, action, signal),
  'set-env': (ctx, action, signal) => updateServerValues(ctx, action, signal),
  'set-headers': (ctx, action, signal) => updateServerValues(ctx, action, signal),
  'secure-env': (ctx, action, signal) => updateServerValues(ctx, action, signal),
  remove: (ctx, action, signal) => removeServer(ctx, action.name, signal),
  enable: (ctx, action, signal) => setServerEnabled(ctx, action.name, true, signal),
  disable: (ctx, action, signal) => setServerEnabled(ctx, action.name, false, signal),
  update: (ctx, action, signal) => updateManagedServer(ctx, action, signal),
  rollback: (ctx, action, signal) => rollbackManagedServer(ctx, action.name, signal),
  login: (ctx, action, signal) => loginServer(ctx, action, signal),
  logout: (ctx, action, signal) => logoutServer(ctx, action.name, signal),
  credentials: (ctx, action, signal) => updateServerCredentials(ctx, action, signal),
  reconnect: (ctx, action, signal) => reconnectServer(ctx, action.name, signal),
  doctor: (ctx, action, signal) => reconnectServer(ctx, action.name, signal),
};

export function loadInitialMcpConfig(
  store: FileMcpSettings,
  options: McpManagerOptions,
): {specs: McpServerSpec[]; problems: string[]} {
  try {
    const parsed = parseMcpConfig(JSON.stringify(store.read().document));
    return {specs: mergeExtraMcpSpecs(parsed.servers, options.extraSpecs), problems: parsed.problems};
  } catch {
    return {specs: [], problems: ['MCP user configuration could not be read.']};
  }
}

export function createHubAuthProvider(auth: McpOAuthService) {
  return (spec: Extract<McpServerSpec, {transport: 'http'}>) => {
    if (usesGitHubPat(spec)) return undefined;
    const url = new URL(spec.url);
    return url.protocol === 'https:' || ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
      ? auth.getProvider(spec.url)
      : undefined;
  };
}

function startLoginTracking(ctx: McpManagerContext, name: string): {controller: AbortController; release: () => void} {
  const controller = new AbortController();
  let releaseLoginTracking: (() => void) | undefined;
  const done = new Promise<void>(resolve => {
    releaseLoginTracking = resolve;
  });
  let url = '';
  try {
    const spec = ctx.read().servers.find(server => server.name === name);
    if (spec?.transport === 'http') url = spec.url;
  } catch {
    /* Config problems are handled by loginServer. */
  }
  ctx.loginControllers.set(name, {controller, url, done});
  return {
    controller,
    release: () => {
      const current = ctx.loginControllers.get(name);
      if (current?.controller === controller) ctx.loginControllers.delete(name);
      releaseLoginTracking?.();
    },
  };
}

export async function performMcpAction(
  ctx: McpManagerContext,
  action: McpManagementAction,
  signal: AbortSignal | undefined,
  workspace: string,
): Promise<McpManagementResult> {
  if (signal?.aborted) throw new FutrynError('CANCELLED');
  if (
    action.type === 'parse' ||
    action.type === 'import-scan' ||
    action.type === 'search' ||
    action.type === 'recommended'
  ) {
    return runMcpQueryAction(ctx, action, signal, workspace);
  }
  const {name} = action;
  if (!validMcpServerName(name)) throw new FutrynError('INVALID_INPUT');
  if (
    action.type === 'disable' ||
    action.type === 'remove' ||
    action.type === 'logout' ||
    action.type === 'credentials'
  ) {
    await abortPendingLogin(ctx, name, action.type === 'logout', signal);
  }
  if (ctx.changing.has(name)) throw new FutrynError('RUNTIME_UNAVAILABLE');
  const loginTrack = action.type === 'login' ? startLoginTracking(ctx, name) : undefined;
  ctx.changing.add(name);
  const effectiveSignal =
    loginTrack && signal
      ? AbortSignal.any([signal, loginTrack.controller.signal])
      : (loginTrack?.controller.signal ?? signal);
  try {
    const handle = NAMED_ACTION_HANDLERS[action.type] as (
      ctx: McpManagerContext,
      action: NamedAction,
      signal: AbortSignal | undefined,
    ) => Promise<NamedActionOutcome>;
    const outcome = await handle(ctx, action, effectiveSignal);
    return {
      snapshot: await buildMcpSnapshot(ctx),
      ...(outcome.message ? {message: outcome.message} : {}),
      ...(outcome.logout ? {logout: outcome.logout} : {}),
    };
  } catch (error) {
    throw mapMcpOperationError(ctx, action, error, signal, loginTrack?.controller);
  } finally {
    ctx.changing.delete(name);
    loginTrack?.release();
  }
}
