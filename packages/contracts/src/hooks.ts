/** Supported lifecycle hook events (ADR 0120, ADR 0164). Hooks never carry permission grants. */
export const HOOK_EVENTS = [
  'PreToolUse',
  'PostToolUse',
  'Stop',
  'SessionStart',
  'SessionEnd',
  'UserPromptSubmit',
  'PreCompact',
  'PostCompact',
  'SubagentStart',
  'SubagentStop',
  'Interrupt',
  'PreModelRequest',
  'PostModelRequest',
] as const;
export type HookEventName = (typeof HOOK_EVENTS)[number];

/** Events whose `matcher` field filters targets during hook dispatch. */
export const HOOK_EVENTS_WITH_MATCHERS = [
  'PreToolUse',
  'PostToolUse',
  'SessionStart',
  'SessionEnd',
  'PreCompact',
  'PostCompact',
  'SubagentStart',
  'SubagentStop',
] as const;

export type HookFailurePolicy = 'continue' | 'block';
export type HookSessionStartSource = 'startup' | 'resume' | 'clear' | 'compact' | 'fork';
export type HookSessionEndReason = 'exit' | 'clear' | 'close' | 'other';
export type HookCompactTrigger = 'manual' | 'auto';
export type HookSamplingKind = 'sampling' | 'compaction';
export type HookModelRequestStatus = 'completed' | 'failed' | 'cancelled';

export interface HookCommandDefinition {
  type: 'command';
  command: string;
  commandWindows?: string;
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
  /** Per-hook timeout in seconds (1..60, defaults to 10). */
  timeout?: number;
  statusMessage?: string;
  onFailure?: HookFailurePolicy;
  additionalContextLimit?: number;
}

export type HookHandlerDefinition = HookCommandDefinition | HookMcpToolDefinition;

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
  handlerType?: 'command' | 'mcp_tool';
  command: string;
  commandWindows?: string;
  mcpServer?: string;
  mcpTool?: string;
  mcpInput?: Record<string, unknown>;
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
  handlerType?: 'command' | 'mcp_tool';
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
}

export interface HookInput {
  event: HookEventName;
  sessionId?: string;
  turnId?: string;
  cwd?: string;
  model?: string;
  permissionMode?: string;
  toolName?: string;
  toolUseId?: string;
  toolInput?: unknown;
  toolResult?: {status: string; code?: string; content: string};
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

export const HOOK_UNBLOCKABLE_EVENTS: ReadonlySet<HookEventName> = new Set([
  'SessionEnd',
  'Interrupt',
  'PostModelRequest',
]);
export const HOOK_NO_MCP_EVENTS: ReadonlySet<HookEventName> = new Set(['SessionEnd', 'Interrupt']);
export const HOOK_SHORT_TIMEOUT_EVENTS: ReadonlySet<HookEventName> = new Set(['SessionEnd', 'Interrupt']);

const HOOK_MCP_SERVER_NAME = /^[A-Za-z0-9_-]{1,32}$/;
const HOOK_MCP_TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const FORBIDDEN_HOOK_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const MAX_HOOK_STATUS_MESSAGE_CHARS = 160;
const MAX_HOOK_MCP_INPUT_BYTES = 8192;
const MIN_HOOK_CONTEXT_LIMIT_BYTES = 64;
const MAX_HOOK_CONTEXT_LIMIT_BYTES = 16384;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeHookInputValue(
  value: unknown,
  transformString?: (text: string) => string,
  depth = 0,
): {ok: true; value: unknown} | {ok: false; reason: string} {
  if (depth > 6) return {ok: false, reason: 'exceeds maximum nesting depth'};
  if (value === null || typeof value === 'boolean') return {ok: true, value};
  if (typeof value === 'number') {
    return Number.isFinite(value) ? {ok: true, value} : {ok: false, reason: 'contains non-finite number'};
  }
  if (typeof value === 'string') {
    const next = transformString ? transformString(value) : value;
    return next.includes('\u0000') ? {ok: false, reason: 'contains NUL byte'} : {ok: true, value: next};
  }
  if (Array.isArray(value)) {
    const items: unknown[] = [];
    for (const item of value.slice(0, 50)) {
      const sanitized = sanitizeHookInputValue(item, transformString, depth + 1);
      if (!sanitized.ok) return sanitized;
      items.push(sanitized.value);
    }
    return {ok: true, value: items};
  }
  if (isPlainRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value).slice(0, 50)) {
      if (FORBIDDEN_HOOK_KEYS.has(key) || key.includes('\u0000')) {
        return {ok: false, reason: `contains invalid key "${key}"`};
      }
      const sanitized = sanitizeHookInputValue(entry, transformString, depth + 1);
      if (!sanitized.ok) return sanitized;
      out[key] = sanitized.value;
    }
    return {ok: true, value: out};
  }
  return {ok: false, reason: 'contains unsupported value type'};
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

