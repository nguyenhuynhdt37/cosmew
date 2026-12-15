import {
  HOOK_EVENTS_WITH_MATCHERS,
  HOOK_SHORT_TIMEOUT_EVENTS,
  HOOK_UNBLOCKABLE_EVENTS,
  type HookEventName,
  type HookFailurePolicy,
  type HookHandlerType,
  type HookSettingsScope,
  type ManagedHookView,
} from '@cosmew/contracts';
import {englishHookText, type HookText} from '../copy';
import type {HookFormDraftPreset} from '../types';

export const MATCHER_EVENT_SET: ReadonlySet<HookEventName> = new Set(HOOK_EVENTS_WITH_MATCHERS);
export const HANDLER_TYPES: readonly HookHandlerType[] = ['command', 'http', 'prompt', 'agent', 'mcp_tool'];
export const SCOPES: readonly HookSettingsScope[] = ['user', 'local', 'project'];

export const MCP_SERVER_RE = /^[A-Za-z0-9_-]{1,32}$/;
export const MCP_TOOL_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const ENV_VAR_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
export const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,64}$/;
export const FORBIDDEN_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'upgrade',
  'te',
  'trailer',
]);
export const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

export type HookFormFieldId =
  | 'scope'
  | 'event'
  | 'matcher'
  | 'handlerType'
  | 'command'
  | 'httpUrl'
  | 'httpHeaders'
  | 'httpEnvVars'
  | 'prompt'
  | 'model'
  | 'mcpServer'
  | 'mcpTool'
  | 'mcpInput'
  | 'statusMessage'
  | 'timeout'
  | 'async'
  | 'onFailure'
  | 'enabled'
  | 'action-save'
  | 'action-test';

export type BuilderSubView =
  | {kind: 'main'}
  | {kind: 'event-picker'}
  | {kind: 'scope-picker'}
  | {kind: 'type-picker'}
  | {
      kind: 'text-prompt';
      fieldId: HookFormFieldId;
      label: string;
      placeholder: string;
      description: string;
      multiline?: boolean;
    };

export interface HookFormValues {
  scope: HookSettingsScope;
  event: HookEventName;
  matcher: string;
  handlerType: HookHandlerType;
  command: string;
  httpUrl: string;
  httpHeaders: string;
  httpEnvVars: string;
  prompt: string;
  model: string;
  mcpServer: string;
  mcpTool: string;
  mcpInput: string;
  statusMessage: string;
  timeoutSec: string;
  isAsync: boolean;
  onFailure: HookFailurePolicy;
  enabled: boolean;
}

export function isToggleOrEnumField(id: HookFormFieldId | undefined): boolean {
  return id === 'scope' || id === 'handlerType' || id === 'async' || id === 'onFailure' || id === 'enabled';
}

export function supportsMatcherEvent(event: HookEventName): boolean {
  return MATCHER_EVENT_SET.has(event);
}

export function canBlockHookEvent(event: HookEventName): boolean {
  return !HOOK_UNBLOCKABLE_EVENTS.has(event);
}

export function supportsAsyncHandler(handlerType: HookHandlerType): boolean {
  return handlerType === 'command' || handlerType === 'http';
}

export function matcherSuggestion(event: HookEventName, t: HookText = englishHookText): string {
  switch (event) {
    case 'PreToolUse':
    case 'PostToolUse':
    case 'PostToolUseFailure':
    case 'PermissionRequest':
      return t(
        'e.g. Bash or Edit|Write|apply_patch (empty = all)',
        'Ví dụ Bash hoặc Edit|Write|apply_patch (để trống để khớp tất cả)',
      );
    case 'Notification':
      return t(
        'e.g. permission_prompt|turn_completed (empty = all)',
        'Ví dụ permission_prompt|turn_completed (để trống để khớp tất cả)',
      );
    case 'SessionStart':
      return t('e.g. startup|resume (empty = all)', 'Ví dụ startup|resume (để trống để khớp tất cả)');
    case 'SessionEnd':
      return t('e.g. exit|close (empty = all)', 'Ví dụ exit|close (để trống để khớp tất cả)');
    case 'PreCompact':
    case 'PostCompact':
      return t('e.g. manual|auto (empty = all)', 'Ví dụ manual|auto (để trống để khớp tất cả)');
    case 'ConfigChange':
      return t(
        'e.g. user_settings|project_settings (empty = all)',
        'Ví dụ user_settings|project_settings (để trống để khớp tất cả)',
      );
    default:
      return t('Regex/pattern (empty = all)', 'Biểu thức chính quy (để trống để khớp tất cả)');
  }
}

export function defaultTimeoutFor(event: HookEventName, type: HookHandlerType): number {
  if (HOOK_SHORT_TIMEOUT_EVENTS.has(event)) return 3;
  if (type === 'agent') return 60;
  if (type === 'prompt') return 30;
  return 10;
}

export function maxTimeoutFor(event: HookEventName, type: HookHandlerType): number {
  if (HOOK_SHORT_TIMEOUT_EVENTS.has(event)) return 5;
  if (type === 'agent') return 120;
  return 60;
}

