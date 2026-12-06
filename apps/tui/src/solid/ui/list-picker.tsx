/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, Index, mergeProps, onCleanup, Show} from 'solid-js';
import {usePaste} from '@opentui/solid';
import {isPrintable} from '../../core/hooks/keymap/keystroke';
import type {Keystroke} from '../../core/hooks/keymap/keystroke';
import {useInputEnabled} from '../contexts/input-scope';
import {useKeybindings} from '../contexts/keymap';
import {useTheme} from '../contexts/theme';
import {Box, Text} from './primitives';
import {useUiTheme} from './ui-theme';
import {Pointer} from './pointer';
import {SearchBox} from './search-box';
import {useDialogRows} from './dialog-layout';
import {safeText, stringCells, truncateText} from './text-line';
import {markPanelControl} from './panel-controls';
import {KeyHint} from './key-hint';
import {useTerminalSize} from '../contexts/terminal-size';
import {backspaceUnicode} from './use-filterable-list';
import {readClipboardText} from '../../clipboard';
export type {PickerItem, ListPickerProps} from '../../core/ui/list-picker-types';
import type {PickerItem, ListPickerProps} from '../../core/ui/list-picker-types';

const pasteTextDecoder = new TextDecoder();
export function ListPicker<T extends PickerItem>(input: ListPickerProps<T>) {
  const props = mergeProps(
    {
      visibleRows: 8,
      isActive: true,
      placeholder: 'Search…',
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
  const letter = (stroke: Keystroke) => props.filterable && isPrintable(stroke);
  const appendQuery = (raw: string) => {
    const clean = safeText(raw).replace(/[\r\n]/g, '');
    if (!clean) return false;
    if (props.settingsKeys) setSearching(true);
    setQuery(value => (value + clean).slice(0, 512));
    setCursor(0);
    return true;
  };
  let pastingClipboard = false;
  let mounted = true;
  onCleanup(() => {
    mounted = false;
  });
  const pasteFromClipboard = () => {
    if (pastingClipboard) return;
    pastingClipboard = true;
    void Promise.resolve()
      .then(() => readClipboardText())
      .then(text => {
        if (mounted && enabled() && props.filterable && text) appendQuery(text);
      })
      .catch(() => {
        /* Clipboard unavailable on this host; ignore silently. */
      })
      .finally(() => {
        pastingClipboard = false;
      });
  };
  usePaste(event => {
    if (!enabled() || !props.filterable || event.defaultPrevented || event.propagationStopped) return;
    event.preventDefault();
    event.stopPropagation();
    appendQuery(pasteTextDecoder.decode(event.bytes));
  });
  const clearSearch = () => {
    setSearching(false);
    setQuery('');
    setCursor(0);
  };
  useKeybindings(
    {
      Settings: {
        'settings:search': () => {
          if (searching() || Boolean(query())) return false;
          setSearching(true);
        },
        'settings:toggle': stroke => {
          if (stroke.key === 'space' && searching()) return false;
          const item = highlighted();
          if (item && !item.disabled) props.onSelect(item);
        },
        'settings:previous': () => {
          const item = highlighted();
          if (item && !item.disabled) props.onStep?.(item, -1);
        },
        'settings:next': () => {
          const item = highlighted();
          if (item && !item.disabled) props.onStep?.(item, 1);
        },
        'settings:close': () => {
          if (!searching() && !query()) return false;
          clearSearch();
        },
      },
    },
    {isActive: () => props.isActive && props.settingsKeys},
  );
  useKeybindings(
    () => ({
      Select: {
        'select:previous': stroke => (letter(stroke) ? false : move(index() - 1)),
        'select:next': stroke => (letter(stroke) ? false : move(index() + 1)),
        'select:pageUp': () => move(index() - rows()),
        'select:pageDown': () => move(index() + rows()),
        'select:first': () => move(0),
        'select:last': () => move(filtered().length - 1),
        'select:accept': () => {
          const item = highlighted();
          if (item && !item.disabled) props.onSelect(item);
        },
        'select:cancel': () => {
          if ((props.filterable || props.settingsKeys) && (Boolean(query()) || searching())) {
            clearSearch();
            return;
          }
          if (!props.onCancel) return false;
          props.onCancel();
        },
      },
    }),
    {isActive: () => props.isActive},
  );
  useKeybindings(
    {},
    {
      isActive: () => props.isActive,
      onKey: (input, key) => {
        if (key.eventType === 'release') return;
        if (props.filterable && (key.ctrl || key.super || key.meta) && input.toLowerCase() === 'v') {
          pasteFromClipboard();
          return true;
        }
        if (
          key.ctrl ||
          key.meta ||
          key.super ||
          key.escape ||
          key.return ||
          key.upArrow ||
          key.downArrow ||
          key.leftArrow ||
          key.rightArrow ||
          key.tab
        )
          return;
        if (props.onTextKey?.(input, query(), highlighted())) return true;
        if (!props.filterable) return;
        if (key.backspace || key.delete) {
          setQuery(value => backspaceUnicode(value));
          setCursor(0);
          return true;
        }
        if (input) {
          if (appendQuery(input)) return true;
        }
      },
    },
  );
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
    props.settingsKeys && !searching() && !query() ? 'Press / to filter…' : props.placeholder;
  const activateSearch = () => {
    if (enabled() && props.filterable && !searching()) setSearching(true);
  };
  const hintLabel = () => {
    const base =
      props.hint ||
      (compact() ? '↑/↓ move · Enter select · Esc close' : '↑/↓ to navigate · Enter to select · Esc to close');
    if (!props.filterable || !query()) return base;
    const replaced = base.replace(/\bEsc(?:\s+to)?\s+(?:save and close|close|cancel|back)\b/gi, 'Esc clear');
    return replaced !== base ? replaced : base.includes('Esc') ? base : `${base} · Esc clear`;
  };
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
        >{`  ${props.items.length ? 'No matches' : (props.empty ?? 'No matches')}`}</Text>
      </Show>
      <Show when={top() > 0 && !compact()}>
        <Text color={theme.color('foregroundMuted')}>{`    ↑ ${top()} more`}</Text>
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
            return item().disabled ? `${text} (unavailable)` : text;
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
                <Text bold dimColor={item().dim} color={theme.color('foregroundMuted')}>{`  ${groupHeader()}`}</Text>
              </Show>
              <Box
                minWidth={0}
                onMouseDown={() => {
                  if (enabled()) move(rowIndex());
                }}
              >
                <Text wrap="truncate-end">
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
          {`    ${[top() > 0 && compact() ? `↑ ${top()} more` : '', below() > 0 ? `↓ ${below()} more` : ''].filter(Boolean).join(' · ')}`}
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
