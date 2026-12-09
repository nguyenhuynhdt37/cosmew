import {z} from 'zod';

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

const hookStatusMessageSchema = z
  .string({error: 'ignored hook with invalid statusMessage'})
  .max(MAX_HOOK_STATUS_MESSAGE_CHARS, {error: 'ignored hook with invalid statusMessage'})
  .refine(value => !/[\u0000-\u001f]/.test(value), {error: 'ignored hook with invalid statusMessage'})
  .transform(value => value.trim() || undefined);

const HOOK_CONTEXT_LIMIT_MSG = `ignored hook with invalid additionalContextLimit (${MIN_HOOK_CONTEXT_LIMIT_BYTES}..${MAX_HOOK_CONTEXT_LIMIT_BYTES})`;
const hookContextLimitSchema = z
  .number({error: HOOK_CONTEXT_LIMIT_MSG})
  .int({error: HOOK_CONTEXT_LIMIT_MSG})
  .min(MIN_HOOK_CONTEXT_LIMIT_BYTES, {error: HOOK_CONTEXT_LIMIT_MSG})
  .max(MAX_HOOK_CONTEXT_LIMIT_BYTES, {error: HOOK_CONTEXT_LIMIT_MSG});

const hookOnFailureSchema = z.enum(['continue', 'block'], {
  error: 'ignored hook with invalid onFailure (must be "continue" or "block")',
});

const MCP_IDENTIFIER_MSG = 'ignored mcp_tool hook with invalid server or tool identifier';
const mcpIdentifierSchema = (pattern: RegExp) =>
  z
    .string({error: MCP_IDENTIFIER_MSG})
    .regex(pattern, {error: MCP_IDENTIFIER_MSG})
    .refine(value => !FORBIDDEN_HOOK_KEYS.has(value), {error: MCP_IDENTIFIER_MSG});

const hookMcpServerSchema = mcpIdentifierSchema(HOOK_MCP_SERVER_NAME);
const hookMcpToolSchema = mcpIdentifierSchema(HOOK_MCP_TOOL_NAME);

const UNBLOCKABLE_ASYNC_MSG = 'ignored hook (onFailure: "block" requires a synchronous blocking-capable event)';

function hookTimeoutBounds(event: HookEventName, type: HookHandlerType) {
  const isShort = HOOK_SHORT_TIMEOUT_EVENTS.has(event);
  return {
    defaultSec: isShort ? 3 : type === 'agent' ? 60 : type === 'prompt' ? 30 : 10,
    maxSec: isShort ? 5 : type === 'agent' ? 120 : 60,
    rejectMaxSec: type === 'agent' ? 120 : 60,
  };
}

function pickSharedHookFields(v: {
  enabled?: boolean;
  timeout?: number;
  async?: boolean;
  statusMessage?: string;
  onFailure?: HookFailurePolicy;
  additionalContextLimit?: number;
}) {
  return {
    ...(v.enabled === false ? {enabled: false} : {}),
    ...(v.timeout !== undefined ? {timeout: v.timeout} : {}),
    ...(v.async ? {async: true} : {}),
    ...(v.statusMessage ? {statusMessage: v.statusMessage} : {}),
    ...(v.onFailure ? {onFailure: v.onFailure} : {}),
    ...(v.additionalContextLimit !== undefined ? {additionalContextLimit: v.additionalContextLimit} : {}),
  };
}

