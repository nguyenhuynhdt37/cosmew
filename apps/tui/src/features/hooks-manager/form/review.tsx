/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, onCleanup, onMount, Show} from 'solid-js';
import type {HookEventName, HookHandlerDefinition, HookImportCandidate, HookSettingsScope} from '@cosmew/contracts';
import {useTranslateText} from '../../../contexts/ui-language';
import {OpenDialogPrompt} from '../../../ui/dialog/open-dialog-prompt';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import {safeText} from '../../../ui/primitives/text-line';
import type {OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import type {AddHookChoice} from '../types';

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
