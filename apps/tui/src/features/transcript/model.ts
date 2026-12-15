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

/** `at` is the arrival time (ms) of a text/reasoning part; the detailed transcript prints it with the model. */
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
  /** Wall-clock end of the turn (ms); with `durationMs` it drives `✻ <verb> for 8s · done 11:00 PM`. */
  finishedAt?: number;
  /** Model that answered, for the detailed transcript header. */
  model?: string;
  /** The user stopped the turn: `⎿  Interrupted · What should Cosmew do instead?`. */
  interrupted?: boolean;
  usage?: Usage | null;
  durationMs?: number;
  /** Start of the whole turn when this item continues it after a steer (the done line covers the turn). */
  turnStartedAt?: number;
  errorText?: string;
  notices?: string[];
  commandPending?: boolean;
  /** `/context` output: drawn as the coloured grid under the `❯ /context` line. */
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
 * Background-command (`<task-notification>`) and background-subagent (`<subagent ...>`) completions
 * are delivered to the model as synthetic `user` messages. The transcript shows only their one-line
 * summary, never the raw payload, and not as a user prompt.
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

/** True while the live response is in a reasoning block: the spinner then adds `thinking with <effort> effort`. */
export function isThinking(item: TranscriptItem | undefined): boolean {
  return !!item?.streaming && transcriptParts(item).at(-1)?.kind === 'reasoning';
}

/** Only a settled prefix may enter Static. Keep a bounded live tail for focus/expansion. */
export function transcriptWindow(items: readonly TranscriptItem[], liveItems = 8) {
  const running = items.findIndex(item => item.streaming || item.commandPending);
  const split = Math.min(Math.max(0, items.length - Math.max(1, liveItems)), running < 0 ? items.length : running);
  return {settled: items.slice(0, split), live: items.slice(split)};
}

/** Plain text of the conversation for `v` (open in $EDITOR) and `[` (write to the terminal scrollback). */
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