function sanitizeHookHeaders(
  rawHeaders: Record<string, unknown>,
  transformString?: (text: string) => string,
): {ok: true; headers?: Record<string, string>} | {ok: false; message: string} {
  const entries = Object.entries(rawHeaders);
  if (entries.length > MAX_HOOK_HEADERS) {
    return {ok: false, message: `ignored http hook with too many headers (max ${MAX_HOOK_HEADERS})`};
  }
  const out: Record<string, string> = {};
  for (const [key, val] of entries) {
    if (
      !HOOK_HEADER_NAME.test(key) ||
      FORBIDDEN_HOOK_KEYS.has(key) ||
      FORBIDDEN_HTTP_HEADERS.has(key.toLowerCase()) ||
      typeof val !== 'string' ||
      val.length > MAX_HOOK_HEADER_VALUE_CHARS ||
      /[\r\n\u0000]/.test(val)
    ) {
      return {ok: false, message: `ignored http hook with invalid header "${key}"`};
    }
    const transformed = transformString ? transformString(val) : val;
    if (/[\r\n\u0000]/.test(transformed) || transformed.length > MAX_HOOK_HEADER_VALUE_CHARS) {
      return {ok: false, message: `ignored http hook with invalid header "${key}"`};
    }
    out[key] = transformed;
  }
  return {ok: true, headers: Object.keys(out).length > 0 ? out : undefined};
}

function sanitizeHookMcpInput(
  rawInput: Record<string, unknown>,
  transformString?: (text: string) => string,
): {ok: true; input: Record<string, unknown>} | {ok: false; message: string} {
  const sanitized = sanitizeHookInputValue(rawInput, transformString);
  if (!sanitized.ok || !isPlainRecord(sanitized.value)) {
    return {ok: false, message: `ignored mcp_tool hook (${sanitized.ok ? 'invalid input' : sanitized.reason})`};
  }
  if (JSON.stringify(sanitized.value).length > MAX_HOOK_MCP_INPUT_BYTES) {
    return {ok: false, message: 'ignored mcp_tool hook with oversized input'};
  }
  return {ok: true, input: sanitized.value};
}

