/** @jsxImportSource @opentui/solid */
import {englishHookText, hookEventDescription, type HookText, hookScopeLabel} from './copy';
import {useTranslateText} from '../../contexts/ui-language';
import {createEffect, createMemo, createSignal, Match, onCleanup, onMount, Show, Switch} from 'solid-js';
import {
  HOOK_EVENTS,
  HOOK_EVENTS_WITH_MATCHERS,
  HOOK_NO_MCP_EVENTS,
  HOOK_NO_MODEL_EVAL_EVENTS,
  HOOK_SHORT_TIMEOUT_EVENTS,
  HOOK_UNBLOCKABLE_EVENTS,
  validateHookHttpUrl,
  type HookEventName,
  type HookFailurePolicy,
  type HookHandlerDefinition,
  type HookHandlerType,
  type HookImportCandidate,
  type HookSettingsScope,
  type ManagedHookView,
} from '@cosmew/contracts';
import {
  OpenDialogPrompt,
  OpenDialogSelect,
  safeText,
  type OpenDialogSelectKeybind,
  type OpenDialogSelectOption,
  type OpenDialogStatusNotice,
} from '../../ui';
import type {UiThemeToken} from '../../ui/ui-theme';

const MATCHER_EVENT_SET: ReadonlySet<HookEventName> = new Set(HOOK_EVENTS_WITH_MATCHERS);
const HANDLER_TYPES: readonly HookHandlerType[] = ['command', 'http', 'prompt', 'agent', 'mcp_tool'];
const SCOPES: readonly HookSettingsScope[] = ['user', 'local', 'project'];

const MCP_SERVER_RE = /^[A-Za-z0-9_-]{1,32}$/;
const MCP_TOOL_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ENV_VAR_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,64}$/;
const FORBIDDEN_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'upgrade',
  'te',
  'trailer',
]);
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

export interface HookFormDraftPreset {
  scope?: HookSettingsScope;
  event?: HookEventName;
  matcher?: string;
  definition?: HookHandlerDefinition;
  sourceLabel?: string;
}

export interface HookFormSavePayload {
  mode: 'add' | 'edit';
  id?: string;
  scope: HookSettingsScope;
  event: HookEventName;
  matcher?: string;
  definition: HookHandlerDefinition;
}

export type AddHookChoice = 'builder' | 'paste-json';

export interface AddHookChoiceViewProps {
  width: number;
  embedded?: boolean;
  busy: boolean;
  isActive: boolean;
  onChoose: (choice: AddHookChoice) => void;
  onBack: () => void;
}

/** 2-option OpenCode Action Sheet opened by Ctrl+A: Quick Hook Builder or Paste JSON Snippet. */
export function AddHookChoiceView(props: AddHookChoiceViewProps) {
  const t = useTranslateText();
  const options: readonly OpenDialogSelectOption<AddHookChoice>[] = [
    {
      id: 'builder',
      value: 'builder',
      title: t('Quick Hook Builder', 'Trình tạo hook nhanh'),
      description: t(
        'Configure event, matcher, command / HTTP / prompt / agent / MCP & scope step-by-step',
        'Lần lượt đặt sự kiện, quy tắc khớp, loại bộ xử lý (lệnh, HTTP, lời nhắc, agent hoặc MCP) và phạm vi',
      ),
      footer: t('Builder →', 'Trình tạo →'),
      footerTone: 'accent',
    },
    {
      id: 'paste-json',
      value: 'paste-json',
      title: t('Paste JSON Snippet', 'Dán đoạn JSON'),
      description: t(
        'Paste Claude Code or Cosmew hooks JSON and import immediately',
        'Dán JSON cấu hình hook từ Claude Code hoặc Cosmew để nhập',
      ),
      footer: 'JSON →',
      footerTone: 'path',
    },
  ];

  return (
    <OpenDialogSelect<AddHookChoice>
      title={t('Add Hook', 'Thêm hook')}
      subtitle={t('Choose how to create a lifecycle hook', 'Chọn cách tạo hook vòng đời')}
      filterable={false}
      options={options}
      detailLines={active =>
        active?.value === 'paste-json'
          ? [
              t(
                'Supports full {"hooks": {"PreToolUse": [...]}} or event-map {"PreToolUse": [...]} JSON.',
                'Hỗ trợ JSON đầy đủ {"hooks": {"PreToolUse": [...]}} hoặc ánh xạ sự kiện {"PreToolUse": [...]}.',
              ),
              t(
                'Parses and validates all hooks before writing to User or Local settings.',
                'Phân tích và kiểm tra các hook trước khi lưu vào cài đặt người dùng hoặc cài đặt cục bộ.',
              ),
            ]
          : [
              t(
                'Guided 1-column builder for command, HTTP webhook, prompt, agent, and MCP tool hooks.',
                'Trình tạo từng bước cho hook lệnh, webhook HTTP, lời nhắc, agent và công cụ MCP.',
              ),
              t(
                'User scope activates immediately; Local/Project scope requires SHA-256 trust in /permissions.',
                'Phạm vi người dùng có hiệu lực ngay. Phạm vi cục bộ hoặc dự án yêu cầu duyệt mã băm SHA-256 trong /permissions.',
              ),
            ]
      }
      selectLabel={t('open', 'mở')}
      closeLabel={t('esc back', 'esc quay lại')}
      onSelect={opt => {
        if (!props.busy) props.onChoose(opt.value);
      }}
      width={props.width}
      embedded={props.embedded}
      isActive={props.isActive}
      onClose={props.onBack}
    />
  );
}

