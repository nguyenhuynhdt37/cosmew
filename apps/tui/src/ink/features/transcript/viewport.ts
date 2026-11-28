import {useLayoutEffect, useMemo, useReducer} from 'react';
import type {DOMElement} from '../../render';
import type {TranscriptItem} from './logic';

import {TRANSCRIPT_ITEM_GAP, OVERSCAN_ROWS, MIN_VIRTUAL_ITEMS, estimatedHeight, itemAt} from './viewport-logic';
export {TRANSCRIPT_ITEM_GAP} from './viewport-logic';

/** Maintain logical rows for unmounted items, correcting estimates as their Ink boxes are measured. */
export function useTranscriptViewport(
  items: readonly TranscriptItem[],
  width: number,
  detailed: boolean,
  rows: number | undefined,
  back: number,
  anchors: ReadonlyMap<string, DOMElement>,
  highlightedId?: string,
  showTurnDuration = true,
) {
  const enabled = rows !== undefined && items.length > MIN_VIRTUAL_ITEMS;
  const caches = useMemo(
    () =>
      [false, true].map(() => ({
        heights: new WeakMap<TranscriptItem, number>(),
        estimates: new WeakMap<TranscriptItem, number>(),
      })),
    [width, showTurnDuration],
  );
  const {heights, estimates} = caches[detailed ? 1 : 0]!;
  const [revision, remeasure] = useReducer(n => n + 1, 0);
  const offsets = useMemo(() => {
    // Measured heights live on the stable item identity. A layout correction invalidates the prefix sums.
    void revision;
    if (!enabled) return [];
    const result = [0];
    for (const item of items) {
      let estimate = estimates.get(item);
      if (estimate === undefined) {
        estimate = estimatedHeight(item, width, detailed);
        estimates.set(item, estimate);
      }
      result.push(result.at(-1)! + (heights.get(item) ?? estimate));
    }
    return result;
  }, [enabled, items, width, detailed, heights, estimates, revision]);
  const total = offsets.at(-1) ?? 0;
  const bottom = Math.max(1, total - back);
  const first = enabled ? itemAt(offsets, Math.max(0, bottom - rows - OVERSCAN_ROWS)) : 0;
  const end = enabled ? itemAt(offsets, bottom + OVERSCAN_ROWS - 1) + 1 : items.length;
  const shown = useMemo(() => (enabled ? items.slice(first, end) : items), [enabled, items, first, end]);
  useLayoutEffect(() => {
    if (!enabled) return;
    let changed = false;
    for (const item of shown) {
      if (item.id === highlightedId) continue;
      const node = anchors.get(item.id)?.yogaNode;
      if (!node) continue;
      const height = node.getComputedHeight() + TRANSCRIPT_ITEM_GAP;
      const prior = heights.get(item) ?? estimates.get(item);
      heights.set(item, height);
      if (prior !== height) changed = true;
    }
    if (changed) remeasure();
  });
  return {
    enabled,
    offsets,
    shown,
    before: offsets[first] ?? 0,
    after: total - (offsets[end] ?? 0),
  };
}
