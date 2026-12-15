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

export function buildValidatedDraft(values: HookFormValues, t: HookText = englishHookText): HookFormValidationResult {
  const errors: string[] = [];
  const ev = values.event;
  const type = values.handlerType;
  const supportsMatcher = supportsMatcherEvent(ev);
  const canBlockEvent = canBlockHookEvent(ev);
  const supportsAsync = supportsAsyncHandler(type);
  const trimmedMatcher = supportsMatcher ? values.matcher.trim() || undefined : undefined;

  if (type === 'mcp_tool' && HOOK_NO_MCP_EVENTS.has(ev)) {
    errors.push(t(`mcp_tool hooks are not supported on ${ev}.`, `${ev} không hỗ trợ hook mcp_tool.`));
  }
  if ((type === 'prompt' || type === 'agent') && HOOK_NO_MODEL_EVAL_EVENTS.has(ev)) {
    errors.push(t(`${type} hooks are not supported on ${ev}.`, `${ev} không hỗ trợ hook ${type}.`));
  }

  let parsedTimeout: number | undefined;
  const rawTimeout = values.timeoutSec.trim();
  if (rawTimeout) {
    const n = Number(rawTimeout);
    const max = maxTimeoutFor(ev, type);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1 || n > max) {
      errors.push(
        t(
          `Timeout must be an integer between 1 and ${max} seconds for ${ev}/${type}.`,
          `Thời hạn của ${ev}/${type} phải là số nguyên từ 1 đến ${max} giây.`,
        ),
      );
    } else {
      parsedTimeout = n;
    }
  }

  const effectiveAsync = supportsAsync && values.isAsync;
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

  const shared = {
    ...(values.enabled === false ? {enabled: false} : {}),
    ...(parsedTimeout !== undefined ? {timeout: parsedTimeout} : {}),
    ...(trimmedStatus ? {statusMessage: trimmedStatus} : {}),
    ...(effectiveOnFailure === 'block' ? {onFailure: 'block' as const} : {}),
  };

  let definition: HookHandlerDefinition | undefined;

  if (type === 'command') {
    const cmd = values.command.trim();
    if (!cmd) errors.push(t('Command is required.', 'Bắt buộc nhập lệnh.'));
    else {
      definition = {
        type: 'command',
        command: cmd,
        ...(effectiveAsync ? {async: true} : {}),
        ...shared,
      };
    }
  } else if (type === 'http') {
    const rawUrl = values.httpUrl.trim();
    if (!rawUrl) {
      errors.push(
        t(
          'HTTP URL is required (https://... or http://localhost...).',
          'Bắt buộc nhập URL HTTP (https://... hoặc http://localhost...).',
        ),
      );
    } else {
      const checked = validateHookHttpUrl(rawUrl);
      if (!checked.ok) {
        errors.push(t(`Invalid HTTP URL: ${checked.reason}.`, `URL HTTP không hợp lệ: ${checked.reason}.`));
      } else {
        const headersRes = parseHeadersText(values.httpHeaders, t);
        if (!headersRes.ok) errors.push(headersRes.error);
        const envRes = parseEnvVarsText(values.httpEnvVars, t);
        if (!envRes.ok) errors.push(envRes.error);
        if (headersRes.ok && envRes.ok) {
          definition = {
            type: 'http',
            url: checked.url.href,
            ...(headersRes.headers ? {headers: headersRes.headers} : {}),
            ...(envRes.vars ? {allowedEnvVars: envRes.vars} : {}),
            ...(effectiveAsync ? {async: true} : {}),
            ...shared,
          };
        }
      }
    }
  } else if (type === 'prompt' || type === 'agent') {
    const pr = values.prompt.trim();
    if (!pr)
      errors.push(
        t(
          `${type === 'agent' ? 'Agent prompt' : 'Prompt'} template is required.`,
          `Bắt buộc nhập mẫu ${type === 'agent' ? 'lời nhắc cho agent' : 'lời nhắc'}.`,
        ),
      );
    else {
      const m = values.model.trim();
      definition = {
        type,
        prompt: pr,
        ...(m ? {model: m} : {}),
        ...shared,
      };
    }
  } else if (type === 'mcp_tool') {
    const srv = values.mcpServer.trim();
    const tool = values.mcpTool.trim();
    if (!srv || !MCP_SERVER_RE.test(srv) || FORBIDDEN_KEYS.has(srv)) {
      errors.push(t('MCP Server must match [A-Za-z0-9_-]{1,32}.', 'Tên máy chủ MCP phải khớp [A-Za-z0-9_-]{1,32}.'));
    }
    if (!tool || !MCP_TOOL_RE.test(tool) || FORBIDDEN_KEYS.has(tool)) {
      errors.push(t('MCP Tool must match [A-Za-z0-9_-]{1,64}.', 'Tên công cụ MCP phải khớp [A-Za-z0-9_-]{1,64}.'));
    }
    let parsedInput: Record<string, unknown> | undefined;
    const rawJson = values.mcpInput.trim();
    if (rawJson) {
      try {
        const val: unknown = JSON.parse(rawJson);
        if (!val || typeof val !== 'object' || Array.isArray(val)) {
          errors.push(
            t(
              'MCP JSON input must be a JSON object (e.g. {"path": "."}).',
              'Đầu vào MCP phải là đối tượng JSON, ví dụ {"path": "."}.',
            ),
          );
        } else {
          parsedInput = val as Record<string, unknown>;
        }
      } catch {
        errors.push(t('MCP JSON input is not valid JSON.', 'Đầu vào MCP không phải JSON hợp lệ.'));
      }
    }
    if (errors.length === 0) {
      definition = {
        type: 'mcp_tool',
        server: srv,
        tool,
        ...(parsedInput ? {input: parsedInput} : {}),
        ...shared,
      };
    }
  }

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
