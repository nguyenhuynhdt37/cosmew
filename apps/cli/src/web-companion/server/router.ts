import {
  handleDeleteSession,
  handleGetDiff,
  handleGetSessionMessages,
  handleGetSessions,
  handleGetStatus,
  handlePatchSession,
  handlePostAuthLogout,
  handlePostAuthSession,
  handlePostSessions,
} from './routes/sessions';
import {
  handleGetPlan,
  handlePostCancel,
  handlePostPermission,
  handlePostPlanApproval,
  handlePostPrompt,
  handlePostQuestion,
} from './routes/turns';
import {
  handleDeleteAttachment,
  handleGetModels,
  handleGetTasks,
  handlePostAttachment,
  handlePostCompact,
  handlePostMode,
  handlePostModel,
  handlePostTrust,
} from './routes/workspace';
import {handleGetVoiceStatus, handlePostVoiceTranscribe} from './routes/voice';
import {isAllowedFetchSite, isAllowedHost, isAllowedOrigin, verifyBearerToken, verifySessionCookie} from './security';
import type {SseHub} from './sse-hub';
import {HttpStatusError, type WebCompanionContext} from './types';

export interface FetchHandlerDeps {
  readonly ctx: WebCompanionContext;
  readonly getActualPort: () => number;
  readonly html: string;
  readonly securityHeaders: Readonly<Record<string, string>>;
  readonly sseHub: SseHub;
}

type AuthOutcome = {ok: true; matchedCookie: string | null} | {ok: false; response: Response};

function checkHostAndOriginGuards(req: Request, actualPort: number, ctx: WebCompanionContext): Response | null {
  if (!isAllowedHost(req.headers.get('host'), actualPort)) {
    return ctx.jsonError(403, 'Forbidden Host header');
  }
  if (!isAllowedOrigin(req.headers.get('origin'), actualPort)) {
    return ctx.jsonError(403, 'Forbidden Origin header');
  }
  if (!isAllowedFetchSite(req.headers.get('sec-fetch-site'))) {
    return ctx.jsonError(403, 'Cross-site requests are forbidden');
  }
  return null;
}

function authenticateApiRequest(req: Request, ctx: WebCompanionContext): AuthOutcome {
  const bearerValid = verifyBearerToken(req.headers.get('authorization'), ctx.token);
  const matchedCookie = bearerValid ? null : verifySessionCookie(req, ctx.activeSessionCookies);
  if (!bearerValid && !matchedCookie) {
    return {
      ok: false,
      response: ctx.jsonError(401, 'Unauthorized', {'WWW-Authenticate': 'Bearer realm="cosmew-web"'}),
    };
  }
  // Lớp bảo vệ CSRF nhiều tầng cho yêu cầu xác thực bằng cookie (chặn cross-port same-site).
  if (!bearerValid && matchedCookie) {
    const fetchSite = req.headers.get('sec-fetch-site')?.toLowerCase();
    if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
      return {ok: false, response: ctx.jsonError(403, 'Cross-origin cookie requests are forbidden')};
    }
  }
  return {ok: true, matchedCookie};
}

function dispatchStaticApiRoute(
  ctx: WebCompanionContext,
  sseHub: SseHub,
  req: Request,
  url: URL,
  method: string,
  matchedCookie: string | null,
): Promise<Response> | Response | null {
  const {pathname} = url;
  if (pathname === '/api/auth/logout' && method === 'POST') {
    return handlePostAuthLogout(ctx, req, matchedCookie ?? verifySessionCookie(req, ctx.activeSessionCookies));
  }
  if (pathname === '/api/status' && method === 'GET') return handleGetStatus(ctx);
  if (pathname === '/api/sessions' && method === 'GET') return handleGetSessions(ctx);
  if (pathname === '/api/sessions' && method === 'POST') return handlePostSessions(ctx, req);
  if (pathname === '/api/diff' && method === 'GET') return handleGetDiff(ctx, url);
  if (pathname === '/api/events' && method === 'GET') return sseHub.handleGetEvents(req);
  if (pathname === '/api/prompt' && method === 'POST') return handlePostPrompt(ctx, req);
  if (pathname === '/api/cancel' && method === 'POST') return handlePostCancel(ctx, req);
  if (pathname === '/api/plan' && method === 'GET') return handleGetPlan(ctx);
  if (pathname === '/api/plan/approval' && method === 'POST') return handlePostPlanApproval(ctx, req);
  if (pathname === '/api/tasks' && method === 'GET') return handleGetTasks(ctx);
  if (pathname === '/api/trust' && method === 'POST') return handlePostTrust(ctx, req);
  if (pathname === '/api/mode' && method === 'POST') return handlePostMode(ctx, req);
  if (pathname === '/api/models' && method === 'GET') return handleGetModels(ctx);
  if (pathname === '/api/model' && method === 'POST') return handlePostModel(ctx, req);
  if (pathname === '/api/compact' && method === 'POST') return handlePostCompact(ctx, req);
  if (pathname === '/api/attachments' && method === 'POST') return handlePostAttachment(ctx, req);
  if (pathname === '/api/voice/status' && method === 'GET') return handleGetVoiceStatus(ctx);
  if (pathname === '/api/voice/transcribe' && method === 'POST') return handlePostVoiceTranscribe(ctx, req);
  return null;
}

