import {createEffect, createMemo, createSignal, onCleanup} from 'solid-js';
import type {SlashCommandDef} from '@cosmew/sdk';
import {helpVietnamese, vietnameseCommandDescriptions, vietnameseCommandTitles} from '../help/copy';
import {isPrintable} from '../../keymap/keystroke';
import {keymapStore} from '../../keymap/store';
import {useInputEnabled} from '../../contexts/input-scope';
import {createKeybindings} from '../../contexts/keymap';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTranslateText, useUiLanguage} from '../../contexts/ui-language';
import {
  applyCursorEditKey,
  insertAtCursor,
  sliceCursorWindow,
  snapCursor,
  useInlinePaste,
  type CursorEditState,
} from '../../ui/input/text-cursor';
import {canSplitMasterDetail, useMasterDetailFocus, type InspectorActionItem} from '../../ui/layout/master-detail';
import {stringCells} from '../../ui/primitives/text-line';
import {useDialogFullScreen, useDialogRows} from '../../ui/dialog/dialog-layout';
import {useUiTheme} from '../../ui/tokens/ui-theme';
import type {ActionPill, FooterActionItem} from '../../ui/layout/action-bar';
import {useDialogSize} from '../../ui/dialog/picker-dialog';
import {filterPaletteCommands, PALETTE_CATEGORIES} from './catalog';
import {ALL_CATEGORY, MAX_QUERY_LENGTH, type CommandPaletteDialogProps, type PaletteCommandEntry} from './types';

export function usePalette(props: CommandPaletteDialogProps) {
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
    if (PALETTE_CATEGORIES.length <= 1) return;
    const current = PALETTE_CATEGORIES.indexOf(category());
    const idx = current < 0 ? 0 : current;
    selectCategory(PALETTE_CATEGORIES[(idx + delta + PALETTE_CATEGORIES.length) % PALETTE_CATEGORIES.length]!);
  };

  const matches = createMemo(() =>
    filterPaletteCommands({
      category: category(),
      query: query(),
      busy: props.busy,
      vietnamese: vietnamese(),
      title,
    }),
  );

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
    for (const cat of PALETTE_CATEGORIES) {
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

  const activateCommand = (entry: PaletteCommandEntry) => {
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
        'select:previous': stroke => {
          if (isPrintable(stroke)) return false;
          move(-1);
        },
        'select:next': stroke => {
          if (isPrintable(stroke)) return false;
          move(1);
        },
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
    PALETTE_CATEGORIES.map(cat => ({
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

  const handleActivateFromList = (entry: PaletteCommandEntry) => {
    focus.focusMaster();
    activateCommand(entry);
  };

  return {
    size,
    fullScreen,
    enabled,
    ui,
    tr,
    categoryLabel,
    title,
    description,
    query,
    notice,
    keymap,
    matches,
    availableRows,
    innerWidth,
    compact,
    dividerRows,
    categoryRows,
    index,
    start,
    visible,
    selectedEntry,
    move,
    inspectorActions,
    focus,
    categoryPills,
    placeholder,
    renderedQuery,
    footerItems,
    handleActivateFromList,
  };
}
