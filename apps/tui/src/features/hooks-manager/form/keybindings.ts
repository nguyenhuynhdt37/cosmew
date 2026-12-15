import {HOOK_EVENTS, type HookEventName, type HookHandlerType, type HookSettingsScope} from '@cosmew/contracts';
import type {OpenDialogSelectKeybind, OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import type {UiThemeToken} from '../../../ui/tokens/ui-theme';
import {hookEventDescription, type HookText} from '../copy';
import {defaultTimeoutFor, MATCHER_EVENT_SET, matcherSuggestion, maxTimeoutFor, type HookFormFieldId} from './state';

export interface FieldPromptSpec {
  label: string;
  placeholder: string;
  description: string;
  multiline?: boolean;
}

export function getFieldPromptSpec(
  id: HookFormFieldId,
  event: HookEventName,
  handlerType: HookHandlerType,
  t: HookText,
): FieldPromptSpec | undefined {
  const prompts: Partial<Record<HookFormFieldId, FieldPromptSpec>> = {
    matcher: {
      label: t('Matcher', 'Quy tắc khớp'),
      placeholder: matcherSuggestion(event, t),
      description: t(
        `Regex/tool matcher for ${event}. Leave empty to match all targets.`,
        `Biểu thức chính quy hoặc tên công cụ cho ${event}. Để trống để khớp mọi đối tượng.`,
      ),
    },
    command: {
      label: t('Command', 'Lệnh'),
      placeholder: t('e.g. npx prettier --write "$FILE"', 'Ví dụ npx prettier --write "$FILE"'),
      description: t('Shell command executed when the hook triggers.', 'Lệnh shell được thực thi khi hook kích hoạt.'),
    },
    httpUrl: {
      label: t('HTTP Webhook URL', 'URL webhook HTTP'),
      placeholder: 'https://hooks.example.com/events',
      description: t(
        'HTTPS endpoint for public hosts, or http://localhost for local loopback.',
        'Dùng điểm cuối HTTPS cho máy chủ công khai hoặc http://localhost cho kết nối cục bộ.',
      ),
    },
    httpHeaders: {
      label: t('HTTP Headers', 'Header HTTP'),
      placeholder: 'Authorization: Bearer $WEBHOOK_TOKEN',
      description: t(
        'Optional headers in "Key: Value" format separated by ";".',
        'Header tùy chọn theo dạng "Key: Value", phân cách bằng ";".',
      ),
    },
    httpEnvVars: {
      label: t('Allowed Env Vars', 'Biến môi trường được phép'),
      placeholder: 'WEBHOOK_TOKEN, SLACK_SECRET',
      description: t(
        'Optional comma-separated env var names allowed for header interpolation.',
        'Tên biến môi trường được phép chèn vào header, phân cách bằng dấu phẩy.',
      ),
    },
    prompt: {
      label: handlerType === 'agent' ? t('Agent Prompt', 'Lời nhắc cho agent') : t('Prompt', 'Lời nhắc'),
      placeholder: t(
        'Evaluate whether this action follows repository policy…',
        'Đánh giá thao tác này có tuân theo quy tắc của kho mã hay không…',
      ),
      description: t(
        'Prompt text evaluated when this hook fires.',
        'Nội dung lời nhắc được đánh giá khi hook kích hoạt.',
      ),
      multiline: true,
    },
    model: {
      label: t('Model Override', 'Mô hình riêng'),
      placeholder: t('Leave empty to use session default model', 'Để trống để dùng mô hình mặc định của phiên'),
      description: t(
        'Optional model identifier override for this prompt/agent hook.',
        'Mã mô hình tùy chọn dành riêng cho hook lời nhắc hoặc agent này.',
      ),
    },
    mcpServer: {
      label: t('MCP Server', 'Máy chủ MCP'),
      placeholder: t('e.g. github', 'Ví dụ github'),
      description: t(
        'Configured MCP server name matching [A-Za-z0-9_-]{1,32}.',
        'Tên máy chủ MCP đã cấu hình và khớp [A-Za-z0-9_-]{1,32}.',
      ),
    },
    mcpTool: {
      label: t('MCP Tool', 'Công cụ MCP'),
      placeholder: t('e.g. create_comment', 'Ví dụ create_comment'),
      description: t('MCP tool name matching [A-Za-z0-9_-]{1,64}.', 'Tên công cụ MCP khớp [A-Za-z0-9_-]{1,64}.'),
    },
    mcpInput: {
      label: t('MCP JSON Input', 'Đầu vào MCP dạng JSON'),
      placeholder: '{"strict": true}',
      description: t(
        'Optional JSON object passed as input to the MCP tool.',
        'Đối tượng JSON tùy chọn làm đầu vào của công cụ MCP.',
      ),
    },
    statusMessage: {
      label: t('Status Message', 'Thông báo trạng thái'),
      placeholder: t('Short progress label shown when hook runs', 'Nhãn tiến độ ngắn hiện khi hook chạy'),
      description: t(
        'Optional message (max 160 chars) shown while the hook executes.',
        'Thông báo tùy chọn hiện khi hook chạy, tối đa 160 ký tự.',
      ),
    },
    timeout: {
      label: t('Timeout (seconds)', 'Thời hạn (giây)'),
      placeholder: `1..${maxTimeoutFor(event, handlerType)}`,
      description: t(
        `Default ${defaultTimeoutFor(event, handlerType)}s, maximum ${maxTimeoutFor(event, handlerType)}s for ${event}/${handlerType}.`,
        `Mặc định ${defaultTimeoutFor(event, handlerType)} giây, tối đa ${maxTimeoutFor(event, handlerType)} giây cho ${event}/${handlerType}.`,
      ),
    },
  };
  return prompts[id];
}

export function buildEventPickerOptions(t: HookText): OpenDialogSelectOption<HookEventName>[] {
  return HOOK_EVENTS.map(ev => ({
    id: ev,
    value: ev,
    title: ev,
    description: hookEventDescription(ev, t),
    footer: MATCHER_EVENT_SET.has(ev) ? t('Matcher', 'Quy tắc khớp') : t('Global', 'Toàn cục'),
    footerTone: (MATCHER_EVENT_SET.has(ev) ? 'path' : 'dim') as UiThemeToken,
  }));
}

export function buildScopePickerOptions(t: HookText): OpenDialogSelectOption<HookSettingsScope>[] {
  return [
    {
      id: 'user',
      value: 'user',
      title: t('User (~/.cosmew/settings.json)', 'Người dùng (~/.cosmew/settings.json)'),
      description: t('Personal settings — active immediately', 'Cài đặt cá nhân · Có hiệu lực ngay'),
      footer: t('Active now', 'Có hiệu lực ngay'),
      footerTone: 'success',
    },
    {
      id: 'local',
      value: 'local',
      title: t('Local (.cosmew/settings.local.json)', 'Cục bộ (.cosmew/settings.local.json)'),
      description: t(
        'Repository local — requires SHA-256 trust in /permissions',
        'Cài đặt cục bộ của kho mã · Cần duyệt mã băm SHA-256 trong /permissions',
      ),
      footer: t('SHA-256 trust', 'Cần duyệt mã băm SHA-256'),
      footerTone: 'warning',
    },
    {
      id: 'project',
      value: 'project',
      title: t('Project (.cosmew/settings.json)', 'Dự án (.cosmew/settings.json)'),
      description: t(
        'Shared repository settings — requires SHA-256 trust in /permissions',
        'Cài đặt chung của kho mã · Cần duyệt mã băm SHA-256 trong /permissions',
      ),
      footer: t('SHA-256 trust', 'Cần duyệt mã băm SHA-256'),
      footerTone: 'warning',
    },
  ];
}

export function buildHandlerTypePickerOptions(t: HookText): OpenDialogSelectOption<HookHandlerType>[] {
  return [
    {
      id: 'command',
      value: 'command',
      title: t('command', 'Lệnh shell'),
      description: t('Run a shell command', 'Chạy lệnh shell'),
      footer: t('Shell', 'Shell'),
      footerTone: 'accent',
    },
    {
      id: 'http',
      value: 'http',
      title: t('http', 'Webhook HTTP'),
      description: t(
        'POST event payload to HTTPS / localhost webhook',
        'Gửi dữ liệu sự kiện bằng POST đến webhook HTTPS hoặc localhost',
      ),
      footer: 'Webhook',
      footerTone: 'path',
    },
    {
      id: 'prompt',
      value: 'prompt',
      title: t('prompt', 'Lời nhắc'),
      description: t('Evaluate a single-turn LLM prompt check', 'Dùng một lượt mô hình để đánh giá lời nhắc'),
      footer: t('Model', 'Mô hình'),
      footerTone: 'path',
    },
    {
      id: 'agent',
      value: 'agent',
      title: t('agent', 'Tác nhân'),
      description: t('Run an agentic prompt evaluation', 'Dùng agent để đánh giá lời nhắc'),
      footer: t('Agent', 'Tác nhân'),
      footerTone: 'path',
    },
    {
      id: 'mcp_tool',
      value: 'mcp_tool',
      title: t('mcp_tool', 'Công cụ MCP'),
      description: t('Invoke a configured MCP server tool', 'Gọi công cụ của máy chủ MCP đã cấu hình'),
      footer: 'MCP',
      footerTone: 'path',
    },
  ];
}

export function buildHookFormKeybinds(opts: {
  mode: 'add' | 'edit';
  busy: boolean;
  t: HookText;
  onSave: () => void;
  onTest: () => void;
  onOpenPasteJson?: () => void;
}): readonly OpenDialogSelectKeybind<HookFormFieldId>[] {
  const list: OpenDialogSelectKeybind<HookFormFieldId>[] = [
    {
      id: 'save',
      chord: 'ctrl+s',
      title: opts.t('save', 'lưu'),
      tone: 'success',
      disabled: opts.busy,
      onTrigger: () => opts.onSave(),
    },
    {
      id: 'test',
      chord: 'ctrl+t',
      title: opts.t('test', 'chạy thử'),
      tone: 'path',
      disabled: opts.busy,
      onTrigger: () => opts.onTest(),
    },
  ];
  if (opts.mode === 'add' && opts.onOpenPasteJson) {
    list.push({
      id: 'paste-json',
      chord: 'ctrl+j',
      title: opts.t('paste json', 'dán JSON'),
      disabled: opts.busy,
      onTrigger: () => opts.onOpenPasteJson?.(),
    });
  }
  return list;
}
