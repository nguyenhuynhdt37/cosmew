import type {Renderable, ScrollBoxRenderable} from '@opentui/core';
import {wrapTextPreservingSpaces} from '../../../ui/primitives/text-line';
import type {TranscriptItem} from '../model';
import type {SearchMatch} from '../search';
import {itemAt} from '../viewport-logic';
import {rowWithin} from '../../../ui/primitives/windowed-rows';

export interface ScrollAnchor {
  id: string;
  itemIndex: number;
  offsetInItem: number;
}

export function captureScrollAnchor(input: {
  node: ScrollBoxRenderable | undefined;
  leadingRows: number;
  items: readonly TranscriptItem[];
  virtualEnabled: boolean;
  offsets: readonly number[];
  anchors: ReadonlyMap<string, Renderable>;
}): ScrollAnchor | undefined {
  const {node, leadingRows, items, virtualEnabled, offsets, anchors} = input;
  if (!node || node.isDestroyed) return undefined;
  const scrollTop = node.scrollTop;
  const height = node.viewport.height;
  const behind = Math.max(0, node.scrollHeight - height - scrollTop);
  if (behind <= 0 || scrollTop <= 0 || scrollTop < leadingRows) return undefined;
  if (virtualEnabled) {
    const contentTop = scrollTop - leadingRows;
    const itemIndex = itemAt(offsets, contentTop);
    const item = items[itemIndex];
    if (item) {
      const el = anchors.get(item.id);
      if (el && !el.isDestroyed && el.height > 0) {
        const itemTop = rowWithin(el, node.content);
        return {id: item.id, itemIndex, offsetInItem: Math.max(0, scrollTop - itemTop)};
      }
      return {id: item.id, itemIndex, offsetInItem: Math.max(0, contentTop - offsets[itemIndex]!)};
    }
    return undefined;
  }
  let best: ScrollAnchor | undefined;
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    const el = anchors.get(item.id);
    if (!el || el.isDestroyed || el.height <= 0) continue;
    const itemTop = rowWithin(el, node.content);
    if (itemTop <= scrollTop) best = {id: item.id, itemIndex: i, offsetInItem: scrollTop - itemTop};
    else break;
  }
  return best;
}

export function resolveAnchorTarget(input: {
  node: ScrollBoxRenderable;
  anchor: ScrollAnchor;
  leadingRows: number;
  items: readonly TranscriptItem[];
  virtualEnabled: boolean;
  offsets: readonly number[];
  anchors: ReadonlyMap<string, Renderable>;
}): {desired: number; valid: boolean} {
  const {node, anchor, leadingRows, items, virtualEnabled, offsets, anchors} = input;
  const height = node.viewport.height;
  const maxTop = Math.max(0, node.scrollHeight - height);
  const el = anchors.get(anchor.id);
  let anchorTop: number | undefined;
  let maxOffset = anchor.offsetInItem;
  if (el && !el.isDestroyed && el.height > 0) {
    anchorTop = rowWithin(el, node.content);
    maxOffset = Math.max(0, el.height - 1);
  } else if (virtualEnabled) {
    const candidate = items[anchor.itemIndex];
    const index = candidate?.id === anchor.id ? anchor.itemIndex : items.findIndex(entry => entry.id === anchor.id);
    if (index >= 0) {
      anchor.itemIndex = index;
      anchorTop = leadingRows + offsets[index]!;
    }
  }
  if (anchorTop === undefined) return {desired: node.scrollTop, valid: false};
  const desired = Math.min(maxTop, Math.max(0, anchorTop + Math.min(anchor.offsetInItem, maxOffset)));
  return {desired, valid: true};
}

export function computeMatchRelativeRow(
  fullText: string,
  found: SearchMatch,
  nodeHeight: number,
  width: number,
): number {
  if (fullText.length <= 0 || nodeHeight <= 1) return 0;
  const bodyWidth = Math.max(1, width - 2);
  if (fullText.length <= 65536) {
    const totalLines = wrapTextPreservingSpaces(fullText, bodyWidth).split('\n').length;
    const matchLine = wrapTextPreservingSpaces(fullText.slice(0, found.end), bodyWidth).split('\n').length - 1;
    return totalLines > 1 ? Math.round((matchLine / (totalLines - 1)) * Math.max(0, nodeHeight - 1)) : 0;
  }
  return Math.round((found.end / fullText.length) * Math.max(0, nodeHeight - 1));
}
