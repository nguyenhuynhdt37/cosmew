import {randomBytes} from 'node:crypto';
import {FutrynError, type WorkspaceDiffBase} from '@cosmew/contracts';
import {readBoundedJsonBody, readOptionalBoundedJsonBody, verifyBearerToken} from '../security';
import {boundDiffReport, loadWorkspaceDiff, sanitizeTitle, serializeSessionMessages} from '../serializers';
import {
  DIFF_BASES,
  MAX_BODY_BYTES,
  MAX_SESSION_COOKIES,
  WEB_SESSION_COOKIE_NAME,
  type WebCompanionContext,
} from '../types';
import {decodeRouteId, readGuardedJsonBody, requireJsonContentType} from './helpers';

export async function handlePostAuthSession(ctx: WebCompanionContext, req: Request): Promise<Response> {
  if (!verifyBearerToken(req.headers.get('authorization'), ctx.token)) {
    return ctx.jsonError(401, 'Unauthorized', {'WWW-Authenticate': 'Bearer realm="cosmew-web"'});
  }
  await readOptionalBoundedJsonBody(req, MAX_BODY_BYTES);
  const cookieToken = randomBytes(32).toString('hex');
  ctx.app.redactor.register(cookieToken);
  ctx.activeSessionCookies.add(cookieToken);
  if (ctx.activeSessionCookies.size > MAX_SESSION_COOKIES) {
    const oldest = ctx.activeSessionCookies.values().next().value;
    if (oldest) ctx.activeSessionCookies.delete(oldest);
  }
  return ctx.jsonResponse(
    200,
    {authenticated: true},
    {'Set-Cookie': `${WEB_SESSION_COOKIE_NAME}=${cookieToken}; HttpOnly; SameSite=Strict; Path=/`},
  );
}

export async function handlePostAuthLogout(
  ctx: WebCompanionContext,
  req: Request,
  matchedCookie: string | null,
): Promise<Response> {
  await readOptionalBoundedJsonBody(req, MAX_BODY_BYTES);
  if (matchedCookie) ctx.activeSessionCookies.delete(matchedCookie);
  return ctx.jsonResponse(
    200,
    {authenticated: false},
    {'Set-Cookie': `${WEB_SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`},
  );
}

export function handleGetStatus(ctx: WebCompanionContext): Response {
  return ctx.jsonResponse(200, ctx.buildStatus());
}

export function handleGetSessions(ctx: WebCompanionContext): Response {
  const sessions = ctx.client
    .listSessions()
    .slice(0, 100)
    .map(session => ({
      id: session.id,
      title: session.title,
      messageCount: session.messageCount,
      lastState: session.lastState,
      preview: session.preview,
      modelId: session.selection.modelId,
    }));
  return ctx.jsonResponse(200, {
    activeSessionId: ctx.client.activeSession()?.id ?? null,
    sessions,
  });
}

function createNewSession(ctx: WebCompanionContext): Response {
  try {
    const created = ctx.client.createSession();
    ctx.enforceSafeMode();
    const status = ctx.buildStatus();
    ctx.broadcast('status', status);
    return ctx.jsonResponse(201, {sessionId: created.id, status});
  } catch (error) {
    if (error instanceof FutrynError && ['AUTH', 'NOT_FOUND', 'POLICY'].includes(error.code)) {
      return ctx.jsonError(400, 'No active account or model selected. Run cosmew and /login first.');
    }
    return ctx.jsonError(500, 'Could not create a new session.');
  }
}

function openExistingSession(ctx: WebCompanionContext, rawSessionId: unknown): Response {
  if (typeof rawSessionId !== 'string' || !rawSessionId.trim() || rawSessionId.length > 128) {
    return ctx.jsonError(400, 'Expected a valid sessionId');
  }
  try {
    ctx.client.resumeSession(rawSessionId);
    ctx.enforceSafeMode();
    const status = ctx.buildStatus();
    ctx.broadcast('status', status);
    return ctx.jsonResponse(200, {sessionId: rawSessionId, status});
  } catch (error) {
    if (error instanceof FutrynError) {
      if (error.code === 'NOT_FOUND') return ctx.jsonError(404, 'Session not found');
      if (error.code === 'POLICY') return ctx.jsonError(403, error.message);
    }
    return ctx.jsonError(400, 'Could not open the requested session');
  }
}

export async function handlePostSessions(ctx: WebCompanionContext, req: Request): Promise<Response> {
  const parsed = await readGuardedJsonBody(ctx, req, {
    busyMessage: 'A turn is currently running. Cancel it before switching sessions.',
  });
  if (!parsed.ok) return parsed.response;

  if (parsed.body.action === 'new') return createNewSession(ctx);
  if (parsed.body.action === 'open') return openExistingSession(ctx, parsed.body.sessionId);
  return ctx.jsonError(400, 'action must be "new" or "open"');
}

