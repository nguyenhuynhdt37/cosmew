import {
  CosmewError,
  ProviderBillingError,
  type ErrorCode,
  type AppearanceConfig,
  type Account,
  type AgentTypesReport,
  type BackgroundTask,
  type CheckpointView,
  type DesktopNotificationEvent,
  type HooksSnapshot,
  type Integration,
  type McpPromptView,
  type McpServersSnapshot,
  type MemoryInfo,
  type Lesson,
  type Message,
  type ModelInfo,
  type PendingQuestion,
  type PermissionMode,
  type PermissionPromptRequest,
  type PermissionRuleSet,
  type PermissionSettingsSnapshot,
  type PlanProposal,
  type PlanState,
  type PluginSnapshot,
  type ProjectContextReport,
  type Provider,
  type ScheduledJobView,
  type GoalView,
  type Selection,
  type SessionSummary,
  type SkillsReport,
  type SubagentSummaryView,
  type ThemeManifest,
  type TurnBudget,
} from '@cosmew/contracts';
import type {AccountLimits} from '../limits';
import {
  McpManagementError,
  type AgentMode,
  type BackendCapabilitiesReport,
  type EditorMode,
  type FutrynClient,
  type ImageAttachmentView,
  type McpStatusReport,
  type ReactiveAgentEvent,
  type UserPreferences,
} from '../client';

/** Versioned IPC protocol between UI (`RemoteCosmewClient`) and backend child process (ADR 0129 §2.2). */
export const REMOTE_IPC_PROTOCOL_VERSION = 6 as const;

export type RemoteErrorCode = 'UNSUPPORTED_REMOTE' | 'BACKEND_EXITED' | 'PROTOCOL_MISMATCH' | 'REMOTE_DISCONNECTED';

/** Thrown when a synchronous FutrynClient member cannot be served safely from the pushed snapshot. */
export class UnsupportedRemoteError extends CosmewError {
  readonly remoteCode = 'UNSUPPORTED_REMOTE' as const;

  constructor(
    readonly method: string,
    readonly alternative: string,
  ) {
    super('UNSUPPORTED');
    this.name = 'UnsupportedRemoteError';
    this.message = `UNSUPPORTED_REMOTE: ${method}() cannot run synchronously on RemoteCosmewClient; use ${alternative}.`;
  }
}

/** Thrown when the backend child process exits, crashes, or refuses the protocol version. */
export class RemoteBackendError extends CosmewError {
  constructor(
    readonly remoteCode: Exclude<RemoteErrorCode, 'UNSUPPORTED_REMOTE'>,
    message: string,
    readonly exitCode: number | null = null,
    readonly signalCode: string | null = null,
  ) {
    super(remoteCode === 'PROTOCOL_MISMATCH' ? 'PROTOCOL' : 'TRANSPORT');
    this.name = 'RemoteBackendError';
    this.message = message;
  }
}

export interface SerializedError {
  __cosmewWire: 'error';
  kind:
    | 'CosmewError'
    | 'ProviderBillingError'
    | 'McpManagementError'
    | 'UnsupportedRemoteError'
    | 'RemoteBackendError'
    | 'Error';
  name: string;
  message: string;
  code?: string;
  retryable?: boolean;
  retryAfterMs?: number | null;
  providerHint?: string;
  remoteCode?: RemoteErrorCode;
  method?: string;
  alternative?: string;
  exitCode?: number | null;
  signalCode?: string | null;
}

export type WireTaggedValue =
  | {__cosmewWire: 'undefined'}
  | {__cosmewWire: 'date'; ms: number}
  | {__cosmewWire: 'map'; entries: [WireValue, WireValue][]}
  | {__cosmewWire: 'set'; values: WireValue[]}
  | {__cosmewWire: 'uint8array'; base64: string}
  | {__cosmewWire: 'bigint'; value: string}
  | {__cosmewWire: 'signal'; signalId: string}
  | {__cosmewWire: 'callback'; callbackId: string}
  | SerializedError;

export type WireValue = null | boolean | number | string | WireTaggedValue | WireValue[] | {[key: string]: WireValue};

export interface WireEncodeHooks {
  onSignal?: (signal: AbortSignal) => string;
  onCallback?: (fn: (...args: unknown[]) => unknown) => string;
}

export interface WireDecodeHooks {
  onSignal?: (signalId: string) => AbortSignal;
  onCallback?: (callbackId: string) => (...args: unknown[]) => Promise<unknown>;
}

