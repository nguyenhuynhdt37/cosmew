import type {SessionRoutes} from './routes-sessions';
import type {TurnRoutes} from './routes-turns';
import type {WorkspaceRoutes} from './routes-workspace';
import {isAllowedFetchSite, isAllowedHost, isAllowedOrigin, verifyBearerToken, verifySessionCookie} from './security';
import type {SseHub} from './sse-hub';
import {HttpStatusError} from './types';

export interface FetchHandlerDeps {
  readonly getActualPort: () => number;
  readonly html: string;
  readonly securityHeaders: Readonly<Record<string, string>>;
  readonly token: string;
  readonly activeSessionCookies: ReadonlySet<string>;
  readonly sessionRoutes: SessionRoutes;
  readonly turnRoutes: TurnRoutes;
  readonly workspaceRoutes: WorkspaceRoutes;
  readonly sseHub: SseHub;
  readonly jsonError: (status: number, message: string, extraHeaders?: Record<string, string>) => Response;
}

export function createFetchHandler(deps: FetchHandlerDeps): (req: Request) => Promise<Response> {
  const {
    getActualPort,
    html,
    securityHeaders,
    token,
    activeSessionCookies,
    sessionRoutes,
    turnRoutes,
    workspaceRoutes,
    sseHub,
    jsonError,
  } = deps;

  return async function fetch(req: Request): Promise<Response> {
    try {
      const actualPort = getActualPort();
      // 1. Strict DNS Rebinding & CSRF protection on every request (including GET /).
      if (!isAllowedHost(req.headers.get('host'), actualPort)) {
        return jsonError(403, 'Forbidden Host header');
      }
      if (!isAllowedOrigin(req.headers.get('origin'), actualPort)) {
        return jsonError(403, 'Forbidden Origin header');
      }
      if (!isAllowedFetchSite(req.headers.get('sec-fetch-site'))) {
        return jsonError(403, 'Cross-site requests are forbidden');
      }

      let url: URL;
      try {
        url = new URL(req.url);
      } catch {
        return jsonError(400, 'Malformed request URL');
      }

      const {pathname} = url;
      const method = req.method.toUpperCase();

      // 2. Root single-page HTML (no token embedded; JS reads #token= or existing HttpOnly cookie).
      if (pathname === '/' && method === 'GET') {
        return new Response(html, {
          status: 200,
          headers: {
            ...securityHeaders,
            'Content-Type': 'text/html; charset=utf-8',
          },
        });
      }

      // 3. All /api/* routes require strict constant-time Bearer token OR HttpOnly SameSite=Strict session cookie.
      if (pathname === '/api' || pathname.startsWith('/api/')) {
        if (pathname === '/api/auth/session' && method === 'POST') {
          return await sessionRoutes.handlePostAuthSession(req);
        }

        const bearerValid = verifyBearerToken(req.headers.get('authorization'), token);
        const matchedCookie = bearerValid ? null : verifySessionCookie(req, activeSessionCookies);
        if (!bearerValid && !matchedCookie) {
          return jsonError(401, 'Unauthorized', {'WWW-Authenticate': 'Bearer realm="cosmew-web"'});
        }
        // Defense-in-depth CSRF guard for cookie-authenticated requests (blocks cross-port same-site).
        if (!bearerValid && matchedCookie) {
          const fetchSite = req.headers.get('sec-fetch-site')?.toLowerCase();
          if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
            return jsonError(403, 'Cross-origin cookie requests are forbidden');
          }
        }

        if (pathname === '/api/auth/logout' && method === 'POST') {
          return await sessionRoutes.handlePostAuthLogout(
            req,
            matchedCookie ?? verifySessionCookie(req, activeSessionCookies),
          );
        }
        if (pathname === '/api/status' && method === 'GET') return sessionRoutes.handleGetStatus();
        if (pathname === '/api/sessions' && method === 'GET') return sessionRoutes.handleGetSessions();
        if (pathname === '/api/sessions' && method === 'POST') return await sessionRoutes.handlePostSessions(req);
        if (pathname === '/api/diff' && method === 'GET') return await sessionRoutes.handleGetDiff(url);
        if (pathname === '/api/events' && method === 'GET') return sseHub.handleGetEvents(req);
        if (pathname === '/api/prompt' && method === 'POST') return await turnRoutes.handlePostPrompt(req);
        if (pathname === '/api/cancel' && method === 'POST') return await turnRoutes.handlePostCancel(req);
        if (pathname === '/api/plan' && method === 'GET') return turnRoutes.handleGetPlan();
        if (pathname === '/api/plan/approval' && method === 'POST') {
          return await turnRoutes.handlePostPlanApproval(req);
        }
        if (pathname === '/api/tasks' && method === 'GET') return workspaceRoutes.handleGetTasks();
        if (pathname === '/api/trust' && method === 'POST') return await workspaceRoutes.handlePostTrust(req);
        if (pathname === '/api/mode' && method === 'POST') return await workspaceRoutes.handlePostMode(req);
        if (pathname === '/api/models' && method === 'GET') return workspaceRoutes.handleGetModels();
        if (pathname === '/api/model' && method === 'POST') return await workspaceRoutes.handlePostModel(req);
        if (pathname === '/api/compact' && method === 'POST') return await workspaceRoutes.handlePostCompact(req);
        if (pathname === '/api/attachments' && method === 'POST') {
          return await workspaceRoutes.handlePostAttachment(req);
        }

        const messagesMatch = /^\/api\/sessions\/([^/]+)\/messages$/.exec(pathname);
        if (messagesMatch && method === 'GET') return sessionRoutes.handleGetSessionMessages(messagesMatch[1]!);

        const sessionMatch = /^\/api\/sessions\/([^/]+)$/.exec(pathname);
        if (sessionMatch && method === 'PATCH') return await sessionRoutes.handlePatchSession(req, sessionMatch[1]!);
        if (sessionMatch && method === 'DELETE') return sessionRoutes.handleDeleteSession(sessionMatch[1]!);

        const permissionMatch = /^\/api\/permissions\/([^/]+)$/.exec(pathname);
        if (permissionMatch && method === 'POST') {
          return await turnRoutes.handlePostPermission(req, permissionMatch[1]!);
        }

        const questionMatch = /^\/api\/questions\/([^/]+)$/.exec(pathname);
        if (questionMatch && method === 'POST') return await turnRoutes.handlePostQuestion(req, questionMatch[1]!);

        const attachmentMatch = /^\/api\/attachments\/([^/]+)$/.exec(pathname);
        if (attachmentMatch && method === 'DELETE') return workspaceRoutes.handleDeleteAttachment(attachmentMatch[1]!);

        if (method === 'OPTIONS') return jsonError(405, 'Method not allowed');
        return jsonError(404, 'Not found');
      }

      if (method === 'OPTIONS') return jsonError(405, 'Method not allowed');
      return jsonError(404, 'Not found');
    } catch (error) {
      if (error instanceof HttpStatusError) return jsonError(error.status, error.message);
      return jsonError(500, 'Internal server error');
    }
  };
}
