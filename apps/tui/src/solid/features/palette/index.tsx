/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, For, onCleanup, Show} from 'solid-js';
import {SLASH_COMMANDS, type SlashCommandDef} from '@cosmew/sdk';
import {type KeyContext} from '../../../core/hooks/keymap/defaults';
import {keyLabel, type Keymap} from '../../../core/hooks/keymap/keymap';
import {displayChord, isPrintable, parseChord} from '../../../core/hooks/keymap/keystroke';
import {keymapStore} from '../../../core/hooks/keymap/store';
import {useInputEnabled} from '../../contexts/input-scope';
import {createKeybindings} from '../../contexts/keymap';
import {useTerminalSize} from '../../contexts/terminal-size';
import {
  applyCursorEditKey,
  Box,
  insertAtCursor,
  KeyHint,
  Pointer,
  SearchBox,
  sliceCursorWindow,
  snapCursor,
  Text,
  useDialogRows,
  useInlinePaste,
  useUiTheme,
  type CursorEditState,
} from '../../ui';
import {markPanelControl} from '../../ui/panel-controls';
import {Dialog, useDialogSize} from '../../ui/picker-dialog';

export interface CommandPaletteDialogProps {
  width: number;
  busy: boolean;
  onSelect: (command: string) => void;
  onClose: () => void;
  readClipboard?: () => Promise<string | undefined>;
}

const MAX_QUERY_LENGTH = 512;

const COMMAND_KEYBINDINGS: Readonly<
  Record<string, {context: KeyContext; action: string; alias?: Record<string, string>}>
> = {
  '/model': {context: 'Chat', action: 'chat:modelPicker'},
  '/fast': {context: 'Chat', action: 'chat:fastMode'},
  '/undo': {context: 'Chat', action: 'chat:undo', alias: {'ctrl+_': 'ctrl+shift+_'}},
};

const FIXED_COMMAND_SHORTCUTS: Readonly<Record<string, string>> = {
  '/rewind': 'esc esc',
  '/help': '?',
};

function formatBadge(label: string): string {
  return process.platform === 'darwin' ? label.replace(/\balt\+/g, 'opt+') : label;
}

