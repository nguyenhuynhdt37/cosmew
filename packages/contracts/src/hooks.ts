/** Supported lifecycle hook events (ADR 0120, ADR 0164, ADR 0165). Hooks never carry permission grants. */
export const HOOK_EVENTS = [
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PostToolBatch',
  'PermissionRequest',
  'Notification',
  'Stop',
  'SessionStart',
  'SessionEnd',
  'UserPromptSubmit',
  'PreCompact',
  'PostCompact',
  'SubagentStart',
  'SubagentStop',
  'Interrupt',
  'ConfigChange',
  'WorktreeCreate',
  'WorktreeRemove',
  'PreModelRequest',
  'PostModelRequest',
] as const;
export type HookEventName = (typeof HOOK_EVENTS)[number];

/** Concise human-readable description for each built-in lifecycle hook event. */
export const HOOK_EVENT_DESCRIPTIONS: Readonly<Record<HookEventName, string>> = {
  PreToolUse: 'Before tool execution',
  PostToolUse: 'After tool execution',
  PostToolUseFailure: 'After tool execution fails',
  PostToolBatch: 'After a batch of tool calls resolves',
  PermissionRequest: 'Before showing a permission prompt',
  Notification: 'When Cosmew emits a notification',
  Stop: 'Right before Cosmew ends its turn',
  SessionStart: 'When a session starts or resumes',
  SessionEnd: 'Right before a session ends',
  UserPromptSubmit: 'When the user submits a prompt',
  PreCompact: 'Before context compaction',
  PostCompact: 'After context compaction',
  SubagentStart: 'When a subagent is spawned',
  SubagentStop: 'Right before a subagent ends its turn',
  Interrupt: 'When an active turn is interrupted',
  ConfigChange: 'When settings or hook files change',
  WorktreeCreate: 'When an isolated worktree is created',
  WorktreeRemove: 'When an isolated worktree is removed',
  PreModelRequest: 'Before a model request',
  PostModelRequest: 'After a model request, including failures',
};

/** Event name aliases used by other coding harnesses (e.g. DeepSeek Harness `dsh`). */
export const HOOK_EVENT_ALIASES: Readonly<Record<string, HookEventName>> = {
  PreToolExecution: 'PreToolUse',
  PostToolExecution: 'PostToolUse',
  PostToolExecutionFailure: 'PostToolUseFailure',
  PostToolExecutionBatch: 'PostToolBatch',
  SessionStop: 'SessionEnd',
};

/** Normalizes canonical hook event names and known cross-harness aliases (e.g. `dsh`). */
export function normalizeHookEventName(name: string): HookEventName | undefined {
  if ((HOOK_EVENTS as readonly string[]).includes(name)) return name as HookEventName;
  return HOOK_EVENT_ALIASES[name];
}

/**
 * Normalizes a hook matcher entry from canonical `{matcher?, hooks: [...]}` or shorthand
 * single-handler objects `{matcher?, type?, command, ...}` (used by `dsh` and flat configs).
 */
export function normalizeHookMatcherEntry(raw: unknown): {matcher?: unknown; hooks: unknown[]} | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (Array.isArray(obj.hooks)) {
    return {...(obj.matcher !== undefined ? {matcher: obj.matcher} : {}), hooks: obj.hooks};
  }
  if (
    typeof obj.command === 'string' ||
    obj.type === 'command' ||
    obj.type === 'http' ||
    obj.type === 'mcp_tool' ||
    obj.type === 'prompt' ||
    obj.type === 'agent'
  ) {
    const handler: Record<string, unknown> = {...obj};
    delete handler.matcher;
    if (handler.type === undefined && typeof handler.command === 'string') {
      handler.type = 'command';
    }
    return {...(obj.matcher !== undefined ? {matcher: obj.matcher} : {}), hooks: [handler]};
  }
  return undefined;
}

/** Events whose `matcher` field filters targets during hook dispatch. */
export const HOOK_EVENTS_WITH_MATCHERS = [
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'Notification',
  'SessionStart',
  'SessionEnd',
  'PreCompact',
  'PostCompact',
  'SubagentStart',
  'SubagentStop',
  'ConfigChange',
] as const;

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

