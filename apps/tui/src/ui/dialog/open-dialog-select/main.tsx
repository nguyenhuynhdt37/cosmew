/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal} from 'solid-js';
import {useInputEnabled} from '../../../contexts/input-scope';
import {useOverlay} from '../../../contexts/overlay';
import {useTranslateText} from '../../../contexts/ui-language';
import {
  OpenDialogDetailStrip,
  OpenDialogFooter,
  OpenDialogHeader,
  OpenDialogLayout,
  OpenDialogTabs,
  openDialogInset,
} from '../open-dialog';
import {clampGraphemeLength, sliceCursorWindow, type CursorEditState} from '../../input/text-cursor';
import {safeText} from '../../primitives/text-line';
import {buildSelectFooterActions, MAX_SEARCH_LENGTH, useOpenDialogSelectKeybindings} from './keybindings';
import {OpenDialogSelectListView, OpenDialogSelectSearchLine} from './list-view';
import {buildDisplayRows, filterOpenDialogOptions, findSelectableOption, optionKey} from './scoring';
import type {OpenDialogSelectOption, OpenDialogSelectProps, SelectMouseState} from './types';

/**
 * Full-viewport 1-column selection studio with OpenCode's exact interaction grammar:
 * always-on live fuzzy search + simultaneous ↑/↓ navigation, full-bleed `┃` active row,
 * contextual `Space` toggle, `Enter` direct action, fixed detail strip, and raised 2-group footer.
 */
export function OpenDialogSelect<T = string, TTab extends string = string>(props: OpenDialogSelectProps<T, TTab>) {
  const tr = useTranslateText();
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

  const filtered = createMemo<OpenDialogSelectOption<T>[]>(() =>
    filterOpenDialogOptions(props.options, queryText(), filterable(), Boolean(props.skipFilter)),
  );

  const [selectedIndex, setSelectedIndex] = createSignal(0);
  const [pinnedKey, setPinnedKey] = createSignal<string | undefined>();
  const [inputMode, setInputMode] = createSignal<'keyboard' | 'mouse'>('keyboard');
  const [viewportRows, setViewportRows] = createSignal(12);
  const mouseState: SelectMouseState = {};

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
      const first = findSelectableOption(list, 0, 1);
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

    const clamped = findSelectableOption(list, Math.min(selectedIndex(), list.length - 1), 1);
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
      mouseState.origin = undefined;
    }
    const clamped = Math.max(0, Math.min(list.length - 1, next));
    setSelectedIndex(clamped);
    setPinnedKey(optionKey(list[clamped]!, clamped));
  };

  const moveBy = (delta: number, wrap = true) => {
    const list = filtered();
    if (!list.length) return;
    setInputMode('keyboard');
    mouseState.origin = undefined;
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

  useOpenDialogSelectKeybindings({
    isActive: () => props.isActive !== false,
    enabled,
    filterable,
    spaceMode,
    hasSpaceHandler: () => Boolean(props.onSpace),
    keybinds: () => props.keybinds,
    editState,
    queryText,
    filtered,
    activeOption,
    viewportRows,
    mouseState,
    readClipboard: () => props.readClipboard,
    onRawPaste: () => props.onRawPaste,
    setKeyboardMode: () => setInputMode('keyboard'),
    commitEdit,
    selectIndex,
    moveBy,
    activate,
    triggerSpace,
    cycleTabs,
    handleClose,
  });

  const displayRows = createMemo(() => buildDisplayRows(filtered(), queryText().trim().length > 0));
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
    <OpenDialogSelectSearchLine
      queryText={queryText()}
      searchWindow={searchWindow()}
      placeholder={searchPlaceholder()}
    />
  );

  const footerActions = createMemo(() =>
    buildSelectFooterActions({
      current: activeOption(),
      tabs: props.tabs,
      hasSelectTab: Boolean(props.onSelectTab),
      keybinds: props.keybinds,
      spaceMode: spaceMode(),
      hasSpaceHandler: Boolean(props.onSpace),
      spaceLabel: props.spaceLabel,
      selectLabel: props.selectLabel,
      queryLength: queryText().length,
      tr,
      cycleTabs,
      triggerSpace,
      activate,
    }),
  );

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
      <OpenDialogSelectListView
        width={props.width}
        inset={inset()}
        enabled={enabled}
        filterable={filterable}
        searchInTitle={searchInTitle}
        loading={props.loading}
        loadingText={props.loadingText}
        emptyText={props.emptyText}
        noMatchText={props.noMatchText}
        current={props.current}
        queryText={queryText}
        filtered={filtered}
        displayRows={displayRows}
        activeIndex={activeIndex}
        hasCurrentSlot={hasCurrentSlot}
        inputMode={inputMode}
        setMouseMode={() => setInputMode('mouse')}
        mouseState={mouseState}
        renderSearchLine={renderSearchLine}
        onViewportRowsChange={setViewportRows}
        moveBy={moveBy}
        selectIndex={selectIndex}
        activate={activate}
      />
    </OpenDialogLayout>
  );
}
