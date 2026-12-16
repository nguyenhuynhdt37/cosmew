import {
  syntheticNotificationSummary,
  type HookRanEvent,
  type Message,
  type ModelEvent,
  type SessionRecord,
  type ToolCall,
  type ToolResult,
  type Usage,
} from '@cosmew/contracts';
import type {ContextBlock} from '../usage/logic';
import {storedResult, turnModelsForMessages} from './state/turn-models';
import {formatMcpToolName} from './tool-display';

/** `at` là thời điểm đến (ms) của phần text/reasoning; bản ghi chi tiết in nó kèm theo model. */
export type TranscriptPart =
  | {kind: 'text'; text: string; at?: number}
  | {kind: 'reasoning'; text: string; at?: number}
  | {kind: 'hook'; event: HookRanEvent}
  | {kind: 'tools'; callIds: string[]};

export interface TranscriptItem {
  id: string;
  role: Message['role'];
  content: string;
  parts?: TranscriptPart[];
  toolCalls?: ToolCall[];
  toolResults?: ToolResult[];
  toolOutput?: Record<string, string>;
  reasoning?: string;
  streaming?: boolean;
  awaitingModel?: boolean;
  startedAt?: number;
  /** Thời điểm đồng hồ kết thúc turn (ms); cùng với `durationMs` tạo dòng `✻ <verb> for 8s · done 11:00 PM`. */
  finishedAt?: number;
  /** Model đã trả lời, dùng cho tiêu đề bản ghi chi tiết. */
  model?: string;
  /** Người dùng đã dừng turn: `⎿  Interrupted · What should Cosmew do instead?`. */
  interrupted?: boolean;
  usage?: Usage | null;
  durationMs?: number;
  /** Mốc bắt đầu của cả turn khi mục này nối tiếp sau một lượt điều hướng (dòng done tính cho cả turn). */
  turnStartedAt?: number;
  errorText?: string;
  notices?: string[];
  commandPending?: boolean;
  /** Đầu ra `/context`: vẽ dưới dạng lưới màu bên dưới dòng `❯ /context`. */
  context?: ContextBlock;
}

export interface ResponseMark {
  parts: TranscriptPart[];
  content: string;
  reasoning: string;
}

export interface TranscriptState {
  items: TranscriptItem[];
  responseMark?: ResponseMark;
  activeId?: string;
}

export type TranscriptAction =
  | {type: 'reset'; items: TranscriptItem[]}
  | {type: 'begin'; id: string; prompt: string; now: number; model?: string}
  | {type: 'event'; event: ModelEvent; now: number}
  | {type: 'finish'; error?: string; cancelled?: boolean; now: number}
  | {type: 'notice'; text: string}
  | {type: 'notification'; id: string; text: string}
  | {type: 'command'; id: string; command: string; lines: string[]; context?: ContextBlock; pending?: boolean}
  | {type: 'commandResult'; id: string; lines: string[]};

/**
 * Thông báo hoàn tất lệnh chạy nền (`<task-notification>`) và subagent nền (`<subagent ...>`)
 * được chuyển cho model dưới dạng tin nhắn `user` tổng hợp. Bản ghi chỉ hiện dòng tóm tắt một dòng,
 * không bao giờ hiện payload thô hay hiển thị như prompt người dùng.
 */
export function taskNotificationSummary(content: string): string | undefined {
  return syntheticNotificationSummary(content);
}

export function transcriptParts(item: TranscriptItem): TranscriptPart[] {
  return item.parts?.length
    ? item.parts
    : [
        ...(item.reasoning ? [{kind: 'reasoning' as const, text: item.reasoning}] : []),
        ...(item.toolCalls?.length ? [{kind: 'tools' as const, callIds: item.toolCalls.map(call => call.id)}] : []),
        ...(item.content ? [{kind: 'text' as const, text: item.content}] : []),
      ];
}

export function appendText(item: TranscriptItem, kind: 'text' | 'reasoning', text: string, at?: number) {
  const parts = (item.parts ??= []);
  const last = parts.at(-1);
  if (last?.kind === kind) last.text += text;
  else parts.push({kind, text, ...(at !== undefined ? {at} : {})});
}