function dispatchParamApiRoute(
  ctx: WebCompanionContext,
  req: Request,
  pathname: string,
  method: string,
): Promise<Response> | Response | null {
  const messagesMatch = /^\/api\/sessions\/([^/]+)\/messages$/.exec(pathname);
  if (messagesMatch && method === 'GET') return handleGetSessionMessages(ctx, messagesMatch[1]!);

  const sessionMatch = /^\/api\/sessions\/([^/]+)$/.exec(pathname);
  if (sessionMatch && method === 'PATCH') return handlePatchSession(ctx, req, sessionMatch[1]!);
  if (sessionMatch && method === 'DELETE') return handleDeleteSession(ctx, sessionMatch[1]!);

  const permissionMatch = /^\/api\/permissions\/([^/]+)$/.exec(pathname);
  if (permissionMatch && method === 'POST') return handlePostPermission(ctx, req, permissionMatch[1]!);

  const questionMatch = /^\/api\/questions\/([^/]+)$/.exec(pathname);
  if (questionMatch && method === 'POST') return handlePostQuestion(ctx, req, questionMatch[1]!);

  const attachmentMatch = /^\/api\/attachments\/([^/]+)$/.exec(pathname);
  if (attachmentMatch && method === 'DELETE') return handleDeleteAttachment(ctx, attachmentMatch[1]!);

  return null;
}

async function handleApiRequest(
  ctx: WebCompanionContext,
  sseHub: SseHub,
  req: Request,
  url: URL,
  method: string,
): Promise<Response> {
  if (url.pathname === '/api/auth/session' && method === 'POST') {
    return handlePostAuthSession(ctx, req);
  }
  const auth = authenticateApiRequest(req, ctx);
  if (!auth.ok) return auth.response;

  const matched =
    dispatchStaticApiRoute(ctx, sseHub, req, url, method, auth.matchedCookie) ??
    dispatchParamApiRoute(ctx, req, url.pathname, method);
  if (matched) return await matched;

  if (method === 'OPTIONS') return ctx.jsonError(405, 'Method not allowed');
  return ctx.jsonError(404, 'Not found');
}

export function createFetchHandler(deps: FetchHandlerDeps): (req: Request) => Promise<Response> {
  const {ctx, getActualPort, html, securityHeaders, sseHub} = deps;

  return async function fetch(req: Request): Promise<Response> {
    try {
      const guardError = checkHostAndOriginGuards(req, getActualPort(), ctx);
      if (guardError) return guardError;

      let url: URL;
      try {
        url = new URL(req.url);
      } catch {
        return ctx.jsonError(400, 'Malformed request URL');
      }

      const method = req.method.toUpperCase();
      if (url.pathname === '/' && method === 'GET') {
        return new Response(html, {
          status: 200,
          headers: {...securityHeaders, 'Content-Type': 'text/html; charset=utf-8'},
        });
      }

      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
        return await handleApiRequest(ctx, sseHub, req, url, method);
      }

      if (method === 'OPTIONS') return ctx.jsonError(405, 'Method not allowed');
      return ctx.jsonError(404, 'Not found');
    } catch (error) {
      if (error instanceof HttpStatusError) return ctx.jsonError(error.status, error.message);
      return ctx.jsonError(500, 'Internal server error');
    }
  };
}
