import {
  isDottedQuadLike,
  isNonPublicIpv4Octets,
  isPublicUnicastIpv6Hextets,
  parseIpv4Octets,
  parseIpv6Hextets,
} from '../core/ip-address';
import {HOOK_SHORT_TIMEOUT_EVENTS, type HookEventName} from './events';
import type {ConfiguredHook, HookFailurePolicy, HookHandlerDefinition, HookHandlerType} from './types';

export const HOOK_MCP_SERVER_NAME = /^[A-Za-z0-9_-]{1,32}$/;
export const HOOK_MCP_TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;
export const HOOK_ENV_VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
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
export const FORBIDDEN_HOOK_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
export const MAX_HOOK_STATUS_MESSAGE_CHARS = 160;
const MAX_HOOK_MCP_INPUT_BYTES = 8192;
const MAX_HOOK_URL_CHARS = 2048;
const MAX_HOOK_HEADERS = 24;
const MAX_HOOK_HEADER_VALUE_CHARS = 2048;
export const MAX_HOOK_ALLOWED_ENV_VARS = 32;
export const MAX_HOOK_PROMPT_CHARS = 8000;
export const MAX_HOOK_MODEL_CHARS = 128;
export const MIN_HOOK_CONTEXT_LIMIT_BYTES = 64;
export const MAX_HOOK_CONTEXT_LIMIT_BYTES = 16384;

function isLoopbackHookHost(cleanHost: string): boolean {
  return cleanHost === 'localhost' || cleanHost === '127.0.0.1' || cleanHost === '::1';
}

function isDisallowedHookLiteralIp(cleanHost: string): boolean {
  if (isDottedQuadLike(cleanHost)) {
    const octets = parseIpv4Octets(cleanHost);
    if (!octets) return true;
    if (octets[0] === 127 && octets[1] === 0 && octets[2] === 0 && octets[3] === 1) return false;
    return isNonPublicIpv4Octets(octets, {includeTestNets: true, includeSpecialUse: true});
  }
  if (cleanHost.includes(':')) {
    if (cleanHost === '::1' || cleanHost === '0:0:0:0:0:0:0:1') return false;
    if (cleanHost.includes('%') || cleanHost.includes('.')) return true;
    const hextets = parseIpv6Hextets(cleanHost, {rejectZone: true});
    return !hextets || !isPublicUnicastIpv6Hextets(hextets, {rejectEntire2001LowBlock: true});
  }
  return false;
}

/** Xác thực URL endpoint của HTTP hook: dùng HTTPS cho host công khai, hoặc chỉ cho phép HTTP tường minh trên loopback. */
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

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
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

export function hookTimeoutBounds(event: HookEventName, type: HookHandlerType) {
  const isShort = HOOK_SHORT_TIMEOUT_EVENTS.has(event);
  return {
    defaultSec: isShort ? 3 : type === 'agent' ? 60 : type === 'prompt' ? 30 : 10,
    maxSec: isShort ? 5 : type === 'agent' ? 120 : 60,
    rejectMaxSec: type === 'agent' ? 120 : 60,
  };
}

export function sanitizeHookHeaders(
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

export function sanitizeHookMcpInput(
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

/** Chuyển đổi `HookHandlerDefinition` đã xác thực thành metadata `ConfiguredHook` cho runtime. */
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

/** Định dạng ngắn gọn các cờ metadata cho hộp thoại tin cậy hook và bản tóm tắt quyền plugin. */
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
