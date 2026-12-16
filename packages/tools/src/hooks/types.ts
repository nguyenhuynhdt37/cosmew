import type {AsyncLocalStorage} from 'node:async_hooks';
import type {
  CommandOutcome,
  CommandRequest,
  CommandRuntime,
  ConfiguredHook,
  HookAgentPort,
  HookEventName,
  HookMcpPort,
  HookPromptPort,
  PermissionMode,
  PermissionSettingsSnapshot,
} from '@cosmew/contracts';
import type {SandboxConfig} from '../context/types';
import type {ResolvedAddress} from '../ssrf-guard';

export const MAX_HOOK_OUTPUT_BYTES = 32 * 1024;
export const MAX_HOOK_ERROR_BYTES = 4 * 1024;
export const MAX_HOOK_CONTEXT_BYTES = 16 * 1024;
export const DEFAULT_HOOK_CONTEXT_BYTES = 8 * 1024;
export const MAX_HOOK_REASON_BYTES = 4 * 1024;
export const MAX_HOOK_TOOL_RESULT_BYTES = 16 * 1024;
export const MAX_HOOK_SUMMARY_CHARS = 200;
export const MAX_CONCURRENT_ASYNC_HOOKS = 8;
export const MAX_SHORT_EVENT_TIMEOUT_MS = 5_000;
export const HOOK_OUTPUT_DRAIN_MS = 500;

export const PLAIN_TEXT_CONTEXT_EVENTS: ReadonlySet<HookEventName> = new Set<HookEventName>([
  'UserPromptSubmit',
  'SessionStart',
  'PostToolUse',
  'PostToolUseFailure',
  'PostToolBatch',
  'PreCompact',
  'PostCompact',
  'SubagentStart',
]);

export interface HookExecutorOptions {
  workspace: string;
  stateDirectory?: string;
  getSettings(): PermissionSettingsSnapshot;
  getPermissionMode(): PermissionMode;
  redact(text: string): string;
  beforeCommand?(): void;
  /** Runtime sandbox OS tuỳ chọn (hoặc getter tải lười) dùng khi `sandbox.enabled` bật (không âm thầm bỏ qua). */
  commands?: CommandRuntime | (() => CommandRuntime | undefined);
  getSandboxConfig?(): SandboxConfig;
  /** Điểm chèn test cho đường dẫn POSIX shell của host; mặc định là `/bin/sh`. */
  shell?: string;
  /** Các hook plugin đáng tin được gộp cùng hook từ settings người dùng/dự án (ADR 0125). */
  extraHooks?: () => readonly ConfiguredHook[];
  /** Số lượng hook plugin hiện bị bỏ qua do plugin chưa đáng tin hoặc đã bị sửa đổi. */
  extraUntrustedHooksCount?: () => number;
  /** Số lượng hook plugin đã cài gom theo sự kiện vòng đời (gồm cả mục tắt/chưa đáng tin). */
  extraInstalledHooksByEvent?: () => Partial<Record<HookEventName, number>>;
  /** Các chẩn đoán thu thập được trong quá trình phân tích hoặc xác thực hook plugin. */
  extraDiagnostics?: () => readonly string[];
  /** Cổng thực thi MCP đáng tin dành cho hook loại `type: "mcp_tool"` (ADR 0164). */
  mcp?: HookMcpPort;
  /** Trả về true khi `mcp__server__tool` bị từ chối tường minh bởi rule phân quyền. */
  isMcpToolDenied?: (qualifiedToolName: string) => boolean;
  /** Cổng đánh giá LLM một lượt dành cho hook loại `type: "prompt"` (ADR 0165). */
  promptEvaluator?: HookPromptPort;
  /** Cổng đánh giá subagent chẩn đoán chỉ đọc dành cho hook loại `type: "agent"` (ADR 0165). */
  agentEvaluator?: HookAgentPort;
  /** Hàm ghi đè tra cứu DNS tuỳ chọn để kiểm thử sạch cơ chế chống SSRF của `type: "http"`. */
  resolveHost?: (host: string) => Promise<ResolvedAddress[]>;
  /** Bản đồ biến môi trường ghi đè tuỳ chọn để kiểm thử nội suy biến trong header. */
  env?: NodeJS.ProcessEnv;
}

export interface RawHookRun {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  errorSummary?: string;
}

export interface StdinCapableCommandRuntime extends CommandRuntime {
  runWithStdin(request: CommandRequest, stdin: string, signal?: AbortSignal): Promise<CommandOutcome>;
}

export interface CausalDepthState {
  mcpDepth: number;
  evalDepth: number;
}

export interface HookRuntimeContext {
  options: HookExecutorOptions;
  causalDepth: AsyncLocalStorage<CausalDepthState>;
}

export function hookRunError(errorSummary: string): RawHookRun {
  return {
    exitCode: null,
    stdout: '',
    stderr: '',
    timedOut: false,
    errorSummary,
  };
}
