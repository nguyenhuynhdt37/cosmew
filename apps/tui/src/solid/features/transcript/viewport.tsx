/** @jsxImportSource @opentui/solid */
import {batch, createEffect, createMemo, createSignal, onCleanup, Show, type Accessor} from 'solid-js';
import type {Renderable, ScrollBoxRenderable} from '@opentui/core';
import {useRenderer, type JSX} from '@opentui/solid';
import {Box, Text, useUiTheme, wrapTextPreservingSpaces} from '../../ui';
import {createKeybindings} from '../../contexts/keymap';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTranslateText} from '../../contexts/ui-language';
import {
  Transcript,
  PromptAnchors,
  SearchAnchors,
  TranscriptMeasurements,
  taskNotificationSummary,
  type TranscriptProps,
  type TranscriptItem,
} from '.';
import {TranscriptToggleKey} from './contexts';
import {ActivityNavigation, type ActivityAnchor} from './activity';
import {ScrollCoordinates, rowWithin} from './windowed-rows';
import {DetailedFooter} from './detailed-footer';
import {SearchBar} from './search-bar';
import {TranscriptLegend} from './legend';
import {useBindingLabel} from '../../contexts/keymap';
import {notifyViewportShift} from '../../output/frame-output';
import {
  buildSearchIndexAsync,
  findMatchesAsync,
  searchStatus,
  searchExcerpt,
  type SearchIndex,
  type SearchMatch,
} from '../../../core/features/transcript/search';
import {
  TRANSCRIPT_ITEM_GAP,
  OVERSCAN_ROWS,
  MIN_VIRTUAL_ITEMS,
  estimatedHeight,
  isCompatibleCachedHeight,
  itemAt,
} from '../../../core/features/transcript/viewport-logic';
export {TRANSCRIPT_ITEM_GAP} from '../../../core/features/transcript/viewport-logic';