const COSMEW_ERROR_CODES: ReadonlySet<string> = new Set<ErrorCode>([
  'INVALID_INPUT',
  'AUTH',
  'FORBIDDEN',
  'NOT_FOUND',
  'RATE_LIMIT',
  'PROVIDER_BILLING',
  'TIMEOUT',
  'CANCELLED',
  'TRANSPORT',
  'PROTOCOL',
  'POLICY',
  'STORAGE',
  'UNSUPPORTED',
  'BUDGET',
  'RUNTIME_UNAVAILABLE',
  'CONTEXT_LIMIT',
  'OUTPUT_LIMIT',
  'STALLED',
]);

export function serializeError(error: unknown): SerializedError {
  if (error instanceof UnsupportedRemoteError) {
    return {
      __cosmewWire: 'error',
      kind: 'UnsupportedRemoteError',
      name: error.name,
      message: error.message,
      code: error.code,
      retryable: error.retryable,
      retryAfterMs: error.retryAfterMs,
      remoteCode: error.remoteCode,
      method: error.method,
      alternative: error.alternative,
    };
  }
  if (error instanceof RemoteBackendError) {
    return {
      __cosmewWire: 'error',
      kind: 'RemoteBackendError',
      name: error.name,
      message: error.message,
      code: error.code,
      retryable: error.retryable,
      retryAfterMs: error.retryAfterMs,
      remoteCode: error.remoteCode,
      exitCode: error.exitCode,
      signalCode: error.signalCode,
    };
  }
  if (error instanceof ProviderBillingError) {
    return {
      __cosmewWire: 'error',
      kind: 'ProviderBillingError',
      name: error.name,
      message: error.message,
      code: error.code,
      retryable: error.retryable,
      retryAfterMs: error.retryAfterMs,
      providerHint: error.providerHint,
    };
  }
  if (error instanceof CosmewError) {
    return {
      __cosmewWire: 'error',
      kind: 'CosmewError',
      name: error.name,
      message: error.message,
      code: error.code,
      retryable: error.retryable,
      retryAfterMs: error.retryAfterMs,
    };
  }
  if (error instanceof McpManagementError) {
    return {
      __cosmewWire: 'error',
      kind: 'McpManagementError',
      name: error.name,
      message: error.message,
      code: error.code,
    };
  }
  if (error instanceof Error) {
    return {
      __cosmewWire: 'error',
      kind: 'Error',
      name: error.name || 'Error',
      message: error.message,
    };
  }
  return {
    __cosmewWire: 'error',
    kind: 'Error',
    name: 'Error',
    message: typeof error === 'string' ? error : 'Unknown remote error',
  };
}

export function deserializeError(wire: SerializedError): Error {
  if (wire.kind === 'UnsupportedRemoteError') {
    const err = new UnsupportedRemoteError(wire.method ?? 'unknown', wire.alternative ?? 'client.call(...)');
    if (wire.message) err.message = wire.message;
    return err;
  }
  if (wire.kind === 'RemoteBackendError') {
    const remoteCode =
      wire.remoteCode === 'PROTOCOL_MISMATCH' || wire.remoteCode === 'REMOTE_DISCONNECTED'
        ? wire.remoteCode
        : 'BACKEND_EXITED';
    return new RemoteBackendError(
      remoteCode,
      wire.message || 'Backend process exited.',
      wire.exitCode ?? null,
      wire.signalCode ?? null,
    );
  }
  if (wire.kind === 'ProviderBillingError') {
    const err = new ProviderBillingError(wire.providerHint);
    if (wire.message) err.message = wire.message;
    return err;
  }
  if (wire.kind === 'CosmewError' && wire.code && COSMEW_ERROR_CODES.has(wire.code)) {
    const err = new CosmewError(wire.code as ErrorCode, Boolean(wire.retryable), wire.retryAfterMs ?? null);
    err.message = wire.message;
    return err;
  }
  if (wire.kind === 'McpManagementError') {
    return new McpManagementError(wire.code ?? 'INTERNAL', wire.message);
  }
  const err = new Error(wire.message || 'Remote error');
  err.name = wire.name || 'Error';
  return err;
}

function isAbortSignal(value: unknown): value is AbortSignal {
  return (
    typeof value === 'object' &&
    value !== null &&
    'aborted' in value &&
    typeof (value as AbortSignal).addEventListener === 'function' &&
    typeof (value as AbortSignal).removeEventListener === 'function'
  );
}

/**
 * Encodes any SDK argument/result into a structured-clone and JSON-safe wire value.
 * Preserves Date, Map, Set, Uint8Array/Buffer, BigInt, undefined, Errors, AbortSignals and callbacks.
 */
