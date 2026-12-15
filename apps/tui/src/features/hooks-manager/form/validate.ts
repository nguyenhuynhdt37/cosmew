import {
  HOOK_NO_MCP_EVENTS,
  HOOK_NO_MODEL_EVAL_EVENTS,
  validateHookHttpUrl,
  type HookFailurePolicy,
  type HookHandlerDefinition,
} from '@cosmew/contracts';
import {safeText} from '../../../ui/primitives/text-layout';
import {englishHookText, type HookText} from '../copy';
import {
  canBlockHookEvent,
  FORBIDDEN_KEYS,
  maxTimeoutFor,
  MCP_SERVER_RE,
  MCP_TOOL_RE,
  parseEnvVarsText,
  parseHeadersText,
  supportsAsyncHandler,
  supportsMatcherEvent,
  type HookFormValues,
} from './state';

export type HookFormValidationResult =
  {ok: true; definition: HookHandlerDefinition; matcher?: string} | {ok: false; errors: string[]};

interface SharedHandlerFields {
  enabled?: false;
  timeout?: number;
  statusMessage?: string;
  onFailure?: 'block';
}

function parseHookTimeout(values: HookFormValues, t: HookText, errors: string[]): number | undefined {
  const rawTimeout = values.timeoutSec.trim();
  if (!rawTimeout) return undefined;
  const n = Number(rawTimeout);
  const max = maxTimeoutFor(values.event, values.handlerType);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1 || n > max) {
    errors.push(
      t(
        `Timeout must be an integer between 1 and ${max} seconds for ${values.event}/${values.handlerType}.`,
        `Thời hạn của ${values.event}/${values.handlerType} phải là số nguyên từ 1 đến ${max} giây.`,
      ),
    );
    return undefined;
  }
  return n;
}

function validateCommandHandler(
  values: HookFormValues,
  effectiveAsync: boolean,
  shared: SharedHandlerFields,
  t: HookText,
  errors: string[],
): HookHandlerDefinition | undefined {
  const cmd = values.command.trim();
  if (!cmd) {
    errors.push(t('Command is required.', 'Bắt buộc nhập lệnh.'));
    return undefined;
  }
  return {type: 'command', command: cmd, ...(effectiveAsync ? {async: true} : {}), ...shared};
}

function validateHttpHandler(
  values: HookFormValues,
  effectiveAsync: boolean,
  shared: SharedHandlerFields,
  t: HookText,
  errors: string[],
): HookHandlerDefinition | undefined {
  const rawUrl = values.httpUrl.trim();
  if (!rawUrl) {
    errors.push(
      t(
        'HTTP URL is required (https://... or http://localhost...).',
        'Bắt buộc nhập URL HTTP (https://... hoặc http://localhost...).',
      ),
    );
    return undefined;
  }
  const checked = validateHookHttpUrl(rawUrl);
  if (!checked.ok) {
    errors.push(t(`Invalid HTTP URL: ${checked.reason}.`, `URL HTTP không hợp lệ: ${checked.reason}.`));
    return undefined;
  }
  const headersRes = parseHeadersText(values.httpHeaders, t);
  if (!headersRes.ok) errors.push(headersRes.error);
  const envRes = parseEnvVarsText(values.httpEnvVars, t);
  if (!envRes.ok) errors.push(envRes.error);
  if (!headersRes.ok || !envRes.ok) return undefined;
  return {
    type: 'http',
    url: checked.url.href,
    ...(headersRes.headers ? {headers: headersRes.headers} : {}),
    ...(envRes.vars ? {allowedEnvVars: envRes.vars} : {}),
    ...(effectiveAsync ? {async: true} : {}),
    ...shared,
  };
}

function validatePromptHandler(
  values: HookFormValues,
  type: 'prompt' | 'agent',
  shared: SharedHandlerFields,
  t: HookText,
  errors: string[],
): HookHandlerDefinition | undefined {
  const pr = values.prompt.trim();
  if (!pr) {
    errors.push(
      t(
        `${type === 'agent' ? 'Agent prompt' : 'Prompt'} template is required.`,
        `Bắt buộc nhập mẫu ${type === 'agent' ? 'lời nhắc cho agent' : 'lời nhắc'}.`,
      ),
    );
    return undefined;
  }
  const m = values.model.trim();
  return {type, prompt: pr, ...(m ? {model: m} : {}), ...shared};
}

function parseMcpJsonInput(rawJson: string, t: HookText, errors: string[]): Record<string, unknown> | undefined {
  if (!rawJson) return undefined;
  try {
    const val: unknown = JSON.parse(rawJson);
    if (!val || typeof val !== 'object' || Array.isArray(val)) {
      errors.push(
        t(
          'MCP JSON input must be a JSON object (e.g. {"path": "."}).',
          'Đầu vào MCP phải là đối tượng JSON, ví dụ {"path": "."}.',
        ),
      );
      return undefined;
    }
    return val as Record<string, unknown>;
  } catch {
    errors.push(t('MCP JSON input is not valid JSON.', 'Đầu vào MCP không phải JSON hợp lệ.'));
    return undefined;
  }
}

