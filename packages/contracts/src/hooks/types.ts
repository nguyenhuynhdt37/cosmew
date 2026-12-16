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
  /** Hook này có chạy hay không (mặc định `true`; `false` giữ cấu hình mà không chạy). */
  enabled?: boolean;
  /** Timeout cho từng hook theo giây (1..60, mặc định 10; SessionEnd/Interrupt kẹp 1..5, mặc định 3). */
  timeout?: number;
  /** Chạy lệnh ở chế độ nền không chặn turn (không tương thích với `onFailure: 'block'`). */
  async?: boolean;
  /** Thông báo trạng thái ngắn hiển thị khi hook kích hoạt hoặc chạy bất đồng bộ. */
  statusMessage?: string;
  /** Policy xử lý lỗi cho hook đồng bộ có khả năng chặn (mặc định `'continue'`). */
  onFailure?: HookFailurePolicy;
  /** Giới hạn byte cho từng hook với `additionalContext` được chèn vào (64..16384). */
  additionalContextLimit?: number;
}

export interface HookMcpToolDefinition {
  type: 'mcp_tool';
  server: string;
  tool: string;
  input?: Record<string, unknown>;
  /** Hook này có chạy hay không (mặc định `true`; `false` giữ cấu hình mà không chạy). */
  enabled?: boolean;
  /** Timeout cho từng hook theo giây (1..60, mặc định 10). */
  timeout?: number;
  statusMessage?: string;
  onFailure?: HookFailurePolicy;
  additionalContextLimit?: number;
}

export interface HookHttpDefinition {
  type: 'http';
  url: string;
  headers?: Record<string, string>;
  /** Tên các biến môi trường được phép tường minh để nội suy `$VAR` / `${VAR}` trong header. */
  allowedEnvVars?: string[];
  /** Hook này có chạy hay không (mặc định `true`; `false` giữ cấu hình mà không chạy). */
  enabled?: boolean;
  /** Timeout cho từng hook theo giây (1..60, mặc định 10; SessionEnd/Interrupt kẹp 1..5, mặc định 3). */
  timeout?: number;
  /** Chạy webhook ở chế độ nền không chặn turn (không tương thích với `onFailure: 'block'`). */
  async?: boolean;
  statusMessage?: string;
  onFailure?: HookFailurePolicy;
  additionalContextLimit?: number;
}

export interface HookPromptDefinition {
  type: 'prompt';
  prompt: string;
  model?: string;
  /** Hook này có chạy hay không (mặc định `true`; `false` giữ cấu hình mà không chạy). */
  enabled?: boolean;
  /** Timeout cho từng hook theo giây (1..60, mặc định 30). */
  timeout?: number;
  statusMessage?: string;
  onFailure?: HookFailurePolicy;
  additionalContextLimit?: number;
}

export interface HookAgentDefinition {
  type: 'agent';
  prompt: string;
  model?: string;
  /** Hook này có chạy hay không (mặc định `true`; `false` giữ cấu hình mà không chạy). */
  enabled?: boolean;
  /** Timeout cho từng hook theo giây (1..120, mặc định 60). */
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
  /** Hook này có thực thi khi khớp hay không (`false` giữ cấu hình ở trạng thái tắt). */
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