/** Validates and normalizes one `command` or `mcp_tool` hook definition for both settings and plugins. */
export function parseHookHandlerDefinition(
  raw: unknown,
  options: ParseHookHandlerOptions,
  diagnostics: string[],
): ParsedHookHandler | undefined {
  const {event, labelPrefix, maxCommandChars, timeoutMode, transformString} = options;
  if (!isPlainRecord(raw)) {
    diagnostics.push(`${labelPrefix}: ignored non-object hook definition`);
    return undefined;
  }
  const type = raw.type;
  if (type !== 'command' && type !== 'mcp_tool') {
    diagnostics.push(`${labelPrefix}: ignored hook (only {type: "command"} and {type: "mcp_tool"} are supported)`);
    return undefined;
  }

  let isAsync = false;
  if (raw.async !== undefined) {
    if (typeof raw.async !== 'boolean') {
      diagnostics.push(`${labelPrefix}: ignored hook with non-boolean async`);
      return undefined;
    }
    isAsync = raw.async;
  }
  if (type === 'mcp_tool' && isAsync) {
    diagnostics.push(`${labelPrefix}: ignored mcp_tool hook with async: true`);
    return undefined;
  }

  let onFailure: HookFailurePolicy | undefined;
  if (raw.onFailure !== undefined) {
    if (raw.onFailure !== 'continue' && raw.onFailure !== 'block') {
      diagnostics.push(`${labelPrefix}: ignored hook with invalid onFailure (must be "continue" or "block")`);
      return undefined;
    }
    onFailure = raw.onFailure;
  }
  if (onFailure === 'block' && (isAsync || HOOK_UNBLOCKABLE_EVENTS.has(event))) {
    diagnostics.push(`${labelPrefix}: ignored hook (onFailure: "block" requires a synchronous blocking-capable event)`);
    return undefined;
  }

  let statusMessage: string | undefined;
  if (raw.statusMessage !== undefined) {
    if (
      typeof raw.statusMessage !== 'string' ||
      raw.statusMessage.length > MAX_HOOK_STATUS_MESSAGE_CHARS ||
      /[\u0000-\u001f]/.test(raw.statusMessage)
    ) {
      diagnostics.push(`${labelPrefix}: ignored hook with invalid statusMessage`);
      return undefined;
    }
    const trimmed = raw.statusMessage.trim();
    if (trimmed) statusMessage = trimmed;
  }

  let additionalContextLimit: number | undefined;
  if (raw.additionalContextLimit !== undefined) {
    if (
      typeof raw.additionalContextLimit !== 'number' ||
      !Number.isInteger(raw.additionalContextLimit) ||
      raw.additionalContextLimit < MIN_HOOK_CONTEXT_LIMIT_BYTES ||
      raw.additionalContextLimit > MAX_HOOK_CONTEXT_LIMIT_BYTES
    ) {
      diagnostics.push(
        `${labelPrefix}: ignored hook with invalid additionalContextLimit (${MIN_HOOK_CONTEXT_LIMIT_BYTES}..${MAX_HOOK_CONTEXT_LIMIT_BYTES})`,
      );
      return undefined;
    }
    additionalContextLimit = raw.additionalContextLimit;
  }

  const maxSec = HOOK_SHORT_TIMEOUT_EVENTS.has(event) ? 5 : 60;
  const defaultSec = HOOK_SHORT_TIMEOUT_EVENTS.has(event) ? 3 : 10;
  let timeoutSec: number | undefined;
  let timeoutMs = defaultSec * 1000;
  if (raw.timeout !== undefined) {
    if (typeof raw.timeout !== 'number' || !Number.isFinite(raw.timeout)) {
      diagnostics.push(`${labelPrefix}: ignored hook with invalid timeout (must be 1..60 seconds)`);
      return undefined;
    }
    if (timeoutMode === 'reject' && (raw.timeout < 1 || raw.timeout > 60)) {
      diagnostics.push(`${labelPrefix}: ignored hook with invalid timeout (must be 1..60 seconds)`);
      return undefined;
    }
    const clampedSec = Math.min(maxSec, Math.max(1, raw.timeout));
    timeoutSec = clampedSec;
    timeoutMs = Math.round(clampedSec * 1000);
  }

  const shared = {
    ...(isAsync ? {async: true} : {}),
    ...(statusMessage ? {statusMessage} : {}),
    ...(onFailure ? {onFailure} : {}),
    ...(additionalContextLimit !== undefined ? {additionalContextLimit} : {}),
  };

  const commonConfigured = {
    scope: options.scope,
    ...(options.pluginId ? {pluginId: options.pluginId} : {}),
    ...(options.pluginRoot ? {pluginRoot: options.pluginRoot} : {}),
    event,
    ...(options.matcher ? {matcher: options.matcher} : {}),
    ...shared,
    timeoutMs,
  };

  if (type === 'command') {
    if (typeof raw.command !== 'string') {
      diagnostics.push(`${labelPrefix}: ignored command hook without command string`);
      return undefined;
    }
    const rawCmd = raw.command.trim();
    const command = transformString ? transformString(rawCmd) : rawCmd;
    if (!command || command.length > maxCommandChars || command.includes('\u0000')) {
      diagnostics.push(`${labelPrefix}: ignored hook with empty or invalid command`);
      return undefined;
    }
    const rawWin = raw.commandWindows ?? raw.command_windows;
    let commandWindows: string | undefined;
    if (rawWin !== undefined) {
      if (typeof rawWin !== 'string') {
        diagnostics.push(`${labelPrefix}: ignored hook with invalid commandWindows`);
        return undefined;
      }
      const transformedWin = transformString ? transformString(rawWin.trim()) : rawWin.trim();
      if (!transformedWin || transformedWin.length > maxCommandChars || transformedWin.includes('\u0000')) {
        diagnostics.push(`${labelPrefix}: ignored hook with empty or invalid commandWindows`);
        return undefined;
      }
      commandWindows = transformedWin;
    }
    const definition: HookCommandDefinition = {
      type: 'command',
      command,
      ...(commandWindows ? {commandWindows} : {}),
      ...(timeoutSec !== undefined ? {timeout: timeoutSec} : {}),
      ...shared,
    };
    return {
      definition,
      configured: {
        ...commonConfigured,
        handlerType: 'command',
        command,
        ...(commandWindows ? {commandWindows} : {}),
      },
    };
  }

  if (HOOK_NO_MCP_EVENTS.has(event)) {
    diagnostics.push(`${labelPrefix}: ignored mcp_tool hook on ${event}`);
    return undefined;
  }
  if (
    typeof raw.server !== 'string' ||
    !HOOK_MCP_SERVER_NAME.test(raw.server) ||
    FORBIDDEN_HOOK_KEYS.has(raw.server) ||
    typeof raw.tool !== 'string' ||
    !HOOK_MCP_TOOL_NAME.test(raw.tool) ||
    FORBIDDEN_HOOK_KEYS.has(raw.tool)
  ) {
    diagnostics.push(`${labelPrefix}: ignored mcp_tool hook with invalid server or tool identifier`);
    return undefined;
  }
  let mcpInput: Record<string, unknown> | undefined;
  if (raw.input !== undefined) {
    if (!isPlainRecord(raw.input)) {
      diagnostics.push(`${labelPrefix}: ignored mcp_tool hook with non-object input`);
      return undefined;
    }
    const sanitized = sanitizeHookInputValue(raw.input, transformString);
    if (!sanitized.ok || !isPlainRecord(sanitized.value)) {
      diagnostics.push(`${labelPrefix}: ignored mcp_tool hook (${sanitized.ok ? 'invalid input' : sanitized.reason})`);
      return undefined;
    }
    if (JSON.stringify(sanitized.value).length > MAX_HOOK_MCP_INPUT_BYTES) {
      diagnostics.push(`${labelPrefix}: ignored mcp_tool hook with oversized input`);
      return undefined;
    }
    mcpInput = sanitized.value;
  }
  const definition: HookMcpToolDefinition = {
    type: 'mcp_tool',
    server: raw.server,
    tool: raw.tool,
    ...(mcpInput ? {input: mcpInput} : {}),
    ...(timeoutSec !== undefined ? {timeout: timeoutSec} : {}),
    ...(statusMessage ? {statusMessage} : {}),
    ...(onFailure ? {onFailure} : {}),
    ...(additionalContextLimit !== undefined ? {additionalContextLimit} : {}),
  };
  return {
    definition,
    configured: {
      ...commonConfigured,
      handlerType: 'mcp_tool',
      command: `mcp__${raw.server}__${raw.tool}`,
      mcpServer: raw.server,
      mcpTool: raw.tool,
      ...(mcpInput ? {mcpInput} : {}),
    },
  };
}

