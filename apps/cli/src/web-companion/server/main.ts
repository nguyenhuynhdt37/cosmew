import {randomBytes} from 'node:crypto';
import {FutrynError} from '@cosmew/contracts';
import {redactJsonValue} from '../../shared/headless';
import type {Application} from '../../bootstrap/startup';
import {renderWebCompanionHtml} from '../ui/main';
import {createFetchHandler} from './router';
import {createSessionRoutes} from './routes-sessions';
import {createTurnRoutes} from './routes-turns';
import {createWorkspaceRoutes} from './routes-workspace';
import {
  canonicalDirectory,
  createSecurityHeaders,
  resolveToken,
  validatePermissionMode,
  validatePort,
} from './security';
import {serializePermission} from './serializers';
import {createSseHub, type SseHub} from './sse-hub';
import {
  DEFAULT_HEARTBEAT_MS,
  LOOPBACK_HOST,
  WEB_PERMISSION_MODES,
  WEB_SESSION_COOKIE_NAME,
  type ServerMutableState,
  type WebCompanionContext,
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
  const workspace = canonicalDirectory(options.workspace);
  const requestedPort = validatePort(options.port);
  const configuredMode = validatePermissionMode(options.permissionMode);
  const token = resolveToken(options.token);
  const heartbeatMs = Math.max(500, options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS);

  // Per-server 128-bit cryptographic CSP nonces (eliminates 'unsafe-inline').
  const scriptNonce = randomBytes(16).toString('base64');
  const styleNonce = randomBytes(16).toString('base64');
  const securityHeaders = createSecurityHeaders(scriptNonce, styleNonce);
  const redact = (value: string) => app.redactor.text(value);
  const lifecycle = new AbortController();
  const activeSessionCookies = new Set<string>();
  const html = renderWebCompanionHtml({scriptNonce, styleNonce});

  const state: ServerMutableState = {
    activeTurn: undefined,
    turnStarting: false,
    opInFlight: false,
    closing: false,
    selectedMode: configuredMode,
  };

  let closePromise: Promise<void> | undefined;
  let resolveClosed!: () => void;
  const closed = new Promise<void>(resolveDone => {
    resolveClosed = resolveDone;
  });

  const client =
    options.client ??
    app.createFutrynClient(
      workspace,
      {},
      {
        deferWorkspaceDiscovery: true,
        migrateLegacyRules: 'overlay',
        waitForMcp: async waitSignal => {
          try {
            await app.connectMcp(waitSignal ?? lifecycle.signal);
          } catch {
            // User MCP startup failure is non-fatal for the Web Companion.
          }
        },
      },
    );

  if (canonicalDirectory(client.workspace()) !== workspace) throw new FutrynError('INVALID_INPUT');
  const initialTools = client.toolsEnabled();
  const initialMode = client.permissionMode();
  const initialUserInput = client.userInputReady();

  const enforceSafeMode = () => {
    if (state.selectedMode) {
      client.setPermissionMode(state.selectedMode);
    } else if (client.permissionMode() === 'bypassPermissions') {
      client.setPermissionMode('default');
    }
  };

  const isBusy = () => state.turnStarting || state.activeTurn !== undefined || client.isSending() || state.opInFlight;

  const jsonResponse = (status: number, body: unknown, extraHeaders?: Record<string, string>): Response => {
    const safeBody = redactJsonValue(body, redact);
    return new Response(JSON.stringify(safeBody), {
      status,
      headers: {
        ...securityHeaders,
        'Content-Type': 'application/json; charset=utf-8',
        ...extraHeaders,
      },
    });
  };

  const jsonError = (status: number, message: string, extraHeaders?: Record<string, string>): Response =>
    jsonResponse(status, {error: message}, extraHeaders);

  let sseHub!: SseHub;

  const buildStatus = () => {
    const status = client.status();
    const rawPending = client.listPendingPermissions().filter(req => req.capability !== 'settings.trust');
    for (const req of rawPending) sseHub.schedulePermissionExpiry(req);
    const pendingPermissions = rawPending.map(serializePermission);
    const pendingQuestions = client.listPendingQuestions();
    const pendingPlanApproval = client.pendingPlanApproval();
    const plan = client.plan();
    const planProposal = client.planProposal();
    return {
      sessionId: status.activeSessionId,
      sessionTitle: status.sessionTitle,
      workspace: status.workspace,
      mode: status.mode,
      permissionMode: status.permissionMode,
      model: status.activeModel?.id ?? status.selection?.modelId ?? null,
      provider: status.activeProvider?.id ?? null,
      providerName: status.activeProvider?.name ?? status.activeProvider?.id ?? null,
      reasoningEffort: status.reasoningEffort ?? null,
      reasoningEfforts: status.activeModel?.reasoningEfforts ?? [],
      fastMode: Boolean(status.fastMode),
      fastModeSupported: Boolean(status.fastModeSupported),
      sandboxEnabled: status.sandbox.enabled,
      sandbox: status.sandbox,
      toolsEnabled: client.toolsEnabled(),
      busy: isBusy(),
      usage: status.usage,
      attachments: client.imageAttachments(),
      pendingPermissions,
      pendingQuestions,
      pendingPlanApproval,
      plan,
      planProposal,
    };
  };

  sseHub = createSseHub({
    client,
    redact,
    securityHeaders,
    heartbeatMs,
    isClosing: () => state.closing,
    buildStatus,
    jsonError,
  });

  const cancelPendingPlan = (): boolean => {
    const pending = client.pendingPlanApproval();
    if (!pending) return false;
    const maybeCancel = (client as {cancelPlanApproval?: () => void}).cancelPlanApproval;
    if (typeof maybeCancel === 'function') {
      maybeCancel.call(client);
      return true;
    }
    if (state.activeTurn) {
      state.activeTurn.controller.abort();
    }
    if (client.pendingPlanApproval()) {
      client.setUserInputAvailable(false);
      if (!state.closing) client.setUserInputAvailable(true);
    }
    return true;
  };

  const ctx: WebCompanionContext = {
    app,
    client,
    workspace,
    rawWorkspaceOption: options.workspace,
    token,
    lifecycle,
    activeSessionCookies,
    state,
    redact,
    isBusy,
    enforceSafeMode,
    buildStatus,
    cancelPendingPlan,
    broadcast: sseHub.broadcast,
    clearPermissionExpiry: sseHub.clearPermissionExpiry,
    jsonResponse,
    jsonError,
  };

  const sessionRoutes = createSessionRoutes(ctx);
  const turnRoutes = createTurnRoutes(ctx);
  const workspaceRoutes = createWorkspaceRoutes(ctx);

  let actualPort = requestedPort;
  const fetch = createFetchHandler({
    getActualPort: () => actualPort,
    html,
    securityHeaders,
    token,
    activeSessionCookies,
    sessionRoutes,
    turnRoutes,
    workspaceRoutes,
    sseHub,
    jsonError,
  });

  const serverOptions = {
    hostname: LOOPBACK_HOST,
    port: requestedPort,
    idleTimeout: 0,
    maxRequestBodySize: 4 * 1024 * 1024,
    fetch,
  };

  const startListening = () => {
    let listener: ReturnType<typeof Bun.serve> | undefined;
    try {
      // Bind before altering the client or starting observers. A failed bind leaves an attached
      // client untouched, including its pending prompts and grants.
      listener = Bun.serve(serverOptions);
      actualPort = listener.port ?? requestedPort;
      app.redactor.register(token);
      const trusted = client.workspaceTrusted();
      sseHub.startObservers();
      enforceSafeMode();
      client.setSettingsTrustPrompts(false);
      if (trusted !== initialTools) client.setToolsEnabled(trusted);
      client.setUserInputAvailable(true);
      client.setPromptsAvailable(true);
      return listener;
    } catch (error) {
      state.closing = true;
      sseHub.stopObservers();
      lifecycle.abort();
      if (listener) void listener.stop(true).catch(() => undefined);
      if (client.toolsEnabled() !== initialTools) client.setToolsEnabled(initialTools);
      if (client.permissionMode() !== initialMode) client.setPermissionMode(initialMode);
      if (client.userInputReady() !== initialUserInput) client.setUserInputAvailable(initialUserInput);
      throw error;
    }
  };
  const server = startListening();
  const origin = `http://${LOOPBACK_HOST}:${actualPort}`;
  const url = `${origin}/#token=${token}`;

  const close = (): Promise<void> => {
    if (closePromise) return closePromise;
    state.closing = true;
    closePromise = (async () => {
      sseHub.stopObservers();
      activeSessionCookies.clear();
      options.signal?.removeEventListener('abort', onExternalAbort);
      lifecycle.abort();
      if (state.activeTurn) state.activeTurn.controller.abort();
      for (const pending of client.listPendingPermissions()) {
        try {
          client.dismissPermissionDialog(pending.approvalId);
        } catch {
          // Ignore already dismissed permissions.
        }
      }
      for (const q of client.listPendingQuestions()) {
        try {
          client.dismissQuestion(q.questionId);
        } catch {
          // Ignore already settled questions.
        }
      }
      if (client.pendingPlanApproval()) {
        cancelPendingPlan();
      }
      sseHub.closeAllClients();
      try {
        await server.stop(true);
      } finally {
        if (state.activeTurn) await Promise.allSettled([state.activeTurn.done]);
        if (!options.client) client.setUserInputAvailable(false);
        if (!options.client || (!initialTools && client.toolsEnabled())) {
          client.setToolsEnabled(false);
          client.revokeToolGrants();
        }
        resolveClosed();
      }
    })();
    return closePromise;
  };

  const onExternalAbort = () => {
    void close();
  };
  if (options.signal) {
    if (options.signal.aborted) {
      void close();
    } else {
      options.signal.addEventListener('abort', onExternalAbort, {once: true});
    }
  }

  return {
    host: LOOPBACK_HOST,
    port: actualPort,
    token,
    url,
    origin,
    closed,
    close,
  };
}
