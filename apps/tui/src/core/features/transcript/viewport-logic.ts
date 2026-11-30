import {taskNotificationSummary, type TranscriptItem} from './logic';
export const TRANSCRIPT_ITEM_GAP = 1;

export const OVERSCAN_ROWS = 6;
export const MIN_VIRTUAL_ITEMS = 12;

export function estimatedHeight(item: TranscriptItem, width: number, detailed: boolean, verbose = false) {
  const expandTools = detailed || verbose;
  const textRows = (text: string) => {
    let rows = 0;
    for (const line of text.slice(0, 262144).split('\n')) rows += Math.max(1, Math.ceil(line.length / width));
    return rows;
  };
  const content = (item.role === 'user' && taskNotificationSummary(item.content)) || item.content;
  let rows = content ? textRows(content) : 0;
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
