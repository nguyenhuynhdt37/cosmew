import {createMemo} from 'solid-js';
import {useInputEnabled} from '../../../contexts/input-scope';
import {useTerminalSize} from '../../../contexts/terminal-size';
import {useTheme} from '../../../contexts/theme';
import {useTranslateText} from '../../../contexts/ui-language';
import {safeText} from '../../../ui/primitives/text-line';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {isBashDraft} from '../logic';
import type {ComposerViewProps} from '../types';

/** View-model hiển thị reactive cho `ComposerView`; giữ nguyên theo dõi prop của Solid mà không destructure. */
export function useComposerViewModel(props: ComposerViewProps) {
  const terminal = useTerminalSize();
  const theme = useTheme();
  const ui = useUiTheme();
  const tr = useTranslateText();

  const isActive = () => props.isActive !== false;
  const maxRows = () => Math.max(1, props.maxRows ?? 6);
  const showHints = () => props.showHints !== false;
  const fullscreen = () => !!props.fullscreen;
  const heroStage = () => !!props.heroStage;
  const compactExit = () => !!props.controller.exitKey && terminal().rows <= 10;
  const outerWidth = () => Math.max(1, props.width ?? terminal().columns ?? 80);
  const gutterCells = () => (heroStage() ? 4 : 2);
  const innerWidth = () => Math.max(1, outerWidth() - gutterCells());
  const hint = () => {
    if (props.controller.draft.value === '!') return props.placeholder ?? tr('Type a shell command', 'Nhập lệnh shell');
    if (props.controller.busy)
      return props.controller.queued.length
        ? tr('↑ edit queued messages', '↑ sửa tin nhắn đang chờ')
        : tr('Type to queue or steer', 'Nhập để xếp hàng hoặc điều hướng');
    const suggestion = props.controller.startupSuggestion;
    return (
      props.placeholder ??
      (suggestion
        ? `${tr('Suggestion', 'Gợi ý')} · ${suggestion}`
        : outerWidth() >= 56
          ? tr('Ask anything, or type / for commands, @ for files', 'Nhập câu hỏi, / để xem lệnh, @ để chọn tệp')
          : tr('Type a message', 'Nhập tin nhắn'))
    );
  };
  // `#` giờ chỉ là tiền tố điều phối: vẫn giữ nguyên prompt và các rule thông thường (spec 2).
  const mode = () => (isBashDraft(props.controller.draft) ? ('bash' as const) : ('prompt' as const));
  const promptColor = () =>
    mode() === 'bash' ? ui.color('bashMode') : theme.color(props.controller.busy ? 'foregroundMuted' : 'foreground');
  const ruleColor = () => (mode() === 'bash' ? ui.color('bashMode') : undefined);
  const accentBarColor = () => (mode() === 'bash' ? ui.color('bashMode') : ui.color('accent'));
  const displayValue = () =>
    mode() === 'prompt' ? props.controller.draft.value : props.controller.draft.value.slice(1);
  const displayCursor = () => Math.max(0, props.controller.draft.cursor - (mode() === 'prompt' ? 0 : 1));
  const marker = () => (mode() === 'bash' ? '! ' : '❯ ');
  const effort = () =>
    props.controller.status.activeModel?.reasoningEfforts?.length
      ? safeText(props.controller.status.reasoningEffort ?? 'default')
      : '';
  const multiline = createMemo(() => displayValue().split('\n').length);
  const multilineLabel = () =>
    `${tr('Multiline · line', 'Nhiều dòng · dòng')} ${displayValue().slice(0, displayCursor()).split('\n').length}/${multiline()}`;
  const slot = () =>
    props.controller.slotNotice ||
    (!props.controller.exitKey && props.controller.pasteDeletedHint
      ? tr('ctrl+y to paste deleted text', 'ctrl+y để dán đoạn đã xóa')
      : '');
  const inputEnabled = useInputEnabled(() => isActive());

  return {
    isActive,
    maxRows,
    showHints,
    fullscreen,
    heroStage,
    compactExit,
    outerWidth,
    gutterCells,
    innerWidth,
    hint,
    mode,
    promptColor,
    ruleColor,
    accentBarColor,
    displayValue,
    displayCursor,
    marker,
    effort,
    multiline,
    multilineLabel,
    slot,
    inputEnabled,
  };
}

export type ComposerViewModel = ReturnType<typeof useComposerViewModel>;
