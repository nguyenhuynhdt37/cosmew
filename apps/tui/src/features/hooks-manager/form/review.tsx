/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {useTranslateText} from '../../../contexts/ui-language';
import {OpenDialogPrompt} from '../../../ui/dialog/open-dialog-prompt';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import type {OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import type {AddHookChoice} from '../types';
import {useHookReview, type PasteJsonHookViewProps, type PasteSaveChoice} from './use-hook-review';

export type {PasteJsonHookViewProps} from './use-hook-review';

export interface AddHookChoiceViewProps {
  width: number;
  embedded?: boolean;
  busy: boolean;
  isActive: boolean;
  onChoose: (choice: AddHookChoice) => void;
  onBack: () => void;
}

/** Bảng hành động Action Sheet 2 lựa chọn kiểu OpenCode mở bằng Ctrl+A: Quick Hook Builder hoặc dán đoạn JSON. */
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

/** Luồng dán & phân tích đoạn JSON nhiều dòng dựng trên OpenDialogPrompt + OpenDialogSelect. */
export function PasteJsonHookView(props: PasteJsonHookViewProps) {
  const r = useHookReview(props);

  return (
    <Show
      when={r.reviewing()}
      fallback={
        <OpenDialogPrompt
          title={r.t('Paste Hook JSON Snippet', 'Dán JSON cấu hình hook')}
          subtitle={r.t('Claude Code or Cosmew JSON', 'JSON của Claude Code hoặc Cosmew')}
          description={r.t(
            'Paste {"hooks": {"PreToolUse": [...]}} or {"PreToolUse": [...]}. Press Enter to parse, Shift+Enter for newline.',
            'Dán {"hooks": {"PreToolUse": [...]}} hoặc {"PreToolUse": [...]}. Nhấn Enter để phân tích hoặc Shift+Enter để xuống dòng.',
          )}
          placeholder='{"hooks": {"Stop": [{"hooks": [{"type": "command", "command": "echo done"}]}]}}'
          initialValue={r.snippet()}
          multiline
          maxLength={65536}
          submitLabel={r.t('Parse JSON', 'Phân tích JSON')}
          error={r.errorText() || undefined}
          busy={r.parsing() || props.busy}
          busyText={r.parsing() ? r.t('Parsing JSON snippet…', 'Đang phân tích JSON…') : r.t('Saving…', 'Đang lưu…')}
          actions={[
            {
              id: 'clear',
              title: r.t('clear', 'xóa'),
              keybind: 'ctrl+u',
              chord: 'ctrl+u',
              onTrigger: ({setValue}) => r.clearSnippet(setValue),
            },
          ]}
          width={props.width}
          embedded={props.embedded}
          isActive={props.isActive}
          onChange={r.onSnippetChange}
          onConfirm={val => void r.runParse(val)}
          onCancel={props.onBack}
        />
      }
    >
      <OpenDialogSelect<PasteSaveChoice>
        title={r.t(
          `Parsed ${r.candidates().length} ${r.candidates().length === 1 ? 'hook' : 'hooks'} from JSON`,
          `Đã phân tích ${r.candidates().length} hook từ JSON`,
        )}
        subtitle={r.t('Choose scope to save', 'Chọn phạm vi lưu')}
        filterable={false}
        options={r.reviewOptions()}
        detailLines={() => r.reviewDetailLines()}
        notice={r.reviewNotice()}
        selectLabel={r.t('save', 'lưu')}
        closeLabel={r.t('esc edit', 'esc sửa')}
        onSelect={r.handleReviewSelect}
        width={props.width}
        embedded={props.embedded}
        isActive={props.isActive}
        onClose={() => r.setReviewing(false)}
      />
    </Show>
  );
}