function validateMcpToolHandler(
  values: HookFormValues,
  shared: SharedHandlerFields,
  t: HookText,
  errors: string[],
): HookHandlerDefinition | undefined {
  const srv = values.mcpServer.trim();
  const tool = values.mcpTool.trim();
  if (!srv || !MCP_SERVER_RE.test(srv) || FORBIDDEN_KEYS.has(srv)) {
    errors.push(t('MCP Server must match [A-Za-z0-9_-]{1,32}.', 'Tên máy chủ MCP phải khớp [A-Za-z0-9_-]{1,32}.'));
  }
  if (!tool || !MCP_TOOL_RE.test(tool) || FORBIDDEN_KEYS.has(tool)) {
    errors.push(t('MCP Tool must match [A-Za-z0-9_-]{1,64}.', 'Tên công cụ MCP phải khớp [A-Za-z0-9_-]{1,64}.'));
  }
  const parsedInput = parseMcpJsonInput(values.mcpInput.trim(), t, errors);
  if (errors.length > 0) return undefined;
  return {type: 'mcp_tool', server: srv, tool, ...(parsedInput ? {input: parsedInput} : {}), ...shared};
}

function buildHandlerDefinition(
  values: HookFormValues,
  effectiveAsync: boolean,
  shared: SharedHandlerFields,
  t: HookText,
  errors: string[],
): HookHandlerDefinition | undefined {
  if (values.handlerType === 'command') return validateCommandHandler(values, effectiveAsync, shared, t, errors);
  if (values.handlerType === 'http') return validateHttpHandler(values, effectiveAsync, shared, t, errors);
  if (values.handlerType === 'prompt' || values.handlerType === 'agent') {
    return validatePromptHandler(values, values.handlerType, shared, t, errors);
  }
  if (values.handlerType === 'mcp_tool') return validateMcpToolHandler(values, shared, t, errors);
  return undefined;
}

export function buildValidatedDraft(values: HookFormValues, t: HookText = englishHookText): HookFormValidationResult {
  const errors: string[] = [];
  const ev = values.event;
  const type = values.handlerType;
  const canBlockEvent = canBlockHookEvent(ev);
  const trimmedMatcher = supportsMatcherEvent(ev) ? values.matcher.trim() || undefined : undefined;

  if (type === 'mcp_tool' && HOOK_NO_MCP_EVENTS.has(ev)) {
    errors.push(t(`mcp_tool hooks are not supported on ${ev}.`, `${ev} không hỗ trợ hook mcp_tool.`));
  }
  if ((type === 'prompt' || type === 'agent') && HOOK_NO_MODEL_EVAL_EVENTS.has(ev)) {
    errors.push(t(`${type} hooks are not supported on ${ev}.`, `${ev} không hỗ trợ hook ${type}.`));
  }

  const parsedTimeout = parseHookTimeout(values, t, errors);
  const effectiveAsync = supportsAsyncHandler(type) && values.isAsync;
  const effectiveOnFailure: HookFailurePolicy =
    values.onFailure === 'block' && canBlockEvent && !effectiveAsync ? 'block' : 'continue';
  if (values.onFailure === 'block' && !canBlockEvent) {
    errors.push(
      t(
        `${ev} is observe-only and cannot use onFailure: "block".`,
        `${ev} chỉ quan sát nên không thể dùng onFailure: "block".`,
      ),
    );
  }
  if (values.onFailure === 'block' && effectiveAsync) {
    errors.push(
      t(
        'async: true cannot be combined with onFailure: "block".',
        'Không thể kết hợp async: true với onFailure: "block".',
      ),
    );
  }

  const trimmedStatus = values.statusMessage.trim();
  if (trimmedStatus.length > 160) {
    errors.push(t('Status message must be 160 characters or fewer.', 'Thông báo trạng thái dài tối đa 160 ký tự.'));
  }

  const shared: SharedHandlerFields = {
    ...(values.enabled === false ? {enabled: false} : {}),
    ...(parsedTimeout !== undefined ? {timeout: parsedTimeout} : {}),
    ...(trimmedStatus ? {statusMessage: trimmedStatus} : {}),
    ...(effectiveOnFailure === 'block' ? {onFailure: 'block' as const} : {}),
  };

  const definition = buildHandlerDefinition(values, effectiveAsync, shared, t, errors);
  if (errors.length > 0 || !definition) {
    return {ok: false, errors};
  }
  return {ok: true, definition, matcher: trimmedMatcher};
}

export function buildHookFormDetailLines(values: HookFormValues, t: HookText): readonly string[] {
  const built = buildValidatedDraft(values, t);
  const scopeHint =
    values.scope === 'user'
      ? t('User scope: activates immediately on save.', 'Phạm vi người dùng có hiệu lực ngay khi lưu.')
      : t(
          'Repo scope: requires SHA-256 trust approval in /permissions.',
          'Phạm vi kho mã yêu cầu duyệt mã băm SHA-256 trong /permissions.',
        );
  if (!built.ok) {
    return [
      `${t('Validation', 'Kiểm tra')}: ${safeText(built.errors[0] ?? t('Incomplete hook definition.', 'Cấu hình hook chưa đầy đủ.'))}`,
      scopeHint,
    ];
  }
  const compactJson = JSON.stringify({
    hooks: {[values.event]: [{...(built.matcher ? {matcher: built.matcher} : {}), hooks: [built.definition]}]},
  });
  return [`${t('Preview', 'Xem trước')}: ${safeText(compactJson)}`, scopeHint];
}