function createHookHandlerSchema(options: ParseHookHandlerOptions) {
  const {event, maxCommandChars, timeoutMode, transformString} = options;
  const trimTransform = (text: string) => {
    const trimmed = text.trim();
    return transformString ? transformString(trimmed) : trimmed;
  };
  const textField = (requiredMsg: string, invalidMsg: string, maxChars: number, postTrim = false) =>
    z
      .string({error: requiredMsg})
      .transform(v => {
        const next = trimTransform(v);
        return postTrim ? next.trim() : next;
      })
      .refine(v => v.length > 0 && v.length <= maxChars && !v.includes('\u0000'), {error: invalidMsg});

  const baseShapeFor = (type: HookHandlerType) => {
    const bounds = hookTimeoutBounds(event, type);
    const timeoutMsg = `ignored hook with invalid timeout (must be 1..${bounds.rejectMaxSec} seconds)`;
    return {
      enabled: z.boolean({error: 'ignored hook with non-boolean enabled'}).optional(),
      async: z
        .boolean({error: 'ignored hook with non-boolean async'})
        .refine(v => type === 'command' || type === 'http' || !v, {error: `ignored ${type} hook with async: true`})
        .optional(),
      onFailure: hookOnFailureSchema
        .refine(v => v !== 'block' || !HOOK_UNBLOCKABLE_EVENTS.has(event), {error: UNBLOCKABLE_ASYNC_MSG})
        .optional(),
      statusMessage: hookStatusMessageSchema.optional(),
      additionalContextLimit: hookContextLimitSchema.optional(),
      timeout: z
        .number({error: timeoutMsg})
        .refine(Number.isFinite, {error: timeoutMsg})
        .refine(v => timeoutMode !== 'reject' || (v >= 1 && v <= bounds.rejectMaxSec), {error: timeoutMsg})
        .transform(v => Math.min(bounds.maxSec, Math.max(1, v)))
        .optional(),
    };
  };

  const commandSchema = z
    .object({
      type: z.literal('command'),
      ...baseShapeFor('command'),
      command: textField(
        'ignored command hook without command string',
        'ignored hook with empty or invalid command',
        maxCommandChars,
      ),
      commandWindows: textField(
        'ignored hook with invalid commandWindows',
        'ignored hook with empty or invalid commandWindows',
        maxCommandChars,
      ).optional(),
    })
    .transform((v): HookCommandDefinition => ({
      type: 'command',
      command: v.command,
      ...(v.commandWindows ? {commandWindows: v.commandWindows} : {}),
      ...pickSharedHookFields(v),
    }));

  const httpSchema = z
    .object({
      type: z.literal('http'),
      ...baseShapeFor('http'),
      url: z.string({error: 'ignored http hook without url string'}).transform((rawUrl, ctx) => {
        const check = validateHookHttpUrl(trimTransform(rawUrl).trim());
        if (!check.ok) {
          ctx.addIssue({code: 'custom', message: `ignored http hook (${check.reason})`});
          return z.NEVER;
        }
        return check.url.href;
      }),
      headers: z
        .custom<Record<string, unknown>>(isPlainRecord, {error: 'ignored http hook with non-object headers'})
        .transform((rawHeaders, ctx) => {
          const res = sanitizeHookHeaders(rawHeaders, transformString);
          if (!res.ok) {
            ctx.addIssue({code: 'custom', message: res.message});
            return z.NEVER;
          }
          return res.headers;
        })
        .optional(),
      allowedEnvVars: z
        .array(z.unknown(), {error: 'ignored http hook with invalid allowedEnvVars'})
        .max(MAX_HOOK_ALLOWED_ENV_VARS, {error: 'ignored http hook with invalid allowedEnvVars'})
        .pipe(
          z.array(
            z
              .string({error: 'ignored http hook with invalid allowedEnvVars entry'})
              .regex(HOOK_ENV_VAR_NAME, {error: 'ignored http hook with invalid allowedEnvVars entry'}),
          ),
        )
        .transform(items => {
          const vars = [...new Set(items)];
          return vars.length > 0 ? vars : undefined;
        })
        .optional(),
    })
    .transform((v): HookHttpDefinition => ({
      type: 'http',
      url: v.url,
      ...(v.headers ? {headers: v.headers} : {}),
      ...(v.allowedEnvVars ? {allowedEnvVars: v.allowedEnvVars} : {}),
      ...pickSharedHookFields(v),
    }));

  const buildModelEvalSchema = <T extends 'prompt' | 'agent'>(type: T) => {
    const payloadSchema = z.object({
      prompt: textField(
        `ignored ${type} hook without prompt string`,
        `ignored ${type} hook with empty or invalid prompt`,
        MAX_HOOK_PROMPT_CHARS,
        true,
      ),
      model: z
        .string({error: `ignored ${type} hook with invalid model`})
        .max(MAX_HOOK_MODEL_CHARS, {error: `ignored ${type} hook with invalid model`})
        .refine(v => !/[\u0000-\u001f\u007f]/.test(v), {error: `ignored ${type} hook with invalid model`})
        .transform(v => v.trim())
        .refine(v => v.length > 0, {error: `ignored ${type} hook with empty model`})
        .optional(),
    });
    return z
      .object({
        type: z.literal(type),
        ...baseShapeFor(type),
        prompt: z.unknown().optional(),
        model: z.unknown().optional(),
      })
      .transform((v, ctx): HookPromptDefinition | HookAgentDefinition => {
        if (HOOK_NO_MODEL_EVAL_EVENTS.has(event)) {
          ctx.addIssue({code: 'custom', message: `ignored ${type} hook on ${event}`});
          return z.NEVER;
        }
        const parsed = payloadSchema.safeParse({prompt: v.prompt, model: v.model});
        if (!parsed.success) {
          ctx.addIssue({code: 'custom', message: parsed.error.issues[0]!.message});
          return z.NEVER;
        }
        return {
          type,
          prompt: parsed.data.prompt,
          ...(parsed.data.model ? {model: parsed.data.model} : {}),
          ...pickSharedHookFields(v),
        };
      });
  };

  const mcpPayloadSchema = z.object({
    server: hookMcpServerSchema,
    tool: hookMcpToolSchema,
    input: z
      .custom<Record<string, unknown>>(isPlainRecord, {error: 'ignored mcp_tool hook with non-object input'})
      .transform((val, ctx) => {
        const res = sanitizeHookMcpInput(val, transformString);
        if (!res.ok) {
          ctx.addIssue({code: 'custom', message: res.message});
          return z.NEVER;
        }
        return res.input;
      })
      .optional(),
  });

  const mcpSchema = z
    .object({
      type: z.literal('mcp_tool'),
      ...baseShapeFor('mcp_tool'),
      server: z.unknown().optional(),
      tool: z.unknown().optional(),
      input: z.unknown().optional(),
    })
    .transform((v, ctx): HookMcpToolDefinition => {
      if (HOOK_NO_MCP_EVENTS.has(event)) {
        ctx.addIssue({code: 'custom', message: `ignored mcp_tool hook on ${event}`});
        return z.NEVER;
      }
      const parsed = mcpPayloadSchema.safeParse({server: v.server, tool: v.tool, input: v.input});
      if (!parsed.success) {
        ctx.addIssue({code: 'custom', message: parsed.error.issues[0]!.message});
        return z.NEVER;
      }
      return {
        type: 'mcp_tool',
        server: parsed.data.server,
        tool: parsed.data.tool,
        ...(parsed.data.input ? {input: parsed.data.input} : {}),
        ...pickSharedHookFields(v),
      };
    });

  return z
    .discriminatedUnion(
      'type',
      [commandSchema, mcpSchema, httpSchema, buildModelEvalSchema('prompt'), buildModelEvalSchema('agent')],
      {error: () => 'ignored hook (expected type "command", "mcp_tool", "http", "prompt", or "agent")'},
    )
    .superRefine((val, ctx) => {
      if ('async' in val && val.onFailure === 'block' && val.async) {
        ctx.addIssue({code: 'custom', message: UNBLOCKABLE_ASYNC_MSG});
      }
    });
}

