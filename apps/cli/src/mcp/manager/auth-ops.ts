import {FutrynError, MCP_OAUTH_ISSUES} from '@cosmew/contracts';
import {McpOAuthError, type McpServerSpec} from '@cosmew/mcp';
import {changeServerEntry, existingServerContext} from './store';
import {usesGitHubPat, type McpManagerContext, type NamedAction, type NamedActionOutcome} from './types';
import {mcpEntries as object} from './values';

async function clearInlineAuthorization(ctx: McpManagerContext, name: string): Promise<void> {
  let previous: Record<string, unknown> | undefined;
  let next: Record<string, unknown> | undefined;
  changeServerEntry(ctx, name, entry => {
    if (!entry) throw new FutrynError('NOT_FOUND');
    previous = entry;
    next = {
      ...entry,
      headers: Object.fromEntries(
        Object.entries(object(entry.headers)).filter(([key]) => key.toLowerCase() !== 'authorization'),
      ),
    };
    return next;
  });
  await ctx.values.cleanup(name, previous, next);
}

async function setServerBearer(
  ctx: McpManagerContext,
  name: string,
  spec: McpServerSpec,
  ensureCurrent: () => void,
  bearer: string | null | undefined,
  expectedEndpoint: string | undefined,
  signal: AbortSignal | undefined,
): Promise<NamedActionOutcome> {
  if (spec.transport !== 'http') throw new FutrynError('UNSUPPORTED');
  if (expectedEndpoint !== undefined) {
    const endpoint = new URL(spec.url);
    if (endpoint.origin + endpoint.pathname !== expectedEndpoint) throw new FutrynError('POLICY');
  }
  if (bearer === undefined) throw new FutrynError('INVALID_INPUT');
  if (ctx.hub.snapshot().servers.some(server => server.name === name)) {
    await ctx.hub.setEnabled(name, false, signal);
  }
  signal?.throwIfAborted();
  ensureCurrent();
  if (bearer === null) await ctx.auth.clearBearer(spec.url);
  else await ctx.auth.setBearer(spec.url, bearer);
  ctx.loggedOut.delete(spec.url);
  ensureCurrent();
  if (spec.configurationOrigin !== 'plugin') await clearInlineAuthorization(ctx, name);
  ctx.options.onChange?.();
  await ctx.connect(signal);
  await ctx.hub.setEnabled(name, spec.enabled !== false, signal);
  return {message: bearer === null ? 'Stored bearer credential cleared.' : 'Bearer credential saved securely.'};
}

export async function loginServer(
  ctx: McpManagerContext,
  action: Extract<NamedAction, {type: 'login'}>,
  signal: AbortSignal | undefined,
): Promise<NamedActionOutcome> {
  const {name} = action;
  const {spec, ensureCurrent} = existingServerContext(ctx, name);
  const github = usesGitHubPat(spec);
  if (github && action.bearer === undefined) {
    throw new Error(`GitHub MCP requires a personal access token. Use cosmew mcp credentials ${name}.`);
  }
  if (!github && action.bearer !== undefined) throw new FutrynError('INVALID_INPUT');
  if (action.bearer !== undefined) {
    return setServerBearer(ctx, name, spec, ensureCurrent, action.bearer, undefined, signal);
  }
  if (spec.transport !== 'http') throw new FutrynError('UNSUPPORTED');
  ctx.oauthRequired.add(spec.url);
  await ctx.auth.login(spec.url, {signal});
  ensureCurrent();
  ctx.loggedOut.delete(spec.url);
  ctx.options.onChange?.();
  await ctx.connect(signal);
  await ctx.hub.setEnabled(name, spec.enabled !== false, signal);
  await ctx.hub.reconnect(name, signal);
  return {message: 'Sign-in completed.'};
}

export async function logoutServer(
  ctx: McpManagerContext,
  name: string,
  signal: AbortSignal | undefined,
): Promise<NamedActionOutcome> {
  const {saved, spec, ensureCurrent} = existingServerContext(ctx, name);
  if (spec.transport !== 'http') throw new FutrynError('UNSUPPORTED');
  for (const peer of saved.servers) {
    if (peer.transport === 'http' && peer.url === spec.url) await ctx.hub.setEnabled(peer.name, false, signal);
  }
  const logout = await ctx.auth.logout(spec.url);
  ensureCurrent();
  for (const peer of saved.servers) {
    if (peer.transport === 'http' && peer.url === spec.url && peer.configurationOrigin !== 'plugin') {
      await clearInlineAuthorization(ctx, peer.name);
    }
  }
  ctx.loggedOut.add(spec.url);
  ctx.oauthRequired.add(spec.url);
  ctx.options.onChange?.();
  return {
    logout,
    message: logout.remoteRevoked
      ? 'Local credentials cleared and remote access revoked.'
      : 'Local credentials cleared. Remote revocation was not confirmed.',
  };
}

