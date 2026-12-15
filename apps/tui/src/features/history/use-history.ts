import {createSignal} from 'solid-js';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTranslateText} from '../../contexts/ui-language';
import {safeText, truncateText} from '../../ui/primitives/text-layout';
import {useUiTheme} from '../../ui/tokens/ui-theme';
import {recordHistory} from './logic';
import type {HistoryProps} from './types';

export function useHistory(initial: readonly string[] = []) {
  const [entries, setEntries] = createSignal<string[]>(
    initial.reduce<string[]>((items, text) => recordHistory(items, text), []),
  );
  return {
    get entries() {
      return entries();
    },
    setEntries,
    record: (content: string) => setEntries(items => recordHistory(items, content)),
  };
}

export function useHistoryView(props: HistoryProps) {
  const tr = useTranslateText();
  const terminal = useTerminalSize();
  const ui = useUiTheme();
  const total = () => Math.max(8, Math.floor(props.width ?? terminal().columns ?? 80));
  const rowWidth = () => total() - 4;
  const index = () => Math.max(0, Math.min(props.selected ?? 0, props.matches.length - 1));
  const visible = () => Math.max(1, props.rows ?? 5);
  const previewRows = () => Math.min(3, visible());
  const start = () => Math.max(0, Math.min(index() - visible() + 1, Math.max(0, props.matches.length - visible())));
  const shown = () => props.matches.slice(start(), start() + visible());
  const selectedText = () => safeText(props.matches[index()] ?? '');
  const preview = () =>
    selectedText()
      .split('\n')
      .slice(0, previewRows())
      .map(line => truncateText(line, Math.max(1, rowWidth() - 4)));
  const needsPreview = () => {
    const text = selectedText();
    return text.includes('\n') || text.length > rowWidth() - 4;
  };
  const headerText = () =>
    `${tr('Search prompts', 'Tìm lời nhắc')} · ${tr(props.scope ?? 'everywhere', props.scope === 'project' ? 'dự án' : 'mọi nơi')}`;
  const queryDisplay = () => `${truncateText(safeText(props.query), Math.max(1, total() - 11), 'start')}▏`;
  const helpText = () =>
    props.notice ??
    (total() < 56
      ? total() < 46
        ? '↑/↓ · ctrl+s · Enter · Esc'
        : tr('↑/↓ · ctrl+s scope · Enter use · Esc cancel', '↑/↓ · ctrl+s phạm vi · Enter dùng · Esc hủy')
      : tr(
          '↑/↓ to navigate · ctrl+s to change scope · Enter to use · Esc to cancel',
          '↑/↓ di chuyển · ctrl+s đổi phạm vi · Enter dùng · Esc hủy',
        ));

  return {
    tr,
    ui,
    total,
    rowWidth,
    index,
    start,
    shown,
    preview,
    needsPreview,
    headerText,
    queryDisplay,
    helpText,
  };
}
