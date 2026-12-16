import {taskNotificationSummary, type TranscriptItem} from './model';
export const TRANSCRIPT_ITEM_GAP = 1;

export const OVERSCAN_ROWS = 6;
export const MIN_VIRTUAL_ITEMS = 12;

export function estimatedHeight(item: TranscriptItem, width: number, detailed: boolean, verbose = false) {
  const expandTools = detailed || verbose;
  const columns = Math.max(1, Math.floor(width));
  const textRows = (text: string) => {
    let rows = 0;
    for (const line of text.slice(0, 262144).split('\n')) rows += Math.max(1, Math.ceil(line.length / columns));
    return rows;
  };
  const content = (item.role === 'user' && taskNotificationSummary(item.content)) || item.content;
  let rows = content ? textRows(content) : 0;
  if (!content && item.parts?.length) {
    for (const part of item.parts) {
      if (part.kind === 'text') rows += textRows(part.text);
    }
  }
  if (item.streaming) rows = Math.min(rows, 24);
  if (item.context) rows += 20;
  rows += item.notices?.length ?? 0;
  for (const part of item.parts ?? []) {
    if (part.kind === 'reasoning') rows += expandTools ? 2 + textRows(part.text) : 2;
    if (part.kind === 'hook' && detailed) rows += 2;
  }
  if (item.toolCalls?.length) rows += expandTools ? item.toolCalls.length * 16 : 2;
  return Math.max(2, rows + 1);
}

/** Tái sử dụng chiều cao đo gần nhất qua các lần cập nhật bất biến của cùng một id mục. */
export function isCompatibleCachedHeight(previous: TranscriptItem, next: TranscriptItem): boolean {
  if (previous === next) return true;
  if (previous.id !== next.id || previous.role !== next.role) return false;
  if (next.streaming || previous.streaming || previous.commandPending) {
    if (!next.streaming && !next.content.startsWith(previous.content) && !next.interrupted && !next.errorText) {
      return false;
    }
    return true;
  }
  return next.content === previous.content || next.content.startsWith(previous.content);
}

export function itemAt(offsets: readonly number[], row: number) {
  let low = 0;
  let high = offsets.length - 1;
  while (high - low > 1) {
    const mid = (low + high) >>> 1;
    if (offsets[mid]! <= row) low = mid;
    else high = mid;
  }
  return low;
}
