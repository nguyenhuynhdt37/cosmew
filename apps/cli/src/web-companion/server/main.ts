import type {Application} from '../../bootstrap/startup';
import {prepareServerConfig, wireCompanionSession} from './client-bridge';
import {createGracefulShutdown, startCompanionListener} from './lifecycle';
import {createFetchHandler} from './router';
import {createSseHub, type SseHub} from './sse-hub';
import {
  LOOPBACK_HOST,
  WEB_PERMISSION_MODES,
  WEB_SESSION_COOKIE_NAME,
  type WebCompanionHandle,
  type WebCompanionOptions,
  type WebPermissionMode,
} from './types';

export {
  WEB_PERMISSION_MODES,
  WEB_SESSION_COOKIE_NAME,
  type WebCompanionHandle,
  type WebCompanionOptions,
  type WebPermissionMode,
};

/**
 * Khởi chạy máy chủ Local Web Companion HTTP + SSE chỉ lắng nghe loopback, gắn trực tiếp vào
 * `Application` / `CosmewClient` của Cosmew (ADR 0190).
 */
export function startWebCompanionServer(app: Application, options: WebCompanionOptions): WebCompanionHandle {
  // Giai đoạn 1: Kiểm tra tùy chọn, nonce CSP, header bảo mật và khung HTML.
  const config = prepareServerConfig(app, options);

  // Giai đoạn 2: Đấu nối CosmewClient, hub SSE và ngữ cảnh route dùng chung.
  let sseHub!: SseHub;
  const session = wireCompanionSession(app, options, config, req => sseHub.schedulePermissionExpiry(req));
  sseHub = createSseHub({
    client: session.client,
    redact: config.redact,
    securityHeaders: config.securityHeaders,
    heartbeatMs: config.heartbeatMs,
    isClosing: () => session.state.closing,
    buildStatus: session.buildStatus,
    jsonError: session.jsonError,
  });
  const ctx = session.createContext(sseHub);

  // Giai đoạn 3: Bind trình lắng nghe HTTP và đăng ký vòng đời tắt máy chủ êm ái.
  let actualPort = config.requestedPort;
  const fetch = createFetchHandler({
    ctx,
    getActualPort: () => actualPort,
    html: config.html,
    securityHeaders: config.securityHeaders,
    sseHub,
  });

  const {server, port} = startCompanionListener({
    app,
    client: session.client,
    initial: session.initial,
    state: session.state,
    lifecycle: session.lifecycle,
    sseHub,
    token: config.token,
    requestedPort: config.requestedPort,
    fetch,
    enforceSafeMode: session.enforceSafeMode,
    onBoundPort: boundPort => {
      actualPort = boundPort;
    },
  });

  const {closed, close} = createGracefulShutdown({
    server,
    client: session.client,
    initial: session.initial,
    state: session.state,
    lifecycle: session.lifecycle,
    activeSessionCookies: session.activeSessionCookies,
    sseHub,
    cancelPendingPlan: session.cancelPendingPlan,
    externalSignal: options.signal,
  });

  const origin = `http://${LOOPBACK_HOST}:${port}`;
  return {
    host: LOOPBACK_HOST,
    port,
    token: config.token,
    url: `${origin}/#token=${config.token}`,
    origin,
    closed,
    close,
  };
}
