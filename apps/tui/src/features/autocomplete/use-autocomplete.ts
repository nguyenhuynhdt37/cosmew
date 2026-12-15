import {createMemo, createSignal} from 'solid-js';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTranslateText} from '../../contexts/ui-language';
import {stringCells} from '../../ui/primitives/text-layout';
import {useUiTheme} from '../../ui/tokens/ui-theme';
import {menuWindow, singleLineText} from './logic';
import type {AutocompleteProps} from './types';

export function useAutocomplete() {
  const [selected, setSelected] = createSignal<number | null>(null);
  const [dismissed, setDismissed] = createSignal(false);
  const [expanded, setExpanded] = createSignal(false);
  return {
    get selected() {
      return selected();
    },
    setSelected,
    get dismissed() {
      return dismissed();
    },
    setDismissed,
    get expanded() {
      return expanded();
    },
    setExpanded,
  };
}

export function useAutocompleteView(props: AutocompleteProps) {
  const ui = useUiTheme();
  const tr = useTranslateText();
  const terminal = useTerminalSize();
  const room = () => Math.max(1, props.width ?? terminal().columns ?? 80);
  const contentWidth = () => Math.max(1, room() - 4);
  const maxNameCap = () => Math.min(34, Math.max(1, Math.floor(contentWidth() * 0.42)));
  const widestName = createMemo(() =>
    props.items.reduce(
      (max, item) => (item.kind === 'file' ? max : Math.max(max, stringCells(singleLineText(item.label)))),
      0,
    ),
  );
  const nameWidth = () => (widestName() ? Math.min(maxNameCap(), Math.max(1, widestName())) : maxNameCap());
  const descriptionWidth = () => Math.max(1, contentWidth() - nameWidth() - 2);
  const selected = () => Math.min(props.selected ?? 0, props.items.length - 1);
  const budget = () => Math.max(1, props.visibleRows ?? (terminal().rows < 16 ? 3 : 5));
  const range = createMemo(() => menuWindow(props.items.length, selected(), budget()));
  const visibleItems = createMemo(() => props.items.slice(range().start, range().end));
  const title = createMemo(() => {
    const kinds = new Set(props.items.map(item => item.kind));
    const label = kinds.has('file')
      ? tr('Files', 'Tệp')
      : kinds.has('emoji')
        ? 'Emoji'
        : kinds.has('skill')
          ? kinds.size === 1
            ? tr('Skills', 'Kỹ năng')
            : tr('Commands & skills', 'Lệnh và kỹ năng')
          : tr('Commands', 'Lệnh');
    return `${label} · ${props.items.length} ${tr(props.items.length === 1 ? 'match' : 'matches', 'kết quả')}`;
  });
  const counter = createMemo(() => {
    const total = props.items.length;
    const {start, end} = range();
    return total > end - start ? `${start + 1}–${end}${tr(' of ', '/')}${total}` : '';
  });
  const showCounter = () => Boolean(counter() && stringCells(title()) + stringCells(counter()) + 2 <= room() - 2);

  return {
    ui,
    room,
    contentWidth,
    nameWidth,
    descriptionWidth,
    selected,
    range,
    visibleItems,
    title,
    counter,
    showCounter,
  };
}
