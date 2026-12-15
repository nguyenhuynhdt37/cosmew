import {batch, createEffect, createMemo, onCleanup, type Accessor, type Setter} from 'solid-js';
import type {MouseEvent, Renderable, ScrollBoxRenderable} from '@opentui/core';
import type {useRenderer} from '@opentui/solid';
import {taskNotificationSummary, type TranscriptItem} from '../model';
import type {SearchIndex, SearchMatch} from '../search';
import {notifyViewportShift} from '../../../platform/frame-output';
import type {ActivityAnchor} from '../activity';
import {rowWithin} from '../../../ui/primitives/windowed-rows';
import {captureScrollAnchor, computeMatchRelativeRow, resolveAnchorTarget, type ScrollAnchor} from './scroll-helpers';
import type {useTranscriptViewport} from './use-virtual-window';

export interface ViewportScrollInput {
  renderer: ReturnType<typeof useRenderer>;
  sourceItems: Accessor<readonly TranscriptItem[]>;
  width: Accessor<number>;
  rows: Accessor<number>;
  detailed: Accessor<boolean>;
  verbose: Accessor<boolean>;
  showTurnDuration: Accessor<boolean | undefined>;
  isActive: Accessor<boolean>;
  onScrollBack: () => ((rows: number) => void) | undefined;
  onScrollInput: () => (() => void) | undefined;
  window: ReturnType<typeof useTranscriptViewport>;
  anchors: Map<string, Renderable>;
  prompts: Map<string, Renderable>;
  activities: Map<string, ActivityAnchor>;
  leadingRows: Accessor<number>;
  scroll: Accessor<ScrollBoxRenderable | undefined>;
  setScroll: Setter<ScrollBoxRenderable | undefined>;
  top: Accessor<number>;
  setTop: Setter<number>;
  viewRows: Accessor<number>;
  setViewRows: Setter<number>;
  setBack: Setter<number>;
  setLayoutRevision: Setter<number>;
  focused: Accessor<string | undefined>;
  setFocused: Setter<string | undefined>;
  query: Accessor<string>;
  highlight: Accessor<{id: string; start: number; end: number; text: string} | undefined>;
  match: Accessor<SearchMatch | undefined>;
  index: Accessor<SearchIndex>;
}

