import {createSignal} from 'solid-js';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {useTranslateText, useUiLanguage} from '../../contexts/ui-language';
import {sliceCursorWindow, snapCursor} from '../../ui/input/text-cursor';
import {safeText, stringCells, truncateText} from '../../ui/primitives/text-layout';
import {useUiTheme} from '../../ui/tokens/ui-theme';
import {recordHistory} from './logic';
import type {HistoryProps, HistoryScope} from './types';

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
  const {language} = useUiLanguage();
  const terminal = useTerminalSize();
  const theme = useTheme();
  const ui = useUiTheme();

  const total = () => Math.max(16, Math.floor(props.width ?? terminal().columns ?? 80));
  const contentWidth = () => Math.max(12, total() - 4);
  const scope = (): HistoryScope => props.scope ?? 'everywhere';

  const visible = () => {
    if (props.rows !== undefined) return Math.max(1, props.rows);
    const termRows = terminal().rows ?? 24;
    if (termRows >= 36) return 8;
    if (termRows >= 28) return 6;
    return 5;
  };

  const index = () =>
    props.matches.length === 0 ? 0 : Math.max(0, Math.min(props.selected ?? 0, props.matches.length - 1));
  const start = () => Math.max(0, Math.min(index() - visible() + 1, Math.max(0, props.matches.length - visible())));
  const shown = () => props.matches.slice(start(), start() + visible());
  const hiddenAbove = () => start();
  const hiddenBelow = () => Math.max(0, props.matches.length - (start() + shown().length));

  const selectedText = () => safeText(props.matches[index()] ?? '');
  const selectedLines = () => selectedText().split('\n');
  const previewLimit = () => Math.min(4, Math.max(2, visible() - 1));
  const preview = () =>
    selectedLines()
      .slice(0, previewLimit())
      .map(line => truncateText(line, Math.max(1, contentWidth() - 2)));
  const previewOverflow = () => Math.max(0, selectedLines().length - previewLimit());

  const needsPreview = () => {
    const text = selectedText();
    if (!text) return false;
    return text.includes('\n') || stringCells(text) > Math.max(12, contentWidth() - 14);
  };

  const counterText = () => {
    const matched = props.matches.length;
    const totalCount = props.totalEntries ?? matched;
    if (matched === 0) return totalCount > 0 ? `0/${totalCount}` : '0';
    if (props.query && totalCount > matched) return `${index() + 1}/${matched} (${totalCount})`;
    return `${index() + 1}/${matched}`;
  };

  const showClearHint = () => Boolean(props.query) && contentWidth() >= 48;

  const queryRendered = () => {
    const clean = safeText(props.query).replace(/\n/g, ' ');
    const clearReserve = showClearHint() ? 10 : 0;
    const inner = Math.max(4, contentWidth() - 6 - clearReserve);
    const cursorAt = snapCursor(clean, props.queryCursor ?? clean.length);
    const windowed = sliceCursorWindow(clean, cursorAt, inner);
    const caretIdx = windowed.indexOf('▏');
    if (caretIdx < 0) return {before: windowed, after: ''};
    return {before: windowed.slice(0, caretIdx), after: windowed.slice(caretIdx + 1)};
  };

  const scrollSummary = () => {
    const above = hiddenAbove();
    const below = hiddenBelow();
    if (above === 0 && below === 0) return '';
    const parts: string[] = [];
    if (above > 0) parts.push(tr(`↑ ${above} newer`, `↑ ${above} mới hơn`));
    if (below > 0) parts.push(tr(`↓ ${below} older`, `↓ ${below} cũ hơn`));
    return parts.join(' · ');
  };

  const helpText = () =>
    props.notice ??
    (total() < 52
      ? '↑/↓ · Tab · Enter · Esc'
      : total() < 76
        ? tr('↑/↓ · Tab scope · Ctrl+R next · Enter · Esc', '↑/↓ · Tab phạm vi · Ctrl+R · Enter · Esc')
        : tr(
            '↑/↓ navigate · Tab scope · Ctrl+R next · Enter use · Esc cancel',
            '↑/↓ chọn · Tab phạm vi · Ctrl+R kế tiếp · Enter dùng · Esc hủy',
          ));

  return {
    tr,
    language,
    theme,
    ui,
    total,
    contentWidth,
    scope,
    visible,
    index,
    start,
    shown,
    preview,
    previewOverflow,
    selectedLineCount: () => selectedLines().length,
    needsPreview,
    counterText,
    showClearHint,
    queryRendered,
    scrollSummary,
    helpText,
  };
}
