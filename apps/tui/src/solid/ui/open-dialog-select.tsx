/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, For, onCleanup, Show} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {usePaste} from '@opentui/solid';
import {readClipboardText} from '../../clipboard';
import {useInputEnabled} from '../contexts/input-scope';
import {createKeybindings} from '../contexts/keymap';
import {useOverlay} from '../contexts/overlay';
import {useTheme} from '../contexts/theme';
import {useTranslateText} from '../contexts/ui-language';
import {
  isPrimaryMouseClick,
  OpenDialogDetailStrip,
  OpenDialogFooter,
  OpenDialogHeader,
  OpenDialogLayout,
  OpenDialogTabs,
  openDialogInset,
  useOpenDialogBodyRows,
  type OpenDialogFooterAction,
  type OpenDialogStatusNotice,
  type OpenDialogTabItem,
} from './open-dialog';
import {Box, Text} from './primitives';
import {
  applyCursorEditKey,
  clampGraphemeLength,
  insertAtCursor,
  sliceCursorWindow,
  type CursorEditState,
} from './text-cursor';
import {safeText, stringCells, truncateText} from './text-line';
import {useUiTheme, type UiThemeToken} from './ui-theme';

const selectPasteDecoder = new TextDecoder();
const MAX_SEARCH_LENGTH = 512;

export interface OpenDialogSelectOption<T = string> {
  value: T;
  /** Optional stable identity string when `value` is an object. */
  id?: string;
  title: string;
  description?: string;
  category?: string;
  footer?: string;
  footerTone?: UiThemeToken;
  disabled?: boolean;
  current?: boolean;
  searchText?: string;
  detail?: string | readonly string[];
  onSelect?: (option: OpenDialogSelectOption<T>) => void;
}

export interface OpenDialogSelectKeybind<T = string> {
  id: string;
  /** Shortcut chord such as `ctrl+a`, `ctrl+b`, `ctrl+g`, `ctrl+i`, `ctrl+r`, `alt+x`. */
  chord: string;
  title: string;
  keybindLabel?: string;
  tone?: UiThemeToken;
  placement?: 'secondary' | 'primary';
  disabled?: boolean | ((active: OpenDialogSelectOption<T> | undefined) => boolean);
  hidden?: boolean | ((active: OpenDialogSelectOption<T> | undefined) => boolean);
  onTrigger: (active: OpenDialogSelectOption<T> | undefined) => void;
}

export interface OpenDialogSelectProps<T = string, TTab extends string = string> {
  title: string;
  subtitle?: string;
  /** Embed live search directly in the single-line header like OpenCode's DialogMcp / DialogAgent. Defaults to true when filterable. */
  searchInTitle?: boolean;
  placeholder?: string;
  filterable?: boolean;
  skipFilter?: boolean;
  options: readonly OpenDialogSelectOption<T>[];
  current?: T;
  query?: string;
  initialQuery?: string;
  onQueryChange?: (query: string) => void;
  /** Intercept raw pasted text (e.g. JSON config pasted directly into /mcp). Return true when consumed. */
  onRawPaste?: (text: string) => boolean;
  tabs?: readonly OpenDialogTabItem<TTab>[];
  selectedTab?: TTab;
  onSelectTab?: (tab: TTab) => void;
  subheader?: JSX.Element;
  emptyText?: string;
  noMatchText?: string;
  loading?: boolean;
  loadingText?: string;
  notice?: OpenDialogStatusNotice;
  detailLines?: (active: OpenDialogSelectOption<T> | undefined) => readonly string[];
  selectLabel?: string | ((active: OpenDialogSelectOption<T> | undefined) => string | undefined);
  spaceMode?: 'always' | 'whenEmpty' | 'off';
  spaceLabel?: string | ((active: OpenDialogSelectOption<T> | undefined) => string | undefined);
  onSpace?: (option: OpenDialogSelectOption<T>) => void;
  onSelect?: (option: OpenDialogSelectOption<T>) => void;
  onHighlight?: (option: OpenDialogSelectOption<T> | undefined) => void;
  onClose?: () => void;
  closeLabel?: string;
  keybinds?: readonly OpenDialogSelectKeybind<T>[];
  width: number;
  embedded?: boolean;
  isActive?: boolean;
  readClipboard?: () => Promise<string | undefined>;
}

function optionKey<T>(option: OpenDialogSelectOption<T>, fallbackIndex: number): string {
  if (option.id) return option.id;
  if (typeof option.value === 'string' || typeof option.value === 'number') return String(option.value);
  return `${option.category ?? ''}:${option.title}:${fallbackIndex}`;
}

