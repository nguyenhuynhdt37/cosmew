import {safeText} from '../../../ui/primitives/text-layout';
import type {OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import {hookEventDescription, hookScopeLabel, type HookText} from '../copy';
import {
  canBlockHookEvent,
  defaultTimeoutFor,
  matcherSuggestion,
  maxTimeoutFor,
  supportsAsyncHandler,
  supportsMatcherEvent,
  type HookFormFieldId,
  type HookFormValues,
} from './state';

type HookFormOption = OpenDialogSelectOption<HookFormFieldId>;

function buildScopeOption(scope: HookFormValues['scope'], t: HookText): HookFormOption {
  const details: Record<HookFormValues['scope'], {description: string; footer: string; tone: 'success' | 'warning'}> = {
    user: {
      description: t('~/.cosmew/settings.json — active immediately', '~/.cosmew/settings.json · Có hiệu lực ngay'),
      footer: t('User ✓', 'Người dùng ✓'),
      tone: 'success',
    },
    local: {
      description: t(
        '.cosmew/settings.local.json — SHA-256 trust required',
        '.cosmew/settings.local.json · Cần duyệt mã băm SHA-256',
      ),
      footer: t('Local ⚠', 'Cục bộ ⚠'),
      tone: 'warning',
    },
    project: {
      description: t(
        '.cosmew/settings.json — shared, SHA-256 trust required',
        '.cosmew/settings.json · Dùng chung, cần duyệt mã băm SHA-256',
      ),
      footer: t('Project ⚠', 'Dự án ⚠'),
      tone: 'warning',
    },
  };
  const info = details[scope];
  return {
    id: 'scope',
    value: 'scope',
    title: t('Scope', 'Phạm vi'),
    category: t('Trigger', 'Kích hoạt'),
    description: info.description,
    footer: info.footer,
    footerTone: info.tone,
  };
}

function buildTriggerOptions(values: HookFormValues, t: HookText): HookFormOption[] {
  const triggerCat = t('Trigger', 'Kích hoạt');
  const rows: HookFormOption[] = [
    buildScopeOption(values.scope, t),
    {
      id: 'event',
      value: 'event',
      title: t('Event', 'Sự kiện'),
      category: triggerCat,
      description: hookEventDescription(values.event, t),
      footer: values.event,
      footerTone: 'accent',
    },
  ];
  if (supportsMatcherEvent(values.event)) {
    rows.push({
      id: 'matcher',
      value: 'matcher',
      title: t('Matcher', 'Quy tắc khớp'),
      category: triggerCat,
      description: values.matcher ? safeText(values.matcher) : matcherSuggestion(values.event, t),
      footer: values.matcher ? safeText(values.matcher) : t('All', 'Tất cả'),
      footerTone: values.matcher ? 'path' : 'dim',
    });
  }
  return rows;
}

function buildHandlerSpecificOptions(values: HookFormValues, t: HookText): HookFormOption[] {
  const category = t('Handler', 'Bộ xử lý');
  switch (values.handlerType) {
    case 'command': {
      const cmd = values.command.trim();
      return [
        {
          id: 'command',
          value: 'command',
          title: t('Command', 'Lệnh'),
          category,
          description: cmd ? safeText(cmd) : t('Press Enter to enter shell command', 'Nhấn Enter để nhập lệnh shell'),
          footer: cmd ? t('Set ✓', 'Đã đặt ✓') : t('Required', 'Bắt buộc'),
          footerTone: cmd ? 'success' : 'warning',
        },
      ];
    }
    case 'http': {
      const url = values.httpUrl.trim();
      const headers = values.httpHeaders.trim();
      const envVars = values.httpEnvVars.trim();
      return [
        {
          id: 'httpUrl',
          value: 'httpUrl',
          title: 'URL',
          category,
          description: url ? safeText(url) : 'https://... or http://localhost:...',
          footer: url ? t('Set ✓', 'Đã đặt ✓') : t('Required', 'Bắt buộc'),
          footerTone: url ? 'success' : 'warning',
        },
        {
          id: 'httpHeaders',
          value: 'httpHeaders',
          title: t('Headers', 'Header'),
          category,
          description: headers
            ? safeText(values.httpHeaders)
            : t('Optional (Key: Value; ...)', 'Tùy chọn (Key: Value; ...)'),
          footer: headers ? t('Set', 'Đã đặt') : t('Optional', 'Tùy chọn'),
          footerTone: 'dim',
        },
        {
          id: 'httpEnvVars',
          value: 'httpEnvVars',
          title: t('Allowed env vars', 'Biến môi trường được phép'),
          category,
          description: envVars
            ? safeText(values.httpEnvVars)
            : t('Optional comma-separated env names', 'Tên biến môi trường tùy chọn, phân cách bằng dấu phẩy'),
          footer: envVars ? t('Set', 'Đã đặt') : t('Optional', 'Tùy chọn'),
          footerTone: 'dim',
        },
      ];
    }
    case 'prompt':
    case 'agent': {
      const prompt = values.prompt.trim();
      const model = values.model.trim();
      return [
        {
          id: 'prompt',
          value: 'prompt',
          title: values.handlerType === 'agent' ? t('Agent prompt', 'Lời nhắc cho agent') : t('Prompt', 'Lời nhắc'),
          category,
          description: prompt
            ? safeText(prompt)
            : t('Press Enter to write prompt template', 'Nhấn Enter để nhập mẫu lời nhắc'),
          footer: prompt ? t('Set ✓', 'Đã đặt ✓') : t('Required', 'Bắt buộc'),
          footerTone: prompt ? 'success' : 'warning',
        },
        {
          id: 'model',
          value: 'model',
          title: t('Model', 'Mô hình'),
          category,
          description: model ? safeText(values.model) : t('Default session model', 'Mô hình mặc định của phiên'),
          footer: model ? safeText(model) : t('Default', 'Mặc định'),
          footerTone: 'dim',
        },
      ];
    }
    case 'mcp_tool': {
      const server = values.mcpServer.trim();
      const tool = values.mcpTool.trim();
      const input = values.mcpInput.trim();
      return [
        {
          id: 'mcpServer',
          value: 'mcpServer',
          title: t('MCP Server', 'Máy chủ MCP'),
          category,
          description: server || t('Required server name', 'Bắt buộc có tên máy chủ'),
          footer: server || t('Required', 'Bắt buộc'),
          footerTone: server ? 'success' : 'warning',
        },
        {
          id: 'mcpTool',
          value: 'mcpTool',
          title: t('MCP Tool', 'Công cụ MCP'),
          category,
          description: tool || t('Required tool name', 'Bắt buộc có tên công cụ'),
          footer: tool || t('Required', 'Bắt buộc'),
          footerTone: tool ? 'success' : 'warning',
        },
        {
          id: 'mcpInput',
          value: 'mcpInput',
          title: t('JSON Input', 'Đầu vào JSON'),
          category,
          description: input ? safeText(values.mcpInput) : t('Optional JSON object', 'Đối tượng JSON tùy chọn'),
          footer: input ? t('Set', 'Đã đặt') : t('Optional', 'Tùy chọn'),
          footerTone: 'dim',
        },
      ];
    }
  }
}

function buildOptionSectionRows(values: HookFormValues, mode: 'add' | 'edit', t: HookText): HookFormOption[] {
  const category = t('Options', 'Tùy chọn');
  const supportsAsync = supportsAsyncHandler(values.handlerType);
  const canBlockEvent = canBlockHookEvent(values.event);
  const rows: HookFormOption[] = [
    {
      id: 'timeout',
      value: 'timeout',
      title: t('Timeout (sec)', 'Thời hạn (giây)'),
      category,
      description: t(
        `1..${maxTimeoutFor(values.event, values.handlerType)}s (default ${defaultTimeoutFor(values.event, values.handlerType)}s)`,
        `1..${maxTimeoutFor(values.event, values.handlerType)} giây (mặc định ${defaultTimeoutFor(values.event, values.handlerType)} giây)`,
      ),
      footer: values.timeoutSec.trim()
        ? `${values.timeoutSec.trim()}s`
        : `${defaultTimeoutFor(values.event, values.handlerType)}s`,
      footerTone: 'dim',
    },
    {
      id: 'statusMessage',
      value: 'statusMessage',
      title: t('Status message', 'Thông báo trạng thái'),
      category,
      description: values.statusMessage.trim()
        ? safeText(values.statusMessage)
        : t('Optional progress message', 'Thông báo tiến độ tùy chọn'),
      footer: values.statusMessage.trim() ? t('Set', 'Đã đặt') : t('Optional', 'Tùy chọn'),
      footerTone: 'dim',
    },
  ];
  if (supportsAsync) {
    rows.push({
      id: 'async',
      value: 'async',
      title: t('Async (background)', 'Bất đồng bộ (chạy nền)'),
      category,
      description: values.isAsync
        ? t('Runs non-blocking in background', 'Chạy nền mà không chặn công việc')
        : t('Runs synchronously before continuing', 'Chờ hook chạy xong rồi mới tiếp tục'),
      footer: values.isAsync ? t('Yes', 'Có') : t('No', 'Chưa'),
      footerTone: values.isAsync ? 'accent' : 'dim',
    });
  }
  const effectiveFailure = !canBlockEvent
    ? t('continue (observe-only)', 'continue (chỉ quan sát)')
    : supportsAsync && values.isAsync
      ? t('continue (async)', 'continue (bất đồng bộ)')
      : values.onFailure;
  rows.push({
    id: 'onFailure',
    value: 'onFailure',
    title: t('On failure', 'Khi có lỗi'),
    category,
    description: t('Behavior when hook returns an error or times out', 'Cách xử lý khi hook báo lỗi hoặc hết thời hạn'),
    footer: effectiveFailure,
    footerTone: effectiveFailure === 'block' ? 'warning' : 'dim',
  });
  if (mode === 'edit') {
    rows.push({
      id: 'enabled',
      value: 'enabled',
      title: t('Enabled', 'Bật'),
      category,
      description: values.enabled
        ? t('Hook runs when triggered', 'Hook chạy khi được kích hoạt')
        : t('Hook stays saved but disabled', 'Hook được lưu ở trạng thái tắt'),
      footer: values.enabled ? t('Enabled ✓', 'Đã bật ✓') : t('Disabled ○', 'Đã tắt ○'),
      footerTone: values.enabled ? 'success' : 'dim',
    });
  }
  return rows;
}

function buildActionOptions(scope: HookFormValues['scope'], mode: 'add' | 'edit', t: HookText): HookFormOption[] {
  const category = t('Actions', 'Thao tác');
  return [
    {
      id: 'action-save',
      value: 'action-save',
      title:
        mode === 'edit'
          ? t('Save changes', 'Lưu thay đổi')
          : t(`Save hook to ${scope}`, `Lưu hook vào cài đặt ${hookScopeLabel(scope, t)}`),
      category,
      description: t('Validate and write hook definition to settings', 'Kiểm tra rồi lưu cấu hình hook'),
      footer: 'Ctrl+S',
      footerTone: 'success',
    },
    {
      id: 'action-test',
      value: 'action-test',
      title: t('Dry-run / Test hook', 'Mô phỏng / chạy thử hook'),
      category,
      description: t(
        'Run safe dry-run matcher & validation check before saving',
        'Mô phỏng để thử quy tắc khớp và kiểm tra cấu hình trước khi lưu',
      ),
      footer: 'Ctrl+T',
      footerTone: 'path',
    },
  ];
}

export function buildHookFormOptions(values: HookFormValues, mode: 'add' | 'edit', t: HookText): HookFormOption[] {
  return [
    ...buildTriggerOptions(values, t),
    {
      id: 'handlerType',
      value: 'handlerType',
      title: t('Handler Type', 'Loại bộ xử lý'),
      category: t('Handler', 'Bộ xử lý'),
      description: 'command · http · prompt · agent · mcp_tool',
      footer: values.handlerType,
      footerTone: 'accent',
    },
    ...buildHandlerSpecificOptions(values, t),
    ...buildOptionSectionRows(values, mode, t),
    ...buildActionOptions(values.scope, mode, t),
  ];
}
