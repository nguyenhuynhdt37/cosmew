import {createMemo, createSignal, type Accessor} from 'solid-js';
import type {Renderable} from '@opentui/core';
import type {TranscriptItem} from '../model';
import {
  TRANSCRIPT_ITEM_GAP,
  OVERSCAN_ROWS,
  MIN_VIRTUAL_ITEMS,
  estimatedHeight,
  isCompatibleCachedHeight,
  itemAt,
} from '../viewport-logic';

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
