import {createEffect, createMemo, createSignal, mergeProps} from 'solid-js';
import {useInputEnabled} from '../../contexts/input-scope';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useUiText} from '../../contexts/ui-language';
import {useDialogRows} from '../dialog/dialog-layout';
import {safeText, stringCells} from '../primitives/text-line';
import {
  formatListPickerHint,
  LIST_PICKER_COPY_EN,
  LIST_PICKER_COPY_VI,
  useListPickerKeybindings,
} from './list-picker-helpers';
import type {ListPickerProps, PickerItem} from './list-picker-types';

export function useListPicker<T extends PickerItem>(input: ListPickerProps<T>) {
  const props = mergeProps(
    {
      visibleRows: 8,
      isActive: true,
      filterable: true,
      initialQuery: '',
      initialCursor: 0,
      numbered: false,
      settingsKeys: false,
    },
    input,
  );
  const enabled = useInputEnabled(() => props.isActive);
  const copy = useUiText(LIST_PICKER_COPY_EN, LIST_PICKER_COPY_VI);
  const dialogRows = useDialogRows();
  const terminal = useTerminalSize();
  const compact = () => !!dialogRows() && dialogRows()! < 18;
  const [measuredWidth, setMeasuredWidth] = createSignal(0);
  const width = () => measuredWidth() || Math.max(8, terminal().columns - 4);
  const [query, setQuerySignal] = createSignal(safeText(props.initialQuery).replace(/\n/g, '').slice(0, 512));
  const setQuery = (next: string | ((prev: string) => string)) => {
    const resolved = typeof next === 'function' ? next(query()) : next;
    setQuerySignal(resolved);
    props.onQueryChange?.(resolved);
  };
  const [localCursor, setLocalCursor] = createSignal(props.initialCursor);
  const [searching, setSearching] = createSignal(false);
  const cursor = () => props.cursor ?? localCursor();
  const setCursor = (value: number) => {
    setLocalCursor(value);
    props.onCursorChange?.(value);
  };
  const filtered = createMemo(() =>
    props.items.filter(item =>
      `${item.label} ${item.description ?? ''} ${item.keywords ?? ''} ${item.group ?? ''}`
        .toLocaleLowerCase()
        .includes(query().toLocaleLowerCase()),
    ),
  );
  const index = () => Math.max(0, Math.min(cursor(), filtered().length - 1));
  const highlighted = () => filtered()[index()];
  const hasInlineDescription = () => compact() && !props.keepDescriptions && Boolean(highlighted()?.description);
  let lastHighlight: string | undefined;
  createEffect(() => {
    const item = highlighted();
    if (item && item.id !== lastHighlight) {
      lastHighlight = item.id;
      props.onHighlight?.(item);
    } else if (!item) lastHighlight = undefined;
  });
  const rows = () =>
    Math.max(
      1,
      Math.min(
        Math.floor(props.visibleRows),
        compact()
          ? Math.max(1, dialogRows()! - (dialogRows()! < 12 ? 5 : 8) - Number(hasInlineDescription()))
          : Infinity,
      ),
    );
  const top = () =>
    Math.max(0, Math.min(index() - (compact() ? Math.floor(rows() / 2) : rows() - 1), filtered().length - rows()));
  const move = (to: number) => setCursor(Math.max(0, Math.min(filtered().length - 1, to)));
  const appendQuery = (raw: string) => {
    const clean = safeText(raw).replace(/[\r\n]/g, '');
    if (!clean) return false;
    if (props.settingsKeys) setSearching(true);
    setQuery(value => (value + clean).slice(0, 512));
    setCursor(0);
    return true;
  };
  const clearSearch = () => {
    setSearching(false);
    setQuery('');
    setCursor(0);
  };
  useListPickerKeybindings({
    isActive: () => props.isActive,
    enabled,
    filterable: () => props.filterable,
    settingsKeys: () => props.settingsKeys,
    query,
    searching,
    index,
    rows,
    filteredLength: () => filtered().length,
    highlighted,
    onSelect: item => props.onSelect(item),
    onStep: () => props.onStep,
    onCancel: () => props.onCancel,
    onTextKey: () => props.onTextKey,
    setSearching,
    setQuery,
    setCursor,
    move,
    appendQuery,
    clearSearch,
  });
  const markerSlot = createMemo(() => props.items.some(item => item.current));
  const visible = createMemo(() => filtered().slice(top(), top() + rows()));
  const labelWidth = createMemo(() =>
    Math.min(
      Math.max(8, Math.floor(width() * 0.58)),
      Math.max(0, ...visible().map(item => stringCells(safeText(item.label)))),
    ),
  );
  const below = createMemo(() => Math.max(0, filtered().length - (top() + rows())));
  const searchVisible = createMemo(
    () => props.filterable && Boolean(query() || searching() || (props.showSearch ?? props.items.length > 8)),
  );
  const searchFocused = () => !props.settingsKeys || searching() || Boolean(query());
  const searchPlaceholder = () =>
    props.settingsKeys && !searching() && !query() ? copy().filter : (props.placeholder ?? copy().search);
  const activateSearch = () => {
    if (enabled() && props.filterable && !searching()) setSearching(true);
  };
  const hintLabel = () =>
    formatListPickerHint({
      hint: props.hint,
      filterable: props.filterable,
      query: query(),
      compact: compact(),
      copy: copy(),
    });
  const keepDetails = createMemo(() => !compact() || !!props.keepDescriptions);
  const overflowLabel = () => {
    const parts = [
      top() > 0 && compact() ? `↑ ${top()} ${copy().more}` : '',
      below() > 0 ? `↓ ${below()} ${copy().more}` : '',
    ].filter(Boolean);
    return parts.length ? `    ${parts.join(' · ')}` : '';
  };

  return {
    props,
    enabled,
    copy,
    compact,
    setMeasuredWidth,
    width,
    query,
    filtered,
    index,
    top,
    move,
    markerSlot,
    visible,
    labelWidth,
    overflowLabel,
    searchVisible,
    searchFocused,
    searchPlaceholder,
    activateSearch,
    hintLabel,
    keepDetails,
  };
}
