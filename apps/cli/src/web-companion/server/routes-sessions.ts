import {randomBytes} from 'node:crypto';
import {FutrynError, type WorkspaceDiffBase} from '@cosmew/contracts';
import {isJsonContentType, readBoundedJsonBody, readOptionalBoundedJsonBody, verifyBearerToken} from './security';
import {boundDiffReport, loadWorkspaceDiff, sanitizeTitle, serializeSessionMessages} from './serializers';
import {
  DIFF_BASES,
  MAX_BODY_BYTES,
  MAX_SESSION_COOKIES,
  WEB_SESSION_COOKIE_NAME,
  type WebCompanionContext,
} from './types';

export interface SessionRoutes {
  handlePostAuthSession(req: Request): Promise<Response>;
  handlePostAuthLogout(req: Request, matchedCookie: string | null): Promise<Response>;
  handleGetStatus(): Response;
  handleGetSessions(): Response;
  handlePostSessions(req: Request): Promise<Response>;
  handlePatchSession(req: Request, rawId: string): Promise<Response>;
  handleDeleteSession(rawId: string): Response;
  handleGetSessionMessages(rawId: string): Response;
  handleGetDiff(url: URL): Promise<Response>;
}

export function createSessionRoutes(ctx: WebCompanionContext): SessionRoutes {
  const {app, client, activeSessionCookies, state, redact, isBusy, enforceSafeMode, buildStatus, broadcast} = ctx;
  const {jsonResponse, jsonError} = ctx;

  const handlePostAuthSession = async (req: Request): Promise<Response> => {
    if (!verifyBearerToken(req.headers.get('authorization'), ctx.token)) {
      return jsonError(401, 'Unauthorized', {'WWW-Authenticate': 'Bearer realm="cosmew-web"'});
    }
    await readOptionalBoundedJsonBody(req, MAX_BODY_BYTES);
    const cookieToken = randomBytes(32).toString('hex');
    app.redactor.register(cookieToken);
    activeSessionCookies.add(cookieToken);
    if (activeSessionCookies.size > MAX_SESSION_COOKIES) {
      const oldest = activeSessionCookies.values().next().value;
      if (oldest) activeSessionCookies.delete(oldest);
    }
    return jsonResponse(
      200,
      {authenticated: true},
      {'Set-Cookie': `${WEB_SESSION_COOKIE_NAME}=${cookieToken}; HttpOnly; SameSite=Strict; Path=/`},
    );
  };

  const handlePostAuthLogout = async (req: Request, matchedCookie: string | null): Promise<Response> => {
    await readOptionalBoundedJsonBody(req, MAX_BODY_BYTES);
    if (matchedCookie) activeSessionCookies.delete(matchedCookie);
    return jsonResponse(
      200,
      {authenticated: false},
      {'Set-Cookie': `${WEB_SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`},
    );
  };

  const handleGetStatus = () => jsonResponse(200, buildStatus());

  const handleGetSessions = () => {
    const sessions = client
      .listSessions()
      .slice(0, 100)
      .map(s => ({
        id: s.id,
        title: s.title,
        messageCount: s.messageCount,
        lastState: s.lastState,
        preview: s.preview,
        modelId: s.selection.modelId,
      }));
    return jsonResponse(200, {
      activeSessionId: client.activeSession()?.id ?? null,
      sessions,
    });
  };

  const handlePostSessions = async (req: Request): Promise<Response> => {
    if (!isJsonContentType(req.headers.get('content-type'))) {
      return jsonError(415, 'Content-Type must be application/json');
    }
    if (state.closing) return jsonError(503, 'Server is shutting down');
    if (isBusy()) {
      return jsonError(409, 'A turn is currently running. Cancel it before switching sessions.');
    }
    const body = await readBoundedJsonBody(req, MAX_BODY_BYTES);
    // Re-check synchronously after awaiting body to eliminate TOCTOU races.
    if (state.closing) return jsonError(503, 'Server is shutting down');
    if (isBusy()) {
      return jsonError(409, 'A turn is currently running. Cancel it before switching sessions.');
    }
    const action = body.action;
    if (action === 'new') {
      try {
        const created = client.createSession();
        enforceSafeMode();
        const status = buildStatus();
        broadcast('status', status);
        return jsonResponse(201, {sessionId: created.id, status});
      } catch (error) {
        if (error instanceof FutrynError && ['AUTH', 'NOT_FOUND', 'POLICY'].includes(error.code)) {
          return jsonError(400, 'No active account or model selected. Run cosmew and /login first.');
        }
        return jsonError(500, 'Could not create a new session.');
      }
    }
    if (action === 'open') {
      const sessionId = body.sessionId;
      if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 128) {
        return jsonError(400, 'Expected a valid sessionId');
      }
      try {
        client.resumeSession(sessionId);
        enforceSafeMode();
        const status = buildStatus();
        broadcast('status', status);
        return jsonResponse(200, {sessionId, status});
      } catch (error) {
        if (error instanceof FutrynError) {
          if (error.code === 'NOT_FOUND') return jsonError(404, 'Session not found');
          if (error.code === 'POLICY') return jsonError(403, error.message);
        }
        return jsonError(400, 'Could not open the requested session');
      }
    }
    return jsonError(400, 'action must be "new" or "open"');
  };

  const handlePatchSession = async (req: Request, rawId: string): Promise<Response> => {
    if (!isJsonContentType(req.headers.get('content-type'))) {
      return jsonError(415, 'Content-Type must be application/json');
    }
    let sessionId: string;
    try {
      sessionId = decodeURIComponent(rawId);
    } catch {
      return jsonError(400, 'Invalid session ID');
    }
    if (!sessionId || sessionId.length > 128) return jsonError(400, 'Invalid session ID');
    if (state.closing) return jsonError(503, 'Server is shutting down');
    if (isBusy()) return jsonError(409, 'Cannot rename a session while a turn is running');

    const body = await readBoundedJsonBody(req, MAX_BODY_BYTES);
    if (state.closing) return jsonError(503, 'Server is shutting down');
    if (isBusy()) return jsonError(409, 'Cannot rename a session while a turn is running');

    if (typeof body.title !== 'string') return jsonError(400, 'Expected string field "title"');
    const cleanedTitle = sanitizeTitle(body.title, redact);
    if (!cleanedTitle) return jsonError(400, 'Session title must not be empty');

    state.opInFlight = true;
    try {
      let updatedTitle: string;
      if (client.activeSession()?.id === sessionId) {
        updatedTitle = await client.renameCurrentSession(cleanedTitle, ctx.lifecycle.signal);
      } else {
        const record = client.getSession(sessionId);
        if (!record) return jsonError(404, 'Session not found');
        if (!app.conversations.rename(sessionId, cleanedTitle)) {
          return jsonError(404, 'Session not found');
        }
        updatedTitle = cleanedTitle;
      }
      const status = buildStatus();
      broadcast('status', status);
      return jsonResponse(200, {sessionId, title: updatedTitle, status});
    } catch (error) {
      if (error instanceof FutrynError) {
        if (error.code === 'NOT_FOUND') return jsonError(404, 'Session not found');
        if (error.code === 'INVALID_INPUT') return jsonError(400, 'Invalid session title');
        if (error.code === 'POLICY') return jsonError(409, error.message);
      }
      return jsonError(500, 'Could not rename session');
    } finally {
      state.opInFlight = false;
    }
  };

  const handleDeleteSession = (rawId: string): Response => {
    let sessionId: string;
    try {
      sessionId = decodeURIComponent(rawId);
    } catch {
      return jsonError(400, 'Invalid session ID');
    }
    if (!sessionId || sessionId.length > 128) return jsonError(400, 'Invalid session ID');
    if (state.closing) return jsonError(503, 'Server is shutting down');
    if (state.turnStarting || state.opInFlight || (client.activeSession()?.id === sessionId && isBusy())) {
      return jsonError(409, 'Cannot delete a session while a turn is running');
    }
    try {
      const deleted = client.deleteSession(sessionId);
      if (!deleted) return jsonError(404, 'Session not found');
      const status = buildStatus();
      broadcast('status', status);
      return jsonResponse(200, {deleted: true, sessionId, status});
    } catch (error) {
      if (error instanceof FutrynError && error.code === 'POLICY') {
        return jsonError(409, error.message);
      }
      return jsonError(404, 'Session not found');
    }
  };

  const handleGetSessionMessages = (rawId: string): Response => {
    let sessionId: string;
    try {
      sessionId = decodeURIComponent(rawId);
    } catch {
      return jsonError(400, 'Invalid session ID');
    }
    if (!sessionId || sessionId.length > 128) return jsonError(400, 'Invalid session ID');
    try {
      const record = client.getSession(sessionId);
      if (!record) return jsonError(404, 'Session not found');
      const {messages, truncated} = serializeSessionMessages(record);
      return jsonResponse(200, {
        sessionId: record.id,
        title: record.title,
        messages,
        ...(truncated ? {truncated: true} : {}),
      });
    } catch (error) {
      if (error instanceof FutrynError && error.code === 'POLICY') return jsonError(403, error.message);
      return jsonError(404, 'Session not found');
    }
  };

  const handleGetDiff = async (url: URL): Promise<Response> => {
    const baseParam = url.searchParams.get('base');
    let requestedBase: WorkspaceDiffBase | undefined;
    if (baseParam !== null) {
      if (!DIFF_BASES.has(baseParam as WorkspaceDiffBase)) {
        return jsonError(400, 'base must be one of: session, uncommitted, branch');
      }
      requestedBase = baseParam as WorkspaceDiffBase;
    }
    try {
      const report = await loadWorkspaceDiff(client, requestedBase);
      return jsonResponse(200, boundDiffReport(report));
    } catch {
      return jsonError(500, 'Failed to compute workspace diff');
    }
  };

  return {
    handlePostAuthSession,
    handlePostAuthLogout,
    handleGetStatus,
    handleGetSessions,
    handlePostSessions,
    handlePatchSession,
    handleDeleteSession,
    handleGetSessionMessages,
    handleGetDiff,
  };
}