export async function updateServerCredentials(
  ctx: McpManagerContext,
  action: Extract<NamedAction, {type: 'credentials'}>,
  signal: AbortSignal | undefined,
): Promise<NamedActionOutcome> {
  const {spec, ensureCurrent} = existingServerContext(ctx, action.name);
  return setServerBearer(ctx, action.name, spec, ensureCurrent, action.bearer, action.expectedEndpoint, signal);
}

export async function reconnectServer(
  ctx: McpManagerContext,
  name: string,
  signal: AbortSignal | undefined,
): Promise<NamedActionOutcome> {
  const {spec} = existingServerContext(ctx, name);
  if (spec.transport === 'http') ctx.loggedOut.delete(spec.url);
  await ctx.connect(signal);
  await ctx.hub.setEnabled(name, spec.enabled !== false, signal);
  await ctx.hub.reconnect(name, signal);
  return {message: 'Connection checked. Inspect status and diagnostics.'};
}

export function abortAllPendingLogins(ctx: McpManagerContext): void {
  for (const entry of ctx.loginControllers.values()) {
    entry.controller.abort();
  }
}

function resolveTargetHttpUrl(ctx: McpManagerContext, name: string, directUrl?: string): string | undefined {
  if (directUrl) return directUrl;
  try {
    const spec = ctx.read().servers.find(server => server.name === name);
    return spec?.transport === 'http' ? spec.url : undefined;
  } catch {
    /* Config problems are handled by the requested action. */
    return undefined;
  }
}

async function awaitPendingWaiters(waiters: readonly Promise<void>[], signal?: AbortSignal): Promise<void> {
  if (!signal) {
    await Promise.allSettled(waiters);
    return;
  }
  if (signal.aborted) throw new FutrynError('CANCELLED');
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => reject(new FutrynError('CANCELLED'));
    signal.addEventListener('abort', onAbort, {once: true});
    Promise.allSettled(waiters).then(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    });
  });
}

export async function abortPendingLogin(
  ctx: McpManagerContext,
  name: string,
  includeSameUrl: boolean,
  signal?: AbortSignal,
): Promise<void> {
  const waiters: Promise<void>[] = [];
  const direct = ctx.loginControllers.get(name);
  if (direct) {
    direct.controller.abort();
    waiters.push(direct.done);
  }
  if (includeSameUrl) {
    const targetUrl = resolveTargetHttpUrl(ctx, name, direct?.url);
    if (targetUrl) {
      for (const [peerName, entry] of ctx.loginControllers) {
        if (peerName !== name && entry.url === targetUrl) {
          entry.controller.abort();
          waiters.push(entry.done);
        }
      }
    }
  }
  if (waiters.length) await awaitPendingWaiters(waiters, signal);
}

export function mapMcpOperationError(
  ctx: McpManagerContext,
  action: NamedAction,
  error: unknown,
  signal: AbortSignal | undefined,
  loginController: AbortController | undefined,
): FutrynError {
  if (signal?.aborted || loginController?.signal.aborted) return new FutrynError('CANCELLED');
  if (error instanceof FutrynError) return error;
  if (error instanceof McpOAuthError) {
    const issue = new FutrynError('AUTH');
    if (error.issue === 'registration-failed' && error.registrationStatus === 403) {
      issue.message =
        'The OAuth provider refused to register Cosmew (HTTP 403). Check whether the provider supports Cosmew or requires client approval.';
      return issue;
    }
    issue.message =
      MCP_OAUTH_ISSUES[error.issue] +
      (action.type === 'login'
        ? ` If the provider supplies an API key or access token, use cosmew mcp credentials ${action.name}.`
        : '');
    return issue;
  }
  const safe = new FutrynError('INVALID_INPUT');
  safe.message = ctx.options
    .redact(error instanceof Error ? error.message : 'MCP operation failed.')
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .slice(0, 300);
  return safe;
}