export function formatHeadersForEdit(headers?: Record<string, string>): string {
  if (!headers) return '';
  return Object.entries(headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join('; ');
}

export function parseHeadersText(
  raw: string,
  t: HookText = englishHookText,
): {ok: true; headers?: Record<string, string>} | {ok: false; error: string} {
  const trimmed = raw.trim();
  if (!trimmed) return {ok: true, headers: undefined};
  const parts = trimmed
    .split(/[;\n]/)
    .map(p => p.trim())
    .filter(Boolean);
  if (parts.length > 24)
    return {ok: false, error: t('Too many HTTP headers (maximum 24).', 'Quá nhiều header HTTP (tối đa 24).')};
  const out: Record<string, string> = {};
  for (const part of parts) {
    const sep = part.indexOf(':');
    if (sep <= 0)
      return {
        ok: false,
        error: t(
          `Invalid header "${part}". Use "Header-Name: value" separated by ";".`,
          `Header "${part}" không hợp lệ. Dùng "Header-Name: value", phân cách bằng ";".`,
        ),
      };
    const key = part.slice(0, sep).trim();
    const val = part.slice(sep + 1).trim();
    if (!HEADER_NAME_RE.test(key) || FORBIDDEN_KEYS.has(key) || FORBIDDEN_HEADERS.has(key.toLowerCase())) {
      return {
        ok: false,
        error: t(
          `Invalid or forbidden HTTP header name "${key}".`,
          `Tên header HTTP "${key}" không hợp lệ hoặc bị cấm.`,
        ),
      };
    }
    out[key] = val;
  }
  return {ok: true, headers: Object.keys(out).length ? out : undefined};
}

export function parseEnvVarsText(
  raw: string,
  t: HookText = englishHookText,
): {ok: true; vars?: string[]} | {ok: false; error: string} {
  const trimmed = raw.trim();
  if (!trimmed) return {ok: true, vars: undefined};
  const items = trimmed
    .split(/[,\s]+/)
    .map(item => item.trim())
    .filter(Boolean);
  const unique = [...new Set(items)];
  if (unique.length > 32)
    return {
      ok: false,
      error: t('Too many allowedEnvVars (maximum 32).', 'Quá nhiều mục trong allowedEnvVars (tối đa 32).'),
    };
  for (const name of unique) {
    if (!ENV_VAR_RE.test(name)) {
      return {
        ok: false,
        error: t(
          `Invalid env var name "${name}" (must match [A-Za-z_][A-Za-z0-9_]*).`,
          `Tên biến môi trường "${name}" không hợp lệ (phải khớp [A-Za-z_][A-Za-z0-9_]*).`,
        ),
      };
    }
  }
  return {ok: true, vars: unique.length ? unique : undefined};
}

export function deriveInitialValues(
  mode: 'add' | 'edit',
  hook?: ManagedHookView,
  preset?: HookFormDraftPreset,
): HookFormValues {
  const def = mode === 'edit' ? hook?.definition : preset?.definition;
  const rawScope = mode === 'edit' ? hook?.scope : preset?.scope;
  const scope: HookSettingsScope =
    rawScope === 'local' || rawScope === 'project' || rawScope === 'user' ? rawScope : 'user';
  const event: HookEventName = (mode === 'edit' ? hook?.event : preset?.event) ?? 'PreToolUse';
  const matcher = (mode === 'edit' ? hook?.matcher : preset?.matcher) ?? '';
  const handlerType: HookHandlerType = def?.type ?? (mode === 'edit' ? hook?.handlerType : undefined) ?? 'command';

  let command = '';
  let httpUrl = '';
  let httpHeaders = '';
  let httpEnvVars = '';
  let prompt = '';
  let model = '';
  let mcpServer = '';
  let mcpTool = '';
  let mcpInput = '';

  if (def) {
    if (def.type === 'command') command = def.command;
    else if (def.type === 'http') {
      httpUrl = def.url;
      httpHeaders = formatHeadersForEdit(def.headers);
      httpEnvVars = def.allowedEnvVars?.join(', ') ?? '';
    } else if (def.type === 'prompt' || def.type === 'agent') {
      prompt = def.prompt;
      model = def.model ?? '';
    } else if (def.type === 'mcp_tool') {
      mcpServer = def.server;
      mcpTool = def.tool;
      mcpInput = def.input ? JSON.stringify(def.input) : '';
    }
  } else if (mode === 'edit' && hook) {
    if (hook.handlerType === 'command') command = hook.command;
    else if (hook.handlerType === 'http') httpUrl = hook.command;
    else if (hook.handlerType === 'prompt' || hook.handlerType === 'agent') prompt = hook.command;
    else if (hook.handlerType === 'mcp_tool') {
      const [srv = '', tool = ''] = hook.command.split(/[/.:]/);
      mcpServer = srv;
      mcpTool = tool;
    }
  }

  const statusMessage = def?.statusMessage ?? (mode === 'edit' ? hook?.statusMessage : undefined) ?? '';
  const timeoutSec =
    def?.timeout !== undefined
      ? String(def.timeout)
      : mode === 'edit' && hook
        ? String(Math.max(1, Math.round(hook.timeoutMs / 1000)))
        : '';
  const isAsync = def && 'async' in def ? Boolean(def.async) : mode === 'edit' ? Boolean(hook?.async) : false;
  const onFailure: HookFailurePolicy = def?.onFailure ?? (mode === 'edit' ? hook?.onFailure : undefined) ?? 'continue';
  const enabled = mode === 'edit' ? (hook?.enabled ?? true) : def?.enabled !== false;

  return {
    scope,
    event,
    matcher,
    handlerType,
    command,
    httpUrl,
    httpHeaders,
    httpEnvVars,
    prompt,
    model,
    mcpServer,
    mcpTool,
    mcpInput,
    statusMessage,
    timeoutSec,
    isAsync,
    onFailure,
    enabled,
  };
}
