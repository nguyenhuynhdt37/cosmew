import type {HookEventName} from './events';

export type HookFailurePolicy = 'continue' | 'block';
export type HookHandlerType = 'command' | 'mcp_tool' | 'http' | 'prompt' | 'agent';
export type HookSessionStartSource = 'startup' | 'resume' | 'clear' | 'compact' | 'fork';
export type HookSessionEndReason = 'exit' | 'clear' | 'close' | 'other';
export type HookCompactTrigger = 'manual' | 'auto';
export type HookSamplingKind = 'sampling' | 'compaction';
export type HookModelRequestStatus = 'completed' | 'failed' | 'cancelled';
export type HookNotificationType =
  'permission_prompt' | 'idle_prompt' | 'turn_completed' | 'turn_failed' | 'auth_success';
export type HookConfigChangeSource = 'user_settings' | 'project_settings' | 'local_settings' | 'plugin_settings';

export interface HookCommandDefinition {
  type: 'command';
  command: string;
  commandWindows?: string;
  /** Whether this hook runs (defaults to `true`; `false` keeps config without running). */
  enabled?: boolean;
  /** Per-hook timeout in seconds (1..60, defaults to 10; SessionEnd/Interrupt clamped to 1..5, defaults to 3). */
  timeout?: number;
  /** Run command in background without blocking the turn (incompatible with `onFailure: 'block'`). */
  async?: boolean;
  /** Short status message displayed when the hook triggers or runs asynchronously. */
  statusMessage?: string;
  /** Failure policy for synchronous blocking-capable hooks (`'continue'` by default). */
  onFailure?: HookFailurePolicy;
  /** Per-hook limit in bytes for injected `additionalContext` (64..16384). */
  additionalContextLimit?: number;
}

export interface HookMcpToolDefinition {
  type: 'mcp_tool';
  server: string;
  tool: string;
  input?: Record<string, unknown>;
  /** Whether this hook runs (defaults to `true`; `false` keeps config without running). */
  enabled?: boolean;
  /** Per-hook timeout in seconds (1..60, defaults to 10). */
  timeout?: number;
  statusMessage?: string;
  onFailure?: HookFailurePolicy;
  additionalContextLimit?: number;
}

export interface HookHttpDefinition {
  type: 'http';
  url: string;
  headers?: Record<string, string>;
  /** Environment variable names explicitly allowed for `$VAR` / `${VAR}` interpolation in headers. */
  allowedEnvVars?: string[];
  /** Whether this hook runs (defaults to `true`; `false` keeps config without running). */
  enabled?: boolean;
  /** Per-hook timeout in seconds (1..60, defaults to 10; SessionEnd/Interrupt clamped to 1..5, defaults to 3). */
  timeout?: number;
  /** Run webhook in background without blocking the turn (incompatible with `onFailure: 'block'`). */
  async?: boolean;
  statusMessage?: string;
  onFailure?: HookFailurePolicy;
  additionalContextLimit?: number;
}

export interface HookPromptDefinition {
  type: 'prompt';
  prompt: string;
  model?: string;
  /** Whether this hook runs (defaults to `true`; `false` keeps config without running). */
  enabled?: boolean;
  /** Per-hook timeout in seconds (1..60, defaults to 30). */
  timeout?: number;
  statusMessage?: string;
  onFailure?: HookFailurePolicy;
  additionalContextLimit?: number;
}

export interface HookAgentDefinition {
  type: 'agent';
  prompt: string;
  model?: string;
  /** Whether this hook runs (defaults to `true`; `false` keeps config without running). */
  enabled?: boolean;
  /** Per-hook timeout in seconds (1..120, defaults to 60). */
  timeout?: number;
  statusMessage?: string;
  onFailure?: HookFailurePolicy;
  additionalContextLimit?: number;
}

export type HookHandlerDefinition =
  HookCommandDefinition | HookMcpToolDefinition | HookHttpDefinition | HookPromptDefinition | HookAgentDefinition;

export interface HookMatcherEntry {
  matcher?: string;
  hooks: HookHandlerDefinition[];
}

export type HooksConfig = Partial<Record<HookEventName, HookMatcherEntry[]>>;

