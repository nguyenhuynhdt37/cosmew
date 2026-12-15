/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, Index, mergeProps, Show} from 'solid-js';
import {useInputEnabled} from '../../contexts/input-scope';
import {useTheme} from '../../contexts/theme';
import {useUiText} from '../../contexts/ui-language';
import {Box, Text} from '../primitives/primitives';
import {useUiTheme} from '../tokens/ui-theme';
import {Pointer} from '../primitives/pointer';
import {SearchBox} from './search-box';
import {useDialogRows} from '../dialog/dialog-layout';
import {safeText, stringCells, truncateText} from '../primitives/text-line';
import {markPanelControl} from '../primitives/panel-controls';
import {KeyHint} from './key-hint';
import {useTerminalSize} from '../../contexts/terminal-size';
import {
  formatListPickerHint,
  LIST_PICKER_COPY_EN,
  LIST_PICKER_COPY_VI,
  useListPickerKeybindings,
} from './list-picker-helpers';
export type {PickerItem, ListPickerProps} from './list-picker-types';
import type {PickerItem, ListPickerProps} from './list-picker-types';

export function ListPicker<T extends PickerItem>(input: ListPickerProps<T>) {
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
  const theme = useTheme();
  const copy = useUiText(LIST_PICKER_COPY_EN, LIST_PICKER_COPY_VI);
  const ui = useUiTheme();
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
  return (
    <Box
      ref={markPanelControl}
      onSizeChange={function () {
        setMeasuredWidth(this.width);
      }}
      flexDirection="column"
      width="100%"
      minWidth={0}
      backgroundColor={theme.color('background')}
      onMouseScroll={event => {
        if (enabled() && event.scroll) move(index() + (event.scroll.direction === 'up' ? -1 : 1));
      }}
    >
      <Show when={searchVisible()}>
        <Show
          when={!compact()}
          fallback={
            <Box minWidth={0} onMouseDown={activateSearch}>
              <Text color={theme.color(query() ? 'foreground' : 'foregroundMuted')} wrap="truncate-end">
                {query() ? `⌕ ${query()}▏` : `⌕ ${safeText(searchPlaceholder())}`}
              </Text>
            </Box>
          }
        >
          <SearchBox
            value={query()}
            placeholder={searchPlaceholder()}
            width={width()}
            focused={searchFocused()}
            onClick={activateSearch}
          />
        </Show>
      </Show>
      <Show when={props.heading}>
        <Text bold>{`  ${safeText(props.heading!)}`}</Text>
      </Show>
      <Show when={!filtered().length}>
        <Text
          color={theme.color('foregroundMuted')}
        >{`  ${props.items.length ? copy().empty : (props.empty ?? copy().empty)}`}</Text>
      </Show>
      <Show when={top() > 0 && !compact()}>
        <Text color={theme.color('foregroundMuted')}>{`    ↑ ${top()} ${copy().more}`}</Text>
      </Show>
      <Index each={visible()}>
        {(item, offset) => {
          const rowIndex = createMemo(() => top() + offset);
          const selected = createMemo(() => rowIndex() === index());
          const groupHeader = createMemo(() => {
            const current = item();
            return current.group && visible()[offset - 1]?.group !== current.group ? safeText(current.group) : '';
          });
          const label = createMemo(() => safeText(item().label));
          const description = createMemo(() =>
            item().description && keepDetails() ? safeText(item().description!) : '',
          );
          const labelText = createMemo(() => {
            const text =
              keepDetails() && (item().description || props.keepDescriptions)
                ? truncateText(label(), labelWidth())
                : label();
            return item().disabled ? `${text} (${copy().unavailable})` : text;
          });
          const labelColor = createMemo(() =>
            selected() ? ui.color('selected') : item().labelTone ? ui.color(item().labelTone!) : undefined,
          );
          const gap = createMemo(() =>
            description() ? ' '.repeat(Math.max(2, labelWidth() - stringCells(label()) + 2)) : '',
          );
          const descriptionColor = createMemo(() => ui.color(item().descriptionTone ?? 'dim'));
          return (
            <Box flexDirection="column" minWidth={0}>
              <Show when={groupHeader()}>
                <Show when={props.sectionGroups && offset > 0 && !compact()}>
                  <Text> </Text>
                </Show>
                <Text
                  bold
                  dimColor={item().dim}
                  color={theme.color(props.sectionGroups && !item().dim ? 'accent' : 'foregroundMuted')}
                >
                  {props.sectionGroups ? `▾ ${groupHeader()}` : `  ${groupHeader()}`}
                </Text>
              </Show>
              <Box
                minWidth={0}
                onMouseDown={() => {
                  if (enabled()) move(rowIndex());
                }}
              >
                <Text wrap="truncate-end">
                  <Show when={props.sectionGroups && item().group}>{'  '}</Show>
                  <Pointer selected={selected()} />
                  <Show when={markerSlot()}>
                    <Show when={item().current} fallback={'  '}>
                      <Text color={theme.color('success')}>{'✔ '}</Text>
                    </Show>
                  </Show>
                  <Show when={props.numbered}>
                    <Text color={theme.color('foregroundMuted')}>{`${rowIndex() + 1}. `}</Text>
                  </Show>
                  <Text color={labelColor()} dimColor={item().disabled || (!selected() && item().dim)}>
                    {labelText()}
                  </Text>
                  <Show when={description()}>
                    {gap()}
                    <Text color={descriptionColor()}>{description()}</Text>
                  </Show>
                </Text>
              </Box>
              <Show when={selected() && compact() && !props.keepDescriptions && item().description}>
                <Text color={ui.color(item().descriptionTone ?? 'dim')} wrap="truncate-end">
                  {`  ${safeText(item().description!).replace(/\n/g, ' ')}`}
                </Text>
              </Show>
            </Box>
          );
        }}
      </Index>
      <Show when={(top() > 0 && compact()) || below() > 0}>
        <Text color={theme.color('foregroundMuted')}>
          {`    ${[top() > 0 && compact() ? `↑ ${top()} ${copy().more}` : '', below() > 0 ? `↓ ${below()} ${copy().more}` : ''].filter(Boolean).join(' · ')}`}
        </Text>
      </Show>
      <Show when={props.hint !== false}>
        <Show when={!compact()}>
          <Text> </Text>
        </Show>
        <KeyHint keys="" label={hintLabel()} />
      </Show>
    </Box>
  );
}
