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
  /** Optional OS sandbox runtime (or lazy getter) used when `sandbox.enabled` is true (never silently bypassed). */
  commands?: CommandRuntime | (() => CommandRuntime | undefined);
  getSandboxConfig?(): SandboxConfig;
  /** Test seam for host POSIX shell path; defaults to `/bin/sh`. */
  shell?: string;
  /** Trusted plugin hooks merged alongside user/project settings hooks (ADR 0125). */
  extraHooks?: () => readonly ConfiguredHook[];
  /** Number of plugin hooks currently ignored because their plugin is untrusted or modified. */
  extraUntrustedHooksCount?: () => number;
  /** Installed plugin hook counts grouped by lifecycle event (including disabled/untrusted entries). */
  extraInstalledHooksByEvent?: () => Partial<Record<HookEventName, number>>;
  /** Diagnostics collected while parsing or validating plugin hooks. */
  extraDiagnostics?: () => readonly string[];
  /** Trusted MCP execution port for `type: "mcp_tool"` hooks (ADR 0164). */
  mcp?: HookMcpPort;
  /** Returns true when `mcp__server__tool` is explicitly denied by permission rules. */
  isMcpToolDenied?: (qualifiedToolName: string) => boolean;
  /** Single-turn LLM evaluator port for `type: "prompt"` hooks (ADR 0165). */
  promptEvaluator?: HookPromptPort;
  /** Read-only diagnostic subagent evaluator port for `type: "agent"` hooks (ADR 0165). */
  agentEvaluator?: HookAgentPort;
  /** Optional DNS lookup override for testing `type: "http"` SSRF enforcement cleanly. */
  resolveHost?: (host: string) => Promise<ResolvedAddress[]>;
  /** Optional environment map override for testing header variable interpolation. */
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
