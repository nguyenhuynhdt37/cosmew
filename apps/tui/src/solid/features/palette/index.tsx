/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, For, onCleanup, Show} from 'solid-js';
import {SLASH_COMMANDS, type SlashCommandDef} from '@cosmew/sdk';
import {helpVietnamese, vietnameseCommandDescriptions, vietnameseCommandTitles} from '../../../core/features/help/copy';
import {type KeyContext} from '../../../core/hooks/keymap/defaults';
import {keyLabel, type Keymap} from '../../../core/hooks/keymap/keymap';
import {displayChord, isPrintable, parseChord} from '../../../core/hooks/keymap/keystroke';
import {keymapStore} from '../../../core/hooks/keymap/store';
import {useInputEnabled} from '../../contexts/input-scope';
import {createKeybindings} from '../../contexts/keymap';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTranslateText, useUiLanguage} from '../../contexts/ui-language';
import {
  applyCursorEditKey,
  Box,
  canSplitMasterDetail,
  ClickableFooterBar,
  insertAtCursor,
  InspectorActions,
  MasterDetailPane,
  PillBar,
  Pointer,
  safeText,
  SearchBox,
  sliceCursorWindow,
  snapCursor,
  stringCells,
  StudioMetaGrid,
  StudioSection,
  Text,
  TextLine,
  useDialogFullScreen,
  useDialogRows,
  useInlinePaste,
  useMasterDetailFocus,
  useUiTheme,
  wrapText,
  type ActionPill,
  type CursorEditState,
  type FooterActionItem,
  type InspectorActionItem,
  type StudioMetaRow,
} from '../../ui';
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

const ALL_CATEGORY = 'All';

const foldVietnamese = (text: string): string =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Mark}/gu, '')
    .replace(/đ/g, 'd');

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
  searchVi: foldVietnamese(
    [
      item.command,
      ...item.aliases,
      item.title,
      item.description,
      vietnameseCommandTitles[item.command],
      vietnameseCommandDescriptions[item.command],
      helpVietnamese(item.category),
    ].join(' '),
  ),
}));

const categories: readonly string[] = [
  ALL_CATEGORY,
  ...Array.from(new Set(commands.map(entry => entry.item.category))),
];

