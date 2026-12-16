import {createEffect, createMemo, createSignal} from 'solid-js';
import type {Renderable, ScrollBoxRenderable} from '@opentui/core';
import {useRenderer} from '@opentui/solid';
import {useBindingLabel} from '../../../contexts/keymap';
import {useTerminalSize} from '../../../contexts/terminal-size';
import {useTranslateText} from '../../../contexts/ui-language';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import type {ActivityAnchor} from '../activity';
import type {TranscriptViewportProps} from './types';
import {useSelectionDrag} from './use-selection-drag';
import {useViewportKeys} from './use-viewport-keys';
import {useViewportScroll} from './use-viewport-scroll';
import {useViewportSearch} from './use-viewport-search';
import {useTranscriptViewport} from './use-virtual-window';

/** Quản lý trạng thái cuộn viewport, cửa sổ ảo, tìm kiếm, vùng chọn và phím tắt mà không destructure props Solid. */
export function useViewportController(props: TranscriptViewportProps) {
  const terminal = useTerminalSize();
  const tr = useTranslateText();
  const ui = useUiTheme();
  const width = () => props.width ?? terminal().columns;
  const rows = () => Math.max(1, props.rows ?? terminal().rows - 8);
  const sourceItems = createMemo(() => props.items);
  const [leading, setLeading] = createSignal<Renderable>();
  const leadingRows = () => {
    const node = leading();
    return node && !node.isDestroyed ? node.height : 0;
  };
  const [scroll, setScroll] = createSignal<ScrollBoxRenderable>();
  const [container, setContainer] = createSignal<Renderable>();
  createEffect(() => {
    const node = container();
    if (!node || node.isDestroyed) return;
    // Hàm gán kích thước số của OpenTUI sẽ tắt khả năng co lại. Áp dụng lại sau khi
    // đổi độ rộng để việc mở bảng bên không thể kéo giãn phần tử flex con này thành
    // toàn bộ chiều cao nội dung bản ghi và vẽ đè lên trình soạn thảo.
    node.width = width();
    node.height = props.inline ? 'auto' : (props.rows ?? 'auto');
    node.flexShrink = props.inline ? 0 : 1;
  });
  const [layoutRevision, setLayoutRevision] = createSignal(0);
  const [top, setTop] = createSignal(0);
  const [viewRows, setViewRows] = createSignal(rows());
  const [back, setBack] = createSignal(0);
  const renderer = useRenderer();
  const draggingSelection = useSelectionDrag(renderer);

  const [showAll, setShowAll] = createSignal(false);
  const [legend, setLegend] = createSignal(false);
  const [focused, setFocused] = createSignal<string>();
  const [expanded, setExpanded] = createSignal<ReadonlyMap<string, ReadonlySet<string>>>(new Map());
  const anchors = new Map<string, Renderable>();
  const prompts = new Map<string, Renderable>();
  const activities = new Map<string, ActivityAnchor>();
  createEffect(() => props.onActivityFocus?.(focused()));
  const expandHint = useBindingLabel('Transcript', 'transcript:toggleItem');
  const bottomKey = useBindingLabel('Scroll', 'scroll:bottom');
  const toggle = (itemId: string, id: string) =>
    setExpanded(previous => {
      const next = new Map(previous);
      const ids = new Set(next.get(itemId));
      if (ids.has(id)) ids.delete(id);
      else ids.add(id);
      next.set(itemId, ids);
      setFocused(id);
      return next;
    });

  const search = useViewportSearch({
    sourceItems,
    width,
    detailed: () => !!props.detailed,
    working: () => !!props.working,
    onScrollInput: () => props.onScrollInput,
    onRevealMatch: found => scrollCtrl.revealMatch(found),
  });

  const window = useTranscriptViewport({
    items: () => sourceItems(),
    width,
    detailed: () => !!props.detailed,
    verbose: () => !!props.verbose,
    rows: () => (props.inline ? undefined : viewRows()),
    scrollTop: () => (back() > 0 ? top() - leadingRows() : undefined),
    anchors,
    highlightedId: () => search.highlight()?.id,
    showTurnDuration: () => props.showTurnDuration !== false,
  });

  const scrollCtrl = useViewportScroll({
    renderer,
    window,
    viewport: {
      sourceItems,
      width,
      rows,
      detailed: () => !!props.detailed,
      verbose: () => !!props.verbose,
      showTurnDuration: () => props.showTurnDuration,
      isActive: () => props.isActive !== false,
      leadingRows,
    },
    scrollState: {
      scroll,
      setScroll,
      top,
      setTop,
      viewRows,
      setViewRows,
      setBack,
      setLayoutRevision,
    },
    anchors: {
      items: anchors,
      prompts,
      activities,
    },
    selection: {
      focused,
      setFocused,
    },
    search: {
      query: search.query,
      highlight: search.highlight,
      match: search.match,
      index: search.index,
    },
    callbacks: {
      onScrollBack: () => props.onScrollBack,
      onScrollInput: () => props.onScrollInput,
    },
  });

  createEffect(() => {
    props.detailed;
    scrollCtrl.resetAnchor();
    setShowAll(false);
    setLegend(false);
    search.reset();
  });

  const toggleShowAll = () => {
    if (props.inline) setShowAll(value => !value);
  };
  const openSearch = () => {
    props.onScrollInput?.();
    search.setSearching(true);
  };
  const closeSearch = (keep: boolean) => {
    search.setSearching(false);
    if (!keep) search.setQuery('');
  };
  const toggleHelp = () => {
    setLegend(value => !value);
  };

  useViewportKeys({
    active: () => props.isActive !== false && !search.searching(),
    inline: () => !!props.inline,
    detailed: () => !!props.detailed,
    activityKeys: () => props.activityKeys !== false,
    viewRows,
    move: scrollCtrl.move,
    scrollTop: scrollCtrl.scrollTop,
    bottom: scrollCtrl.bottom,
    toggleShowAll,
    toggleLegend: toggleHelp,
    exitDetailed: () => {
      props.onExitDetailed?.();
    },
    openSearch,
    cycleMatch: search.cycle,
    jumpPrompt: scrollCtrl.prompt,
    openEditor: () => {
      props.onOpenEditor?.();
    },
    dumpScrollback: () => {
      props.onDumpScrollback?.();
    },
    focusActivity: scrollCtrl.focusActivity,
    toggleFocusedActivity: () => {
      const id = focused();
      const item = id && activities.get(id)?.itemId;
      if (item && id) toggle(item, id);
    },
  });

  const scrollCoordinates = {
    topRow: top,
    viewRows,
    content: () => scroll()?.content,
    layoutRevision,
    observe(listener: (top: number, rows: number, composing: boolean) => void) {
      scrollCtrl.packedWindows.add(listener);
      return () => {
        scrollCtrl.packedWindows.delete(listener);
      };
    },
  };

  const activityNavigation = {
    anchors: activities,
    toggle,
    get expandHint() {
      return expandHint() === 'unbound'
        ? tr('(click to expand)', '(nhấp để mở rộng)')
        : tr(`(click or ${expandHint()} to expand)`, `(nhấp hoặc ${expandHint()} để mở rộng)`);
    },
    get compactExpandHint() {
      return expandHint() === 'unbound' ? tr('(click)', '(nhấp)') : `(${expandHint()})`;
    },
    get collapseHint() {
      return expandHint() === 'unbound'
        ? tr('(click to collapse)', '(nhấp để thu gọn)')
        : tr(`(click or ${expandHint()} to collapse)`, `(nhấp hoặc ${expandHint()} để thu gọn)`);
    },
    get compactCollapseHint() {
      return tr('(collapse)', '(thu gọn)');
    },
    get focusedCollapseHint() {
      return expandHint() === 'unbound'
        ? tr('(click to collapse)', '(nhấp để thu gọn)')
        : tr(`(${expandHint()} to collapse)`, `(${expandHint()} để thu gọn)`);
    },
  };

  return {
    tr,
    ui,
    width,
    sourceItems,
    setLeading,
    setContainer,
    back,
    draggingSelection,
    showAll,
    legend,
    focused,
    expanded,
    anchors,
    prompts,
    expandHint,
    bottomKey,
    search,
    window,
    scrollCtrl,
    scrollCoordinates,
    activityNavigation,
    toggleShowAll,
    openSearch,
    closeSearch,
    toggleHelp,
  };
}
