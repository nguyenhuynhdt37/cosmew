import type {CosmewClient} from '@cosmew/sdk';
import type {Application} from '../../bootstrap/startup';
import type {ClientInitialSnapshot} from './client-bridge';
import type {SseHub} from './sse-hub';
import {LOOPBACK_HOST, type ServerMutableState} from './types';

const MAX_REQUEST_BODY_BYTES = 4 * 1024 * 1024;

export interface StartListenerParams {
  readonly app: Application;
  readonly client: CosmewClient;
  readonly initial: ClientInitialSnapshot;
  readonly state: ServerMutableState;
  readonly lifecycle: AbortController;
  readonly sseHub: SseHub;
  readonly token: string;
  readonly requestedPort: number;
  readonly fetch: (req: Request) => Promise<Response>;
  readonly enforceSafeMode: () => void;
  readonly onBoundPort: (port: number) => void;
}

export interface ShutdownParams {
  readonly server: ReturnType<typeof Bun.serve>;
  readonly client: CosmewClient;
  readonly initial: ClientInitialSnapshot;
  readonly state: ServerMutableState;
  readonly lifecycle: AbortController;
  readonly activeSessionCookies: Set<string>;
  readonly sseHub: SseHub;
  readonly cancelPendingPlan: () => boolean;
  readonly externalSignal?: AbortSignal;
}

/**
 * Bind Bun.serve trước khi đổi trạng thái client hay khởi động observer.
 * Mọi lỗi bind hoặc đấu nối sẽ rollback client đã gắn một cách sạch sẽ.
 */
export function startCompanionListener(params: StartListenerParams): {
  server: ReturnType<typeof Bun.serve>;
  port: number;
} {
  const {app, client, initial, state, lifecycle, sseHub, token, requestedPort, fetch, enforceSafeMode, onBoundPort} =
    params;
  let listener: ReturnType<typeof Bun.serve> | undefined;
  try {
    listener = Bun.serve({
      hostname: LOOPBACK_HOST,
      port: requestedPort,
      idleTimeout: 0,
      maxRequestBodySize: MAX_REQUEST_BODY_BYTES,
      fetch,
    });
    const boundPort = listener.port ?? requestedPort;
    onBoundPort(boundPort);
    app.redactor.register(token);
    const trusted = client.workspaceTrusted();
    sseHub.startObservers();
    enforceSafeMode();
    client.setSettingsTrustPrompts(false);
    if (trusted !== initial.toolsEnabled) client.setToolsEnabled(trusted);
    client.setUserInputAvailable(true);
    client.setPromptsAvailable(true);
    return {server: listener, port: boundPort};
  } catch (error) {
    state.closing = true;
    sseHub.stopObservers();
    lifecycle.abort();
    if (listener) void listener.stop(true).catch(() => undefined);
    if (client.toolsEnabled() !== initial.toolsEnabled) client.setToolsEnabled(initial.toolsEnabled);
    if (client.permissionMode() !== initial.permissionMode) client.setPermissionMode(initial.permissionMode);
    if (client.userInputReady() !== initial.userInputReady) client.setUserInputAvailable(initial.userInputReady);
    throw error;
  }
}

function dismissPendingInteractions(client: CosmewClient, cancelPendingPlan: () => boolean): void {
  for (const pending of client.listPendingPermissions()) {
    try {
      client.dismissPermissionDialog(pending.approvalId);
    } catch {
      // Bỏ qua các quyền đã được đóng.
    }
  }
  for (const question of client.listPendingQuestions()) {
    try {
      client.dismissQuestion(question.questionId);
    } catch {
      // Bỏ qua các câu hỏi đã được xử lý xong.
    }
  }
  if (client.pendingPlanApproval()) cancelPendingPlan();
}

export function createGracefulShutdown(params: ShutdownParams): {
  closed: Promise<void>;
  close: () => Promise<void>;
} {
  const {server, client, initial, state, lifecycle, activeSessionCookies, sseHub, cancelPendingPlan, externalSignal} =
    params;
  let closePromise: Promise<void> | undefined;
  let resolveClosed!: () => void;
  const closed = new Promise<void>(resolveDone => {
    resolveClosed = resolveDone;
  });

  const onExternalAbort = () => {
    void close();
  };

  const close = (): Promise<void> => {
    if (closePromise) return closePromise;
    state.closing = true;
    closePromise = (async () => {
      sseHub.stopObservers();
      activeSessionCookies.clear();
      externalSignal?.removeEventListener('abort', onExternalAbort);
      lifecycle.abort();
      if (state.activeTurn) state.activeTurn.controller.abort();
      dismissPendingInteractions(client, cancelPendingPlan);
      sseHub.closeAllClients();
      try {
        await server.stop(true);
      } finally {
        if (state.activeTurn) await Promise.allSettled([state.activeTurn.done]);
        if (!initial.injectedClient) client.setUserInputAvailable(false);
        if (!initial.injectedClient || (!initial.toolsEnabled && client.toolsEnabled())) {
          client.setToolsEnabled(false);
          client.revokeToolGrants();
        }
        resolveClosed();
      }
    })();
    return closePromise;
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      void close();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, {once: true});
    }
  }

  return {closed, close};
}