export interface HookHttpDefinition {
  type: 'http';
  url: string;
  headers?: Record<string, string>;
  /** Environment variable names explicitly allowed for `$VAR` / `${VAR}` interpolation in headers. */
  allowedEnvVars?: string[];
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

export const HOOK_UNBLOCKABLE_EVENTS: ReadonlySet<HookEventName> = new Set([
  'SessionEnd',
  'Interrupt',
  'PostModelRequest',
  'PostToolUseFailure',
  'PostToolBatch',
  'Notification',
  'WorktreeRemove',
]);
export const HOOK_NO_MCP_EVENTS: ReadonlySet<HookEventName> = new Set(['SessionEnd', 'Interrupt']);
export const HOOK_NO_MODEL_EVAL_EVENTS: ReadonlySet<HookEventName> = new Set([
  'SessionEnd',
  'Interrupt',
  'PreModelRequest',
  'PostModelRequest',
]);
export const HOOK_SHORT_TIMEOUT_EVENTS: ReadonlySet<HookEventName> = new Set(['SessionEnd', 'Interrupt']);

const HOOK_MCP_SERVER_NAME = /^[A-Za-z0-9_-]{1,32}$/;
const HOOK_MCP_TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const HOOK_ENV_VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const HOOK_HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,64}$/;
const FORBIDDEN_HTTP_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'upgrade',
  'te',
  'trailer',
]);
const FORBIDDEN_HOOK_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const MAX_HOOK_STATUS_MESSAGE_CHARS = 160;
const MAX_HOOK_MCP_INPUT_BYTES = 8192;
const MAX_HOOK_URL_CHARS = 2048;
const MAX_HOOK_HEADERS = 24;
const MAX_HOOK_HEADER_VALUE_CHARS = 2048;
const MAX_HOOK_ALLOWED_ENV_VARS = 32;
const MAX_HOOK_PROMPT_CHARS = 8000;
const MAX_HOOK_MODEL_CHARS = 128;
const MIN_HOOK_CONTEXT_LIMIT_BYTES = 64;
const MAX_HOOK_CONTEXT_LIMIT_BYTES = 16384;

function isLoopbackHookHost(cleanHost: string): boolean {
  return cleanHost === 'localhost' || cleanHost === '127.0.0.1' || cleanHost === '::1';
}

function isDisallowedHookLiteralIp(cleanHost: string): boolean {
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(cleanHost);
  if (ipv4Match) {
    const octets = [Number(ipv4Match[1]), Number(ipv4Match[2]), Number(ipv4Match[3]), Number(ipv4Match[4])];
    if (octets.some(n => n > 255)) return true;
    const [a, b, c, d] = octets as [number, number, number, number];
    if (a === 127 && b === 0 && c === 0 && d === 1) return false;
    const isPublicV4 = !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113)
    );
    return !isPublicV4;
  }
  if (cleanHost.includes(':')) {
    if (cleanHost === '::1' || cleanHost === '0:0:0:0:0:0:0:1') return false;
    if (cleanHost.includes('%') || cleanHost.includes('.')) return true;
    const first = parseInt(cleanHost.split(':')[0] || '0', 16);
    if (Number.isNaN(first) || first < 0x2000 || first > 0x3fff || first === 0x2002) return true;
    const second = parseInt(cleanHost.split(':')[1] || '0', 16);
    if (first === 0x2001 && (second < 0x200 || second === 0xdb8)) return true;
    if (first === 0x3fff && second < 0x1000) return true;
    return false;
  }
  return false;
}

/** Validates an HTTP hook endpoint URL: HTTPS for public hosts, or explicit HTTP only on loopback. */
export function validateHookHttpUrl(
  rawUrl: string,
): {ok: true; url: URL; loopback: boolean} | {ok: false; reason: string} {
  if (!rawUrl || rawUrl.length > MAX_HOOK_URL_CHARS || /[\u0000-\u0020\u007f]/.test(rawUrl)) {
    return {ok: false, reason: 'invalid or empty URL'};
  }
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return {ok: false, reason: 'malformed URL'};
  }
  if (url.username || url.password) {
    return {ok: false, reason: 'embedded URL credentials are not allowed'};
  }
  url.hash = '';
  const cleanHost = url.hostname
    .replace(/^\[|\]$/g, '')
    .toLowerCase()
    .replace(/\.+$/, '');
  if (!cleanHost) return {ok: false, reason: 'URL missing hostname'};
  const loopback = isLoopbackHookHost(cleanHost);
  if (url.protocol === 'http:') {
    if (!loopback) return {ok: false, reason: 'plain http:// is only allowed for loopback hosts'};
    return {ok: true, url, loopback};
  }
  if (url.protocol !== 'https:') {
    return {ok: false, reason: `unsupported URL protocol "${url.protocol}"`};
  }
  if (cleanHost.endsWith('.local') || cleanHost.endsWith('.internal') || isDisallowedHookLiteralIp(cleanHost)) {
    return {ok: false, reason: 'private, link-local, or internal host is not allowed'};
  }
  return {ok: true, url, loopback};
}

function summarizePromptText(prompt: string): string {
  return prompt.replace(/\s+/g, ' ').trim();
}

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