export function appendCall(item: TranscriptItem, call: ToolCall) {
  item.toolCalls ??= [];
  if (item.toolCalls.some(existing => existing.id === call.id)) return;
  item.toolCalls.push(call);
  const parts = (item.parts ??= []);
  const last = parts.at(-1);
  if (last?.kind === 'tools' && last.callIds.some(id => !item.toolResults?.some(result => result.callId === id)))
    last.callIds.push(call.id);
  else parts.push({kind: 'tools', callIds: [call.id]});
}

export function messagesToTranscript(
  messages: readonly Message[],
  idPrefix = 'history',
  record?: SessionRecord,
): TranscriptItem[] {
  const models = turnModelsForMessages(messages, record);
  const items: TranscriptItem[] = [];
  let pending: TranscriptItem | undefined;
  const flush = () => {
    if (pending) items.push(pending);
    pending = undefined;
  };
  messages.forEach((message, index) => {
    if (message.role === 'tool') {
      if (pending) (pending.toolResults ??= []).push(storedResult(message));
      return;
    }
    if (message.role !== 'assistant') {
      flush();
      items.push({id: `${idPrefix}-${index}`, role: message.role, content: message.content});
      return;
    }
    const model = models?.[index];
    pending ??= {
      id: `${idPrefix}-${index}`,
      role: 'assistant',
      content: '',
      parts: [],
      ...(model ? {model} : {}),
    };
    if (!pending.model && model) pending.model = model;
    if (message.reasoning) {
      pending.reasoning = (pending.reasoning ?? '') + message.reasoning;
      appendText(pending, 'reasoning', message.reasoning);
    }
    if (message.content) {
      pending.content += message.content;
      appendText(pending, 'text', message.content);
    }
    for (const call of message.toolCalls ?? []) appendCall(pending, call);
    if (!message.toolCalls?.length) flush();
  });
  flush();
  return items;
}

/** Đúng khi phản hồi trực tiếp đang ở trong khối reasoning: spinner lúc đó thêm `thinking with <effort> effort`. */
export function isThinking(item: TranscriptItem | undefined): boolean {
  return !!item?.streaming && transcriptParts(item).at(-1)?.kind === 'reasoning';
}

/** Chỉ phần đầu đã ổn định mới vào Static. Giữ một phần đuôi trực tiếp có giới hạn cho focus/mở rộng. */
export function transcriptWindow(items: readonly TranscriptItem[], liveItems = 8) {
  const running = items.findIndex(item => item.streaming || item.commandPending);
  const split = Math.min(Math.max(0, items.length - Math.max(1, liveItems)), running < 0 ? items.length : running);
  return {settled: items.slice(0, split), live: items.slice(split)};
}

/** Văn bản thuần của hội thoại cho phím `v` (mở bằng $EDITOR) và `[` (ghi vào scrollback terminal). */
export function transcriptPlainText(items: readonly TranscriptItem[]): string {
  const blocks: string[] = [];
  for (const item of items) {
    if (item.role === 'user') {
      const summary = taskNotificationSummary(item.content);
      blocks.push(summary ?? `> ${item.content}`);
      for (const notice of item.notices ?? []) blocks.push(`  ${notice}`);
      continue;
    }
    if (item.role !== 'assistant') {
      blocks.push(item.content);
      continue;
    }
    const lines: string[] = [];
    for (const part of transcriptParts(item)) {
      if (part.kind === 'text') lines.push(part.text);
      else if (part.kind === 'hook') lines.push(`${part.event.name} says: ${part.event.summary}`);
      else if (part.kind === 'tools')
        for (const id of part.callIds) {
          const call = item.toolCalls?.find(entry => entry.id === id);
          if (call) lines.push(`* ${formatMcpToolName(call.name) ?? call.name}`);
        }
    }
    if (item.errorText) lines.push(item.errorText);
    blocks.push(lines.join('\n'));
  }
  return blocks.join('\n\n').replace(/\u001b/g, '');
}