/** Logical row offsets start from deterministic estimates; native measured heights replace them after layout. */
export function useTranscriptViewport(input: {
  items: Accessor<readonly TranscriptItem[]>;
  width: Accessor<number>;
  detailed: Accessor<boolean>;
  verbose?: Accessor<boolean>;
  rows: Accessor<number | undefined>;
  /** First visible transcript row, or undefined while following the tail. */
  scrollTop: Accessor<number | undefined>;
  anchors: ReadonlyMap<string, Renderable>;
  highlightedId?: Accessor<string | undefined>;
  showTurnDuration?: Accessor<boolean>;
}) {
  const [revision, setRevision] = createSignal(0);
  const cacheIndex = () => (input.detailed() ? 2 : 0) + (input.verbose?.() ? 1 : 0);
  const caches = createMemo(() => {
    input.width();
    input.showTurnDuration?.();
    return [0, 1, 2, 3].map(() => ({
      heights: new WeakMap<TranscriptItem, number>(),
      byId: new Map<string, {height: number; item: TranscriptItem}>(),
      estimates: new WeakMap<TranscriptItem, number>(),
    }));
  });
  const enabled = createMemo(() => input.rows() !== undefined && input.items().length > MIN_VIRTUAL_ITEMS);
  const offsets = createMemo(() => {
    revision();
    if (!enabled()) return [];
    const bucket = caches()[cacheIndex()]!;
    const items = input.items();
    if (bucket.byId.size > Math.max(256, items.length * 2)) {
      const activeIds = new Set(items.map(item => item.id));
      for (const id of bucket.byId.keys()) {
        if (!activeIds.has(id)) bucket.byId.delete(id);
      }
    }
    const values = [0];
    for (const item of items) {
      let height = bucket.heights.get(item);
      if (height === undefined) {
        const remembered = bucket.byId.get(item.id);
        if (remembered) {
          if (isCompatibleCachedHeight(remembered.item, item)) height = remembered.height;
          else bucket.byId.delete(item.id);
        }
      }
      if (height === undefined) {
        let estimate = bucket.estimates.get(item);
        if (estimate === undefined) {
          estimate = estimatedHeight(item, input.width(), input.detailed(), !!input.verbose?.());
          bucket.estimates.set(item, estimate);
        }
        height = estimate;
      }
      values.push(values.at(-1)! + height);
    }
    return values;
  });
  const range = createMemo(() => {
    const values = offsets();
    const total = values.at(-1) ?? 0;
    const rows = input.rows() ?? 0;
    // Away from the sticky tail, scrollTop is the native viewport anchor. The
    // measured scroll height can change as estimated placeholders are replaced.
    const top = input.scrollTop();
    const bottom = top === undefined ? total : top + rows;
    const first = enabled() ? itemAt(values, Math.max(0, bottom - rows - OVERSCAN_ROWS)) : 0;
    const end = enabled() ? itemAt(values, bottom + OVERSCAN_ROWS - 1) + 1 : input.items().length;
    return {
      first,
      end,
      before: values[first] ?? 0,
      after: total - (values[end] ?? 0),
    };
  });
  // Scrolling within the same logical item range must not remount its native
  // anchors. Match reveals and prompt jumps read those nodes after layout.
  const shown = createMemo(() => input.items().slice(range().first, range().end), undefined, {
    equals: (left, right) => left.length === right.length && left.every((item, at) => item === right[at]),
  });
  const shownById = createMemo(() => new Map(shown().map(item => [item.id, item])));
  const measure = (ids: ReadonlySet<string>) => {
    if (!enabled()) return;
    const bucket = caches()[cacheIndex()]!;
    let changed = false;
    const highlighted = input.highlightedId?.();
    const mounted = shownById();
    for (const id of ids) {
      const item = mounted.get(id);
      if (!item || id === highlighted) continue;
      const node = input.anchors.get(id);
      if (!node || node.isDestroyed) continue;
      const height = node.height + TRANSCRIPT_ITEM_GAP;
      if (height <= TRANSCRIPT_ITEM_GAP) continue;
      const remembered = bucket.byId.get(id);
      const previous =
        bucket.heights.get(item) ??
        (remembered && isCompatibleCachedHeight(remembered.item, item) ? remembered.height : undefined) ??
        bucket.estimates.get(item);
      if (previous !== height) changed = true;
      bucket.heights.set(item, height);
      bucket.byId.set(id, {height, item});
    }
    if (changed) setRevision(value => value + 1);
  };
  return {enabled, offsets, shown, range: () => ({...range(), shown: shown()}), measure};
}
export interface TranscriptViewportProps extends TranscriptProps {
  rows?: number;
  activityKeys?: boolean;
  children?: JSX.Element;
  trailing?: JSX.Element;
  onExitDetailed?: () => void;
  onOpenEditor?: () => void;
  onDumpScrollback?: () => void;
  editorName?: string;
  inline?: boolean;
  onActivityFocus?: (id: string | undefined) => void;
  onScrollBack?: (rows: number) => void;
  onScrollInput?: () => void;
  footerPrefix?: JSX.Element;
  viewerStatus?: string;
  working?: boolean;
  dialogWaiting?: boolean;
}
/** Native sticky scroll, logical placeholders and the detailed viewer share one central keymap. */
export function TranscriptViewport(props: TranscriptViewportProps) {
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
    // OpenTUI's numeric dimension setter disables shrinking. Reapply it after
    // a width change so opening a side panel cannot expand this flex child to
    // the transcript's full content height and paint over the composer.
    node.width = width();
    node.height = props.inline ? 'auto' : (props.rows ?? 'auto');
    node.flexShrink = props.inline ? 0 : 1;
  });
  const [layoutRevision, setLayoutRevision] = createSignal(0);
  const [top, setTop] = createSignal(0);
  const [viewRows, setViewRows] = createSignal(rows());
  const [back, setBack] = createSignal(0);
  const renderer = useRenderer();
  const [draggingSelection, setDraggingSelection] = createSignal(false);
  const selectionChanged = () => {
    const selection = renderer.getSelection();
    setDraggingSelection(
      Boolean(
        selection?.isDragging && (selection.anchor.x !== selection.focus.x || selection.anchor.y !== selection.focus.y),
      ),
    );
  };
  // OpenTUI emits selection only when a drag finishes. Observe its selection
  // mutations as they happen so native and programmatic clears need no frame polling.
  const {startSelection, updateSelection, clearSelection} = renderer;
  renderer.startSelection = (...args) => {
    startSelection.call(renderer, ...args);
    selectionChanged();
  };
  renderer.updateSelection = (...args) => {
    updateSelection.call(renderer, ...args);
    selectionChanged();
  };
  renderer.clearSelection = () => {
    clearSelection.call(renderer);
    selectionChanged();
  };
  renderer.on('selection', selectionChanged);
  onCleanup(() => {
    Object.assign(renderer, {startSelection, updateSelection, clearSelection});
    renderer.off('selection', selectionChanged);
  });
  const [showAll, setShowAll] = createSignal(false);
  const [legend, setLegend] = createSignal(false);
  const [searching, setSearching] = createSignal(false);
  const [query, setQuery] = createSignal('');
  const [index, setIndex] = createSignal<SearchIndex>([]);
  const [indexedItems, setIndexedItems] = createSignal<readonly TranscriptItem[]>([]);
  const [matchedIndex, setMatchedIndex] = createSignal<SearchIndex>();
  const [matchedQuery, setMatchedQuery] = createSignal('');
  const [building, setBuilding] = createSignal(false);
  const [matches, setMatches] = createSignal<SearchMatch[]>([]);
  const [current, setCurrent] = createSignal(0);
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
      const next = new Map(previous),
        ids = new Set(next.get(itemId));
      if (ids.has(id)) ids.delete(id);
      else ids.add(id);
      next.set(itemId, ids);
      setFocused(id);
      return next;
    });
  const validMatches = () =>
    indexedItems() === sourceItems() && matchedIndex() === index() && matchedQuery() === query() ? matches() : [];
  const match = () => validMatches()[current()];
  const highlight = createMemo(() => {
    const found = match();
    const item = found && sourceItems()[found.itemIndex];
    return found && item ? {id: item.id, ...searchExcerpt(index()[found.itemIndex] ?? '', found, width())} : undefined;
  });
  const window = useTranscriptViewport({
    items: () => sourceItems(),
    width,
    detailed: () => !!props.detailed,
    verbose: () => !!props.verbose,
    rows: () => (props.inline ? undefined : viewRows()),
    scrollTop: () => (back() > 0 ? top() - leadingRows() : undefined),
    anchors,
    highlightedId: () => highlight()?.id,
    showTurnDuration: () => props.showTurnDuration !== false,
  });
  let wheelBatch = false;
  let syncQueued = false;
  let lastTop: number | undefined;
  let lastRows: number | undefined;
  let lastBehind: number | undefined;
  let lastHeight: number | undefined;
  let dirtyItems = new Set<string>();
  let measurementQueued = false;
  let disposed = false;
  let scrollAnchor: {id: string; itemIndex: number; offsetInItem: number} | undefined;
  let userScrolling = false;
  let adjustingScroll = false;
  let syncFromComposing = false;
  onCleanup(() => (disposed = true));
  const captureAnchor = () => {
    const node = scroll();
    if (!node || node.isDestroyed) {
      scrollAnchor = undefined;
      return;
    }
    const scrollTop = node.scrollTop;
    const height = node.viewport.height;
    const behind = Math.max(0, node.scrollHeight - height - scrollTop);
    if (behind <= 0 || scrollTop <= 0) {
      scrollAnchor = undefined;
      return;
    }
    const lead = leadingRows();
    if (scrollTop < lead) {
      scrollAnchor = undefined;
      return;
    }
    const list = sourceItems();
    if (window.enabled()) {
      const values = window.offsets();
      const contentTop = scrollTop - lead;
      const itemIndex = itemAt(values, contentTop);
      const item = list[itemIndex];
      if (item) {
        const el = anchors.get(item.id);
        if (el && !el.isDestroyed && el.height > 0) {
          const itemTop = rowWithin(el, node.content);
          scrollAnchor = {id: item.id, itemIndex, offsetInItem: Math.max(0, scrollTop - itemTop)};
        } else {
          scrollAnchor = {id: item.id, itemIndex, offsetInItem: Math.max(0, contentTop - values[itemIndex]!)};
        }
        return;
      }
    } else {
      let best: {id: string; itemIndex: number; offsetInItem: number} | undefined;
      for (let i = 0; i < list.length; i++) {
        const item = list[i]!;
        const el = anchors.get(item.id);
        if (!el || el.isDestroyed || el.height <= 0) continue;
        const itemTop = rowWithin(el, node.content);
        if (itemTop <= scrollTop) best = {id: item.id, itemIndex: i, offsetInItem: scrollTop - itemTop};
        else break;
      }
      if (best) {
        scrollAnchor = best;
        return;
      }
    }
    scrollAnchor = undefined;
  };
  const restoreAnchor = (node: ScrollBoxRenderable) => {
    if (!scrollAnchor || lastBehind === undefined || lastBehind <= 0) return false;
    const height = node.viewport.height;
    const maxTop = Math.max(0, node.scrollHeight - height);
    const el = anchors.get(scrollAnchor.id);
    let anchorTop: number | undefined;
    let maxOffset = scrollAnchor.offsetInItem;
    if (el && !el.isDestroyed && el.height > 0) {
      anchorTop = rowWithin(el, node.content);
      maxOffset = Math.max(0, el.height - 1);
    } else if (window.enabled()) {
      const list = sourceItems();
      const candidate = list[scrollAnchor.itemIndex];
      const index =
        candidate?.id === scrollAnchor.id
          ? scrollAnchor.itemIndex
          : list.findIndex(entry => entry.id === scrollAnchor!.id);
      if (index >= 0) {
        scrollAnchor.itemIndex = index;
        anchorTop = leadingRows() + window.offsets()[index]!;
      }
    }
    if (anchorTop === undefined) {
      scrollAnchor = undefined;
      return false;
    }
    const desired = Math.min(maxTop, Math.max(0, anchorTop + Math.min(scrollAnchor.offsetInItem, maxOffset)));
    if (desired === node.scrollTop) return false;
    adjustingScroll = true;
    try {
      node.scrollTo(desired);
    } finally {
      adjustingScroll = false;
    }
    return true;
  };
  const measureItem = (id: string) => {
    dirtyItems.add(id);
    if (measurementQueued) return;
    measurementQueued = true;
    queueMicrotask(() => {
      measurementQueued = false;
      const dirty = dirtyItems;
      dirtyItems = new Set();
      if (!disposed) window.measure(dirty);
    });
  };
  const measurements = {enabled: window.enabled, measure: measureItem};
  // A new width, mode or visible range may mount rows with cached native
  // heights. Actual size changes also submit just the affected item's id.
  createEffect(() => {
    if (!window.enabled()) return;
    width();
    props.detailed;
    props.verbose;
    props.showTurnDuration;
    query();
    highlight();
    for (const item of window.shown()) measureItem(item.id);
  });
  const packedWindows = new Set<(top: number, rows: number, composing: boolean) => void>();
  const sync = (fromLayout = false) => {
    if (wheelBatch || adjustingScroll) return;
    const node = scroll();
    if (!node || node.isDestroyed) return;
    const height = node.viewport.height;
    const nextRows = height || rows();
    const scrollHeight = node.scrollHeight;
    const resized = lastHeight !== undefined && scrollHeight !== lastHeight;
    lastHeight = scrollHeight;
    // Native scroll notifications precede the size callbacks in the same
    // layout. A changed extent identifies that sticky-scroll notification.
    const composing = fromLayout || resized;
    if (composing && !userScrolling) restoreAnchor(node);
    const nextTop = node.scrollTop;
    const behind = Math.max(0, scrollHeight - height - nextTop);
    if (!composing && !userScrolling && !syncFromComposing && lastTop !== undefined && nextTop !== lastTop) {
      captureAnchor();
    }
    syncFromComposing = false;
    if (composing || nextTop !== lastTop || nextRows !== lastRows) {
      for (const update of packedWindows) update(nextTop, nextRows, composing);
    }
    if (nextTop === lastTop && nextRows === lastRows && behind === lastBehind) return;
    if (composing && window.enabled()) {
      // Replacing placeholders inside a size notification can alternate two
      // item ranges before either has delivered its measured heights.
      if (!syncQueued) {
        syncQueued = true;
        queueMicrotask(() => {
          syncQueued = false;
          syncFromComposing = true;
          if (!disposed) sync();
        });
      }
      return;
    }
    if (lastTop !== undefined && nextTop !== lastTop) notifyViewportShift(renderer, nextTop - lastTop);
    batch(() => {
      if (lastTop !== nextTop) setTop((lastTop = nextTop));
      if (lastRows !== nextRows) setViewRows((lastRows = nextRows));
      if (lastBehind !== behind) {
        setBack((lastBehind = behind));
        props.onScrollBack?.(behind);
      }
    });
  };
  const configure = (node: ScrollBoxRenderable) => {
    lastTop = lastRows = lastBehind = lastHeight = undefined;
    scrollAnchor = undefined;
    userScrolling = adjustingScroll = syncFromComposing = false;
    setScroll(node);
    node.verticalScrollBar.onChange = () => sync();
    node.content.onSizeChange = () => {
      setLayoutRevision(value => value + 1);
      sync(true);
    };
    node.viewport.onSizeChange = () => sync(true);
    node.afterLayout(() => sync(true));
  };
  const runUserScroll = (action: () => void) => {
    userScrolling = true;
    try {
      action();
      captureAnchor();
    } finally {
      userScrolling = false;
    }
    sync();
  };
  const move = (delta: number) => {
    runUserScroll(() => scroll()?.scrollBy(delta));
  };
  const bottom = () => {
    runUserScroll(() => scroll()?.scrollTo(Infinity));
  };
  const jump = (itemIndex: number) => {
    const item = sourceItems()[itemIndex];
    if (!item) return;
    runUserScroll(() => {
      const node = anchors.get(item.id);
      if (node && !node.isDestroyed && scroll()) scroll()!.scrollTo(rowWithin(node, scroll()!.content));
      else scroll()?.scrollTo((window.offsets()[itemIndex] ?? 0) + leadingRows());
    });
    scroll()?.afterLayout(() => {
      const fresh = anchors.get(item.id);
      if (fresh && !fresh.isDestroyed && scroll()) {
        runUserScroll(() => scroll()!.scrollTo(rowWithin(fresh, scroll()!.content)));
      } else sync();
    });
  };
  const revealMatch = (found: SearchMatch) => {
    jump(found.itemIndex);
    const reveal = () => {
      if (match() !== found) return;
      const item = sourceItems()[found.itemIndex];
      const node = item && anchors.get(item.id);
      const root = scroll();
      if (!node || node.isDestroyed || !root) return;
      if (!node.height) {
        root.afterLayout(reveal);
        return;
      }
      const fullText = index()[found.itemIndex] ?? '';
      const bodyWidth = Math.max(1, width() - 2);
      let relativeRow = 0;
      if (fullText.length > 0 && node.height > 1) {
        if (fullText.length <= 65536) {
          const totalLines = wrapTextPreservingSpaces(fullText, bodyWidth).split('\n').length;
          const matchLine = wrapTextPreservingSpaces(fullText.slice(0, found.end), bodyWidth).split('\n').length - 1;
          relativeRow = totalLines > 1 ? Math.round((matchLine / (totalLines - 1)) * Math.max(0, node.height - 1)) : 0;
        } else {
          relativeRow = Math.round((found.end / fullText.length) * Math.max(0, node.height - 1));
        }
      }
      const row = rowWithin(node, root.content) + relativeRow;
      if (row < root.scrollTop) runUserScroll(() => root.scrollTo(row));
      else if (row >= root.scrollTop + root.viewport.height)
        runUserScroll(() => root.scrollTo(Math.max(0, row - root.viewport.height + 2)));
      else sync();
    };
    scroll()?.afterLayout(reveal);
  };
  const prompt = (delta: number) => {
    const positions = sourceItems().flatMap((item, at) =>
      item.role === 'user' && !taskNotificationSummary(item.content) ? [at] : [],
    );
    const y = (at: number) => {
      const node = prompts.get(sourceItems()[at]!.id);
      const root = scroll()?.content;
      return node && root ? rowWithin(node, root) : (window.offsets()[at] ?? 0) + leadingRows();
    };
    const next = delta < 0 ? positions.filter(at => y(at) < top() - 1).at(-1) : positions.find(at => y(at) > top() + 1);
    if (next !== undefined) jump(next);
  };
  const cycle = (delta: number) => {
    if (!validMatches().length) return;
    const next = (current() + delta + validMatches().length) % validMatches().length;
    setCurrent(next);
    revealMatch(validMatches()[next]!);
  };
  let buildGeneration = 0;
  createEffect(() => {
    const refresh = props.onScrollInput;
    if (!refresh || !props.detailed || !props.working || (!searching() && !query())) return;
    // An open search still indexes newly painted text. A closed search never
    // needs a periodic transcript snapshot.
    const timer = setInterval(refresh, 500);
    onCleanup(() => clearInterval(timer));
  });
  createEffect(() => {
    const items = sourceItems(),
      active = searching() || !!query();
    const generation = ++buildGeneration;
    if (!active) return;
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    setBuilding(true);
    void buildSearchIndexAsync(items, controller.signal).then(value => {
      if (value && generation === buildGeneration) {
        setIndex(value);
        setIndexedItems(items);
        setBuilding(false);
      }
    });
  });
  createEffect(() => {
    const values = index(),
      needle = query();
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    void findMatchesAsync(values, needle, controller.signal).then(found => {
      if (found && !controller.signal.aborted) {
        setMatchedIndex(values);
        setMatchedQuery(needle);
        setMatches(found);
        setCurrent(0);
        if (found[0]) revealMatch(found[0]);
      }
    });
  });
  const windowGeometry = createMemo(() => {
    const {first, end, before, after} = window.range();
    return `${first}:${end}:${before}:${after}`;
  });
  createEffect(() => {
    props.detailed;
    // A text checkpoint replaces item metadata without necessarily moving
    // the window. Native size/scroll notifications handle real row changes.
    windowGeometry();
    scroll()?.afterLayout(() => sync(true));
  });
  onCleanup(() => {
    buildGeneration++;
    anchors.clear();
    prompts.clear();
    activities.clear();
    packedWindows.clear();
  });
  createEffect(() => {
    props.detailed;
    scrollAnchor = undefined;
    setShowAll(false);
    setLegend(false);
    setSearching(false);
    setQuery('');
  });
  const active = () => props.isActive !== false && !searching();
  createKeybindings(
    {
      Scroll: {
        'scroll:lineUp': () => move(-1),
        'scroll:lineDown': () => move(1),
        'scroll:pageUp': () => move(-Math.max(1, Math.floor(viewRows() / 2))),
        'scroll:pageDown': () => move(Math.max(1, Math.floor(viewRows() / 2))),
        'scroll:top': () => runUserScroll(() => scroll()?.scrollTo(0)),
        'scroll:bottom': bottom,
      },
    },
    {isActive: () => active() && !props.inline},
  );
  createKeybindings(
    {
      Transcript: {
        'scroll:lineUp': () => move(-1),
        'scroll:lineDown': () => move(1),
        'scroll:halfPageUp': () => move(-Math.floor(viewRows() / 2)),
        'scroll:halfPageDown': () => move(Math.floor(viewRows() / 2)),
        'scroll:fullPageUp': () => move(-viewRows()),
        'scroll:fullPageDown': () => move(viewRows()),
        'scroll:top': () => runUserScroll(() => scroll()?.scrollTo(0)),
        'scroll:bottom': bottom,
        'transcript:toggleShowAll': () => {
          if (props.inline) setShowAll(value => !value);
        },
        'transcript:help': () => setLegend(value => !value),
        // Finish consuming this key before restoring the composer's listeners.
        'transcript:exit': () => queueMicrotask(() => props.onExitDetailed?.()),
        'transcript:search': () => {
          props.onScrollInput?.();
          setSearching(true);
        },
        'transcript:nextMatch': () => cycle(1),
        'transcript:previousMatch': () => cycle(-1),
        'transcript:previousPrompt': () => prompt(-1),
        'transcript:nextPrompt': () => prompt(1),
        'transcript:openEditor': () => props.onOpenEditor?.(),
        'transcript:dumpScrollback': () => props.onDumpScrollback?.(),
      },
    },
    {isActive: () => active() && !!props.detailed},
  );
  createKeybindings(
    {
      Transcript: {
        'transcript:focusPrevious': () => focusActivity(-1),
        'transcript:focusNext': () => focusActivity(1),
        'transcript:toggleItem': () => {
          const id = focused();
          const item = id && activities.get(id)?.itemId;
          if (item && id) toggle(item, id);
        },
      },
    },
    {isActive: () => active() && props.activityKeys !== false},
  );
  const focusActivity = (delta: number) => {
    const root = scroll()?.content;
    const order = [...activities]
      .map(([id, entry]) => ({id, node: entry.node, row: root ? rowWithin(entry.node, root) : 0}))
      .sort((a, b) => a.row - b.row);
    const index = order.findIndex(entry => entry.id === focused());
    const current = order[index];
    const inView = (row: number) => row >= top() && row < top() + viewRows();
    const target =
      current && inView(current.row)
        ? order[index + delta]
        : delta < 0
          ? order.findLast(entry => inView(entry.row))
          : order.find(entry => inView(entry.row));
    if (!target) return;
    setFocused(target.id);
    const node = activities.get(target.id)?.node;
    const content = scroll()?.content;
    if (node && !node.isDestroyed && content) {
      const y = rowWithin(node, content);
      if (y < top()) runUserScroll(() => scroll()?.scrollTo(y));
      else if (y + node.height > top() + viewRows())
        runUserScroll(() => scroll()?.scrollTo(Math.max(0, y - viewRows() + 2)));
      else sync();
    } else sync();
  };
  const content = () => (
    <ScrollCoordinates.Provider
      value={
        props.inline
          ? null
          : {
              topRow: top,
              viewRows,
              content: () => scroll()?.content,
              layoutRevision,
              observe(listener) {
                packedWindows.add(listener);
                return () => packedWindows.delete(listener);
              },
            }
      }
    >
      <PromptAnchors.Provider value={prompts}>
        <SearchAnchors.Provider value={anchors}>
          <TranscriptMeasurements.Provider value={measurements}>
            <ActivityNavigation.Provider
              value={{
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
              }}
            >
              <TranscriptToggleKey.Provider value={expandHint}>
                {props.children ? (
                  <Box ref={setLeading} flexDirection="column" flexShrink={0}>
                    {props.children}
                  </Box>
                ) : null}
                {window.range().before > 0 ? <Box height={window.range().before} flexShrink={0} /> : null}
                <Transcript
                  {...props}
                  items={window.range().shown}
                  width={width()}
                  bounded
                  virtualScroll={!props.inline}
                  isActive={false}
                  showAll={showAll()}
                  focusedId={focused()}
                  expandedByItem={expanded()}
                  searchMatch={highlight()}
                  searchQuery={query() || undefined}
                />
                {window.range().after > 0 ? <Box height={window.range().after} flexShrink={0} /> : null}
                {props.trailing}
              </TranscriptToggleKey.Provider>
            </ActivityNavigation.Provider>
          </TranscriptMeasurements.Provider>
        </SearchAnchors.Provider>
      </PromptAnchors.Provider>
    </ScrollCoordinates.Provider>
  );
  return (
    <Box
      ref={setContainer}
      flexDirection="column"
      flexGrow={props.inline ? 0 : 1}
      minHeight={1}
      overflow={props.inline ? 'visible' : 'hidden'}
    >
      <Box flexDirection="column" flexGrow={props.inline ? 0 : 1} minHeight={1} flexShrink={props.inline ? 0 : 1}>
        <Show when={!props.inline} fallback={content()}>
          <scrollbox
            ref={configure}
            onMouseScroll={event => {
              if (!event.scroll || props.isActive === false) return;
              const direction = event.scroll.direction;
              if (direction !== 'up' && direction !== 'down') return;
              props.onScrollInput?.();
              // Native hit testing describes the last painted frame. Keep its
              // row nodes alive until this input burst has finished, otherwise
              // subsequent wheel reports can target an already disposed row.
              if (!wheelBatch) {
                wheelBatch = true;
                queueMicrotask(() => {
                  wheelBatch = false;
                  if (!scroll()?.isDestroyed) sync();
                });
              }
              move((direction === 'up' ? -1 : 1) * Math.max(1, event.scroll.delta) * 3);
              event.preventDefault();
              event.stopPropagation();
            }}
            flexGrow={1}
            minHeight={1}
            scrollX={false}
            scrollY
            stickyScroll
            stickyStart="bottom"
            focused={false}
            verticalScrollbarOptions={{visible: false}}
            horizontalScrollbarOptions={{visible: false}}
            contentOptions={{flexDirection: 'column', flexShrink: 0}}
          >
            {content()}
          </scrollbox>
        </Show>
        {!props.inline && back() > 0 && !draggingSelection() ? (
          <Box position="absolute" bottom={0} right={1} onMouseUp={bottom}>
            <Text inverse color={ui.color('dim')} wrap="truncate-end">
              {` ↓ ${width() < 45 ? tr('Bottom', 'Cuối') : tr('Jump to bottom', 'Về cuối cuộc trò chuyện')} (${bottomKey()}) `}
            </Text>
          </Box>
        ) : null}
      </Box>
      {props.detailed ? props.footerPrefix : null}
      {props.detailed ? (
        props.isActive !== false && searching() ? (
          <SearchBar
            width={width()}
            query={query()}
            onChange={setQuery}
            count={validMatches().length}
            badge={searchStatus({
              building: building(),
              query: query(),
              count: validMatches().length,
              current: current() + 1,
            })}
            onClose={keep => {
              setSearching(false);
              if (!keep) setQuery('');
            }}
          />
        ) : props.isActive !== false && legend() ? (
          <TranscriptLegend width={width()} editorName={props.editorName} />
        ) : (
          <DetailedFooter
            width={width()}
            isActive={props.isActive !== false}
            editorName={props.editorName}
            rightStatus={props.viewerStatus}
            status={props.dialogWaiting ? 'dialog waiting' : props.working ? 'working' : undefined}
            virtualScroll={!props.inline}
            suppressShowAll={sourceItems().length <= 30}
            showingAll={showAll()}
            searchActive={!!query()}
            badge={
              query()
                ? (searchStatus({
                    building: building(),
                    query: query(),
                    count: validMatches().length,
                    current: current() + 1,
                  }) ?? undefined)
                : undefined
            }
            onToggleDetailed={props.onExitDetailed}
            onToggleShowAll={() => {
              if (props.inline) setShowAll(value => !value);
            }}
            onOpenEditor={props.onOpenEditor}
            onOpenSearch={() => {
              props.onScrollInput?.();
              setSearching(true);
            }}
            onToggleHelp={() => {
              setLegend(value => !value);
            }}
            onNextMatch={() => cycle(1)}
            onPreviousMatch={() => cycle(-1)}
          />
        )
      ) : null}
    </Box>
  );
}