/** Validates and normalizes one hook handler (`command`, `mcp_tool`, `http`, `prompt`, or `agent`) for settings and plugins. */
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
  const type = raw.type === undefined && typeof raw.command === 'string' ? 'command' : raw.type;
  if (type !== 'command' && type !== 'mcp_tool' && type !== 'http' && type !== 'prompt' && type !== 'agent') {
    diagnostics.push(
      `${labelPrefix}: ignored hook (expected type "command", "mcp_tool", "http", "prompt", or "agent")`,
    );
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
  if (type !== 'command' && type !== 'http' && isAsync) {
    diagnostics.push(`${labelPrefix}: ignored ${type} hook with async: true`);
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

  const maxSec = HOOK_SHORT_TIMEOUT_EVENTS.has(event) ? 5 : type === 'agent' ? 120 : 60;
  const rejectMaxSec = type === 'agent' ? 120 : 60;
  const defaultSec = HOOK_SHORT_TIMEOUT_EVENTS.has(event) ? 3 : type === 'agent' ? 60 : type === 'prompt' ? 30 : 10;
  let timeoutSec: number | undefined;
  let timeoutMs = defaultSec * 1000;
  if (raw.timeout !== undefined) {
    if (typeof raw.timeout !== 'number' || !Number.isFinite(raw.timeout)) {
      diagnostics.push(`${labelPrefix}: ignored hook with invalid timeout (must be 1..${rejectMaxSec} seconds)`);
      return undefined;
    }
    if (timeoutMode === 'reject' && (raw.timeout < 1 || raw.timeout > rejectMaxSec)) {
      diagnostics.push(`${labelPrefix}: ignored hook with invalid timeout (must be 1..${rejectMaxSec} seconds)`);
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

  if (type === 'http') {
    if (typeof raw.url !== 'string') {
      diagnostics.push(`${labelPrefix}: ignored http hook without url string`);
      return undefined;
    }
    const transformedUrl = (transformString ? transformString(raw.url.trim()) : raw.url.trim()).trim();
    const urlCheck = validateHookHttpUrl(transformedUrl);
    if (!urlCheck.ok) {
      diagnostics.push(`${labelPrefix}: ignored http hook (${urlCheck.reason})`);
      return undefined;
    }
    let headers: Record<string, string> | undefined;
    if (raw.headers !== undefined) {
      if (!isPlainRecord(raw.headers)) {
        diagnostics.push(`${labelPrefix}: ignored http hook with non-object headers`);
        return undefined;
      }
      const entries = Object.entries(raw.headers);
      if (entries.length > MAX_HOOK_HEADERS) {
        diagnostics.push(`${labelPrefix}: ignored http hook with too many headers (max ${MAX_HOOK_HEADERS})`);
        return undefined;
      }
      const normalizedHeaders: Record<string, string> = {};
      for (const [key, val] of entries) {
        if (
          !HOOK_HEADER_NAME.test(key) ||
          FORBIDDEN_HOOK_KEYS.has(key) ||
          FORBIDDEN_HTTP_HEADERS.has(key.toLowerCase()) ||
          typeof val !== 'string' ||
          val.length > MAX_HOOK_HEADER_VALUE_CHARS ||
          /[\r\n\u0000]/.test(val)
        ) {
          diagnostics.push(`${labelPrefix}: ignored http hook with invalid header "${key}"`);
          return undefined;
        }
        const transformedVal = transformString ? transformString(val) : val;
        if (/[\r\n\u0000]/.test(transformedVal) || transformedVal.length > MAX_HOOK_HEADER_VALUE_CHARS) {
          diagnostics.push(`${labelPrefix}: ignored http hook with invalid header "${key}"`);
          return undefined;
        }
        normalizedHeaders[key] = transformedVal;
      }
      if (Object.keys(normalizedHeaders).length > 0) headers = normalizedHeaders;
    }
    let allowedEnvVars: string[] | undefined;
    if (raw.allowedEnvVars !== undefined) {
      if (!Array.isArray(raw.allowedEnvVars) || raw.allowedEnvVars.length > MAX_HOOK_ALLOWED_ENV_VARS) {
        diagnostics.push(`${labelPrefix}: ignored http hook with invalid allowedEnvVars`);
        return undefined;
      }
      const vars: string[] = [];
      for (const item of raw.allowedEnvVars) {
        if (typeof item !== 'string' || !HOOK_ENV_VAR_NAME.test(item)) {
          diagnostics.push(`${labelPrefix}: ignored http hook with invalid allowedEnvVars entry`);
          return undefined;
        }
        if (!vars.includes(item)) vars.push(item);
      }
      if (vars.length > 0) allowedEnvVars = vars;
    }
    const cleanHref = urlCheck.url.href;
    const definition: HookHttpDefinition = {
      type: 'http',
      url: cleanHref,
      ...(headers ? {headers} : {}),
      ...(allowedEnvVars ? {allowedEnvVars} : {}),
      ...(timeoutSec !== undefined ? {timeout: timeoutSec} : {}),
      ...shared,
    };
    return {
      definition,
      configured: {
        ...commonConfigured,
        handlerType: 'http',
        command: cleanHref,
        httpUrl: cleanHref,
        ...(headers ? {httpHeaders: headers} : {}),
        ...(allowedEnvVars ? {allowedEnvVars} : {}),
      },
    };
  }

  if (type === 'prompt' || type === 'agent') {
    if (HOOK_NO_MODEL_EVAL_EVENTS.has(event)) {
      diagnostics.push(`${labelPrefix}: ignored ${type} hook on ${event}`);
      return undefined;
    }
    if (typeof raw.prompt !== 'string') {
      diagnostics.push(`${labelPrefix}: ignored ${type} hook without prompt string`);
      return undefined;
    }
    const rawPrompt = raw.prompt.trim();
    const promptText = (transformString ? transformString(rawPrompt) : rawPrompt).trim();
    if (!promptText || promptText.length > MAX_HOOK_PROMPT_CHARS || promptText.includes('\u0000')) {
      diagnostics.push(`${labelPrefix}: ignored ${type} hook with empty or invalid prompt`);
      return undefined;
    }
    let model: string | undefined;
    if (raw.model !== undefined) {
      if (
        typeof raw.model !== 'string' ||
        raw.model.length > MAX_HOOK_MODEL_CHARS ||
        /[\u0000-\u001f\u007f]/.test(raw.model)
      ) {
        diagnostics.push(`${labelPrefix}: ignored ${type} hook with invalid model`);
        return undefined;
      }
      const trimmedModel = raw.model.trim();
      if (!trimmedModel) {
        diagnostics.push(`${labelPrefix}: ignored ${type} hook with empty model`);
        return undefined;
      }
      model = trimmedModel;
    }
    const definition: HookPromptDefinition | HookAgentDefinition =
      type === 'prompt'
        ? {
            type: 'prompt',
            prompt: promptText,
            ...(model ? {model} : {}),
            ...(timeoutSec !== undefined ? {timeout: timeoutSec} : {}),
            ...(statusMessage ? {statusMessage} : {}),
            ...(onFailure ? {onFailure} : {}),
            ...(additionalContextLimit !== undefined ? {additionalContextLimit} : {}),
          }
        : {
            type: 'agent',
            prompt: promptText,
            ...(model ? {model} : {}),
            ...(timeoutSec !== undefined ? {timeout: timeoutSec} : {}),
            ...(statusMessage ? {statusMessage} : {}),
            ...(onFailure ? {onFailure} : {}),
            ...(additionalContextLimit !== undefined ? {additionalContextLimit} : {}),
          };
    return {
      definition,
      configured: {
        ...commonConfigured,
        handlerType: type,
        command: summarizePromptText(promptText),
        promptTemplate: promptText,
        ...(model ? {hookModel: model} : {}),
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
  const defaultSec = HOOK_SHORT_TIMEOUT_EVENTS.has(event)
    ? 3
    : hook.type === 'agent'
      ? 60
      : hook.type === 'prompt'
        ? 30
        : 10;
  const maxSec = HOOK_SHORT_TIMEOUT_EVENTS.has(event) ? 5 : hook.type === 'agent' ? 120 : 60;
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
  if (hook.type === 'http') {
    return {
      ...shared,
      handlerType: 'http',
      command: hook.url,
      httpUrl: hook.url,
      ...(hook.headers ? {httpHeaders: hook.headers} : {}),
      ...(hook.allowedEnvVars ? {allowedEnvVars: hook.allowedEnvVars} : {}),
      ...(hook.async ? {async: true} : {}),
    };
  }
  if (hook.type === 'prompt' || hook.type === 'agent') {
    return {
      ...shared,
      handlerType: hook.type,
      command: summarizePromptText(hook.prompt),
      promptTemplate: hook.prompt,
      ...(hook.model ? {hookModel: hook.model} : {}),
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
  type?: HookHandlerType;
  handlerType?: HookHandlerType;
  async?: boolean;
  onFailure?: HookFailurePolicy;
  allowedEnvVars?: readonly string[];
  model?: string;
  hookModel?: string;
}): string[] {
  const flags: string[] = [];
  const kind = hook.type ?? hook.handlerType;
  if (kind && kind !== 'command') flags.push(kind);
  if (hook.async) flags.push('async');
  if (hook.onFailure === 'block') flags.push('onFailure: block');
  if (hook.allowedEnvVars?.length) flags.push(`env: ${hook.allowedEnvVars.join('|')}`);
  const model = hook.model ?? hook.hookModel;
  if (model) flags.push(`model: ${model}`);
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
