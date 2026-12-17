import {FutrynError, type PermissionPromptRequest} from '@cosmew/contracts';
import type {CosmewClient} from '@cosmew/sdk';
import {randomBytes} from 'node:crypto';
import type {Application} from '../../bootstrap/startup';
import {redactJsonValue} from '../../shared/redact-json';
import {renderWebCompanionHtml} from '../ui/main';
import {
  canonicalDirectory,
  createSecurityHeaders,
  resolveToken,
  validatePermissionMode,
  validatePort,
} from './security';
import {serializePermission} from './serializers';
import {
  DEFAULT_HEARTBEAT_MS,
  type BroadcastOptions,
  type ServerMutableState,
  type WebCompanionContext,
  type WebCompanionOptions,
  type WebPermissionMode,
} from './types';

export interface ServerConfig {
  readonly workspace: string;
  readonly requestedPort: number;
  readonly configuredMode: WebPermissionMode | undefined;
  readonly token: string;
  readonly heartbeatMs: number;
  readonly securityHeaders: Readonly<Record<string, string>>;
  readonly redact: (value: string) => string;
  readonly html: string;
}

export interface ClientInitialSnapshot {
  readonly toolsEnabled: boolean;
  readonly permissionMode: ReturnType<CosmewClient['permissionMode']>;
  readonly userInputReady: boolean;
  readonly injectedClient: boolean;
}

export interface JsonResponders {
  readonly jsonResponse: (status: number, body: unknown, extraHeaders?: Record<string, string>) => Response;
  readonly jsonError: (status: number, message: string, extraHeaders?: Record<string, string>) => Response;
}

/** Kiểm tra tùy chọn khởi động và sinh nonce CSP mật mã 128-bit riêng cho từng máy chủ. */
export function prepareServerConfig(app: Application, options: WebCompanionOptions): ServerConfig {
  const workspace = canonicalDirectory(options.workspace);
  const requestedPort = validatePort(options.port);
  const configuredMode = validatePermissionMode(options.permissionMode);
  const token = resolveToken(options.token);
  const heartbeatMs = Math.max(500, options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS);

  // Nonce CSP mật mã 128-bit riêng cho từng máy chủ (loại bỏ 'unsafe-inline').
  const scriptNonce = randomBytes(16).toString('base64');
  const styleNonce = randomBytes(16).toString('base64');
  const securityHeaders = createSecurityHeaders(scriptNonce, styleNonce);
  const redact = (value: string) => app.redactor.text(value);
  const html = renderWebCompanionHtml({scriptNonce, styleNonce});

  return {workspace, requestedPort, configuredMode, token, heartbeatMs, securityHeaders, redact, html};
}

/** Phân giải hoặc tạo CosmewClient được gắn kèm và lưu trạng thái trước khi bind để rollback. */
export function resolveCompanionClient(
  app: Application,
  options: WebCompanionOptions,
  workspace: string,
  lifecycleSignal: AbortSignal,
): {client: CosmewClient; initial: ClientInitialSnapshot} {
  const client =
    options.client ??
    app.createCosmewClient(
      workspace,
      {},
      {
        deferWorkspaceDiscovery: true,
        migrateLegacyRules: 'overlay',
        waitForMcp: async waitSignal => {
          try {
            await app.connectMcp(waitSignal ?? lifecycleSignal);
          } catch {
            // Lỗi khởi động MCP người dùng không gây lỗi nghiêm trọng cho Web Companion.
          }
        },
      },
    );

  if (canonicalDirectory(client.workspace()) !== workspace) throw new FutrynError('INVALID_INPUT');

  const initial: ClientInitialSnapshot = {
    toolsEnabled: client.toolsEnabled(),
    permissionMode: client.permissionMode(),
    userInputReady: client.userInputReady(),
    injectedClient: Boolean(options.client),
  };
  return {client, initial};
}

export function createJsonResponders(
  securityHeaders: Readonly<Record<string, string>>,
  redact: (value: string) => string,
): JsonResponders {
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
  return {jsonResponse, jsonError};
}