async function applySessionRename(
  ctx: WebCompanionContext,
  sessionId: string,
  cleanedTitle: string,
): Promise<Response> {
  ctx.state.opInFlight = true;
  try {
    let updatedTitle: string;
    if (ctx.client.activeSession()?.id === sessionId) {
      updatedTitle = await ctx.client.renameCurrentSession(cleanedTitle, ctx.lifecycle.signal);
    } else {
      const record = ctx.client.getSession(sessionId);
      if (!record || !ctx.app.conversations.rename(sessionId, cleanedTitle)) {
        return ctx.jsonError(404, 'Session not found');
      }
      updatedTitle = cleanedTitle;
    }
    const status = ctx.buildStatus();
    ctx.broadcast('status', status);
    return ctx.jsonResponse(200, {sessionId, title: updatedTitle, status});
  } catch (error) {
    if (error instanceof FutrynError) {
      if (error.code === 'NOT_FOUND') return ctx.jsonError(404, 'Session not found');
      if (error.code === 'INVALID_INPUT') return ctx.jsonError(400, 'Invalid session title');
      if (error.code === 'POLICY') return ctx.jsonError(409, error.message);
    }
    return ctx.jsonError(500, 'Could not rename session');
  } finally {
    ctx.state.opInFlight = false;
  }
}

export async function handlePatchSession(ctx: WebCompanionContext, req: Request, rawId: string): Promise<Response> {
  const contentTypeErr = requireJsonContentType(ctx, req);
  if (contentTypeErr) return contentTypeErr;
  const sessionId = decodeRouteId(ctx, rawId, 'Invalid session ID', 128);
  if (sessionId instanceof Response) return sessionId;

  if (ctx.state.closing) return ctx.jsonError(503, 'Server is shutting down');
  if (ctx.isBusy()) return ctx.jsonError(409, 'Cannot rename a session while a turn is running');

  const body = await readBoundedJsonBody(req, MAX_BODY_BYTES);
  if (ctx.state.closing) return ctx.jsonError(503, 'Server is shutting down');
  if (ctx.isBusy()) return ctx.jsonError(409, 'Cannot rename a session while a turn is running');

  if (typeof body.title !== 'string') return ctx.jsonError(400, 'Expected string field "title"');
  const cleanedTitle = sanitizeTitle(body.title, ctx.redact);
  if (!cleanedTitle) return ctx.jsonError(400, 'Session title must not be empty');

  return applySessionRename(ctx, sessionId, cleanedTitle);
}

export function handleDeleteSession(ctx: WebCompanionContext, rawId: string): Response {
  const sessionId = decodeRouteId(ctx, rawId, 'Invalid session ID', 128);
  if (sessionId instanceof Response) return sessionId;

  if (ctx.state.closing) return ctx.jsonError(503, 'Server is shutting down');
  if (
    ctx.state.turnStarting ||
    ctx.state.opInFlight ||
    (ctx.client.activeSession()?.id === sessionId && ctx.isBusy())
  ) {
    return ctx.jsonError(409, 'Cannot delete a session while a turn is running');
  }
  try {
    const deleted = ctx.client.deleteSession(sessionId);
    if (!deleted) return ctx.jsonError(404, 'Session not found');
    const status = ctx.buildStatus();
    ctx.broadcast('status', status);
    return ctx.jsonResponse(200, {deleted: true, sessionId, status});
  } catch (error) {
    if (error instanceof FutrynError && error.code === 'POLICY') {
      return ctx.jsonError(409, error.message);
    }
    return ctx.jsonError(404, 'Session not found');
  }
}

export function handleGetSessionMessages(ctx: WebCompanionContext, rawId: string): Response {
  const sessionId = decodeRouteId(ctx, rawId, 'Invalid session ID', 128);
  if (sessionId instanceof Response) return sessionId;

  try {
    const record = ctx.client.getSession(sessionId);
    if (!record) return ctx.jsonError(404, 'Session not found');
    const {messages, truncated} = serializeSessionMessages(record);
    return ctx.jsonResponse(200, {
      sessionId: record.id,
      title: record.title,
      messages,
      ...(truncated ? {truncated: true} : {}),
    });
  } catch (error) {
    if (error instanceof FutrynError && error.code === 'POLICY') return ctx.jsonError(403, error.message);
    return ctx.jsonError(404, 'Session not found');
  }
}

export async function handleGetDiff(ctx: WebCompanionContext, url: URL): Promise<Response> {
  const baseParam = url.searchParams.get('base');
  let requestedBase: WorkspaceDiffBase | undefined;
  if (baseParam !== null) {
    if (!DIFF_BASES.has(baseParam as WorkspaceDiffBase)) {
      return ctx.jsonError(400, 'base must be one of: session, uncommitted, branch');
    }
    requestedBase = baseParam as WorkspaceDiffBase;
  }
  try {
    const report = await loadWorkspaceDiff(ctx.client, requestedBase);
    return ctx.jsonResponse(200, boundDiffReport(report));
  } catch {
    return ctx.jsonError(500, 'Failed to compute workspace diff');
  }
}