function scoreField(haystack: string, token: string): number {
  if (!haystack) return 0;
  if (haystack === token) return 100;
  if (haystack.startsWith(token)) return 65;
  const idx = haystack.indexOf(token);
  if (idx >= 0) {
    const prev = idx > 0 ? haystack[idx - 1] : '';
    const boundary = prev === ' ' || prev === '-' || prev === '_' || prev === '/' || prev === '.' || prev === ':';
    return boundary ? 45 : 28;
  }
  // Ordered fuzzy subsequence match.
  let h = 0;
  let gapPenalty = 0;
  let lastMatch = -1;
  for (let i = 0; i < token.length; i++) {
    const found = haystack.indexOf(token[i]!, h);
    if (found < 0) return 0;
    if (lastMatch >= 0 && found > lastMatch + 1) gapPenalty += Math.min(4, found - lastMatch - 1);
    lastMatch = found;
    h = found + 1;
  }
  return Math.max(4, 16 - Math.min(12, gapPenalty));
}

export function scoreOpenDialogOption<T>(option: OpenDialogSelectOption<T>, rawQuery: string): number {
  const normalized = rawQuery.trim().toLowerCase();
  if (!normalized) return 1;
  const tokens = normalized.split(/\s+/).filter(Boolean);
  if (!tokens.length) return 1;
  const title = safeText(option.title).toLowerCase();
  const category = safeText(option.category ?? '').toLowerCase();
  const description = safeText(option.description ?? '').toLowerCase();
  const extra = safeText(option.searchText ?? '').toLowerCase();
  const combined = `${title} ${category} ${description} ${extra}`;

  let total = 0;
  for (const token of tokens) {
    const best = Math.max(
      scoreField(title, token) * 3,
      scoreField(category, token) * 1.5,
      scoreField(description, token) * 1.2,
      scoreField(extra, token),
      scoreField(combined, token) * 0.5,
    );
    if (best <= 0) return 0;
    total += best;
  }
  return total;
}

function matchesChord(
  chord: string,
  input: string,
  key: {ctrl?: boolean; meta?: boolean; shift?: boolean; super?: boolean},
): boolean {
  if (!chord) return false;
  const parts = chord.toLowerCase().split('+');
  const main = parts[parts.length - 1] ?? '';
  if (!main) return false;
  const needCtrl = parts.includes('ctrl');
  const needAlt = parts.includes('alt') || parts.includes('meta');
  const needShift = parts.includes('shift');
  if (Boolean(key.ctrl) !== needCtrl) return false;
  if (Boolean(key.meta) !== needAlt) return false;
  const strictShift = needCtrl || needAlt || main === 'space' || /^[a-z0-9]$/.test(main);
  if (strictShift ? needShift !== Boolean(key.shift) : needShift && !key.shift) return false;
  if (main === 'space') return input === ' ';
  return input.toLowerCase() === main;
}

type DisplayRow<T> =
  | {kind: 'category'; label: string; key: string}
  | {kind: 'option'; option: OpenDialogSelectOption<T>; flatIndex: number; key: string};

/**
 * Full-viewport 1-column selection studio with OpenCode's exact interaction grammar:
 * always-on live fuzzy search + simultaneous ↑/↓ navigation, full-bleed `┃` active row,
 * contextual `Space` toggle, `Enter` direct action, fixed detail strip, and raised 2-group footer.
 */