export function enforceCompanionSafeMode(client: CosmewClient, state: ServerMutableState): void {
  if (state.selectedMode) {
    client.setPermissionMode(state.selectedMode);
  } else if (client.permissionMode() === 'bypassPermissions') {
    client.setPermissionMode('default');
  }
}

export function isCompanionBusy(client: CosmewClient, state: ServerMutableState): boolean {
  return state.turnStarting || state.activeTurn !== undefined || client.isSending() || state.opInFlight;
}

export function buildCompanionStatus(
  client: CosmewClient,
  isBusy: () => boolean,
  schedulePermissionExpiry: (req: PermissionPromptRequest) => void,
): Record<string, unknown> {
  const status = client.status();
  const rawPending = client.listPendingPermissions().filter(req => req.capability !== 'settings.trust');
  for (const req of rawPending) schedulePermissionExpiry(req);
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
    pendingPermissions: rawPending.map(serializePermission),
    pendingQuestions: client.listPendingQuestions(),
    pendingPlanApproval: client.pendingPlanApproval(),
    plan: client.plan(),
    planProposal: client.planProposal(),
  };
}

export function cancelPendingPlanApproval(client: CosmewClient, state: ServerMutableState): boolean {
  const pending = client.pendingPlanApproval();
  if (!pending) return false;
  const maybeCancel = (client as {cancelPlanApproval?: () => void}).cancelPlanApproval;
  if (typeof maybeCancel === 'function') {
    maybeCancel.call(client);
    return true;
  }
  if (state.activeTurn) state.activeTurn.controller.abort();
  if (client.pendingPlanApproval()) {
    client.setUserInputAvailable(false);
    if (!state.closing) client.setUserInputAvailable(true);
  }
  return true;
}

export interface CompanionSessionWiring {
  readonly client: CosmewClient;
  readonly initial: ClientInitialSnapshot;
  readonly state: ServerMutableState;
  readonly lifecycle: AbortController;
  readonly activeSessionCookies: Set<string>;
  readonly jsonError: JsonResponders['jsonError'];
  readonly enforceSafeMode: () => void;
  readonly cancelPendingPlan: () => boolean;
  readonly buildStatus: () => Record<string, unknown>;
  readonly createContext: (sse: {
    broadcast: (event: string, payload: unknown, opts?: BroadcastOptions) => void;
    clearPermissionExpiry: (approvalId: string) => void;
  }) => WebCompanionContext;
}

/** Kết nối CosmewClient, trạng thái session khả biến, các responder và hàm tạo status/context. */
export function wireCompanionSession(
  app: Application,
  options: WebCompanionOptions,
  config: ServerConfig,
  schedulePermissionExpiry: (req: PermissionPromptRequest) => void,
): CompanionSessionWiring {
  const lifecycle = new AbortController();
  const activeSessionCookies = new Set<string>();
  const state: ServerMutableState = {
    activeTurn: undefined,
    turnStarting: false,
    opInFlight: false,
    closing: false,
    selectedMode: config.configuredMode,
  };
  const {client, initial} = resolveCompanionClient(app, options, config.workspace, lifecycle.signal);
  const {jsonResponse, jsonError} = createJsonResponders(config.securityHeaders, config.redact);
  const isBusy = () => isCompanionBusy(client, state);
  const enforceSafeMode = () => enforceCompanionSafeMode(client, state);
  const cancelPendingPlan = () => cancelPendingPlanApproval(client, state);
  const buildStatus = () => buildCompanionStatus(client, isBusy, schedulePermissionExpiry);

  const createContext: CompanionSessionWiring['createContext'] = sse => ({
    app,
    client,
    workspace: config.workspace,
    rawWorkspaceOption: options.workspace,
    token: config.token,
    lifecycle,
    activeSessionCookies,
    state,
    redact: config.redact,
    isBusy,
    enforceSafeMode,
    buildStatus,
    cancelPendingPlan,
    broadcast: sse.broadcast,
    clearPermissionExpiry: sse.clearPermissionExpiry,
    jsonResponse,
    jsonError,
  });

  return {
    client,
    initial,
    state,
    lifecycle,
    activeSessionCookies,
    jsonError,
    enforceSafeMode,
    cancelPendingPlan,
    buildStatus,
    createContext,
  };
}