export interface PasteJsonHookViewProps {
  initialText?: string;
  autoParse?: boolean;
  width: number;
  embedded?: boolean;
  busy: boolean;
  isActive: boolean;
  onParseSnippet: (text: string) => Promise<{candidates: HookImportCandidate[]; problems: string[]}>;
  onImportParsed: (
    scope: HookSettingsScope,
    items: Array<{event: HookEventName; matcher?: string; definition: HookHandlerDefinition}>,
  ) => void;
  onBack: () => void;
}

type PasteSaveChoice = 'user' | 'local' | 'edit';

/** Multiline JSON snippet paste & parse flow built on OpenDialogPrompt + OpenDialogSelect. */
export function PasteJsonHookView(props: PasteJsonHookViewProps) {
  const t = useTranslateText();
  const [snippet, setSnippet] = createSignal(props.initialText ?? '');
  const [parsing, setParsing] = createSignal(false);
  const [errorText, setErrorText] = createSignal('');
  const [candidates, setCandidates] = createSignal<HookImportCandidate[]>([]);
  const [problems, setProblems] = createSignal<string[]>([]);
  const [reviewing, setReviewing] = createSignal(false);

  let mounted = true;
  onCleanup(() => {
    mounted = false;
  });

  const runParse = async (rawText: string) => {
    const trimmed = rawText.trim();
    setSnippet(rawText);
    if (!trimmed) {
      setErrorText(
        t(
          'Paste a JSON hooks snippet first (e.g. {"hooks": {"PreToolUse": [...]}}).',
          'Trước tiên hãy dán đoạn JSON cấu hình hook, ví dụ {"hooks": {"PreToolUse": [...]}}.',
        ),
      );
      return;
    }
    setParsing(true);
    setErrorText('');
    setProblems([]);
    try {
      const res = await props.onParseSnippet(trimmed);
      if (!mounted) return;
      setCandidates(res.candidates);
      setProblems(res.problems);
      if (res.candidates.length > 0) {
        setReviewing(true);
      } else {
        setErrorText(
          res.problems[0] ??
            t('No valid hook entries were found in that JSON snippet.', 'Không tìm thấy hook hợp lệ trong đoạn JSON.'),
        );
      }
    } finally {
      if (mounted) setParsing(false);
    }
  };

  onMount(() => {
    if (props.autoParse && props.initialText?.trim()) {
      void runParse(props.initialText);
    }
  });

  const reviewOptions = createMemo<OpenDialogSelectOption<PasteSaveChoice>[]>(() => {
    const count = candidates().length;
    const noun = count === 1 ? 'hook' : 'hooks';
    return [
      {
        id: 'save-user',
        value: 'user',
        title: t(
          `Save ${count} ${noun} to User (~/.cosmew/settings.json)`,
          `Lưu ${count} hook vào cài đặt người dùng (~/.cosmew/settings.json)`,
        ),
        category: t('Destination Scope', 'Phạm vi lưu'),
        description: t('Personal settings — active immediately', 'Cài đặt cá nhân · Có hiệu lực ngay'),
        footer: t('Active now', 'Có hiệu lực ngay'),
        footerTone: 'success',
        disabled: props.busy,
      },
      {
        id: 'save-local',
        value: 'local',
        title: t(
          `Save ${count} ${noun} to Local (.cosmew/settings.local.json)`,
          `Lưu ${count} hook vào cài đặt cục bộ (.cosmew/settings.local.json)`,
        ),
        category: t('Destination Scope', 'Phạm vi lưu'),
        description: t(
          'Repository local — requires SHA-256 trust in /permissions',
          'Cài đặt cục bộ của kho mã · Cần duyệt mã băm SHA-256 trong /permissions',
        ),
        footer: t('SHA-256 trust', 'Cần duyệt mã băm SHA-256'),
        footerTone: 'warning',
        disabled: props.busy,
      },
      {
        id: 'edit-json',
        value: 'edit',
        title: t('Edit JSON Snippet', 'Sửa đoạn JSON'),
        category: t('Options', 'Tùy chọn'),
        description: t(
          'Return to multiline JSON prompt and modify snippet',
          'Quay lại ô nhập JSON nhiều dòng để chỉnh sửa',
        ),
        footer: t('Back', 'Quay lại'),
        footerTone: 'dim',
        disabled: props.busy,
      },
    ];
  });

  const reviewDetailLines = createMemo<readonly string[]>(() => {
    const list = candidates();
    const lines: string[] = [];
    for (const item of list.slice(0, 2)) {
      lines.push(
        `• ${item.event}${item.matcher ? ` (${safeText(item.matcher)})` : ''} · ${item.definition.type} · ${safeText(item.summary)}`,
      );
    }
    if (list.length > 2) {
      lines.push(
        t(
          `… +${list.length - 2} more parsed ${list.length - 2 === 1 ? 'hook' : 'hooks'}`,
          `… +${list.length - 2} hook đã phân tích`,
        ),
      );
    } else if (problems().length > 0) {
      lines.push(`⚠ ${safeText(problems()[0]!)}`);
    }
    return lines.slice(0, 3);
  });

  const handleReviewSelect = (opt: OpenDialogSelectOption<PasteSaveChoice>) => {
    if (props.busy) return;
    if (opt.value === 'edit') {
      setReviewing(false);
      return;
    }
    const items = candidates().map(c => ({
      event: c.event,
      ...(c.matcher ? {matcher: c.matcher} : {}),
      definition: c.definition,
    }));
    if (items.length > 0) {
      props.onImportParsed(opt.value, items);
    }
  };

  return (
    <Show
      when={reviewing()}
      fallback={
        <OpenDialogPrompt
          title={t('Paste Hook JSON Snippet', 'Dán JSON cấu hình hook')}
          subtitle={t('Claude Code or Cosmew JSON', 'JSON của Claude Code hoặc Cosmew')}
          description={t(
            'Paste {"hooks": {"PreToolUse": [...]}} or {"PreToolUse": [...]}. Press Enter to parse, Shift+Enter for newline.',
            'Dán {"hooks": {"PreToolUse": [...]}} hoặc {"PreToolUse": [...]}. Nhấn Enter để phân tích hoặc Shift+Enter để xuống dòng.',
          )}
          placeholder='{"hooks": {"Stop": [{"hooks": [{"type": "command", "command": "echo done"}]}]}}'
          initialValue={snippet()}
          multiline
          maxLength={65536}
          submitLabel={t('Parse JSON', 'Phân tích JSON')}
          error={errorText() || undefined}
          busy={parsing() || props.busy}
          busyText={parsing() ? t('Parsing JSON snippet…', 'Đang phân tích JSON…') : t('Saving…', 'Đang lưu…')}
          actions={[
            {
              id: 'clear',
              title: t('clear', 'xóa'),
              keybind: 'ctrl+u',
              chord: 'ctrl+u',
              onTrigger: ({setValue}) => {
                setValue('');
                setSnippet('');
                setErrorText('');
              },
            },
          ]}
          width={props.width}
          embedded={props.embedded}
          isActive={props.isActive}
          onChange={val => {
            setSnippet(val);
            if (errorText()) setErrorText('');
          }}
          onConfirm={val => void runParse(val)}
          onCancel={props.onBack}
        />
      }
    >
      <OpenDialogSelect<PasteSaveChoice>
        title={t(
          `Parsed ${candidates().length} ${candidates().length === 1 ? 'hook' : 'hooks'} from JSON`,
          `Đã phân tích ${candidates().length} hook từ JSON`,
        )}
        subtitle={t('Choose scope to save', 'Chọn phạm vi lưu')}
        filterable={false}
        options={reviewOptions()}
        detailLines={() => reviewDetailLines()}
        notice={
          problems().length > 0
            ? {
                text: t(
                  `${problems().length} warning(s): ${safeText(problems()[0]!)}`,
                  `${problems().length} cảnh báo: ${safeText(problems()[0]!)}`,
                ),
                tone: 'warning',
              }
            : undefined
        }
        selectLabel={t('save', 'lưu')}
        closeLabel={t('esc edit', 'esc sửa')}
        onSelect={handleReviewSelect}
        width={props.width}
        embedded={props.embedded}
        isActive={props.isActive}
        onClose={() => setReviewing(false)}
      />
    </Show>
  );
}