export interface ConfiguredHook {
  scope: 'user' | 'project' | 'local' | 'plugin';
  pluginId?: string;
  pluginRoot?: string;
  event: HookEventName;
  matcher?: string;
  handlerType?: HookHandlerType;
  /** Whether this hook executes when matched (`false` keeps config disabled). */
  enabled?: boolean;
  command: string;
  commandWindows?: string;
  mcpServer?: string;
  mcpTool?: string;
  mcpInput?: Record<string, unknown>;
  httpUrl?: string;
  httpHeaders?: Record<string, string>;
  allowedEnvVars?: string[];
  promptTemplate?: string;
  hookModel?: string;
  async?: boolean;
  statusMessage?: string;
  onFailure?: HookFailurePolicy;
  additionalContextLimit?: number;
  timeoutMs: number;
}

export interface HookSummaryView {
  scope: 'user' | 'project' | 'local' | 'plugin';
  pluginId?: string;
  event: HookEventName;
  matcher?: string;
  handlerType?: HookHandlerType;
  enabled?: boolean;
  command: string;
  async?: boolean;
  statusMessage?: string;
  onFailure?: HookFailurePolicy;
  timeoutMs: number;
}

export interface HookRanEvent {
  type: 'hook.ran';
  event: HookEventName;
  name: string;
  summary: string;
  blocked?: boolean;
}

export interface HooksSnapshot {
  supported: boolean;
  enabled?: boolean;
  disabledReason?: string;
  hooks: readonly HookSummaryView[];
  untrustedPendingCount?: number;
  installedCounts?: Partial<Record<HookEventName, number>>;
  untrustedRepoCount?: number;
  untrustedPluginCount?: number;
  diagnostics?: readonly string[];
}

export interface HookInput {
  event: HookEventName;
  sessionId?: string;
  turnId?: string;
  cwd?: string;
  model?: string;
  providerId?: string;
  permissionMode?: string;
  toolName?: string;
  toolUseId?: string;
  toolInput?: unknown;
  toolResult?: {status: string; code?: string; content: string};
  toolBatch?: {count: number; toolNames: string[]; failedCount: number};
  errorMessage?: string;
  permissionReason?: string;
  permissionTarget?: string;
  notificationType?: HookNotificationType;
  notificationTitle?: string;
  notificationMessage?: string;
  configSource?: HookConfigChangeSource;
  configFilePath?: string;
  worktreePath?: string;
  worktreeBranch?: string;
  prompt?: string;
  stopHookActive?: boolean;
  agentId?: string;
  agentType?: string;
  source?: HookSessionStartSource;
  reason?: HookSessionEndReason;
  trigger?: HookCompactTrigger;
  lastAssistantMessage?: string;
  samplingKind?: HookSamplingKind;
  modelRequestStatus?: HookModelRequestStatus;
  errorCode?: string;
  tokenUsage?: {inputTokens: number; outputTokens: number; totalTokens: number};
}

export interface HookOutcome {
  action: 'continue' | 'block';
  reason?: string;
  additionalContext?: string;
  updatedInput?: Record<string, unknown>;
  events: HookRanEvent[];
}

export interface HookPromptEvaluation {
  ok: boolean;
  reason?: string;
}

export interface HookPromptPort {
  evaluate(
    request: {prompt: string; eventPayloadJson: string; model?: string},
    signal?: AbortSignal,
  ): Promise<HookPromptEvaluation>;
}

export interface HookAgentPort {
  evaluate(
    request: {prompt: string; eventPayloadJson: string; model?: string},
    signal?: AbortSignal,
  ): Promise<HookPromptEvaluation>;
}

export interface HookMcpPort {
  callTool(
    server: string,
    tool: string,
    input: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{text: string; structuredContent?: unknown; isError?: boolean}>;
}

export interface HookPort {
  snapshot(): HooksSnapshot;
  run(input: HookInput, signal?: AbortSignal): Promise<HookOutcome>;
  shutdown?(): Promise<void>;
}

export interface ParseHookHandlerOptions {
  event: HookEventName;
  scope: ConfiguredHook['scope'];
  pluginId?: string;
  pluginRoot?: string;
  matcher?: string;
  maxCommandChars: number;
  timeoutMode: 'reject' | 'clamp';
  labelPrefix: string;
  transformString?: (text: string) => string;
}

export interface ParsedHookHandler {
  definition: HookHandlerDefinition;
  configured: ConfiguredHook;
}
