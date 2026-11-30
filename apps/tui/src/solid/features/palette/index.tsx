/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, For, Show} from 'solid-js';
import {SLASH_COMMANDS} from '@cosmew/sdk';
import {isPrintable} from '../../../core/hooks/keymap/keystroke';
import {useInputEnabled} from '../../contexts/input-scope';
import {createKeybindings} from '../../contexts/keymap';
import {useTerminalSize} from '../../contexts/terminal-size';
import {Box, KeyHint, Pointer, SearchBox, Text, safeText, useDialogRows, useUiTheme} from '../../ui';
import {markPanelControl} from '../../ui/panel-controls';
import {Dialog, useDialogSize} from '../../ui/picker-dialog';

export interface CommandPaletteDialogProps {
  width: number;
  busy: boolean;
  onSelect: (command: string) => void;
  onClose: () => void;
}

const commands = SLASH_COMMANDS.filter(
  item =>
    !item.unavailable &&
    item.handler !== 'unavailable' &&
    item.autocomplete !== false &&
    (item.arguments !== 'required' || item.overlay),
).map(item => ({
  item,
  names: [item.command, ...item.aliases].map(name => name.slice(1).toLowerCase()),
  title: item.title.toLowerCase(),
  search: [item.command, ...item.aliases, item.title, item.description, item.category].join(' ').toLowerCase(),
}));

export function CommandPaletteDialog(props: CommandPaletteDialogProps) {
  const size = useDialogSize(props);
  const dialogRows = useDialogRows();
  const terminal = useTerminalSize();
  const enabled = useInputEnabled();
  const ui = useUiTheme();
  const [query, setQuery] = createSignal('');
  const [cursor, setCursor] = createSignal(0);
  const updateQuery = (value: string) => {
    setQuery(value);
    setCursor(0);
  };
  const matches = createMemo(() => {
    const available = commands.filter(({item}) => !props.busy || item.duringRequest);
    const text = query().trim().toLowerCase();
    if (!text) return available;
    const tokens = text.split(/\s+/);
    const prefix = text.replace(/^\//, '');
    const rank = ({names, title}: (typeof commands)[number]) => {
      if (names.includes(prefix)) return 0;
      if (names.some(name => name.startsWith(prefix))) return 1;
      return title.startsWith(text) ? 2 : 3;
    };
    return available
      .filter(({search}) => tokens.every(token => search.includes(token)))
      .map(command => ({command, score: rank(command)}))
      .sort((a, b) => a.score - b.score)
      .map(({command}) => command);
  });

  const availableRows = () => dialogRows() ?? terminal().rows;
  const compact = () => availableRows() < 18 || size.width < 52;
  const rows = () => Math.max(1, Math.min(size.visibleRows, Math.floor((availableRows() - (compact() ? 5 : 7)) / 2)));
  const index = () => Math.max(0, Math.min(cursor(), matches().length - 1));
  const start = () => Math.max(0, Math.min(index() - rows() + 1, matches().length - rows()));
  const visible = createMemo(() => matches().slice(start(), start() + rows()));
  const move = (delta: number) => setCursor(Math.max(0, Math.min(index() + delta, matches().length - 1)));

  createKeybindings(
    {
      Global: {'app:interrupt': () => props.onClose()},
      Select: {
        'select:previous': stroke => (isPrintable(stroke) ? false : void move(-1)),
        'select:next': stroke => (isPrintable(stroke) ? false : void move(1)),
        'select:pageUp': () => void move(-rows()),
        'select:pageDown': () => void move(rows()),
        'select:first': () => void setCursor(0),
        'select:last': () => void setCursor(matches().length - 1),
        'select:cancel': () => props.onClose(),
        'select:accept': () => {
          const match = matches()[index()];
          if (match) props.onSelect(match.item.command);
        },
      },
    },
    {
      onKey: (input, key, stroke) => {
        if (key.ctrl || key.meta || key.super) return false;
        if (key.backspace || key.delete) updateQuery(Array.from(query()).slice(0, -1).join(''));
        else if (input && (!stroke || isPrintable(stroke)))
          updateQuery((query() + safeText(input).replace(/\n/g, '')).slice(0, 512));
        else return false;
        return true;
      },
    },
  );

  const placeholder = 'Search commands…';
  return (
    <Dialog title="Command Palette" width={size.width}>
      <Box
        ref={markPanelControl}
        flexDirection="column"
        minWidth={0}
        onMouseScroll={event => {
          if (enabled() && event.scroll) move(event.scroll.direction === 'up' ? -1 : 1);
        }}
      >
        <Show
          when={!compact()}
          fallback={<Text wrap="truncate-end" color={ui.color('dim')}>{`⌕ ${query() || placeholder}`}</Text>}
        >
          <SearchBox value={query()} placeholder={placeholder} width={size.width - 4} />
        </Show>
        <Show when={visible().length} fallback={<Text color={ui.color('dim')}> No matches</Text>}>
          <For each={visible()}>
            {({item}, offset) => {
              const selected = () => start() + offset() === index();
              return (
                <Box
                  flexDirection="column"
                  minWidth={0}
                  onMouseDown={event => {
                    if (
                      !enabled() ||
                      event.button !== 0 ||
                      event.modifiers.shift ||
                      event.modifiers.alt ||
                      event.modifiers.ctrl
                    )
                      return;
                    event.stopPropagation();
                    props.onSelect(item.command);
                  }}
                >
                  <Text wrap="truncate-end">
                    <Pointer selected={selected()} />
                    <Text color={ui.color(selected() ? 'selected' : 'command')}>{item.command}</Text>
                    {'  ' + item.title}
                  </Text>
                  <Text wrap="truncate-end">
                    {'  '}
                    <Text color={ui.color('accent')}>{`[${item.category}]`}</Text>
                    <Text color={ui.color('dim')}>{'  ' + item.description}</Text>
                  </Text>
                </Box>
              );
            }}
          </For>
        </Show>
        <Show when={matches().length > visible().length}>
          <Text color={ui.color('dim')}>{`  ${start() + 1}–${start() + visible().length} of ${matches().length}`}</Text>
        </Show>
      </Box>
      <KeyHint
        keys=""
        label={size.width < 52 ? '↑/↓ move · Enter run · Esc close' : '↑/↓ move · Enter or click to run · Esc close'}
      />
    </Dialog>
  );
}