/** Converts a validated `HookHandlerDefinition` into runtime `ConfiguredHook` metadata. */
export function hookDefinitionToConfigured(
  scope: ConfiguredHook['scope'],
  event: HookEventName,
  matcher: string | undefined,
  hook: HookHandlerDefinition,
): ConfiguredHook {
  const defaultSec = HOOK_SHORT_TIMEOUT_EVENTS.has(event) ? 3 : 10;
  const maxSec = HOOK_SHORT_TIMEOUT_EVENTS.has(event) ? 5 : 60;
  const rawTimeout = hook.timeout ?? defaultSec;
  const timeoutMs = Math.round(Math.min(maxSec, Math.max(1, rawTimeout)) * 1000);
  const shared = {
    scope,
    event,
    ...(matcher ? {matcher} : {}),
    ...(hook.statusMessage ? {statusMessage: hook.statusMessage} : {}),
    ...(hook.onFailure ? {onFailure: hook.onFailure} : {}),
    ...(hook.additionalContextLimit !== undefined ? {additionalContextLimit: hook.additionalContextLimit} : {}),
    timeoutMs,
  };
  if (hook.type === 'mcp_tool') {
    return {
      ...shared,
      handlerType: 'mcp_tool',
      command: `mcp__${hook.server}__${hook.tool}`,
      mcpServer: hook.server,
      mcpTool: hook.tool,
      ...(hook.input ? {mcpInput: hook.input} : {}),
    };
  }
  return {
    ...shared,
    handlerType: 'command',
    command: hook.command,
    ...(hook.commandWindows ? {commandWindows: hook.commandWindows} : {}),
    ...(hook.async ? {async: true} : {}),
  };
}

/** Formats concise metadata flags for hook trust prompts and plugin grant summaries. */
export function describeHookFlags(hook: {
  type?: 'command' | 'mcp_tool';
  handlerType?: 'command' | 'mcp_tool';
  async?: boolean;
  onFailure?: HookFailurePolicy;
}): string[] {
  const flags: string[] = [];
  if (hook.type === 'mcp_tool' || hook.handlerType === 'mcp_tool') flags.push('mcp_tool');
  if (hook.async) flags.push('async');
  if (hook.onFailure === 'block') flags.push('onFailure: block');
  return flags;
}

export interface McpServersSnapshot {
  servers: {
    name: string;
    status: import('./mcp-management').McpConnectionState;
    toolCount: number;
    source: string;
  }[];
  supported: {stdioManagement: boolean; oauthManagement: boolean};
}