export function useViewportScroll(input: ViewportScrollInput) {
  let wheelBatch = false;
  let syncQueued = false;
  let lastTop: number | undefined;
  let lastRows: number | undefined;
  let lastBehind: number | undefined;
  let lastHeight: number | undefined;
  let dirtyItems = new Set<string>();
  let measurementQueued = false;
  let disposed = false;
  let scrollAnchor: ScrollAnchor | undefined;
  let userScrolling = false;
  let adjustingScroll = false;
  let syncFromComposing = false;
  const packedWindows = new Set<(top: number, rows: number, composing: boolean) => void>();

  onCleanup(() => {
    disposed = true;
    input.anchors.clear();
    input.prompts.clear();
    input.activities.clear();
    packedWindows.clear();
  });

  const captureAnchor = () => {
    scrollAnchor = captureScrollAnchor({
      node: input.scroll(),
      leadingRows: input.leadingRows(),
      items: input.sourceItems(),
      virtualEnabled: input.window.enabled(),
      offsets: input.window.offsets(),
      anchors: input.anchors,
    });
  };

  const restoreAnchor = (node: ScrollBoxRenderable) => {
    if (!scrollAnchor || lastBehind === undefined || lastBehind <= 0) return false;
    const resolved = resolveAnchorTarget({
      node,
      anchor: scrollAnchor,
      leadingRows: input.leadingRows(),
      items: input.sourceItems(),
      virtualEnabled: input.window.enabled(),
      offsets: input.window.offsets(),
      anchors: input.anchors,
    });
    if (!resolved.valid) {
      scrollAnchor = undefined;
      return false;
    }
    if (resolved.desired === node.scrollTop) return false;
    adjustingScroll = true;
    try {
      node.scrollTo(resolved.desired);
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
      if (!disposed) input.window.measure(dirty);
    });
  };
  const measurements = {enabled: input.window.enabled, measure: measureItem};

  // A new width, mode or visible range may mount rows with cached native
  // heights. Actual size changes also submit just the affected item's id.
  createEffect(() => {
    if (!input.window.enabled()) return;
    input.width();
    input.detailed();
    input.verbose();
    input.showTurnDuration();
    input.query();
    input.highlight();
    for (const item of input.window.shown()) measureItem(item.id);
  });

  const sync = (fromLayout = false) => {
    if (wheelBatch || adjustingScroll) return;
    const node = input.scroll();
    if (!node || node.isDestroyed) return;
    const height = node.viewport.height;
    const nextRows = height || input.rows();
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
    if (composing && input.window.enabled()) {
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
    if (lastTop !== undefined && nextTop !== lastTop) notifyViewportShift(input.renderer, nextTop - lastTop);
    batch(() => {
      if (lastTop !== nextTop) input.setTop((lastTop = nextTop));
      if (lastRows !== nextRows) input.setViewRows((lastRows = nextRows));
      if (lastBehind !== behind) {
        input.setBack((lastBehind = behind));
        input.onScrollBack()?.(behind);
      }
    });
  };

  const configure = (node: ScrollBoxRenderable) => {
    lastTop = lastRows = lastBehind = lastHeight = undefined;
    scrollAnchor = undefined;
    userScrolling = adjustingScroll = syncFromComposing = false;
    input.setScroll(node);
    node.verticalScrollBar.onChange = () => sync();
    node.content.onSizeChange = () => {
      input.setLayoutRevision(value => value + 1);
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
    runUserScroll(() => input.scroll()?.scrollBy(delta));
  };
  const scrollTop = () => {
    runUserScroll(() => input.scroll()?.scrollTo(0));
  };
  const bottom = () => {
    runUserScroll(() => input.scroll()?.scrollTo(Infinity));
  };

  const jump = (itemIndex: number) => {
    const item = input.sourceItems()[itemIndex];
    if (!item) return;
    runUserScroll(() => {
      const node = input.anchors.get(item.id);
      if (node && !node.isDestroyed && input.scroll())
        input.scroll()!.scrollTo(rowWithin(node, input.scroll()!.content));
      else input.scroll()?.scrollTo((input.window.offsets()[itemIndex] ?? 0) + input.leadingRows());
    });
    input.scroll()?.afterLayout(() => {
      const fresh = input.anchors.get(item.id);
      if (fresh && !fresh.isDestroyed && input.scroll()) {
        runUserScroll(() => input.scroll()!.scrollTo(rowWithin(fresh, input.scroll()!.content)));
      } else sync();
    });
  };

  const revealMatch = (found: SearchMatch) => {
    jump(found.itemIndex);
    const reveal = () => {
      if (input.match() !== found) return;
      const item = input.sourceItems()[found.itemIndex];
      const node = item && input.anchors.get(item.id);
      const root = input.scroll();
      if (!node || node.isDestroyed || !root) return;
      if (!node.height) {
        root.afterLayout(reveal);
        return;
      }
      const relativeRow = computeMatchRelativeRow(
        input.index()[found.itemIndex] ?? '',
        found,
        node.height,
        input.width(),
      );
      const row = rowWithin(node, root.content) + relativeRow;
      if (row < root.scrollTop) runUserScroll(() => root.scrollTo(row));
      else if (row >= root.scrollTop + root.viewport.height)
        runUserScroll(() => root.scrollTo(Math.max(0, row - root.viewport.height + 2)));
      else sync();
    };
    input.scroll()?.afterLayout(reveal);
  };

  const prompt = (delta: number) => {
    const list = input.sourceItems();
    const positions = list.flatMap((item, at) =>
      item.role === 'user' && !taskNotificationSummary(item.content) ? [at] : [],
    );
    const y = (at: number) => {
      const node = input.prompts.get(list[at]!.id);
      const root = input.scroll()?.content;
      return node && root ? rowWithin(node, root) : (input.window.offsets()[at] ?? 0) + input.leadingRows();
    };
    const next =
      delta < 0
        ? positions.filter(at => y(at) < input.top() - 1).at(-1)
        : positions.find(at => y(at) > input.top() + 1);
    if (next !== undefined) jump(next);
  };

  const focusActivity = (delta: number) => {
    const root = input.scroll()?.content;
    const order = [...input.activities]
      .map(([id, entry]) => ({id, node: entry.node, row: root ? rowWithin(entry.node, root) : 0}))
      .sort((a, b) => a.row - b.row);
    const index = order.findIndex(entry => entry.id === input.focused());
    const current = order[index];
    const inView = (row: number) => row >= input.top() && row < input.top() + input.viewRows();
    const target =
      current && inView(current.row)
        ? order[index + delta]
        : delta < 0
          ? order.findLast(entry => inView(entry.row))
          : order.find(entry => inView(entry.row));
    if (!target) return;
    input.setFocused(target.id);
    const node = input.activities.get(target.id)?.node;
    const content = input.scroll()?.content;
    if (node && !node.isDestroyed && content) {
      const y = rowWithin(node, content);
      if (y < input.top()) runUserScroll(() => input.scroll()?.scrollTo(y));
      else if (y + node.height > input.top() + input.viewRows())
        runUserScroll(() => input.scroll()?.scrollTo(Math.max(0, y - input.viewRows() + 2)));
      else sync();
    } else sync();
  };

  const handleWheelScroll = (event: MouseEvent) => {
    if (!event.scroll || !input.isActive()) return;
    const direction = event.scroll.direction;
    if (direction !== 'up' && direction !== 'down') return;
    input.onScrollInput()?.();
    // Native hit testing describes the last painted frame. Keep its
    // row nodes alive until this input burst has finished, otherwise
    // subsequent wheel reports can target an already disposed row.
    if (!wheelBatch) {
      wheelBatch = true;
      queueMicrotask(() => {
        wheelBatch = false;
        if (!input.scroll()?.isDestroyed) sync();
      });
    }
    move((direction === 'up' ? -1 : 1) * Math.max(1, event.scroll.delta) * 3);
    event.preventDefault();
    event.stopPropagation();
  };

  const windowGeometry = createMemo(() => {
    const {first, end, before, after} = input.window.range();
    return `${first}:${end}:${before}:${after}`;
  });
  createEffect(() => {
    input.detailed();
    // A text checkpoint replaces item metadata without necessarily moving
    // the window. Native size/scroll notifications handle real row changes.
    windowGeometry();
    input.scroll()?.afterLayout(() => sync(true));
  });

  return {
    measurements,
    packedWindows,
    configure,
    move,
    scrollTop,
    bottom,
    revealMatch,
    prompt,
    focusActivity,
    handleWheelScroll,
    resetAnchor: () => {
      scrollAnchor = undefined;
    },
  };
}