type FieldId =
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

type BuilderSubView =
  | {kind: 'main'}
  | {kind: 'event-picker'}
  | {kind: 'scope-picker'}
  | {kind: 'type-picker'}
  | {
      kind: 'text-prompt';
      fieldId: FieldId;
      label: string;
      placeholder: string;
      description: string;
      multiline?: boolean;
    };

function matcherSuggestion(event: HookEventName, t: HookText = englishHookText): string {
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

function defaultTimeoutFor(event: HookEventName, type: HookHandlerType): number {
  if (HOOK_SHORT_TIMEOUT_EVENTS.has(event)) return 3;
  if (type === 'agent') return 60;
  if (type === 'prompt') return 30;
  return 10;
}

function maxTimeoutFor(event: HookEventName, type: HookHandlerType): number {
  if (HOOK_SHORT_TIMEOUT_EVENTS.has(event)) return 5;
  if (type === 'agent') return 120;
  return 60;
}

function formatHeadersForEdit(headers?: Record<string, string>): string {
  if (!headers) return '';
  return Object.entries(headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join('; ');
}

function parseHeadersText(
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

function parseEnvVarsText(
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

function deriveInitialValues(mode: 'add' | 'edit', hook?: ManagedHookView, preset?: HookFormDraftPreset) {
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

export interface HookFormViewProps {
  mode: 'add' | 'edit';
  editingHook?: ManagedHookView;
  preset?: HookFormDraftPreset;
  width: number;
  embedded?: boolean;
  busy: boolean;
  isActive: boolean;
  notice?: OpenDialogStatusNotice;
  onSave: (payload: HookFormSavePayload) => void;
  onTestDraft: (draft: {
    id?: string;
    event: HookEventName;
    matcher?: string;
    definition: HookHandlerDefinition;
  }) => void;
  onOpenPasteJson?: () => void;
  onCancel: () => void;
}

/** 1-column OpenCode Quick Hook Builder built entirely on OpenDialogSelect + OpenDialogPrompt. */
export function HookFormView(props: HookFormViewProps) {
  const t = useTranslateText();
  const initial = deriveInitialValues(props.mode, props.editingHook, props.preset);

  const [scope, setScope] = createSignal<HookSettingsScope>(initial.scope);
  const [event, setEvent] = createSignal<HookEventName>(initial.event);
  const [matcher, setMatcher] = createSignal(initial.matcher);
  const [handlerType, setHandlerType] = createSignal<HookHandlerType>(initial.handlerType);
  const [command, setCommand] = createSignal(initial.command);
  const [httpUrl, setHttpUrl] = createSignal(initial.httpUrl);
  const [httpHeaders, setHttpHeaders] = createSignal(initial.httpHeaders);
  const [httpEnvVars, setHttpEnvVars] = createSignal(initial.httpEnvVars);
  const [prompt, setPrompt] = createSignal(initial.prompt);
  const [model, setModel] = createSignal(initial.model);
  const [mcpServer, setMcpServer] = createSignal(initial.mcpServer);
  const [mcpTool, setMcpTool] = createSignal(initial.mcpTool);
  const [mcpInput, setMcpInput] = createSignal(initial.mcpInput);
  const [statusMessage, setStatusMessage] = createSignal(initial.statusMessage);
  const [timeoutSec, setTimeoutSec] = createSignal(initial.timeoutSec);
  const [isAsync, setIsAsync] = createSignal(initial.isAsync);
  const [onFailure, setOnFailure] = createSignal<HookFailurePolicy>(initial.onFailure);
  const [enabled, setEnabled] = createSignal(initial.enabled);
  const [submitError, setSubmitError] = createSignal('');
  const [subView, setSubView] = createSignal<BuilderSubView>({kind: 'main'});

  createEffect(() => {
    const preset = props.preset;
    if (props.mode !== 'add' || !preset) return;
    const next = deriveInitialValues('add', undefined, preset);
    setScope(next.scope);
    setEvent(next.event);
    setMatcher(next.matcher);
    setHandlerType(next.handlerType);
    setCommand(next.command);
    setHttpUrl(next.httpUrl);
    setHttpHeaders(next.httpHeaders);
    setHttpEnvVars(next.httpEnvVars);
    setPrompt(next.prompt);
    setModel(next.model);
    setMcpServer(next.mcpServer);
    setMcpTool(next.mcpTool);
    setMcpInput(next.mcpInput);
    setStatusMessage(next.statusMessage);
    setTimeoutSec(next.timeoutSec);
    setIsAsync(next.isAsync);
    setOnFailure(next.onFailure);
    setEnabled(next.enabled);
    setSubmitError('');
    setSubView({kind: 'main'});
  });

  const supportsMatcher = () => MATCHER_EVENT_SET.has(event());
  const canBlockEvent = () => !HOOK_UNBLOCKABLE_EVENTS.has(event());
  const supportsAsync = () => handlerType() === 'command' || handlerType() === 'http';

  const buildValidatedDraft = ():
    {ok: true; definition: HookHandlerDefinition; matcher?: string} | {ok: false; errors: string[]} => {
    const errors: string[] = [];
    const ev = event();
    const type = handlerType();
    const trimmedMatcher = supportsMatcher() ? matcher().trim() || undefined : undefined;

    if (type === 'mcp_tool' && HOOK_NO_MCP_EVENTS.has(ev)) {
      errors.push(t(`mcp_tool hooks are not supported on ${ev}.`, `${ev} không hỗ trợ hook mcp_tool.`));
    }
    if ((type === 'prompt' || type === 'agent') && HOOK_NO_MODEL_EVAL_EVENTS.has(ev)) {
      errors.push(t(`${type} hooks are not supported on ${ev}.`, `${ev} không hỗ trợ hook ${type}.`));
    }

    let parsedTimeout: number | undefined;
    const rawTimeout = timeoutSec().trim();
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

    const effectiveAsync = supportsAsync() && isAsync();
    const effectiveOnFailure: HookFailurePolicy =
      onFailure() === 'block' && canBlockEvent() && !effectiveAsync ? 'block' : 'continue';
    if (onFailure() === 'block' && !canBlockEvent()) {
      errors.push(
        t(
          `${ev} is observe-only and cannot use onFailure: "block".`,
          `${ev} chỉ quan sát nên không thể dùng onFailure: "block".`,
        ),
      );
    }
    if (onFailure() === 'block' && effectiveAsync) {
      errors.push(
        t(
          'async: true cannot be combined with onFailure: "block".',
          'Không thể kết hợp async: true với onFailure: "block".',
        ),
      );
    }

    const trimmedStatus = statusMessage().trim();
    if (trimmedStatus.length > 160) {
      errors.push(t('Status message must be 160 characters or fewer.', 'Thông báo trạng thái dài tối đa 160 ký tự.'));
    }

    const shared = {
      ...(enabled() === false ? {enabled: false} : {}),
      ...(parsedTimeout !== undefined ? {timeout: parsedTimeout} : {}),
      ...(trimmedStatus ? {statusMessage: trimmedStatus} : {}),
      ...(effectiveOnFailure === 'block' ? {onFailure: 'block' as const} : {}),
    };

    let definition: HookHandlerDefinition | undefined;

    if (type === 'command') {
      const cmd = command().trim();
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
      const rawUrl = httpUrl().trim();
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
          const headersRes = parseHeadersText(httpHeaders(), t);
          if (!headersRes.ok) errors.push(headersRes.error);
          const envRes = parseEnvVarsText(httpEnvVars(), t);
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
      const pr = prompt().trim();
      if (!pr)
        errors.push(
          t(
            `${type === 'agent' ? 'Agent prompt' : 'Prompt'} template is required.`,
            `Bắt buộc nhập mẫu ${type === 'agent' ? 'lời nhắc cho agent' : 'lời nhắc'}.`,
          ),
        );
      else {
        const m = model().trim();
        definition = {
          type,
          prompt: pr,
          ...(m ? {model: m} : {}),
          ...shared,
        };
      }
    } else if (type === 'mcp_tool') {
      const srv = mcpServer().trim();
      const tool = mcpTool().trim();
      if (!srv || !MCP_SERVER_RE.test(srv) || FORBIDDEN_KEYS.has(srv)) {
        errors.push(t('MCP Server must match [A-Za-z0-9_-]{1,32}.', 'Tên máy chủ MCP phải khớp [A-Za-z0-9_-]{1,32}.'));
      }
      if (!tool || !MCP_TOOL_RE.test(tool) || FORBIDDEN_KEYS.has(tool)) {
        errors.push(t('MCP Tool must match [A-Za-z0-9_-]{1,64}.', 'Tên công cụ MCP phải khớp [A-Za-z0-9_-]{1,64}.'));
      }
      let parsedInput: Record<string, unknown> | undefined;
      const rawJson = mcpInput().trim();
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
  };

  const handleSave = () => {
    if (props.busy) return;
    const built = buildValidatedDraft();
    if (!built.ok) {
      setSubmitError(built.errors[0] ?? t('Please complete all required fields.', 'Hãy điền tất cả trường bắt buộc.'));
      return;
    }
    setSubmitError('');
    props.onSave({
      mode: props.mode,
      id: props.editingHook?.id,
      scope: scope(),
      event: event(),
      matcher: built.matcher,
      definition: built.definition,
    });
  };

  const handleTest = () => {
    if (props.busy) return;
    const built = buildValidatedDraft();
    if (!built.ok) {
      setSubmitError(
        built.errors[0] ??
          t('Fix validation errors before running a test.', 'Hãy sửa lỗi cấu hình trước khi chạy thử.'),
      );
      return;
    }
    setSubmitError('');
    props.onTestDraft({
      id: props.editingHook?.id,
      event: event(),
      matcher: built.matcher,
      definition: built.definition,
    });
  };

  const fieldValue = (id: FieldId): string => {
    switch (id) {
      case 'matcher':
        return matcher();
      case 'command':
        return command();
      case 'httpUrl':
        return httpUrl();
      case 'httpHeaders':
        return httpHeaders();
      case 'httpEnvVars':
        return httpEnvVars();
      case 'prompt':
        return prompt();
      case 'model':
        return model();
      case 'mcpServer':
        return mcpServer();
      case 'mcpTool':
        return mcpTool();
      case 'mcpInput':
        return mcpInput();
      case 'statusMessage':
        return statusMessage();
      case 'timeout':
        return timeoutSec();
      default:
        return '';
    }
  };

  const applyFieldValue = (id: FieldId, val: string) => {
    setSubmitError('');
    switch (id) {
      case 'matcher':
        setMatcher(val);
        break;
      case 'command':
        setCommand(val);
        break;
      case 'httpUrl':
        setHttpUrl(val);
        break;
      case 'httpHeaders':
        setHttpHeaders(val);
        break;
      case 'httpEnvVars':
        setHttpEnvVars(val);
        break;
      case 'prompt':
        setPrompt(val);
        break;
      case 'model':
        setModel(val);
        break;
      case 'mcpServer':
        setMcpServer(val);
        break;
      case 'mcpTool':
        setMcpTool(val);
        break;
      case 'mcpInput':
        setMcpInput(val);
        break;
      case 'statusMessage':
        setStatusMessage(val);
        break;
      case 'timeout':
        setTimeoutSec(val);
        break;
    }
    setSubView({kind: 'main'});
  };

  const cycleField = (id: FieldId) => {
    setSubmitError('');
    if (id === 'scope') {
      const idx = SCOPES.indexOf(scope());
      setScope(SCOPES[(idx + 1) % SCOPES.length]!);
      return;
    }
    if (id === 'handlerType') {
      const idx = HANDLER_TYPES.indexOf(handlerType());
      const next = HANDLER_TYPES[(idx + 1) % HANDLER_TYPES.length]!;
      setHandlerType(next);
      if (next !== 'command' && next !== 'http') setIsAsync(false);
      return;
    }
    if (id === 'async') {
      setIsAsync(prev => {
        const next = !prev;
        if (next) setOnFailure('continue');
        return next;
      });
      return;
    }
    if (id === 'onFailure') {
      if (!canBlockEvent() || (supportsAsync() && isAsync())) {
        setOnFailure('continue');
        return;
      }
      setOnFailure(prev => (prev === 'block' ? 'continue' : 'block'));
      return;
    }
    if (id === 'enabled') {
      setEnabled(prev => !prev);
    }
  };

  const activateField = (id: FieldId) => {
    if (props.busy) return;
    setSubmitError('');
    if (id === 'action-save') {
      handleSave();
      return;
    }
    if (id === 'action-test') {
      handleTest();
      return;
    }
    if (id === 'event') {
      setSubView({kind: 'event-picker'});
      return;
    }
    if (id === 'scope') {
      setSubView({kind: 'scope-picker'});
      return;
    }
    if (id === 'handlerType') {
      setSubView({kind: 'type-picker'});
      return;
    }
    if (id === 'async' || id === 'onFailure' || id === 'enabled') {
      cycleField(id);
      return;
    }

    const prompts: Partial<
      Record<FieldId, {label: string; placeholder: string; description: string; multiline?: boolean}>
    > = {
      matcher: {
        label: t('Matcher', 'Quy tắc khớp'),
        placeholder: matcherSuggestion(event(), t),
        description: t(
          `Regex/tool matcher for ${event()}. Leave empty to match all targets.`,
          `Biểu thức chính quy hoặc tên công cụ cho ${event()}. Để trống để khớp mọi đối tượng.`,
        ),
      },
      command: {
        label: t('Command', 'Lệnh'),
        placeholder: t('e.g. npx prettier --write "$FILE"', 'Ví dụ npx prettier --write "$FILE"'),
        description: t(
          'Shell command executed when the hook triggers.',
          'Lệnh shell được thực thi khi hook kích hoạt.',
        ),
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
        label: handlerType() === 'agent' ? t('Agent Prompt', 'Lời nhắc cho agent') : t('Prompt', 'Lời nhắc'),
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
        placeholder: `1..${maxTimeoutFor(event(), handlerType())}`,
        description: t(
          `Default ${defaultTimeoutFor(event(), handlerType())}s, maximum ${maxTimeoutFor(event(), handlerType())}s for ${event()}/${handlerType()}.`,
          `Mặc định ${defaultTimeoutFor(event(), handlerType())} giây, tối đa ${maxTimeoutFor(event(), handlerType())} giây cho ${event()}/${handlerType()}.`,
        ),
      },
    };
    const spec = prompts[id];
    if (spec) {
      setSubView({kind: 'text-prompt', fieldId: id, ...spec});
    }
  };

  const options = createMemo<OpenDialogSelectOption<FieldId>[]>(() => {
    const ev = event();
    const type = handlerType();
    const sc = scope();
    const rows: OpenDialogSelectOption<FieldId>[] = [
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

    if (supportsMatcher()) {
      rows.push({
        id: 'matcher',
        value: 'matcher',
        title: t('Matcher', 'Quy tắc khớp'),
        category: t('Trigger', 'Kích hoạt'),
        description: matcher() ? safeText(matcher()) : matcherSuggestion(ev, t),
        footer: matcher() ? safeText(matcher()) : t('All', 'Tất cả'),
        footerTone: matcher() ? 'path' : 'dim',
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
      const cmd = command().trim();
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
      const u = httpUrl().trim();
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
          description: httpHeaders().trim()
            ? safeText(httpHeaders())
            : t('Optional (Key: Value; ...)', 'Tùy chọn (Key: Value; ...)'),
          footer: httpHeaders().trim() ? t('Set', 'Đã đặt') : t('Optional', 'Tùy chọn'),
          footerTone: 'dim',
        },
        {
          id: 'httpEnvVars',
          value: 'httpEnvVars',
          title: t('Allowed env vars', 'Biến môi trường được phép'),
          category: t('Handler', 'Bộ xử lý'),
          description: httpEnvVars().trim()
            ? safeText(httpEnvVars())
            : t('Optional comma-separated env names', 'Tên biến môi trường tùy chọn, phân cách bằng dấu phẩy'),
          footer: httpEnvVars().trim() ? t('Set', 'Đã đặt') : t('Optional', 'Tùy chọn'),
          footerTone: 'dim',
        },
      );
    } else if (type === 'prompt' || type === 'agent') {
      const pr = prompt().trim();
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
          description: model().trim() ? safeText(model()) : t('Default session model', 'Mô hình mặc định của phiên'),
          footer: model().trim() ? safeText(model().trim()) : t('Default', 'Mặc định'),
          footerTone: 'dim',
        },
      );
    } else if (type === 'mcp_tool') {
      const srv = mcpServer().trim();
      const tool = mcpTool().trim();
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
          description: mcpInput().trim() ? safeText(mcpInput()) : t('Optional JSON object', 'Đối tượng JSON tùy chọn'),
          footer: mcpInput().trim() ? t('Set', 'Đã đặt') : t('Optional', 'Tùy chọn'),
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
        footer: timeoutSec().trim() ? `${timeoutSec().trim()}s` : `${defaultTimeoutFor(ev, type)}s`,
        footerTone: 'dim',
      },
      {
        id: 'statusMessage',
        value: 'statusMessage',
        title: t('Status message', 'Thông báo trạng thái'),
        category: t('Options', 'Tùy chọn'),
        description: statusMessage().trim()
          ? safeText(statusMessage())
          : t('Optional progress message', 'Thông báo tiến độ tùy chọn'),
        footer: statusMessage().trim() ? t('Set', 'Đã đặt') : t('Optional', 'Tùy chọn'),
        footerTone: 'dim',
      },
    );

    if (supportsAsync()) {
      rows.push({
        id: 'async',
        value: 'async',
        title: t('Async (background)', 'Bất đồng bộ (chạy nền)'),
        category: t('Options', 'Tùy chọn'),
        description: isAsync()
          ? t('Runs non-blocking in background', 'Chạy nền mà không chặn công việc')
          : t('Runs synchronously before continuing', 'Chờ hook chạy xong rồi mới tiếp tục'),
        footer: isAsync() ? t('Yes', 'Có') : t('No', 'Chưa'),
        footerTone: isAsync() ? 'accent' : 'dim',
      });
    }

    const effectiveFailure = !canBlockEvent()
      ? t('continue (observe-only)', 'continue (chỉ quan sát)')
      : supportsAsync() && isAsync()
        ? t('continue (async)', 'continue (bất đồng bộ)')
        : onFailure();
    rows.push({
      id: 'onFailure',
      value: 'onFailure',
      title: t('On failure', 'Khi có lỗi'),
      category: t('Options', 'Tùy chọn'),
      description: t(
        'Behavior when hook returns an error or times out',
        'Cách xử lý khi hook báo lỗi hoặc hết thời hạn',
      ),
      footer: effectiveFailure,
      footerTone: effectiveFailure === 'block' ? 'warning' : 'dim',
    });

    if (props.mode === 'edit') {
      rows.push({
        id: 'enabled',
        value: 'enabled',
        title: t('Enabled', 'Bật'),
        category: t('Options', 'Tùy chọn'),
        description: enabled()
          ? t('Hook runs when triggered', 'Hook chạy khi được kích hoạt')
          : t('Hook stays saved but disabled', 'Hook được lưu ở trạng thái tắt'),
        footer: enabled() ? t('Enabled ✓', 'Đã bật ✓') : t('Disabled ○', 'Đã tắt ○'),
        footerTone: enabled() ? 'success' : 'dim',
      });
    }

    rows.push(
      {
        id: 'action-save',
        value: 'action-save',
        title:
          props.mode === 'edit'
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
  });

  const detailLines = createMemo<readonly string[]>(() => {
    const built = buildValidatedDraft();
    const scopeHint =
      scope() === 'user'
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
      hooks: {[event()]: [{...(built.matcher ? {matcher: built.matcher} : {}), hooks: [built.definition]}]},
    });
    return [`${t('Preview', 'Xem trước')}: ${safeText(compactJson)}`, scopeHint];
  });

  const effectiveNotice = createMemo<OpenDialogStatusNotice | undefined>(() => {
    if (submitError()) return {text: submitError(), tone: 'error'};
    return props.notice;
  });

  const keybinds = createMemo<readonly OpenDialogSelectKeybind<FieldId>[]>(() => {
    const list: OpenDialogSelectKeybind<FieldId>[] = [
      {
        id: 'save',
        chord: 'ctrl+s',
        title: t('save', 'lưu'),
        tone: 'success',
        disabled: props.busy,
        onTrigger: () => handleSave(),
      },
      {
        id: 'test',
        chord: 'ctrl+t',
        title: t('test', 'chạy thử'),
        tone: 'path',
        disabled: props.busy,
        onTrigger: () => handleTest(),
      },
    ];
    if (props.mode === 'add' && props.onOpenPasteJson) {
      list.push({
        id: 'paste-json',
        chord: 'ctrl+j',
        title: t('paste json', 'dán JSON'),
        disabled: props.busy,
        onTrigger: () => props.onOpenPasteJson?.(),
      });
    }
    return list;
  });

  const isToggleOrEnum = (id: FieldId | undefined) =>
    id === 'scope' || id === 'handlerType' || id === 'async' || id === 'onFailure' || id === 'enabled';

  return (
    <Switch>
      <Match when={subView().kind === 'event-picker'}>
        <OpenDialogSelect<HookEventName>
          title={t('Select Hook Event', 'Chọn sự kiện cho hook')}
          placeholder={t('Search 20 lifecycle hook events…', 'Tìm trong 20 sự kiện vòng đời của hook…')}
          current={event()}
          options={HOOK_EVENTS.map(ev => ({
            id: ev,
            value: ev,
            title: ev,
            description: hookEventDescription(ev, t),
            footer: MATCHER_EVENT_SET.has(ev) ? t('Matcher', 'Quy tắc khớp') : t('Global', 'Toàn cục'),
            footerTone: (MATCHER_EVENT_SET.has(ev) ? 'path' : 'dim') as UiThemeToken,
          }))}
          selectLabel={t('choose', 'chọn')}
          closeLabel={t('esc back', 'esc quay lại')}
          onSelect={opt => {
            setEvent(opt.value);
            if (HOOK_UNBLOCKABLE_EVENTS.has(opt.value)) setOnFailure('continue');
            setSubView({kind: 'main'});
          }}
          width={props.width}
          embedded={props.embedded}
          isActive={props.isActive}
          onClose={() => setSubView({kind: 'main'})}
        />
      </Match>

      <Match when={subView().kind === 'scope-picker'}>
        <OpenDialogSelect<HookSettingsScope>
          title={t('Select Hook Scope', 'Chọn phạm vi cho hook')}
          filterable={false}
          current={scope()}
          options={[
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
          ]}
          selectLabel={t('choose', 'chọn')}
          closeLabel={t('esc back', 'esc quay lại')}
          onSelect={opt => {
            setScope(opt.value);
            setSubView({kind: 'main'});
          }}
          width={props.width}
          embedded={props.embedded}
          isActive={props.isActive}
          onClose={() => setSubView({kind: 'main'})}
        />
      </Match>

      <Match when={subView().kind === 'type-picker'}>
        <OpenDialogSelect<HookHandlerType>
          title={t('Select Handler Type', 'Chọn loại bộ xử lý')}
          filterable={false}
          current={handlerType()}
          options={[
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
          ]}
          selectLabel={t('choose', 'chọn')}
          closeLabel={t('esc back', 'esc quay lại')}
          onSelect={opt => {
            setHandlerType(opt.value);
            if (opt.value !== 'command' && opt.value !== 'http') setIsAsync(false);
            setSubView({kind: 'main'});
          }}
          width={props.width}
          embedded={props.embedded}
          isActive={props.isActive}
          onClose={() => setSubView({kind: 'main'})}
        />
      </Match>

      <Match when={subView().kind === 'text-prompt'}>
        {(() => {
          const view = subView() as Extract<BuilderSubView, {kind: 'text-prompt'}>;
          return (
            <OpenDialogPrompt
              title={view.label}
              subtitle={`${event()} · ${handlerType()}`}
              description={view.description}
              placeholder={view.placeholder}
              initialValue={fieldValue(view.fieldId)}
              multiline={view.multiline}
              submitLabel={t('Apply', 'Áp dụng')}
              width={props.width}
              embedded={props.embedded}
              isActive={props.isActive}
              onConfirm={val => applyFieldValue(view.fieldId, val)}
              onCancel={() => setSubView({kind: 'main'})}
            />
          );
        })()}
      </Match>

      <Match when={subView().kind === 'main'}>
        <OpenDialogSelect<FieldId>
          title={
            props.mode === 'edit'
              ? t(`Edit Hook · ${event()}`, `Sửa hook · ${event()}`)
              : t(`Add Hook · ${event()}`, `Thêm hook · ${event()}`)
          }
          subtitle={
            props.preset?.sourceLabel && props.mode === 'add'
              ? t(`From ${safeText(props.preset.sourceLabel)}`, `Nguồn: ${safeText(props.preset.sourceLabel)}`)
              : undefined
          }
          filterable={false}
          options={options()}
          notice={effectiveNotice()}
          detailLines={() => detailLines()}
          spaceMode="always"
          spaceLabel={active => (isToggleOrEnum(active?.value) ? t('cycle', 'đổi') : undefined)}
          onSpace={opt => {
            if (!props.busy && isToggleOrEnum(opt.value)) cycleField(opt.value);
          }}
          selectLabel={active => {
            const id = active?.value;
            if (!id) return undefined;
            if (id === 'action-save') return t('save', 'lưu');
            if (id === 'action-test') return 'test';
            if (id === 'async' || id === 'onFailure' || id === 'enabled') return t('toggle', 'bật/tắt');
            return t('edit', 'sửa');
          }}
          closeLabel={t('esc back', 'esc quay lại')}
          onSelect={opt => activateField(opt.value)}
          keybinds={keybinds()}
          width={props.width}
          embedded={props.embedded}
          isActive={props.isActive}
          onClose={props.onCancel}
        />
      </Match>
    </Switch>
  );
}
