/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, mergeProps} from 'solid-js';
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
export type {PickerItem, ListPickerProps} from '../../core/ui/list-picker-types';
import type {PickerItem, ListPickerProps} from '../../core/ui/list-picker-types';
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
  const [query, setQuery] = createSignal(safeText(props.initialQuery).replace(/\n/g, '').slice(0, 512));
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
        compact() ? Math.max(1, dialogRows()! - (dialogRows()! < 12 ? 5 : 8)) : Infinity,
      ),
    );
  const top = () =>
    Math.max(0, Math.min(index() - (compact() ? Math.floor(rows() / 2) : rows() - 1), filtered().length - rows()));
  const move = (to: number) => setCursor(Math.max(0, Math.min(filtered().length - 1, to)));
  const letter = (stroke: Keystroke) => props.filterable && isPrintable(stroke);
  useKeybindings(
    {
      Settings: {
        'settings:search': () => setSearching(true),
        'settings:toggle': stroke => {
          if (stroke.key === 'space' && searching()) return false;
          const item = highlighted();
          if (item && !item.disabled) props.onSelect(item);
        },
        'settings:close': () => {
          if (!searching() && !query()) return false;
          setSearching(false);
          setQuery('');
          setCursor(0);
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
        ...(props.onCancel
          ? {
              'select:cancel': () => {
                props.onCancel?.();
              },
            }
          : {}),
      },
    }),
    {isActive: () => props.isActive},
  );
  useKeybindings(
    {},
    {
      isActive: () => props.isActive,
      onKey: (input, key) => {
        if (
          key.eventType === 'release' ||
          key.ctrl ||
          key.meta ||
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
          setQuery(value => Array.from(value).slice(0, -1).join(''));
          setCursor(0);
          return true;
        }
        if (input) {
          const clean = safeText(input).replace(/\n/g, '');
          if (clean) {
            if (props.settingsKeys) setSearching(true);
            setQuery(value => (value + clean).slice(0, 512));
            setCursor(0);
            return true;
          }
        }
      },
    },
  );
  const markerSlot = () => props.items.some(item => item.current);
  const visible = createMemo(() => filtered().slice(top(), top() + rows()));
  const labelWidth = () =>
    Math.min(
      Math.max(8, Math.floor(width() * 0.58)),
      Math.max(0, ...visible().map(item => stringCells(safeText(item.label)))),
    );
  const below = () => Math.max(0, filtered().length - (top() + rows()));
  const searchVisible = () =>
    props.filterable && (query() || searching() || (props.showSearch ?? props.items.length > 8));
  const keepDetails = () => !compact() || props.keepDescriptions;
  return (
    <Box
      ref={markPanelControl}
      onSizeChange={function () {
        setMeasuredWidth(this.width);
      }}
      flexDirection="column"
      minWidth={0}
      onMouseScroll={event => {
        if (enabled() && event.scroll) move(index() + (event.scroll.direction === 'up' ? -1 : 1));
      }}
    >
      {searchVisible() ? (
        compact() ? (
          <Text color={theme.color('foregroundMuted')} wrap="truncate-end">{`⌕ ${query() || props.placeholder}`}</Text>
        ) : (
          <SearchBox value={query()} placeholder={props.placeholder} width={width()} />
        )
      ) : null}
      {props.heading ? <Text bold>{`  ${safeText(props.heading)}`}</Text> : null}
      {!filtered().length ? (
        <Text
          color={theme.color('foregroundMuted')}
        >{`  ${props.items.length ? 'No matches' : (props.empty ?? 'No matches')}`}</Text>
      ) : null}
      {top() > 0 && !compact() ? <Text color={theme.color('foregroundMuted')}>{`    ↑ ${top()} more`}</Text> : null}
      {visible().map((item, offset) => (
        <Box flexDirection="column" minWidth={0}>
          {item.group && visible()[offset - 1]?.group !== item.group ? (
            <Text bold color={theme.color('foregroundMuted')}>{`  ${safeText(item.group)}`}</Text>
          ) : null}
          <Box
            minWidth={0}
            onMouseDown={() => {
              if (enabled()) move(top() + offset);
            }}
          >
            <Text wrap="truncate-end">
              <Pointer selected={top() + offset === index()} />
              {markerSlot() ? item.current ? <Text color={theme.color('success')}>{'✔ '}</Text> : '  ' : null}
              {props.numbered ? <Text color={theme.color('foregroundMuted')}>{`${top() + offset + 1}. `}</Text> : null}
              <Text
                color={
                  top() + offset === index()
                    ? ui.color('selected')
                    : item.labelTone
                      ? ui.color(item.labelTone)
                      : undefined
                }
                dimColor={item.disabled}
              >
                {keepDetails() && (item.description || props.keepDescriptions)
                  ? truncateText(safeText(item.label), labelWidth())
                  : safeText(item.label)}
                {item.disabled ? ' (unavailable)' : ''}
              </Text>
              {item.description && keepDetails() ? (
                <>
                  {' '.repeat(Math.max(2, labelWidth() - stringCells(safeText(item.label)) + 2))}
                  <Text color={ui.color(item.descriptionTone ?? 'dim')}>{safeText(item.description)}</Text>
                </>
              ) : null}
            </Text>
          </Box>
        </Box>
      ))}
      {compact() && !props.keepDescriptions && highlighted()?.description ? (
        <Text color={ui.color(highlighted()!.descriptionTone ?? 'dim')} wrap="truncate-end">
          {`  ${safeText(highlighted()!.description!).replace(/\n/g, ' ')}`}
        </Text>
      ) : null}
      {(top() > 0 && compact()) || below() > 0 ? (
        <Text color={theme.color('foregroundMuted')}>
          {`    ${[top() > 0 && compact() ? `↑ ${top()} more` : '', below() > 0 ? `↓ ${below()} more` : ''].filter(Boolean).join(' · ')}`}
        </Text>
      ) : null}
      {props.hint !== false ? (
        <>
          {!compact() ? <Text> </Text> : null}
          <KeyHint
            keys=""
            label={
              props.hint ??
              (compact() ? '↑/↓ move · Enter select · Esc close' : '↑/↓ to navigate · Enter to select · Esc to close')
            }
          />
        </>
      ) : null}
    </Box>
  );
}
