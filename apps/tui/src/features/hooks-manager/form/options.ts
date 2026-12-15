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

export function buildHookFormOptions(
  values: HookFormValues,
  mode: 'add' | 'edit',
  t: HookText,
): OpenDialogSelectOption<HookFormFieldId>[] {
  const ev = values.event;
  const type = values.handlerType;
  const sc = values.scope;
  const supportsMatcher = supportsMatcherEvent(ev);
  const canBlockEvent = canBlockHookEvent(ev);
  const supportsAsync = supportsAsyncHandler(type);

  const rows: OpenDialogSelectOption<HookFormFieldId>[] = [
    {
      id: 'scope',
      value: 'scope',
      title: t('Scope', 'Phạm vi'),
      category: t('Trigger', 'Kích hoạt'),
      description:
        sc === 'user'
          ? t('~/.cosmew/settings.json — active immediately', '~/.cosmew/settings.json · Có hiệu lực ngay')
          : sc === 'local'
            ? t(
                '.cosmew/settings.local.json — SHA-256 trust required',
                '.cosmew/settings.local.json · Cần duyệt mã băm SHA-256',
              )
            : t(
                '.cosmew/settings.json — shared, SHA-256 trust required',
                '.cosmew/settings.json · Dùng chung, cần duyệt mã băm SHA-256',
              ),
      footer:
        sc === 'user'
          ? t('User ✓', 'Người dùng ✓')
          : sc === 'local'
            ? t('Local ⚠', 'Cục bộ ⚠')
            : t('Project ⚠', 'Dự án ⚠'),
      footerTone: sc === 'user' ? 'success' : 'warning',
    },
    {
      id: 'event',
      value: 'event',
      title: t('Event', 'Sự kiện'),
      category: t('Trigger', 'Kích hoạt'),
      description: hookEventDescription(ev, t),
      footer: ev,
      footerTone: 'accent',
    },
  ];

  if (supportsMatcher) {
    rows.push({
      id: 'matcher',
      value: 'matcher',
      title: t('Matcher', 'Quy tắc khớp'),
      category: t('Trigger', 'Kích hoạt'),
      description: values.matcher ? safeText(values.matcher) : matcherSuggestion(ev, t),
      footer: values.matcher ? safeText(values.matcher) : t('All', 'Tất cả'),
      footerTone: values.matcher ? 'path' : 'dim',
    });
  }

  rows.push({
    id: 'handlerType',
    value: 'handlerType',
    title: t('Handler Type', 'Loại bộ xử lý'),
    category: t('Handler', 'Bộ xử lý'),
    description: 'command · http · prompt · agent · mcp_tool',
    footer: type,
    footerTone: 'accent',
  });

  if (type === 'command') {
    const cmd = values.command.trim();
    rows.push({
      id: 'command',
      value: 'command',
      title: t('Command', 'Lệnh'),
      category: t('Handler', 'Bộ xử lý'),
      description: cmd ? safeText(cmd) : t('Press Enter to enter shell command', 'Nhấn Enter để nhập lệnh shell'),
      footer: cmd ? t('Set ✓', 'Đã đặt ✓') : t('Required', 'Bắt buộc'),
      footerTone: cmd ? 'success' : 'warning',
    });
  } else if (type === 'http') {
    const u = values.httpUrl.trim();
    rows.push(
      {
        id: 'httpUrl',
        value: 'httpUrl',
        title: 'URL',
        category: t('Handler', 'Bộ xử lý'),
        description: u ? safeText(u) : 'https://... or http://localhost:...',
        footer: u ? t('Set ✓', 'Đã đặt ✓') : t('Required', 'Bắt buộc'),
        footerTone: u ? 'success' : 'warning',
      },
      {
        id: 'httpHeaders',
        value: 'httpHeaders',
        title: t('Headers', 'Header'),
        category: t('Handler', 'Bộ xử lý'),
        description: values.httpHeaders.trim()
          ? safeText(values.httpHeaders)
          : t('Optional (Key: Value; ...)', 'Tùy chọn (Key: Value; ...)'),
        footer: values.httpHeaders.trim() ? t('Set', 'Đã đặt') : t('Optional', 'Tùy chọn'),
        footerTone: 'dim',
      },
      {
        id: 'httpEnvVars',
        value: 'httpEnvVars',
        title: t('Allowed env vars', 'Biến môi trường được phép'),
        category: t('Handler', 'Bộ xử lý'),
        description: values.httpEnvVars.trim()
          ? safeText(values.httpEnvVars)
          : t('Optional comma-separated env names', 'Tên biến môi trường tùy chọn, phân cách bằng dấu phẩy'),
        footer: values.httpEnvVars.trim() ? t('Set', 'Đã đặt') : t('Optional', 'Tùy chọn'),
        footerTone: 'dim',
      },
    );
  } else if (type === 'prompt' || type === 'agent') {
    const pr = values.prompt.trim();
    rows.push(
      {
        id: 'prompt',
        value: 'prompt',
        title: type === 'agent' ? t('Agent prompt', 'Lời nhắc cho agent') : t('Prompt', 'Lời nhắc'),
        category: t('Handler', 'Bộ xử lý'),
        description: pr ? safeText(pr) : t('Press Enter to write prompt template', 'Nhấn Enter để nhập mẫu lời nhắc'),
        footer: pr ? t('Set ✓', 'Đã đặt ✓') : t('Required', 'Bắt buộc'),
        footerTone: pr ? 'success' : 'warning',
      },
      {
        id: 'model',
        value: 'model',
        title: t('Model', 'Mô hình'),
        category: t('Handler', 'Bộ xử lý'),
        description: values.model.trim()
          ? safeText(values.model)
          : t('Default session model', 'Mô hình mặc định của phiên'),
        footer: values.model.trim() ? safeText(values.model.trim()) : t('Default', 'Mặc định'),
        footerTone: 'dim',
      },
    );
  } else if (type === 'mcp_tool') {
    const srv = values.mcpServer.trim();
    const tool = values.mcpTool.trim();
    rows.push(
      {
        id: 'mcpServer',
        value: 'mcpServer',
        title: t('MCP Server', 'Máy chủ MCP'),
        category: t('Handler', 'Bộ xử lý'),
        description: srv || t('Required server name', 'Bắt buộc có tên máy chủ'),
        footer: srv || t('Required', 'Bắt buộc'),
        footerTone: srv ? 'success' : 'warning',
      },
      {
        id: 'mcpTool',
        value: 'mcpTool',
        title: t('MCP Tool', 'Công cụ MCP'),
        category: t('Handler', 'Bộ xử lý'),
        description: tool || t('Required tool name', 'Bắt buộc có tên công cụ'),
        footer: tool || t('Required', 'Bắt buộc'),
        footerTone: tool ? 'success' : 'warning',
      },
      {
        id: 'mcpInput',
        value: 'mcpInput',
        title: t('JSON Input', 'Đầu vào JSON'),
        category: t('Handler', 'Bộ xử lý'),
        description: values.mcpInput.trim()
          ? safeText(values.mcpInput)
          : t('Optional JSON object', 'Đối tượng JSON tùy chọn'),
        footer: values.mcpInput.trim() ? t('Set', 'Đã đặt') : t('Optional', 'Tùy chọn'),
        footerTone: 'dim',
      },
    );
  }

  rows.push(
    {
      id: 'timeout',
      value: 'timeout',
      title: t('Timeout (sec)', 'Thời hạn (giây)'),
      category: t('Options', 'Tùy chọn'),
      description: t(
        `1..${maxTimeoutFor(ev, type)}s (default ${defaultTimeoutFor(ev, type)}s)`,
        `1..${maxTimeoutFor(ev, type)} giây (mặc định ${defaultTimeoutFor(ev, type)} giây)`,
      ),
      footer: values.timeoutSec.trim() ? `${values.timeoutSec.trim()}s` : `${defaultTimeoutFor(ev, type)}s`,
      footerTone: 'dim',
    },
    {
      id: 'statusMessage',
      value: 'statusMessage',
      title: t('Status message', 'Thông báo trạng thái'),
      category: t('Options', 'Tùy chọn'),
      description: values.statusMessage.trim()
        ? safeText(values.statusMessage)
        : t('Optional progress message', 'Thông báo tiến độ tùy chọn'),
      footer: values.statusMessage.trim() ? t('Set', 'Đã đặt') : t('Optional', 'Tùy chọn'),
      footerTone: 'dim',
    },
  );

  if (supportsAsync) {
    rows.push({
      id: 'async',
      value: 'async',
      title: t('Async (background)', 'Bất đồng bộ (chạy nền)'),
      category: t('Options', 'Tùy chọn'),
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
    category: t('Options', 'Tùy chọn'),
    description: t('Behavior when hook returns an error or times out', 'Cách xử lý khi hook báo lỗi hoặc hết thời hạn'),
    footer: effectiveFailure,
    footerTone: effectiveFailure === 'block' ? 'warning' : 'dim',
  });

  if (mode === 'edit') {
    rows.push({
      id: 'enabled',
      value: 'enabled',
      title: t('Enabled', 'Bật'),
      category: t('Options', 'Tùy chọn'),
      description: values.enabled
        ? t('Hook runs when triggered', 'Hook chạy khi được kích hoạt')
        : t('Hook stays saved but disabled', 'Hook được lưu ở trạng thái tắt'),
      footer: values.enabled ? t('Enabled ✓', 'Đã bật ✓') : t('Disabled ○', 'Đã tắt ○'),
      footerTone: values.enabled ? 'success' : 'dim',
    });
  }

  rows.push(
    {
      id: 'action-save',
      value: 'action-save',
      title:
        mode === 'edit'
          ? t('Save changes', 'Lưu thay đổi')
          : t(`Save hook to ${sc}`, `Lưu hook vào cài đặt ${hookScopeLabel(sc, t)}`),
      category: t('Actions', 'Thao tác'),
      description: t('Validate and write hook definition to settings', 'Kiểm tra rồi lưu cấu hình hook'),
      footer: 'Ctrl+S',
      footerTone: 'success',
    },
    {
      id: 'action-test',
      value: 'action-test',
      title: t('Dry-run / Test hook', 'Mô phỏng / chạy thử hook'),
      category: t('Actions', 'Thao tác'),
      description: t(
        'Run safe dry-run matcher & validation check before saving',
        'Mô phỏng để thử quy tắc khớp và kiểm tra cấu hình trước khi lưu',
      ),
      footer: 'Ctrl+T',
      footerTone: 'path',
    },
  );

  return rows;
}
