import type {ToolCall, ToolResult} from '@cosmew/contracts';
import {createMemoryCitationCache} from './state/memory-citation-stream';
import {leadingSlashCommand, type WrapRun} from '../../ui/primitives/text-layout';
import {transcriptParts, type TranscriptItem as Item} from './model';
import {createPresentationCache} from './presentation-cache';
import {formatElapsed} from '../../ui/feedback/spinner-logic';

export function formatTurnDuration(ms: number): string {
  if (ms > 0 && ms < 1000) return '<1s';
  return formatElapsed(ms);
}
export function activityIds(item: Item): string[] {
  return transcriptParts(item).flatMap((part, index) =>
    part.kind === 'reasoning'
      ? [`${item.id}:reasoning:${index}`]
      : part.kind === 'tools'
        ? part.callIds.map(id => `${item.id}:tool:${id}`)
        : [],
  );
}
/** Giới hạn công việc render Markdown trực tiếp theo cả số dòng lẫn độ rộng viewport, gồm cả đoạn không ngắt dòng. */
export function liveTail(text: string, rows: number, width = 80): string {
  const lineLimit = Math.max(1, Math.floor(rows));
  // Hai đơn vị UTF-16 mỗi ô đủ cho ký tự astral mà không đẩy cả một đoạn văn bản khổng lồ
  // vào trình render Markdown ở mỗi delta. Mục nguồn vẫn giữ nguyên vẹn.
  const characterLimit = lineLimit * Math.max(1, Math.floor(width)) * 2;
  let lineStart = 0;
  let scan = text.length;
  for (let line = 0; line < lineLimit; line++) {
    const newline = scan > 0 ? text.lastIndexOf('\n', scan - 1) : -1;
    if (newline < 0) {
      lineStart = 0;
      break;
    }
    lineStart = newline + 1;
    scan = newline;
  }
  let start = Math.max(lineStart, text.length - characterLimit, 0);
  if (!start) return text;
  if (/[\uDC00-\uDFFF]/.test(text[start]!)) start++;
  let hiddenLines = 0;
  if (start === lineStart) {
    for (let at = text.indexOf('\n'); at >= 0 && at < start; at = text.indexOf('\n', at + 1)) hiddenLines++;
  }
  const label = start === lineStart ? `${hiddenLines} earlier lines` : 'earlier text';
  return `… ${label} (shown in full when the answer completes)\n${text.slice(start)}`;
}
/** Định dạng `11:00 PM` theo giờ địa phương (12 giờ, không dùng dữ liệu locale vì khoảng trắng ICU khác nhau giữa các runtime). */
export function formatClock(ms: number): string {
  const date = new Date(ms);
  const hours = date.getHours();
  return `${hours % 12 || 12}:${String(date.getMinutes()).padStart(2, '0')} ${hours < 12 ? 'AM' : 'PM'}`;
}

export function promptRuns(text: string): WrapRun[] {
  const slash = leadingSlashCommand(text);
  const runs: WrapRun[] = slash ? [{text: slash[1]!}, {text: slash[2]!, style: 'command'}] : [];
  const rest = text.slice(slash?.[0].length ?? 0);
  const styled = /`[^`\n]+`|(?<![^\s(\[])@[^\s@#:`\0]+(?:#L\d+(?:-L?\d+)?|:\d+(?:-\d+)?)(?=[,.;]*(?:$|[\s)\]]))/gi;
  let cursor = 0;
  for (const {0: token, index} of rest.matchAll(styled)) {
    if (index > cursor) runs.push({text: rest.slice(cursor, index)});
    runs.push({text: token.startsWith('`') ? token.slice(1, -1) : token, style: 'code'});
    cursor = index + token.length;
  }
  if (cursor < rest.length) runs.push({text: rest.slice(cursor)});
  return runs;
}
/** Các lệnh người dùng chạy bằng `!command` giữ mục và đầu ra riêng, giống chế độ bash của Claude Code. */
export const isUserShell = (callId: string) => callId.startsWith('shell-');

export function previewToolLines(lines: string[], live: boolean) {
  const limit = 12;
  if (lines.length <= limit) return {head: lines, tail: [], missing: 0};
  const head = live ? 0 : limit / 2;
  return {head: lines.slice(0, head), tail: lines.slice(-(limit - head)), missing: lines.length - limit};
}
type Block =
  | {kind: 'hook'; index: number; name: string; text: string}
  | {kind: 'text'; index: number; text: string; at?: number}
  | {kind: 'reasoning'; index: number; text: string}
  | {kind: 'tools'; index: number; callIds: string[]};
interface ItemPresentation {
  detailedBlocks: Block[];
  normalBlocks: Block[];
  calls: ReadonlyMap<string, ToolCall>;
  results: ReadonlyMap<string, ToolResult>;
  files: string[];
  postHooks: number;
}
const recentPresentations = createPresentationCache<ItemPresentation>();
const citationPresentation = createMemoryCitationCache();
export function itemPresentation(item: Item): ItemPresentation {
  return recentPresentations(item, () => {
    const parts = item.role === 'assistant' ? transcriptParts(item) : [];
    const citations = citationPresentation(
      item.id,
      parts.flatMap(part => (part.kind === 'text' ? [part.text] : [])),
      !!item.streaming,
    );
    let textPart = 0;
    let renderedTextLength = 0;
    let postHooks = 0;
    const blocks: Block[] = [];
    parts.forEach((part, index) => {
      if (part.kind === 'text') {
        const clean = citations.prefixes[textPart++]!.content;
        let text = clean.slice(renderedTextLength);
        renderedTextLength = clean.length;
        // Xóa khoảng trắng ngang đầu dòng kế thừa từ trimEnd() của phần văn bản trước qua các hook/tool.
        if (text && (!/^\s/.test(part.text) || blocks.at(-1)?.kind === 'hook')) text = text.replace(/^[ \t]+/, '');
        if (text) blocks.push({kind: 'text', index, text, at: part.at});
      } else if (part.kind === 'reasoning') blocks.push({kind: 'reasoning', index, text: part.text});
      else if (part.kind === 'hook') {
        if (part.event.event === 'PostToolUse') postHooks++;
        blocks.push({kind: 'hook', index, name: part.event.name, text: part.event.summary});
      } else {
        const last = blocks.at(-1);
        if (last?.kind === 'tools') last.callIds.push(...part.callIds);
        else blocks.push({kind: 'tools', index, callIds: [...part.callIds]});
      }
    });
    const normalBlocks: Block[] = [];
    for (const block of blocks) {
      if (block.kind === 'hook') continue;
      const last = normalBlocks.at(-1);
      if (block.kind === 'tools' && last?.kind === 'tools')
        normalBlocks[normalBlocks.length - 1] = {...last, callIds: [...last.callIds, ...block.callIds]};
      else normalBlocks.push(block);
    }
    // Trích dẫn có thể vắt qua nhiều delta hoặc phần văn bản, nên trích xuất tên tệp từ phần đầu đã ghép.
    return {
      detailedBlocks: blocks,
      normalBlocks,
      files: citations.files,
      calls: new Map(item.toolCalls?.map(call => [call.id, call])),
      results: new Map(item.toolResults?.map(result => [result.callId, result])),
      postHooks,
    };
  });
}
