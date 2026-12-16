import {batch, createEffect, createMemo, onCleanup} from 'solid-js';
import type {MouseEvent, ScrollBoxRenderable} from '@opentui/core';
import {taskNotificationSummary} from '../model';
import type {SearchMatch} from '../search';
import {notifyViewportShift} from '../../../platform/frame-output';
import {rowWithin} from '../../../ui/primitives/windowed-rows';
import {captureScrollAnchor, computeMatchRelativeRow, resolveAnchorTarget, type ScrollAnchor} from './scroll-helpers';
import type {ViewportScrollInput} from './types';

export type {ViewportScrollInput};

export function useViewportScroll(input: ViewportScrollInput) {
  const {renderer, window, viewport, scrollState, anchors, selection, search, callbacks} = input;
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
    anchors.items.clear();
    anchors.prompts.clear();
    anchors.activities.clear();
    packedWindows.clear();
  });

  const captureAnchor = () => {
    scrollAnchor = captureScrollAnchor({
      node: scrollState.scroll(),
      leadingRows: viewport.leadingRows(),
      items: viewport.sourceItems(),
      virtualEnabled: window.enabled(),
      offsets: window.offsets(),
      anchors: anchors.items,
    });
  };

  const restoreAnchor = (node: ScrollBoxRenderable) => {
    if (!scrollAnchor || lastBehind === undefined || lastBehind <= 0) return false;
    const resolved = resolveAnchorTarget({
      node,
      anchor: scrollAnchor,
      leadingRows: viewport.leadingRows(),
      items: viewport.sourceItems(),
      virtualEnabled: window.enabled(),
      offsets: window.offsets(),
      anchors: anchors.items,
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
      if (!disposed) window.measure(dirty);
    });
  };
  const measurements = {enabled: window.enabled, measure: measureItem};

  // Độ rộng, chế độ hoặc vùng hiển thị mới có thể gắn các dòng đã có sẵn chiều cao native
  // trong cache. Khi kích thước thực đổi cũng chỉ gửi riêng id của mục bị ảnh hưởng.
  createEffect(() => {
    if (!window.enabled()) return;
    viewport.width();
    viewport.detailed();
    viewport.verbose();
    viewport.showTurnDuration();
    search.query();
    search.highlight();
    for (const item of window.shown()) measureItem(item.id);
  });

  const sync = (fromLayout = false) => {
    if (wheelBatch || adjustingScroll) return;
    const node = scrollState.scroll();
    if (!node || node.isDestroyed) return;
    const height = node.viewport.height;
    const nextRows = height || viewport.rows();
    const scrollHeight = node.scrollHeight;
    const resized = lastHeight !== undefined && scrollHeight !== lastHeight;
    lastHeight = scrollHeight;
    // Thông báo cuộn native chạy trước các callback kích thước trong cùng một lượt
    // layout. Tổng kích thước thay đổi giúp nhận diện thông báo cuộn bám đuôi đó.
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
      // Thay placeholder ngay trong thông báo kích thước có thể làm dao động qua lại hai
      // phạm vi mục trước khi một trong hai kịp trả về chiều cao đo thực tế.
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
      if (lastTop !== nextTop) scrollState.setTop((lastTop = nextTop));
      if (lastRows !== nextRows) scrollState.setViewRows((lastRows = nextRows));
      if (lastBehind !== behind) {
        scrollState.setBack((lastBehind = behind));
        callbacks.onScrollBack()?.(behind);
      }
    });
  };

  const configure = (node: ScrollBoxRenderable) => {
    lastTop = lastRows = lastBehind = lastHeight = undefined;
    scrollAnchor = undefined;
    userScrolling = adjustingScroll = syncFromComposing = false;
    scrollState.setScroll(node);
    node.verticalScrollBar.onChange = () => sync();
    node.content.onSizeChange = () => {
      scrollState.setLayoutRevision(value => value + 1);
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
    runUserScroll(() => scrollState.scroll()?.scrollBy(delta));
  };
  const scrollTop = () => {
    runUserScroll(() => scrollState.scroll()?.scrollTo(0));
  };
  const bottom = () => {
    runUserScroll(() => scrollState.scroll()?.scrollTo(Infinity));
  };

  const jump = (itemIndex: number) => {
    const item = viewport.sourceItems()[itemIndex];
    if (!item) return;
    runUserScroll(() => {
      const node = anchors.items.get(item.id);
      const root = scrollState.scroll();
      if (node && !node.isDestroyed && root) root.scrollTo(rowWithin(node, root.content));
      else root?.scrollTo((window.offsets()[itemIndex] ?? 0) + viewport.leadingRows());
    });
    scrollState.scroll()?.afterLayout(() => {
      const fresh = anchors.items.get(item.id);
      const root = scrollState.scroll();
      if (fresh && !fresh.isDestroyed && root) {
        runUserScroll(() => root.scrollTo(rowWithin(fresh, root.content)));
      } else sync();
    });
  };

  const revealMatch = (found: SearchMatch) => {
    jump(found.itemIndex);
    const reveal = () => {
      if (search.match() !== found) return;
      const item = viewport.sourceItems()[found.itemIndex];
      const node = item && anchors.items.get(item.id);
      const root = scrollState.scroll();
      if (!node || node.isDestroyed || !root) return;
      if (!node.height) {
        root.afterLayout(reveal);
        return;
      }
      const relativeRow = computeMatchRelativeRow(
        search.index()[found.itemIndex] ?? '',
        found,
        node.height,
        viewport.width(),
      );
      const row = rowWithin(node, root.content) + relativeRow;
      if (row < root.scrollTop) runUserScroll(() => root.scrollTo(row));
      else if (row >= root.scrollTop + root.viewport.height)
        runUserScroll(() => root.scrollTo(Math.max(0, row - root.viewport.height + 2)));
      else sync();
    };
    scrollState.scroll()?.afterLayout(reveal);
  };

  const prompt = (delta: number) => {
    const list = viewport.sourceItems();
    const positions = list.flatMap((item, at) =>
      item.role === 'user' && !taskNotificationSummary(item.content) ? [at] : [],
    );
    const y = (at: number) => {
      const node = anchors.prompts.get(list[at]!.id);
      const root = scrollState.scroll()?.content;
      return node && root ? rowWithin(node, root) : (window.offsets()[at] ?? 0) + viewport.leadingRows();
    };
    const next =
      delta < 0
        ? positions.filter(at => y(at) < scrollState.top() - 1).at(-1)
        : positions.find(at => y(at) > scrollState.top() + 1);
    if (next !== undefined) jump(next);
  };

  const focusActivity = (delta: number) => {
    const root = scrollState.scroll()?.content;
    const order = [...anchors.activities]
      .map(([id, entry]) => ({id, node: entry.node, row: root ? rowWithin(entry.node, root) : 0}))
      .sort((a, b) => a.row - b.row);
    const index = order.findIndex(entry => entry.id === selection.focused());
    const current = order[index];
    const inView = (row: number) => row >= scrollState.top() && row < scrollState.top() + scrollState.viewRows();
    const target =
      current && inView(current.row)
        ? order[index + delta]
        : delta < 0
          ? order.findLast(entry => inView(entry.row))
          : order.find(entry => inView(entry.row));
    if (!target) return;
    selection.setFocused(target.id);
    const node = anchors.activities.get(target.id)?.node;
    const content = scrollState.scroll()?.content;
    if (node && !node.isDestroyed && content) {
      const y = rowWithin(node, content);
      if (y < scrollState.top()) runUserScroll(() => scrollState.scroll()?.scrollTo(y));
      else if (y + node.height > scrollState.top() + scrollState.viewRows())
        runUserScroll(() => scrollState.scroll()?.scrollTo(Math.max(0, y - scrollState.viewRows() + 2)));
      else sync();
    } else sync();
  };

  const handleWheelScroll = (event: MouseEvent) => {
    if (!event.scroll || !viewport.isActive()) return;
    const direction = event.scroll.direction;
    if (direction !== 'up' && direction !== 'down') return;
    callbacks.onScrollInput()?.();
    // Hit testing native mô tả khung hình vừa vẽ gần nhất. Giữ các node dòng
    // của nó sống đến khi đợt sự kiện nhập này kết thúc, nếu không các sự kiện
    // cuộn chuột tiếp theo có thể nhắm vào một dòng đã bị hủy.
    if (!wheelBatch) {
      wheelBatch = true;
      queueMicrotask(() => {
        wheelBatch = false;
        if (!scrollState.scroll()?.isDestroyed) sync();
      });
    }
    move((direction === 'up' ? -1 : 1) * Math.max(1, event.scroll.delta) * 3);
    event.preventDefault();
    event.stopPropagation();
  };

  const windowGeometry = createMemo(() => {
    const {first, end, before, after} = window.range();
    return `${first}:${end}:${before}:${after}`;
  });
  createEffect(() => {
    viewport.detailed();
    // Checkpoint văn bản thay metadata của mục mà không nhất thiết làm dịch
    // cửa sổ. Thông báo kích thước/cuộn native sẽ xử lý các thay đổi dòng thực sự.
    windowGeometry();
    scrollState.scroll()?.afterLayout(() => sync(true));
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
