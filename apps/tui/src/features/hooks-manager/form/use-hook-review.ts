import {createMemo, createSignal, onCleanup, onMount} from 'solid-js';
import type {HookEventName, HookHandlerDefinition, HookImportCandidate, HookSettingsScope} from '@cosmew/contracts';
import {useTranslateText} from '../../../contexts/ui-language';
import type {OpenDialogStatusNotice} from '../../../ui/dialog/open-dialog';
import type {OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import {safeText} from '../../../ui/primitives/text-line';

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

export type PasteSaveChoice = 'user' | 'local' | 'edit';

export function useHookReview(props: PasteJsonHookViewProps) {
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

  const reviewNotice = createMemo<OpenDialogStatusNotice | undefined>(() =>
    problems().length > 0
      ? {
          text: t(
            `${problems().length} warning(s): ${safeText(problems()[0]!)}`,
            `${problems().length} cảnh báo: ${safeText(problems()[0]!)}`,
          ),
          tone: 'warning',
        }
      : undefined,
  );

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

  const clearSnippet = (setValue: (val: string) => void) => {
    setValue('');
    setSnippet('');
    setErrorText('');
  };

  const onSnippetChange = (val: string) => {
    setSnippet(val);
    if (errorText()) setErrorText('');
  };

  return {
    t,
    snippet,
    parsing,
    errorText,
    candidates,
    reviewing,
    setReviewing,
    reviewOptions,
    reviewDetailLines,
    reviewNotice,
    runParse,
    handleReviewSelect,
    clearSnippet,
    onSnippetChange,
  };
}
