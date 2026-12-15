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
 * Start the loopback-only HTTP + SSE Local Web Companion server attached directly to
 * Cosmew's `Application` / `FutrynClient` (ADR 0190).
 */
export function startWebCompanionServer(app: Application, options: WebCompanionOptions): WebCompanionHandle {
  // Phase 1: Validate options, CSP nonces, security headers, and HTML shell.
  const config = prepareServerConfig(app, options);

  // Phase 2: Wire FutrynClient, SSE hub, and shared route context.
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

  // Phase 3: Bind HTTP listener and register graceful shutdown lifecycle.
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
