import type {Renderable} from '@opentui/core';
import {graphemes, safeText, stringCells} from '../../../ui/primitives/text-line';
import {taskNotificationSummary, transcriptParts, type TranscriptItem as Item} from '../model';
import {itemPresentation} from '../presentation';
import {summarizeTurnFileChanges} from '../progress';
import {keyLabel} from '../../../keymap/keymap';
import {keymapStore} from '../../../keymap/store';
import type {TranscriptTailSource} from '../use-transcript';

export interface TranscriptEntry {
  key: string;
  kind: string;
  attached?: boolean;
  waitingForText?: boolean;
  block?: ReturnType<typeof itemPresentation>['normalBlocks'][number];
}

export function formatTranscriptStamp(
  block: {at?: number},
  itemModel: string | undefined,
  propModel: string | undefined,
  width: number,
  formatTime: (ms: number) => string,
): string {
  const time = block.at !== undefined ? safeText(formatTime(block.at)) : '';
  const model = safeText(itemModel ?? propModel ?? '');
  const full = [time, model].filter(Boolean).join(' ');
  const maxWidth = Math.max(1, width - 1);
  if (!full || stringCells(full) <= maxWidth) return full;
  if (time && model) {
    const budget = maxWidth - stringCells(time) - 1;
    if (budget >= 2) {
      let clipped = '';
      for (const {segment} of graphemes.segment(model)) {
        if (stringCells(clipped + segment) > budget - 1) break;
        clipped += segment;
      }
      return `${time} ${clipped}…`;
    }
    if (stringCells(time) <= maxWidth) return time;
  }
  let clipped = '';
  for (const {segment} of graphemes.segment(full)) {
    if (stringCells(clipped + segment) > maxWidth - 1) break;
    clipped += segment;
  }
  return maxWidth > 1 ? `${clipped}…` : clipped;
}

export function buildTranscriptEntries(input: {
  current: Item;
  presentation: ReturnType<typeof itemPresentation>;
  detailed: boolean;
  showSpinner: boolean;
  showTurnDuration: boolean;
  hasTailScroll: boolean;
  stamp: (block: {at?: number}) => string;
}): TranscriptEntry[] {
  const {current, presentation, detailed, showSpinner, showTurnDuration, hasTailScroll, stamp} = input;
  const list: TranscriptEntry[] = [];
  const add = (kind: string, attached = false) => list.push({key: kind, kind, attached});
  if (current.role === 'user' && taskNotificationSummary(current.content)) add('task-notice');
  else if (current.role === 'user') {
    add('user');
    if (current.notices?.length) add('notices', true);
    if (current.context) add('context', true);
  } else if (current.role !== 'assistant') add('other');
  else {
    for (const block of detailed ? presentation.detailedBlocks : presentation.normalBlocks) {
      if (block.kind === 'text' && detailed && stamp(block))
        list.push({key: `stamp:${block.index}`, kind: 'stamp', block});
      list.push({
        key: `${block.kind}:${block.index}`,
        kind: block.kind,
        block,
        attached: block.kind === 'hook' || (block.kind === 'text' && detailed && !!stamp(block)),
      });
    }
    if (hasTailScroll && !detailed && current.streaming && !transcriptParts(current).length) {
      // Turn sở hữu phần tử render câu trả lời đầu tiên trước khi có văn bản. Nó
      // vẫn ẩn trong lúc chờ, và sự kiện reasoning/tool có thể thay thế nó.
      list.push({key: 'text:0', kind: 'text', block: {kind: 'text', index: 0, text: ''}, waitingForText: true});
    }
    if (detailed && presentation.postHooks) add('hook-count', true);
    if (presentation.files.length) add('memory');
    if (current.interrupted) add('interrupted', true);
    if (current.streaming && showSpinner) add('spinner');
    if (current.errorText) add('error');
    if (current.notices?.length) add('notices');
    if (!detailed && !current.streaming && summarizeTurnFileChanges(current)) add('file-changes');
    if (
      showTurnDuration &&
      !current.streaming &&
      !current.interrupted &&
      !current.errorText &&
      current.durationMs !== undefined &&
      current.finishedAt
    )
      add('done');
  }
  return list;
}

export function resolveReasoningHint(input: {
  expandAll: boolean;
  open: boolean;
  isFocused: boolean;
  toggleKeyLabel?: () => string;
  navigation?: {
    expandHint?: string;
    collapseHint?: string;
    focusedCollapseHint?: string;
  } | null;
  tr: (en: string, vi: string) => string;
}): string {
  const {expandAll, open, isFocused, toggleKeyLabel, navigation, tr} = input;
  if (expandAll) return '';
  const key = toggleKeyLabel?.() ?? keyLabel(keymapStore.get(), 'Transcript', 'transcript:toggleItem') ?? 'unbound';
  if (navigation?.expandHint) {
    if (open) {
      if (isFocused) {
        return navigation.focusedCollapseHint
          ? ` ${navigation.focusedCollapseHint}`
          : key !== 'unbound'
            ? tr(` (${key} to collapse)`, ` (${key} để thu gọn)`)
            : tr(' (click to collapse)', ' (nhấp để thu gọn)');
      }
      return navigation.collapseHint ? ` ${navigation.collapseHint}` : tr(' (click to collapse)', ' (nhấp để thu gọn)');
    }
    return ` ${navigation.expandHint}`;
  }
  if (isFocused && key !== 'unbound') {
    return open
      ? tr(` (${key} to collapse)`, ` (${key} để thu gọn)`)
      : tr(` (${key} to expand)`, ` (${key} để mở rộng)`);
  }
  return '';
}

export function createTailStreamSource(input: {
  tailStream: TranscriptTailSource;
  itemId: string;
  partIndex: number;
  partKind: string | undefined;
  initialFiles: readonly string[];
  tailSlice: (source: string, active: boolean) => {shown: string; offset: number};
  isWaitingForText: () => boolean;
  getAnswer: () => Renderable | undefined;
}) {
  let files = input.initialFiles;
  return {
    subscribe: (update: (source: string, offset: number) => boolean) =>
      input.tailStream.subscribe(input.itemId, input.partIndex, next => {
        const part = transcriptParts(next)[input.partIndex];
        if ((part?.kind !== 'text' && part?.kind !== 'reasoning') || part.kind !== input.partKind) return false;
        // Văn xuôi thông thường không có cú pháp trích dẫn. Chỉ giữ bước phân tích trích dẫn
        // cho các thẻ tiềm năng và quay về snapshot khi tệp thay đổi.
        let value = part.kind === 'reasoning' ? part.text : part.text.trimEnd();
        if (part.kind === 'text' && next.content.includes('<')) {
          const projected = itemPresentation(next);
          const block = projected.detailedBlocks.find(entry => entry.index === input.partIndex);
          if (block?.kind !== 'text') return false;
          value = block.text;
          if (files.length !== projected.files.length || files.some((file, i) => file !== projected.files[i])) {
            files = projected.files;
            return false;
          }
        }
        const {shown, offset} = input.tailSlice(value, true);
        // Phản hồi đầu bị cắt ngắn sẽ dùng snapshot bình thường
        // để offset nguồn và ước lượng số dòng khớp nhau.
        if (offset && input.isWaitingForText()) return false;
        const answer = input.getAnswer();
        if (answer && !answer.isDestroyed && shown) answer.visible = true;
        return update(shown, offset);
      }),
  };
}