export function encodeWireValue(value: unknown, hooks?: WireEncodeHooks, seen = new WeakSet<object>()): WireValue {
  if (value === undefined) return {__cosmewWire: 'undefined'};
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'bigint') return {__cosmewWire: 'bigint', value: value.toString()};
  if (typeof value === 'function') {
    if (hooks?.onCallback) {
      return {__cosmewWire: 'callback', callbackId: hooks.onCallback(value as (...args: unknown[]) => unknown)};
    }
    throw new CosmewError('INVALID_INPUT');
  }
  if (typeof value !== 'object') return null;

  if (value instanceof Date) return {__cosmewWire: 'date', ms: value.getTime()};
  if (value instanceof Uint8Array) {
    return {
      __cosmewWire: 'uint8array',
      base64: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64'),
    };
  }
  if (value instanceof Error) return serializeError(value);
  if (isAbortSignal(value)) {
    if (hooks?.onSignal) return {__cosmewWire: 'signal', signalId: hooks.onSignal(value)};
    return {__cosmewWire: 'undefined'};
  }

  if (seen.has(value)) throw new CosmewError('INVALID_INPUT');
  seen.add(value);
  try {
    if (value instanceof Map) {
      const entries: [WireValue, WireValue][] = [];
      for (const [k, v] of value.entries()) {
        entries.push([encodeWireValue(k, hooks, seen), encodeWireValue(v, hooks, seen)]);
      }
      return {__cosmewWire: 'map', entries};
    }
    if (value instanceof Set) {
      const values: WireValue[] = [];
      for (const v of value.values()) values.push(encodeWireValue(v, hooks, seen));
      return {__cosmewWire: 'set', values};
    }
    if (Array.isArray(value)) {
      return value.map(item => encodeWireValue(item, hooks, seen));
    }
    const out: {[key: string]: WireValue} = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      if (typeof v === 'function' && !hooks?.onCallback) continue;
      out[k] = encodeWireValue(v, hooks, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

export function decodeWireValue(value: WireValue, hooks?: WireDecodeHooks): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(item => decodeWireValue(item, hooks));

  if ('__cosmewWire' in value && typeof value.__cosmewWire === 'string') {
    const tagged = value as WireTaggedValue;
    switch (tagged.__cosmewWire) {
      case 'undefined':
        return undefined;
      case 'date':
        return new Date(tagged.ms);
      case 'bigint':
        return BigInt(tagged.value);
      case 'uint8array':
        return new Uint8Array(Buffer.from(tagged.base64, 'base64'));
      case 'map':
        return new Map(tagged.entries.map(([k, v]) => [decodeWireValue(k, hooks), decodeWireValue(v, hooks)]));
      case 'set':
        return new Set(tagged.values.map(v => decodeWireValue(v, hooks)));
      case 'error':
        return deserializeError(tagged);
      case 'signal':
        return hooks?.onSignal ? hooks.onSignal(tagged.signalId) : undefined;
      case 'callback':
        return hooks?.onCallback ? hooks.onCallback(tagged.callbackId) : undefined;
    }
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = decodeWireValue(v, hooks);
  }
  return out;
}

export type RemoteEventChannel =
  | 'reactive'
  | 'interaction'
  | 'plan.proposed'
  | 'subagent.notice'
  | 'background.task'
  | 'hook.ran'
  | 'scheduled.job'
  | 'goal'
  | 'editor.mode';

export interface BackendExitedEvent {
  exitCode: number | null;
  signalCode: string | null;
  reason: string;
}

/**
 * State snapshot pushed by the backend after every state change so synchronous
 * getters on `RemoteCosmewClient` serve fresh, consistent data without blocking IPC.
 */
export interface RemoteStateSnapshot {
  activeStreamId?: string | null;
  activeStreamPrompt?: string | null;
  workspace: string;
  statusDefault: ReturnType<FutrynClient['status']>;
  statusProject: ReturnType<FutrynClient['status']>;
  appearanceProject: AppearanceConfig;
  appearanceGlobal: AppearanceConfig;
  appearanceSources: Record<keyof AppearanceConfig, 'default' | 'user' | 'workspace'>;
  appearanceNotices: readonly string[];
  editorMode: EditorMode;
  userPreferences: UserPreferences;
  onboardingState: ReturnType<FutrynClient['onboardingState']>;
  mode: AgentMode;
  permissionMode: PermissionMode;
  initialPermissionMode: PermissionMode;
  permissionRules: PermissionRuleSet;
  permissionSettings: PermissionSettingsSnapshot;
  permissions: PermissionPromptRequest[];
  pendingPermissions: PermissionPromptRequest[];
  toolGrants: string[];
  toolsEnabled: boolean;
  workspaceTrusted: boolean;
  turnBudget: TurnBudget | undefined;
  defaultTurnBudget: {value: TurnBudget | undefined; source: 'default' | 'user'};
  additionalInstructions: string | undefined;
  currentTurnId: string | undefined;
  isSending: boolean;
  activeSession: {id: string; selection: Selection; messages: Message[]} | null;
  sessions: SessionSummary[];
  /** Every project's sessions (`scope`/`workspace` set); `sessions` is the resumable subset. */
  allSessions: SessionSummary[];
  checkpoints: CheckpointView[];
  imageAttachments: ImageAttachmentView[];
  queuedMessages: readonly string[];
  queuedInput: readonly {steerId: string; content: string}[];
  currentReactiveEvent: ReactiveAgentEvent;
  capabilities: BackendCapabilitiesReport;
  availableTools: string[];
  plan: PlanState | null;
  pendingPlanApproval: PlanProposal | null;
  planProposal: PlanProposal | null;
  canProposePlan: boolean;
  userInputReady: boolean;
  pendingQuestions: PendingQuestion[];
  subagents: SubagentSummaryView[];
  agentTypes: AgentTypesReport;
  backgroundTasks: BackgroundTask[];
  backgroundCurrentTask: BackgroundTask | undefined;
  scheduledJobs: ScheduledJobView[];
  goal: GoalView | null;
  hooks: HooksSnapshot;
  plugins: PluginSnapshot;
  skills: SkillsReport;
  memories: MemoryInfo[];
  lessons: Lesson[];
  memoryDirectory: string | null;
  projectContext: ProjectContextReport | null;
  mcpStatus: McpStatusReport;
  mcpServers: McpServersSnapshot;
  mcpPrompts: McpPromptView[];
  integrations: Integration[];
  providers: Provider[];
  providerPresets: Provider[];
  accounts: Account[];
  recentModels: Selection[];
  cachedModelsByAccount: Record<string, ModelInfo[]>;
  defaultCachedModels: ModelInfo[];
  usage: ReturnType<FutrynClient['usage']>;
  limits: AccountLimits[];
  context: ReturnType<FutrynClient['context']>;
  customThemes: {themes: ThemeManifest[]; errors: {file: string; message: string}[]};
}

/** Messages sent from UI (`RemoteCosmewClient`) to backend child process. */
export type RemoteClientMessage =
  | {type: 'hello'; protocolVersion: number; restartWhenIdle?: boolean}
  | {type: 'call'; id: string; method: string; args: WireValue[]}
  | {type: 'stream-open'; id: string; method: string; args: WireValue[]}
  | {type: 'stream-attach'; id: string}
  | {type: 'stream-detach'; id: string}
  | {type: 'cancel'; id: string}
  | {type: 'reverse-result'; id: string; value: WireValue}
  | {type: 'reverse-error'; id: string; error: SerializedError}
  | {type: 'set-ui-handlers'; permission: boolean; question: boolean; plan: boolean}
  | {type: 'client-focus'; focused: boolean}
  | {type: 'shutdown'; timeoutMs?: number};

/** Messages sent from backend child process to UI (`RemoteCosmewClient`). */
export type RemoteBackendMessage =
  | {type: 'hello-ack'; protocolVersion: number; revision: number; state: WireValue}
  | {type: 'hello-error'; protocolVersion: number; message: string}
  | {type: 'startup-error'; protocolVersion: number; error: SerializedError}
  | {type: 'result'; id: string; value: WireValue}
  | {type: 'error'; id: string; error: SerializedError}
  | {type: 'stream-item'; id: string; seq: number; value: WireValue}
  | {type: 'stream-end'; id: string}
  | {type: 'stream-error'; id: string; error: SerializedError}
  | {type: 'snapshot'; revision: number; state: WireValue}
  | {type: 'event'; seq: number; channel: RemoteEventChannel; payload: WireValue}
  | {type: 'event'; seq: number; event: {type: 'notification'; notification: DesktopNotificationEvent}}
  | {type: 'reverse-call'; id: string; target: string; args: WireValue[]}
  | {type: 'reverse-cancel'; id: string}
  | {type: 'shutdown-ack'};

export interface RemoteClientTransport {
  send(message: RemoteClientMessage): void;
  onMessage(listener: (message: RemoteBackendMessage) => void): () => void;
  onExit(listener: (event: BackendExitedEvent) => void): () => void;
  close(): void;
}

export interface RemoteHostTransport {
  send(message: RemoteBackendMessage): void;
  onMessage(listener: (message: RemoteClientMessage) => void): () => void;
  onDisconnect?(listener: () => void): () => void;
  close?(): void;
}