export function CommandPaletteDialog(props: CommandPaletteDialogProps) {
  const size = useDialogSize(props);
  const dialogRows = useDialogRows();
  const fullScreen = useDialogFullScreen();
  const terminal = useTerminalSize();
  const enabled = useInputEnabled();
  const ui = useUiTheme();
  const {language} = useUiLanguage();
  const vietnamese = () => language() === 'vi';
  const tr = useTranslateText();
  const categoryLabel = (value: string) =>
    vietnamese() ? (value === ALL_CATEGORY ? 'Tất cả' : helpVietnamese(value)) : value;
  const title = (item: SlashCommandDef) =>
    vietnamese() ? (vietnameseCommandTitles[item.command] ?? item.title) : item.title;
  const description = (item: SlashCommandDef) =>
    vietnamese() ? (vietnameseCommandDescriptions[item.command] ?? item.description) : item.description;
  const [edit, setEdit] = createSignal<CursorEditState>({text: '', cursor: 0});
  const [category, setCategory] = createSignal<string>(ALL_CATEGORY);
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

  const selectCategory = (next: string) => {
    if (next === category()) return;
    setCategory(next);
    setCursor(0);
    setNotice('');
  };

  const stepCategory = (delta: number) => {
    if (categories.length <= 1) return;
    const current = categories.indexOf(category());
    const idx = current < 0 ? 0 : current;
    selectCategory(categories[(idx + delta + categories.length) % categories.length]!);
  };

  const matches = createMemo(() => {
    const activeCategory = category();
    const localized = vietnamese();
    const pool =
      activeCategory === ALL_CATEGORY ? commands : commands.filter(entry => entry.item.category === activeCategory);
    const text = localized ? foldVietnamese(query().trim()) : query().trim().toLowerCase();
    const busyWeight = (entry: (typeof commands)[number]) => (props.busy && !entry.item.duringRequest ? 1 : 0);
    if (!text) {
      if (!props.busy) return pool;
      return [...pool].sort((a, b) => busyWeight(a) - busyWeight(b));
    }
    const tokens = text.split(/\s+/);
    const prefix = text.replace(/^\//, '');
    const rank = ({names, title: englishTitle, item}: (typeof commands)[number]) => {
      if (names.includes(prefix)) return 0;
      if (names.some(name => name.startsWith(prefix))) return 1;
      const label = localized ? foldVietnamese(title(item)) : englishTitle;
      return label.startsWith(text) ? 2 : 3;
    };
    return pool
      .filter(({search, searchVi}) => tokens.every(token => (localized ? searchVi : search).includes(token)))
      .map(command => ({command, score: rank(command), busy: busyWeight(command)}))
      .sort((a, b) => a.busy - b.busy || a.score - b.score)
      .map(({command}) => command);
  });

  const availableRows = () => dialogRows() ?? terminal().rows;
  const innerWidth = () => Math.max(20, size.width - 4);
  const compact = () => availableRows() < 18 || size.width < 52;
  const split = () => canSplitMasterDetail(size.width, availableRows(), 88, 18);
  const dividerRows = () => (fullScreen() && availableRows() >= 18 ? 1 : 0);
  const categoryRows = createMemo(() => {
    if (compact()) return 0;
    const limit = innerWidth();
    let lines = 1;
    let used = 0;
    for (const cat of categories) {
      const w = stringCells(categoryLabel(cat)) + 2;
      if (used > 0 && used + 1 + w > limit) {
        lines++;
        used = w;
      } else {
        used += (used > 0 ? 1 : 0) + w;
      }
    }
    return lines;
  });
  const listBudget = () => (fullScreen() ? availableRows() : Math.min(size.visibleRows * 2, availableRows()));
  const rows = () =>
    Math.max(
      1,
      Math.floor((listBudget() - (compact() ? 5 : 7 + categoryRows()) - dividerRows() - (notice() ? 1 : 0)) / 2),
    );
  const index = () => (matches().length ? Math.max(0, Math.min(cursor(), matches().length - 1)) : 0);
  const start = () => Math.max(0, Math.min(index() - rows() + 1, matches().length - rows()));
  const visible = createMemo(() => matches().slice(start(), start() + rows()));
  const selectedEntry = createMemo(() => matches()[index()]);
  const move = (delta: number) => {
    setNotice('');
    if (!matches().length) {
      setCursor(0);
      return;
    }
    setCursor(Math.max(0, Math.min(index() + delta, matches().length - 1)));
  };

  const activateCommand = (entry: (typeof commands)[number]) => {
    if (props.busy && !entry.item.duringRequest) {
      setNotice(
        tr(
          `${entry.item.command} is unavailable while busy — wait or press Esc to cancel the turn.`,
          `Chưa thể chạy ${entry.item.command}. Hãy chờ hoặc nhấn Esc để hủy lượt hiện tại.`,
        ),
      );
      return;
    }
    setNotice('');
    props.onSelect(entry.item.command);
  };

  const inspectorActions = createMemo<InspectorActionItem[]>(() => {
    const entry = selectedEntry();
    if (!entry) return [];
    const disabled = props.busy && !entry.item.duringRequest;
    return [
      {
        id: `run:${entry.item.command}`,
        label: `${tr('▶ Run', '▶ Chạy')} ${entry.item.command}`,
        hint: 'Enter',
        tone: 'accent',
        disabled,
        onTrigger: () => {
          activateCommand(entry);
          focus.focusMaster();
        },
      },
    ];
  });

  const focus = useMasterDetailFocus({
    enabled: () => split() && Boolean(selectedEntry()),
    actions: inspectorActions,
  });

  const pasteFromClipboard = useInlinePaste({
    active: () => enabled() && (!split() || !focus.detailFocused()),
    readClipboard: props.readClipboard,
    onText: raw => applyEdit(insertAtCursor(edit(), raw, true, MAX_QUERY_LENGTH)),
  });

  createKeybindings({
    Global: {
      'app:interrupt': () => {
        props.onClose();
      },
    },
  });

  const clearQuery = () => {
    setEdit({text: '', cursor: 0});
    setCursor(0);
    setNotice('');
  };

  createKeybindings(
    {
      Select: {
        'select:previous': stroke => (isPrintable(stroke) ? false : void move(-1)),
        'select:next': stroke => (isPrintable(stroke) ? false : void move(1)),
        'select:pageUp': () => {
          move(-rows());
        },
        'select:pageDown': () => {
          move(rows());
        },
        'select:cancel': () => {
          if (edit().text) {
            clearQuery();
            return;
          }
          if (category() !== ALL_CATEGORY) {
            setCategory(ALL_CATEGORY);
            setCursor(0);
            setNotice('');
            return;
          }
          props.onClose();
        },
        'select:accept': () => {
          const match = selectedEntry();
          if (match) activateCommand(match);
        },
      },
    },
    {
      isActive: () => !split() || !focus.detailFocused(),
      onKey: (input, key) => {
        if (key.eventType === 'release') return false;
        if (key.tab && !key.ctrl && !key.meta && !key.super) {
          stepCategory(key.shift ? -1 : 1);
          return true;
        }
        const result = applyCursorEditKey(edit(), input, key, MAX_QUERY_LENGTH, pasteFromClipboard);
        if (result.next) applyEdit(result.next);
        return result.handled;
      },
    },
  );

  const categoryPills = createMemo<ActionPill[]>(() =>
    categories.map(cat => ({
      id: `cat:${cat}`,
      label: categoryLabel(cat),
      active: category() === cat,
      onTrigger: () => {
        selectCategory(cat);
        focus.focusMaster();
      },
    })),
  );

  const placeholder = () => tr('Search commands…', 'Tìm lệnh…');
  const searchCells = () => Math.max(4, compact() ? size.width - 6 : size.width - 10);
  const renderedQuery = () => {
    const current = edit();
    return current.text ? sliceCursorWindow(current.text, current.cursor, searchCells()) : '';
  };

  const renderCommandList = () => (
    <Box flexDirection="column" minWidth={0}>
      <Show
        when={visible().length}
        fallback={<Text color={ui.color('dim')}>{tr(' No matches', ' Không tìm thấy lệnh')}</Text>}
      >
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
                  focus.focusMaster();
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
                        {'  ' + title(item)}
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
                        <Text color={ui.color('accent')}>{`[${categoryLabel(item.category)}]`}</Text>
                        <Text color={ui.color('dim')}>{'  ' + description(item)}</Text>
                      </>
                    }
                  >
                    <Text
                      color={ui.color('dim')}
                    >{`${tr('(busy — wait or Esc turn)', '(đang bận · chờ hoặc nhấn Esc)')}  [${categoryLabel(item.category)}]`}</Text>
                  </Show>
                </Text>
              </Box>
            );
          }}
        </For>
      </Show>
      <Show when={matches().length > visible().length}>
        <Text
          color={ui.color('dim')}
        >{`  ${start() + 1}–${start() + visible().length}${tr(' of ', '/')}${matches().length}`}</Text>
      </Show>
    </Box>
  );

  const footerItems = createMemo<readonly FooterActionItem[]>(() => {
    if (split() && focus.detailFocused()) {
      return [
        {id: 'nav', keys: '↑/↓', label: tr('action', 'chọn thao tác')},
        {id: 'run', keys: 'Enter', label: tr('run', 'chạy')},
        {
          id: 'back',
          keys: 'Alt+←/Esc',
          label: tr('back to list', 'về danh sách'),
          onTrigger: () => focus.focusMaster(),
        },
      ];
    }
    const escItem: FooterActionItem = query()
      ? {id: 'clear', keys: 'Esc', label: tr('clear', 'xóa'), onTrigger: clearQuery}
      : category() !== ALL_CATEGORY
        ? {id: 'all', keys: 'Esc', label: tr('all', 'tất cả'), onTrigger: () => selectCategory(ALL_CATEGORY)}
        : {id: 'close', keys: 'Esc', label: tr('close', 'đóng'), onTrigger: props.onClose};
    if (size.width < 52) {
      return [
        {id: 'move', keys: '↑/↓', label: tr('move', 'di chuyển')},
        {id: 'run', keys: 'Enter', label: tr('run', 'chạy')},
        escItem,
      ];
    }
    return [
      {id: 'move', keys: '↑/↓', label: tr('move', 'di chuyển')},
      {id: 'category', keys: 'Tab', label: tr('category', 'nhóm'), onTrigger: () => stepCategory(1)},
      {id: 'run', keys: 'Enter', label: tr('run', 'chạy')},
      escItem,
    ];
  });

  return (
    <Dialog
      title={tr('Command Palette', 'Bảng lệnh')}
      width={size.width}
      onClose={props.onClose}
      message={notice() || undefined}
      footer={<ClickableFooterBar wrap items={footerItems()} isActive={enabled()} />}
    >
      <Box
        flexDirection="column"
        width="100%"
        minWidth={0}
        flexGrow={fullScreen() ? 1 : undefined}
        minHeight={fullScreen() ? 0 : undefined}
        onMouseScroll={event => {
          if (enabled() && event.scroll) move(event.scroll.direction === 'up' ? -1 : 1);
        }}
      >
        <Box flexDirection="column" width="100%" minWidth={0} flexShrink={0}>
          <Show
            when={!compact()}
            fallback={
              <Text wrap="truncate-end" color={query() ? undefined : ui.color('dim')}>
                {query() ? `⌕ ${renderedQuery()}` : `⌕ ▏${placeholder()}`}
              </Text>
            }
          >
            <SearchBox
              value={renderedQuery()}
              placeholder={`▏${placeholder()}`}
              focused={false}
              width={size.width - 4}
            />
            <PillBar compact items={categoryPills()} isActive={enabled()} />
          </Show>
        </Box>
        <MasterDetailPane
          width={innerWidth()}
          rows={availableRows()}
          minSplitWidth={84}
          minSplitRows={18}
          masterRatio={0.54}
          masterMin={44}
          masterMax={66}
          arrowFocus={false}
          focus={focus}
          actions={inspectorActions()}
          master={() => renderCommandList()}
          detail={detailWidth => {
            const inspectorInnerHeight = () =>
              Math.max(
                4,
                availableRows() - (compact() ? 4 : 6 + categoryRows()) - dividerRows() - (notice() ? 1 : 0) - 2,
              );
            const tight = () => inspectorInnerHeight() < 12;
            return (
              <Show
                when={selectedEntry()}
                fallback={
                  <TextLine color={ui.color('dim')}>
                    {tr(
                      'No matching commands. Clear search or switch category to browse.',
                      'Không tìm thấy lệnh. Hãy xóa từ khóa hoặc chọn nhóm khác.',
                    )}
                  </TextLine>
                }
              >
                {entry => {
                  const item = () => entry().item;
                  const disabled = () => props.busy && !item().duringRequest;
                  const shortcut = () => shortcutForCommand(keymap(), item());
                  const metaRows = createMemo<StudioMetaRow[]>(() => {
                    const current = item();
                    const list: StudioMetaRow[] = [
                      {
                        label: tr('Command', 'Lệnh'),
                        value: current.command,
                        tone: disabled() ? 'foregroundMuted' : 'accent',
                      },
                      {label: tr('Category', 'Nhóm'), value: categoryLabel(current.category), tone: 'info'},
                    ];
                    const badge = shortcut();
                    if (badge) list.push({label: tr('Shortcut', 'Phím tắt'), value: badge});
                    if (current.aliases.length > 0) {
                      list.push({label: tr('Aliases', 'Tên khác'), value: current.aliases.join(', ')});
                    }
                    if (current.arguments) {
                      list.push({
                        label: tr('Arguments', 'Tham số'),
                        value:
                          current.arguments === 'required'
                            ? tr('required (opens picker or prompt)', 'bắt buộc (mở hộp chọn hoặc nhập)')
                            : tr('optional', 'tùy chọn'),
                      });
                    }
                    list.push({
                      label: tr('Availability', 'Trạng thái'),
                      value: disabled()
                        ? tr('Blocked while streaming', 'Đợi phản hồi hoàn tất')
                        : props.busy
                          ? tr('Available during active turn', 'Có thể dùng trong lượt hiện tại')
                          : tr('Available', 'Có thể dùng'),
                      tone: disabled() ? 'warning' : 'success',
                    });
                    return list;
                  });
                  const busyLines = createMemo(() =>
                    wrapText(
                      tr(
                        'Unavailable while busy — wait for the turn to finish or press Esc to cancel.',
                        'Hãy chờ lượt hiện tại hoàn tất hoặc nhấn Esc để hủy.',
                      ),
                      Math.max(16, detailWidth - 2),
                    ).slice(0, tight() ? 1 : 3),
                  );
                  const maxDescLines = () => {
                    const detailsOverhead =
                      1 + // command title line
                      (tight() ? 0 : 1) + // Command details marginTop
                      1 + // Command details heading
                      (tight() ? 0 : 1) + // Command details divider
                      metaRows().length +
                      (disabled() ? busyLines().length + (tight() ? 0 : 1) : 0) +
                      3; // InspectorActions (marginTop + header + button)
                    return Math.max(0, inspectorInnerHeight() - detailsOverhead - (tight() ? 1 : 2));
                  };
                  const descLines = createMemo(() => {
                    const budget = maxDescLines();
                    if (budget <= 0) return [];
                    return wrapText(
                      safeText(description(item()) || tr('No description.', 'Chưa có mô tả.')),
                      Math.max(16, detailWidth - 2),
                    ).slice(0, budget);
                  });
                  return (
                    <Box
                      flexDirection="column"
                      width={detailWidth}
                      maxHeight={inspectorInnerHeight()}
                      overflow="hidden"
                      minWidth={0}
                    >
                      <Text bold wrap="truncate-end">
                        <Text color={ui.color(disabled() ? 'dim' : 'command')}>{item().command}</Text>
                        <Text color={disabled() ? ui.color('dim') : undefined}>{`  ${safeText(title(item()))}`}</Text>
                      </Text>
                      <StudioSection
                        title={tr('Command details', 'Chi tiết lệnh')}
                        width={detailWidth}
                        divider={!tight()}
                        marginTop={tight() ? 0 : 1}
                      >
                        <StudioMetaGrid width={detailWidth} rows={metaRows()} />
                      </StudioSection>
                      <Show when={descLines().length > 0}>
                        <StudioSection
                          title={tr('Description', 'Mô tả')}
                          width={detailWidth}
                          marginTop={tight() ? 0 : 1}
                        >
                          <For each={descLines()}>{line => <TextLine>{line}</TextLine>}</For>
                        </StudioSection>
                      </Show>
                      <Show when={disabled()}>
                        <Box marginTop={tight() ? 0 : 1} flexDirection="column" minWidth={0}>
                          <For each={busyLines()}>
                            {line => <TextLine color={ui.color('warning')}>{line}</TextLine>}
                          </For>
                        </Box>
                      </Show>
                      <InspectorActions
                        actions={inspectorActions()}
                        focused={focus.detailFocused()}
                        cursor={focus.actionCursor()}
                        onInvoke={idx => focus.invokeAction(idx)}
                        arrowHint={false}
                      />
                    </Box>
                  );
                }}
              </Show>
            );
          }}
        />
      </Box>
    </Dialog>
  );
}