/** Validates and normalizes one hook handler (`command`, `mcp_tool`, `http`, `prompt`, or `agent`) for settings and plugins. */
export function parseHookHandlerDefinition(
  raw: unknown,
  options: ParseHookHandlerOptions,
  diagnostics: string[],
): ParsedHookHandler | undefined {
  const {event, labelPrefix} = options;
  if (!isPlainRecord(raw)) {
    diagnostics.push(`${labelPrefix}: ignored non-object hook definition`);
    return undefined;
  }
  const normalizedRaw: Record<string, unknown> = {...raw};
  if (normalizedRaw.type === undefined && typeof normalizedRaw.command === 'string') {
    normalizedRaw.type = 'command';
  }
  if (normalizedRaw.commandWindows === undefined && normalizedRaw.command_windows !== undefined) {
    normalizedRaw.commandWindows = normalizedRaw.command_windows;
  }
  const result = createHookHandlerSchema(options).safeParse(normalizedRaw);
  if (!result.success) {
    diagnostics.push(`${labelPrefix}: ${result.error.issues[0]!.message}`);
    return undefined;
  }
  const definition = result.data;
  return {
    definition,
    configured: hookDefinitionToConfigured(
      options.scope,
      event,
      options.matcher,
      definition,
      options.pluginId,
      options.pluginRoot,
    ),
  };
}

/** Converts a validated `HookHandlerDefinition` into runtime `ConfiguredHook` metadata. */
export function hookDefinitionToConfigured(
  scope: ConfiguredHook['scope'],
  event: HookEventName,
  matcher: string | undefined,
  hook: HookHandlerDefinition,
  pluginId?: string,
  pluginRoot?: string,
): ConfiguredHook {
  const bounds = hookTimeoutBounds(event, hook.type);
  const timeoutMs = Math.round(Math.min(bounds.maxSec, Math.max(1, hook.timeout ?? bounds.defaultSec)) * 1000);
  const shared = {
    scope,
    ...(pluginId ? {pluginId} : {}),
    ...(pluginRoot ? {pluginRoot} : {}),
    event,
    ...(matcher ? {matcher} : {}),
    ...(hook.enabled === false ? {enabled: false} : {}),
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