export function OpenDialogSelect<T = string, TTab extends string = string>(props: OpenDialogSelectProps<T, TTab>) {
  const theme = useTheme();
  const tr = useTranslateText();
  const ui = useUiTheme();
  const overlay = useOverlay();
  const enabled = useInputEnabled(() => props.isActive !== false);
  const filterable = () => props.filterable !== false;
  const searchInTitle = () => filterable() && props.searchInTitle !== false;
  const spaceMode = () => props.spaceMode ?? (props.onSpace ? 'whenEmpty' : 'off');
  const inset = () => openDialogInset(props.width);

  const initialText = clampGraphemeLength(
    safeText(props.query ?? props.initialQuery ?? '').replace(/[\r\n]/g, ''),
    MAX_SEARCH_LENGTH,
  );
  const [editState, setEditState] = createSignal<CursorEditState>({text: initialText, cursor: initialText.length});

  // Sync controlled `props.query` when provided by parent.
  createEffect(() => {
    if (props.query === undefined) return;
    const external = clampGraphemeLength(safeText(props.query).replace(/[\r\n]/g, ''), MAX_SEARCH_LENGTH);
    if (external !== editState().text) {
      setEditState({text: external, cursor: external.length});
    }
  });

  const queryText = () => editState().text;
  const commitEdit = (next: CursorEditState) => {
    setEditState(next);
    props.onQueryChange?.(next.text);
  };

  const filtered = createMemo<OpenDialogSelectOption<T>[]>(() => {
    const q = queryText().trim();
    const list = props.options.filter(option => option != null);
    if (!q || !filterable() || props.skipFilter) return list;
    const scored: Array<{option: OpenDialogSelectOption<T>; score: number; order: number}> = [];
    for (let i = 0; i < list.length; i++) {
      const option = list[i]!;
      const score = scoreOpenDialogOption(option, q);
      if (score > 0) scored.push({option, score, order: i});
    }
    scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.order - b.order));
    return scored.map(item => item.option);
  });

  const [selectedIndex, setSelectedIndex] = createSignal(0);
  const [pinnedKey, setPinnedKey] = createSignal<string | undefined>();
  const [inputMode, setInputMode] = createSignal<'keyboard' | 'mouse'>('keyboard');
  let mouseOrigin: {x: number; y: number} | undefined;
  let pressedIndex: number | undefined;

  const findSelectable = (list: readonly OpenDialogSelectOption<T>[], from: number, direction: 1 | -1): number => {
    if (!list.length) return 0;
    let idx = Math.max(0, Math.min(list.length - 1, from));
    for (let step = 0; step < list.length; step++) {
      if (!list[idx]!.disabled) return idx;
      idx = (idx + direction + list.length) % list.length;
    }
    return 0;
  };

  // Preserve selection identity across live snapshot refreshes; reset cleanly on filter change.
  let previousQuery = queryText();
  createEffect(() => {
    const list = filtered();
    const q = queryText();
    const queryChanged = q !== previousQuery;
    previousQuery = q;

    if (!list.length) {
      setSelectedIndex(0);
      setPinnedKey(undefined);
      return;
    }

    if (queryChanged) {
      const first = findSelectable(list, 0, 1);
      setSelectedIndex(first);
      setPinnedKey(optionKey(list[first]!, first));
      return;
    }

    const pin = pinnedKey();
    if (pin !== undefined) {
      const match = list.findIndex((opt, i) => optionKey(opt, i) === pin && !opt.disabled);
      if (match >= 0) {
        setSelectedIndex(match);
        return;
      }
    }

    if (props.current !== undefined) {
      const curIdx = list.findIndex(opt => opt.value === props.current && !opt.disabled);
      if (curIdx >= 0 && pin === undefined) {
        setSelectedIndex(curIdx);
        setPinnedKey(optionKey(list[curIdx]!, curIdx));
        return;
      }
    }

    const clamped = findSelectable(list, Math.min(selectedIndex(), list.length - 1), 1);
    setSelectedIndex(clamped);
    setPinnedKey(optionKey(list[clamped]!, clamped));
  });

  const activeIndex = () => {
    const list = filtered();
    if (!list.length) return 0;
    return Math.max(0, Math.min(selectedIndex(), list.length - 1));
  };
  const activeOption = createMemo<OpenDialogSelectOption<T> | undefined>(() => filtered()[activeIndex()]);

  let lastNotifiedKey: string | undefined;
  createEffect(() => {
    const opt = activeOption();
    const nextKey = opt ? optionKey(opt, activeIndex()) : undefined;
    if (nextKey !== lastNotifiedKey) {
      lastNotifiedKey = nextKey;
      props.onHighlight?.(opt);
    }
  });

  const selectIndex = (next: number, source: 'keyboard' | 'mouse' = 'keyboard') => {
    const list = filtered();
    if (!list.length) return;
    if (source === 'keyboard') {
      setInputMode('keyboard');
      mouseOrigin = undefined;
    }
    const clamped = Math.max(0, Math.min(list.length - 1, next));
    setSelectedIndex(clamped);
    setPinnedKey(optionKey(list[clamped]!, clamped));
  };

  const moveBy = (delta: number, wrap = true) => {
    const list = filtered();
    if (!list.length) return;
    setInputMode('keyboard');
    mouseOrigin = undefined;
    const step = delta >= 0 ? 1 : -1;
    const count = Math.abs(delta);
    let idx = activeIndex();
    for (let i = 0; i < count; i++) {
      let next = idx + step;
      if (wrap) {
        if (next < 0) next = list.length - 1;
        if (next >= list.length) next = 0;
      } else {
        next = Math.max(0, Math.min(list.length - 1, next));
      }
      // Skip disabled items.
      let tries = 0;
      while (list[next]?.disabled && tries < list.length) {
        next = wrap ? (next + step + list.length) % list.length : Math.max(0, Math.min(list.length - 1, next + step));
        tries++;
        if (!wrap && (next === 0 || next === list.length - 1) && list[next]?.disabled) break;
      }
      if (!list[next]?.disabled) idx = next;
    }
    selectIndex(idx, 'keyboard');
  };

  const activate = (option: OpenDialogSelectOption<T> | undefined) => {
    if (!option || option.disabled) return;
    if (option.onSelect) option.onSelect(option);
    else props.onSelect?.(option);
  };

  const triggerSpace = () => {
    const opt = activeOption();
    if (!opt || opt.disabled || !props.onSpace) return false;
    props.onSpace(opt);
    return true;
  };

  const cycleTabs = (delta: 1 | -1) => {
    const tabs = props.tabs;
    if (!tabs || tabs.length < 2 || !props.onSelectTab) return false;
    const currentIdx = Math.max(
      0,
      tabs.findIndex(t => t.id === props.selectedTab),
    );
    for (let step = 1; step <= tabs.length; step++) {
      const candidate = tabs[(currentIdx + delta * step + tabs.length) % tabs.length]!;
      if (!candidate.disabled) {
        props.onSelectTab(candidate.id);
        return true;
      }
    }
    return false;
  };

  const handleClose = () => {
    if (props.onClose) props.onClose();
    else overlay.close();
  };

  const appendSearchText = (raw: string, fromPaste: boolean) => {
    if (fromPaste && props.onRawPaste?.(raw)) return true;
    if (!filterable()) return false;
    const next = insertAtCursor(editState(), raw, fromPaste, MAX_SEARCH_LENGTH);
    if (!next) return false;
    setInputMode('keyboard');
    mouseOrigin = undefined;
    commitEdit(next);
    return true;
  };

  let mounted = true;
  let pasting = false;
  onCleanup(() => {
    mounted = false;
  });

  const pasteFromClipboard = () => {
    if (pasting) return;
    pasting = true;
    void Promise.resolve()
      .then(() => (props.readClipboard ?? readClipboardText)())
      .then(text => {
        if (mounted && enabled() && text) appendSearchText(text, true);
      })
      .catch(() => {})
      .finally(() => {
        pasting = false;
      });
  };

  usePaste(event => {
    if (!enabled() || event.defaultPrevented || event.propagationStopped) return;
    const decoded = selectPasteDecoder.decode(event.bytes);
    if (!decoded) return;
    if (props.onRawPaste?.(decoded)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (!filterable()) return;
    event.preventDefault();
    event.stopPropagation();
    appendSearchText(decoded, true);
  });

  const [viewportRows, setViewportRows] = createSignal(12);

  const handleKeyInput = (
    input: string,
    key: Parameters<NonNullable<Parameters<typeof createKeybindings>[1]>['onKey'] & Function>[1],
  ) => {
    if (key.eventType === 'release') return false;

    // 1. Space toggle (smart mode: always in MCP, whenEmpty in Plugins/Hooks; Ctrl+Space always toggles).
    if (input === ' ' && spaceMode() !== 'off' && props.onSpace) {
      if (key.ctrl || spaceMode() === 'always' || (spaceMode() === 'whenEmpty' && queryText().length === 0)) {
        return triggerSpace();
      }
    }

    // 2. Custom dialog keybinds (Ctrl+A, Ctrl+B, Ctrl+G, Ctrl+I, Ctrl+R, etc.) win over readline shortcuts.
    const current = activeOption();
    for (const kb of props.keybinds ?? []) {
      const hidden = typeof kb.hidden === 'function' ? kb.hidden(current) : Boolean(kb.hidden);
      const disabled = typeof kb.disabled === 'function' ? kb.disabled(current) : Boolean(kb.disabled);
      if (!hidden && !disabled && matchesChord(kb.chord, input, key)) {
        kb.onTrigger(current);
        return true;
      }
    }

    // 3. Tab / Shift+Tab switches view tabs when provided.
    if (key.tab) {
      return cycleTabs(key.shift ? -1 : 1);
    }

    // 4. Navigation keys not already routed via Select bindings.
    if (key.home && queryText().length === 0) {
      selectIndex(findSelectable(filtered(), 0, 1), 'keyboard');
      return true;
    }
    if (key.end && queryText().length === 0) {
      const list = filtered();
      selectIndex(findSelectable(list, Math.max(0, list.length - 1), -1), 'keyboard');
      return true;
    }

    // 5. Always-on live search editing (typing, backspace, cursor moves, paste).
    if (filterable()) {
      const applied = applyCursorEditKey(editState(), input, key, MAX_SEARCH_LENGTH, pasteFromClipboard);
      if (applied.handled) {
        if (applied.next) {
          setInputMode('keyboard');
          mouseOrigin = undefined;
          commitEdit(applied.next);
        }
        return true;
      }
    } else if ((key.ctrl || key.super || key.meta) && input.toLowerCase() === 'v' && props.onRawPaste) {
      pasteFromClipboard();
      return true;
    }

    return false;
  };

  createKeybindings(
    () => ({
      Select: {
        'select:previous': stroke => {
          if (filterable() && stroke.key.length === 1 && !stroke.ctrl && !stroke.alt && !stroke.super) return false;
          moveBy(-1, true);
        },
        'select:next': stroke => {
          if (filterable() && stroke.key.length === 1 && !stroke.ctrl && !stroke.alt && !stroke.super) return false;
          moveBy(1, true);
        },
        'select:pageUp': () => moveBy(-Math.max(1, Math.floor(viewportRows() * 0.8)), false),
        'select:pageDown': () => moveBy(Math.max(1, Math.floor(viewportRows() * 0.8)), false),
        'select:first': stroke => {
          if (filterable() && (queryText().length > 0 || (stroke.key.length === 1 && !stroke.ctrl && !stroke.alt))) {
            return false;
          }
          selectIndex(findSelectable(filtered(), 0, 1), 'keyboard');
        },
        'select:last': stroke => {
          if (filterable() && (queryText().length > 0 || (stroke.key.length === 1 && !stroke.ctrl && !stroke.alt))) {
            return false;
          }
          const list = filtered();
          selectIndex(findSelectable(list, Math.max(0, list.length - 1), -1), 'keyboard');
        },
        'select:accept': () => activate(activeOption()),
        'select:cancel': () => {
          if (filterable() && queryText().length > 0) {
            commitEdit({text: '', cursor: 0});
            return;
          }
          handleClose();
        },
      },
      Tabs: {
        'tabs:next': stroke => (stroke.key === 'right' ? false : cycleTabs(1)),
        'tabs:previous': stroke => (stroke.key === 'left' ? false : cycleTabs(-1)),
      },
    }),
    {
      isActive: () => props.isActive !== false,
      rawFirst: true,
      onKey: (input, key) => {
        // Printable keys (and Space) win over outer single-letter bindings when search/toggle is active.
        if (input === ' ' && spaceMode() !== 'off' && props.onSpace) {
          if (key.ctrl || spaceMode() === 'always' || (spaceMode() === 'whenEmpty' && queryText().length === 0)) {
            return triggerSpace();
          }
        }
        if (filterable() && !key.ctrl && !key.meta && !key.super && input) {
          const applied = applyCursorEditKey(editState(), input, key, MAX_SEARCH_LENGTH, pasteFromClipboard);
          if (applied.handled) {
            if (applied.next) {
              setInputMode('keyboard');
              mouseOrigin = undefined;
              commitEdit(applied.next);
            }
            return true;
          }
        }
        return false;
      },
    },
  );

  createKeybindings(
    {},
    {
      isActive: () => props.isActive !== false,
      onKey: (input, key) => handleKeyInput(input, key),
    },
  );

  // Build flat display rows with category headers (categories flatten automatically while searching, like OpenCode).
  const displayRows = createMemo<DisplayRow<T>[]>(() => {
    const list = filtered();
    const searching = queryText().trim().length > 0;
    const rows: DisplayRow<T>[] = [];
    let lastCategory: string | undefined;
    for (let i = 0; i < list.length; i++) {
      const option = list[i]!;
      const cat = !searching && option.category ? safeText(option.category) : undefined;
      if (cat && cat !== lastCategory) {
        rows.push({kind: 'category', label: cat, key: `cat:${cat}:${i}`});
        lastCategory = cat;
      }
      rows.push({kind: 'option', option, flatIndex: i, key: optionKey(option, i)});
    }
    return rows;
  });

  const hasCurrentSlot = createMemo(
    () => props.current !== undefined || props.options.some(option => Boolean(option.current)),
  );

  const resolvedDetailLines = createMemo<readonly string[]>(() => {
    const opt = activeOption();
    if (props.detailLines) return props.detailLines(opt);
    if (!opt?.detail) return [];
    return typeof opt.detail === 'string' ? [opt.detail] : opt.detail;
  });

  const searchPlaceholder = () =>
    safeText(props.placeholder ?? tr(`Search ${props.title.toLowerCase()}…`, 'Tìm kiếm…'));
  const searchFieldWidth = () => Math.max(12, props.width - inset() * 2 - 14);
  const searchWindow = createMemo(() => sliceCursorWindow(editState().text, editState().cursor, searchFieldWidth()));

  const renderSearchLine = () => (
    <Box flexDirection="row" flexGrow={1} flexShrink={1} minWidth={0}>
      <Show
        when={queryText().length > 0}
        fallback={
          <Text color={theme.color('foregroundMuted')} wrap="truncate-end">
            <Text color={ui.color('accent')}>{'▏'}</Text>
            {searchPlaceholder()}
          </Text>
        }
      >
        <Text color={theme.color('foreground')} wrap="truncate-end">
          {searchWindow()}
        </Text>
      </Show>
    </Box>
  );

  const footerActions = createMemo(() => {
    const current = activeOption();
    const secondary: OpenDialogFooterAction[] = [];
    const primary: OpenDialogFooterAction[] = [];

    if (props.tabs && props.tabs.length > 1 && props.onSelectTab) {
      secondary.push({
        id: 'tab-cycle',
        title: tr('view', 'đổi tab'),
        keybind: 'tab',
        onTrigger: () => {
          cycleTabs(1);
        },
      });
    }

    for (const kb of props.keybinds ?? []) {
      const hidden = typeof kb.hidden === 'function' ? kb.hidden(current) : Boolean(kb.hidden);
      if (hidden) continue;
      const disabled = typeof kb.disabled === 'function' ? kb.disabled(current) : Boolean(kb.disabled);
      const item: OpenDialogFooterAction = {
        id: kb.id,
        title: kb.title,
        keybind: kb.keybindLabel ?? kb.chord,
        tone: kb.tone,
        disabled,
        onTrigger: () => kb.onTrigger(current),
      };
      if (kb.placement === 'primary') primary.push(item);
      else secondary.push(item);
    }

    if (spaceMode() !== 'off' && props.onSpace) {
      const label =
        typeof props.spaceLabel === 'function'
          ? props.spaceLabel(current)
          : (props.spaceLabel ?? tr('toggle', 'bật/tắt'));
      if (label) {
        primary.push({
          id: 'space-toggle',
          title: label,
          keybind: spaceMode() === 'whenEmpty' && queryText().length > 0 ? 'ctrl+space' : 'space',
          disabled: !current || Boolean(current.disabled),
          onTrigger: () => {
            triggerSpace();
          },
        });
      }
    }

    const enterLabel =
      typeof props.selectLabel === 'function'
        ? props.selectLabel(current)
        : (props.selectLabel ?? tr('select', 'chọn'));
    if (enterLabel) {
      primary.push({
        id: 'enter-select',
        title: enterLabel,
        keybind: 'enter',
        tone: 'accent',
        disabled: !current || Boolean(current.disabled),
        onTrigger: () => activate(current),
      });
    }

    return {secondary, primary};
  });

  function ListViewport() {
    const bodyRows = useOpenDialogBodyRows();
    const extraSearchRow = () => (filterable() && !searchInTitle() ? 2 : 0);
    const listBudget = createMemo(() => Math.max(3, bodyRows() - extraSearchRow() - 1));
    createEffect(() => {
      setViewportRows(listBudget());
    });

    const activeRowPos = createMemo(() => {
      const idx = activeIndex();
      return displayRows().findIndex(row => row.kind === 'option' && row.flatIndex === idx);
    });

    const windowBounds = createMemo<{start: number; end: number; above: number; below: number}>(
      prev => {
        const rows = displayRows();
        const total = rows.length;
        const budget = listBudget();
        if (total <= budget) return {start: 0, end: total, above: 0, below: 0};

        // Reserve 1 row for subtle overflow indicator when needed.
        const visibleCount = Math.max(2, budget - 1);
        let start = Math.max(0, Math.min(prev.start, Math.max(0, total - visibleCount)));
        const target = activeRowPos();
        if (target >= 0) {
          const minTarget = target > 0 && rows[target - 1]?.kind === 'category' ? target - 1 : target;
          if (minTarget < start) start = minTarget;
          else if (target >= start + visibleCount) start = target - visibleCount + 1;
        }
        start = Math.max(0, Math.min(start, Math.max(0, total - visibleCount)));
        const end = Math.min(total, start + visibleCount);
        return {start, end, above: start, below: Math.max(0, total - end)};
      },
      {start: 0, end: 0, above: 0, below: 0},
    );

    const visibleSlice = createMemo(() => displayRows().slice(windowBounds().start, windowBounds().end));
    const rowPadding = () => inset();
    const contentWidth = () => Math.max(12, props.width - rowPadding() * 2);

    const maxTitleCells = createMemo(() => {
      let max = 14;
      for (const row of visibleSlice()) {
        if (row.kind !== 'option') continue;
        const w = stringCells(safeText(row.option.title));
        if (w > max) max = w;
      }
      return Math.min(max, Math.max(14, Math.floor(contentWidth() * 0.42)));
    });

    return (
      <Box
        flexDirection="column"
        width="100%"
        minWidth={0}
        flexGrow={1}
        overflow="hidden"
        onMouseScroll={event => {
          if (!enabled() || !event.scroll) return;
          moveBy(event.scroll.direction === 'up' ? -1 : 1, false);
        }}
      >
        <Show when={filterable() && !searchInTitle()}>
          <Box
            flexDirection="row"
            width="100%"
            minWidth={0}
            paddingLeft={rowPadding()}
            paddingRight={rowPadding()}
            paddingTop={1}
            flexShrink={0}
          >
            {renderSearchLine()}
          </Box>
        </Show>

        <Show
          when={!props.loading}
          fallback={
            <Box paddingTop={1} paddingLeft={rowPadding()} paddingRight={rowPadding()}>
              <Text color={theme.color('foregroundMuted')}>
                {`… ${safeText(props.loadingText ?? tr('Loading…', 'Đang tải…'))}`}
              </Text>
            </Box>
          }
        >
          <Show
            when={filtered().length > 0}
            fallback={
              <Box paddingTop={1} paddingLeft={rowPadding()} paddingRight={rowPadding()}>
                <Text color={theme.color('foregroundMuted')}>
                  {safeText(
                    queryText().trim().length > 0
                      ? (props.noMatchText ??
                          tr(`No matches for "${queryText().trim()}"`, `Không có kết quả cho "${queryText().trim()}"`))
                      : (props.emptyText ?? tr('No items available', 'Chưa có mục nào')),
                  )}
                </Text>
              </Box>
            }
          >
            <Box flexDirection="column" width="100%" minWidth={0} paddingTop={1}>
              <For each={visibleSlice()}>
                {row => {
                  if (row.kind === 'category') {
                    return (
                      <Box
                        width="100%"
                        minWidth={0}
                        paddingLeft={rowPadding() + 2}
                        paddingRight={rowPadding()}
                        flexShrink={0}
                      >
                        <Text bold color={theme.color('foregroundSubtle')} wrap="truncate-end">
                          {row.label.toUpperCase()}
                        </Text>
                      </Box>
                    );
                  }

                  const option = row.option;
                  const idx = row.flatIndex;
                  const isSelected = () => idx === activeIndex() && !option.disabled;
                  const isCurrent = () =>
                    Boolean(option.current || (props.current !== undefined && option.value === props.current));

                  const rowBg = () => (isSelected() && theme.colors ? theme.color('selection') : undefined);
                  const footerText = () => (option.footer ? safeText(option.footer) : '');
                  const footerWidth = () => (footerText() ? stringCells(footerText()) : 0);
                  const gutterCells = () => 2 + (hasCurrentSlot() ? 2 : 0);
                  const availableForLeft = () =>
                    Math.max(8, contentWidth() - gutterCells() - (footerWidth() > 0 ? footerWidth() + 2 : 0));

                  const titleRaw = () => safeText(option.title);
                  const titleTrunc = () => truncateText(titleRaw(), Math.min(maxTitleCells(), availableForLeft()));
                  const descBudget = () => {
                    if (!option.description) return 0;
                    const titleCol = Math.max(stringCells(titleTrunc()), Math.min(maxTitleCells(), availableForLeft()));
                    return Math.max(0, availableForLeft() - titleCol - 2);
                  };
                  const titlePad = () => {
                    if (descBudget() <= 0) return '';
                    const pad = Math.max(2, maxTitleCells() - stringCells(titleTrunc()) + 2);
                    return ' '.repeat(pad);
                  };
                  const descTrunc = () =>
                    descBudget() >= 6 && option.description
                      ? truncateText(safeText(option.description).replace(/\s+/g, ' ').trim(), descBudget())
                      : '';

                  const titleColor = () => {
                    if (option.disabled) return theme.color('foregroundSubtle');
                    if (isSelected()) return theme.color('selectionForeground');
                    return theme.color('foreground');
                  };
                  const footerColor = () => {
                    if (option.disabled) return theme.color('foregroundSubtle');
                    if (option.footerTone) return ui.color(option.footerTone);
                    return theme.color('foregroundMuted');
                  };

                  return (
                    <Box
                      flexDirection="row"
                      justifyContent="space-between"
                      alignItems="center"
                      width="100%"
                      minWidth={0}
                      flexShrink={0}
                      paddingLeft={rowPadding()}
                      paddingRight={rowPadding()}
                      backgroundColor={rowBg()}
                      onMouseMove={event => {
                        if (!enabled() || option.disabled) return;
                        if (inputMode() === 'keyboard') {
                          if (!mouseOrigin) {
                            mouseOrigin = {x: event.x, y: event.y};
                            return;
                          }
                          if (mouseOrigin.x === event.x && mouseOrigin.y === event.y) return;
                          setInputMode('mouse');
                        }
                        if (activeIndex() !== idx) selectIndex(idx, 'mouse');
                      }}
                      onMouseDown={event => {
                        if (!enabled() || option.disabled || !isPrimaryMouseClick(event)) return;
                        event.stopPropagation();
                        pressedIndex = idx;
                        selectIndex(idx, 'mouse');
                      }}
                      onMouseUp={event => {
                        if (!enabled() || option.disabled || !isPrimaryMouseClick(event)) return;
                        event.stopPropagation();
                        const shouldActivate = pressedIndex === idx;
                        pressedIndex = undefined;
                        if (shouldActivate) activate(option);
                      }}
                    >
                      <Box flexDirection="row" flexShrink={1} minWidth={0} backgroundColor={rowBg()}>
                        <Text
                          bold={isSelected()}
                          color={isSelected() ? ui.color('accent') : theme.color('foregroundMuted')}
                          backgroundColor={rowBg()}
                        >
                          {isSelected() ? (theme.colors ? '┃ ' : '> ') : '  '}
                        </Text>
                        <Show when={hasCurrentSlot()}>
                          <Text color={isCurrent() ? ui.color('success') : undefined} backgroundColor={rowBg()}>
                            {isCurrent() ? '● ' : '  '}
                          </Text>
                        </Show>
                        <Text
                          bold={isSelected()}
                          dimColor={option.disabled}
                          inverse={Boolean(isSelected() && !theme.colors)}
                          color={titleColor()}
                          backgroundColor={rowBg()}
                          wrap="truncate-end"
                        >
                          {titleTrunc()}
                        </Text>
                        <Show when={descTrunc()}>
                          <Text color={theme.color('foregroundMuted')} backgroundColor={rowBg()} wrap="truncate-end">
                            {`${titlePad()}${descTrunc()}`}
                          </Text>
                        </Show>
                      </Box>
                      <Show when={footerText()}>
                        <Box flexShrink={0} paddingLeft={2} backgroundColor={rowBg()}>
                          <Text
                            bold={Boolean(option.footerTone === 'success' || option.footerTone === 'error')}
                            color={footerColor()}
                            backgroundColor={rowBg()}
                          >
                            {footerText()}
                          </Text>
                        </Box>
                      </Show>
                    </Box>
                  );
                }}
              </For>

              <Show when={windowBounds().above > 0 || windowBounds().below > 0}>
                <Box
                  width="100%"
                  minWidth={0}
                  paddingLeft={rowPadding() + 2}
                  paddingRight={rowPadding()}
                  flexShrink={0}
                >
                  <Text color={theme.color('foregroundSubtle')}>
                    {[
                      windowBounds().above > 0
                        ? tr(`↑ ${windowBounds().above} more`, `↑ còn ${windowBounds().above}`)
                        : '',
                      windowBounds().below > 0
                        ? tr(`↓ ${windowBounds().below} more`, `↓ còn ${windowBounds().below}`)
                        : '',
                      `${activeIndex() + 1}/${filtered().length}`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                </Box>
              </Show>
            </Box>
          </Show>
        </Show>
      </Box>
    );
  }

  return (
    <OpenDialogLayout
      width={props.width}
      embedded={props.embedded}
      header={
        <OpenDialogHeader
          title={props.title}
          subtitle={props.subtitle}
          left={searchInTitle() ? renderSearchLine() : undefined}
          closeLabel={props.closeLabel ?? (queryText().length > 0 ? tr('esc clear', 'esc xóa') : 'esc')}
          width={props.width}
          isActive={props.isActive}
          onClose={() => {
            if (filterable() && queryText().length > 0) {
              commitEdit({text: '', cursor: 0});
              return;
            }
            handleClose();
          }}
        />
      }
      tabs={
        props.tabs && props.selectedTab && props.onSelectTab ? (
          <OpenDialogTabs
            tabs={props.tabs}
            selected={props.selectedTab}
            onSelect={props.onSelectTab}
            width={props.width}
            isActive={props.isActive}
          />
        ) : undefined
      }
      subheader={props.subheader}
      detail={
        <OpenDialogDetailStrip
          lines={resolvedDetailLines()}
          notice={props.notice}
          width={props.width}
          inset={inset()}
        />
      }
      footer={
        <OpenDialogFooter
          width={props.width}
          inset={inset()}
          isActive={props.isActive}
          secondary={footerActions().secondary}
          primary={footerActions().primary}
        />
      }
    >
      <ListViewport />
    </OpenDialogLayout>
  );
}