function shortcutForCommand(keymap: Keymap, item: SlashCommandDef): string | undefined {
  const names = new Set([
    item.command,
    item.command.slice(1),
    ...item.aliases,
    ...item.aliases.map(alias => alias.slice(1)),
  ]);
  for (const table of keymap.bindings.values()) {
    for (const [chordText, action] of table) {
      if (!action.startsWith('command:')) continue;
      const target = action.slice('command:'.length).trim();
      if (!names.has(target)) continue;
      const parsed = parseChord(chordText);
      const label = parsed.ok ? displayChord(parsed.value) : chordText;
      return formatBadge(label);
    }
  }
  const mapped = COMMAND_KEYBINDINGS[item.command];
  if (mapped) {
    const raw = keyLabel(keymap, mapped.context, mapped.action);
    if (raw) {
      return formatBadge(mapped.alias?.[raw] ?? raw);
    }
  }
  return FIXED_COMMAND_SHORTCUTS[item.command];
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
  const [edit, setEdit] = createSignal<CursorEditState>({text: '', cursor: 0});
  const [cursor, setCursor] = createSignal(0);
  const [notice, setNotice] = createSignal('');
  const [keymap, setKeymap] = createSignal(keymapStore.get());
  onCleanup(keymapStore.subscribe(() => setKeymap(keymapStore.get())));

  const query = () => edit().text;

  createEffect(() => {
    if (!props.busy && notice()) setNotice('');
  });

  const applyEdit = (next?: CursorEditState) => {
    if (!next) return;
    const normalized: CursorEditState = {
      text: next.text,
      cursor: snapCursor(next.text, next.cursor),
    };
    const changed = normalized.text !== edit().text;
    setEdit(normalized);
    if (changed) {
      setCursor(0);
      setNotice('');
    }
  };

  const pasteFromClipboard = useInlinePaste({
    active: enabled,
    readClipboard: props.readClipboard,
    onText: raw => applyEdit(insertAtCursor(edit(), raw, true, MAX_QUERY_LENGTH)),
  });

  const matches = createMemo(() => {
    const text = query().trim().toLowerCase();
    const busyWeight = (entry: (typeof commands)[number]) => (props.busy && !entry.item.duringRequest ? 1 : 0);
    if (!text) {
      if (!props.busy) return commands;
      return [...commands].sort((a, b) => busyWeight(a) - busyWeight(b));
    }
    const tokens = text.split(/\s+/);
    const prefix = text.replace(/^\//, '');
    const rank = ({names, title}: (typeof commands)[number]) => {
      if (names.includes(prefix)) return 0;
      if (names.some(name => name.startsWith(prefix))) return 1;
      return title.startsWith(text) ? 2 : 3;
    };
    return commands
      .filter(({search}) => tokens.every(token => search.includes(token)))
      .map(command => ({command, score: rank(command), busy: busyWeight(command)}))
      .sort((a, b) => a.busy - b.busy || a.score - b.score)
      .map(({command}) => command);
  });

  const availableRows = () => dialogRows() ?? terminal().rows;
  const compact = () => availableRows() < 18 || size.width < 52;
  const rows = () =>
    Math.max(
      1,
      Math.min(size.visibleRows, Math.floor((availableRows() - (compact() ? 5 : 7) - (notice() ? 1 : 0)) / 2)),
    );
  const index = () => Math.max(0, Math.min(cursor(), matches().length - 1));
  const start = () => Math.max(0, Math.min(index() - rows() + 1, matches().length - rows()));
  const visible = createMemo(() => matches().slice(start(), start() + rows()));
  const move = (delta: number) => {
    setNotice('');
    setCursor(Math.max(0, Math.min(index() + delta, matches().length - 1)));
  };

  const activateCommand = (entry: (typeof commands)[number]) => {
    if (props.busy && !entry.item.duringRequest) {
      setNotice(`${entry.item.command} is unavailable while busy — wait or press Esc to cancel the turn.`);
      return;
    }
    setNotice('');
    props.onSelect(entry.item.command);
  };

  createKeybindings(
    {
      Global: {'app:interrupt': () => props.onClose()},
      Select: {
        'select:previous': stroke => (isPrintable(stroke) ? false : void move(-1)),
        'select:next': stroke => (isPrintable(stroke) ? false : void move(1)),
        'select:pageUp': () => void move(-rows()),
        'select:pageDown': () => void move(rows()),
        'select:cancel': () => {
          if (edit().text) {
            setEdit({text: '', cursor: 0});
            setCursor(0);
            setNotice('');
            return;
          }
          props.onClose();
        },
        'select:accept': () => {
          const match = matches()[index()];
          if (match) activateCommand(match);
        },
      },
    },
    {
      onKey: (input, key) => {
        if (key.eventType === 'release') return false;
        const result = applyCursorEditKey(edit(), input, key, MAX_QUERY_LENGTH, pasteFromClipboard);
        if (result.next) applyEdit(result.next);
        return result.handled;
      },
    },
  );

  const placeholder = 'Search commands…';
  const searchCells = () => Math.max(4, compact() ? size.width - 6 : size.width - 10);
  const renderedQuery = () => {
    const current = edit();
    return current.text ? sliceCursorWindow(current.text, current.cursor, searchCells()) : '';
  };

  return (
    <Dialog title="Command Palette" width={size.width} message={notice() || undefined}>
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
          fallback={
            <Text wrap="truncate-end" color={query() ? undefined : ui.color('dim')}>
              {query() ? `⌕ ${renderedQuery()}` : `⌕ ▏${placeholder}`}
            </Text>
          }
        >
          <SearchBox value={renderedQuery()} placeholder={`▏${placeholder}`} focused={false} width={size.width - 4} />
        </Show>
        <Show when={visible().length} fallback={<Text color={ui.color('dim')}> No matches</Text>}>
          <For each={visible()}>
            {(entry, offset) => {
              const {item} = entry;
              const selected = () => start() + offset() === index();
              const disabled = () => props.busy && !item.duringRequest;
              const shortcut = () => shortcutForCommand(keymap(), item);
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
                    activateCommand(entry);
                  }}
                >
                  <Box flexDirection="row" justifyContent="space-between" width="100%" minWidth={0}>
                    <Box flexGrow={1} flexShrink={1} minWidth={0}>
                      <Text wrap="truncate-end">
                        <Pointer selected={selected()} />
                        <Text
                          color={ui.color(disabled() ? 'dim' : selected() ? 'selected' : 'command')}
                          dimColor={disabled()}
                        >
                          {item.command}
                        </Text>
                        <Text color={disabled() ? ui.color('dim') : undefined} dimColor={disabled()}>
                          {'  ' + item.title}
                        </Text>
                      </Text>
                    </Box>
                    <Show when={shortcut()}>
                      {badge => (
                        <Box flexShrink={0} paddingLeft={2}>
                          <Text color={ui.color('dim')} dimColor={disabled()}>
                            {badge()}
                          </Text>
                        </Box>
                      )}
                    </Show>
                  </Box>
                  <Text wrap="truncate-end" dimColor={disabled()}>
                    {'  '}
                    <Show
                      when={disabled()}
                      fallback={
                        <>
                          <Text color={ui.color('accent')}>{`[${item.category}]`}</Text>
                          <Text color={ui.color('dim')}>{'  ' + item.description}</Text>
                        </>
                      }
                    >
                      <Text color={ui.color('dim')}>{`(busy — wait or Esc turn)  [${item.category}]`}</Text>
                    </Show>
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
        label={
          size.width < 52
            ? `↑/↓ move · Enter run · ${query() ? 'Esc clear' : 'Esc close'}`
            : `↑/↓ move · Enter or click to run · ${query() ? 'Esc clear' : 'Esc close'}`
        }
      />
    </Dialog>
  );
}
