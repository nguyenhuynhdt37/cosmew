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
import {storedResult, turnModelsForMessages} from './turn-models';
import {formatMcpToolName} from './tool-display';

export * from './tool-display';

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

function appendText(item: TranscriptItem, kind: 'text' | 'reasoning', text: string, at?: number) {
  const parts = (item.parts ??= []);
  const last = parts.at(-1);
  if (last?.kind === kind) last.text += text;
  else parts.push({kind, text, ...(at !== undefined ? {at} : {})});
}

function appendCall(item: TranscriptItem, call: ToolCall) {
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

interface ResponseMark {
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

/** Immutable turn presentation reducer. Host feeds SDK sendMessage events; never sends commands itself. */
export function reduceTranscript(state: TranscriptState, action: TranscriptAction): TranscriptState {
  if (action.type === 'reset') return {items: action.items};
  if (action.type === 'commandResult') {
    const index = state.items.findIndex(item => item.id === action.id && item.commandPending);
    if (index < 0) return state;
    const items = [...state.items];
    items[index] = {...items[index]!, commandPending: false, notices: action.lines.slice(-16)};
    return {...state, items};
  }
  if (action.type === 'notification') {
    if (state.items.some(item => item.id === action.id)) return state;
    const item: TranscriptItem = {id: action.id, role: 'assistant', content: action.text};
    // Live events always address the final assistant item. A background completion must not steal it.
    const last = state.items.at(-1);
    return {
      ...state,
      items:
        last?.streaming || (last?.startedAt !== undefined && last.finishedAt === undefined)
          ? [...state.items.slice(0, -1), item, last]
          : [...state.items, item],
    };
  }
  if (action.type === 'command')
    return {
      ...state,
      items: [
        ...state.items,
        {
          id: action.id,
          role: 'user',
          content: action.command,
          notices: action.lines.slice(-16),
          ...(action.pending ? {commandPending: true} : {}),
          ...(action.context ? {context: action.context} : {}),
        },
      ],
    };
  if (action.type === 'begin')
    return {
      activeId: action.id,
      items: [
        ...state.items.map(item =>
          item.streaming ? {...item, streaming: false, awaitingModel: false, interrupted: true} : item,
        ),
        {id: `${action.id}:user`, role: 'user', content: action.prompt},
        {
          id: action.id,
          role: 'assistant',
          content: '',
          parts: [],
          streaming: true,
          awaitingModel: true,
          startedAt: action.now,
          ...(action.model ? {model: action.model} : {}),
        },
      ],
    };
  const activeIndex = state.activeId ? state.items.findIndex(item => item.id === state.activeId) : -1;
  const targetIndex = activeIndex >= 0 ? activeIndex : state.items.length - 1;
  const previous = state.items[targetIndex];
  if (!previous)
    return action.type === 'notice'
      ? {items: [{id: 'notice:0', role: 'assistant', content: '', notices: [action.text]}]}
      : state;
  const item: TranscriptItem = {
    ...previous,
    parts: transcriptParts(previous).map(part =>
      part.kind === 'tools' ? {...part, callIds: [...part.callIds]} : {...part},
    ),
    toolCalls: [...(previous.toolCalls ?? [])],
    toolResults: [...(previous.toolResults ?? [])],
    toolOutput: {...previous.toolOutput},
    notices: [...(previous.notices ?? [])],
  };
  let responseMark = state.responseMark;
  const items = state.items.slice(0, targetIndex);
  const tail = state.items.slice(targetIndex + 1);
  const notice = (text: string) => {
    item.notices = [...(item.notices ?? []), text].slice(-16);
  };
  if (action.type === 'notice') notice(action.text);
  if (action.type === 'finish') {
    item.streaming = false;
    item.awaitingModel = false;
    item.durationMs = Math.max(0, action.now - (item.turnStartedAt ?? item.startedAt ?? action.now));
    item.finishedAt = action.now;
    if (action.cancelled) item.interrupted = true;
    else if (action.error) item.errorText = action.error;
  }
  if (action.type === 'event') {
    const event = action.event;
    switch (event.type) {
      case 'lesson.learned':
        notice(event.message);
        break;
      case 'hook.ran':
        item.parts!.push({kind: 'hook', event});
        break;
      case 'started':
        responseMark = {
          content: item.content,
          reasoning: item.reasoning ?? '',
          parts: structuredClone(item.parts ?? []),
        };
        item.awaitingModel = true;
        break;
      case 'textDelta':
        item.content += event.text;
        appendText(item, 'text', event.text, action.now);
        item.awaitingModel = false;
        break;
      case 'reasoningDelta':
        item.reasoning = (item.reasoning ?? '') + event.text;
        appendText(item, 'reasoning', event.text, action.now);
        item.awaitingModel = false;
        break;
      case 'toolCallComplete':
        appendCall(item, event.call);
        item.awaitingModel = false;
        break;
      case 'toolOutputDelta':
        item.toolOutput![event.callId] = ((item.toolOutput![event.callId] ?? '') + event.text).slice(-262144);
        break;
      case 'toolResult':
        item.toolResults = [...item.toolResults!.filter(result => result.callId !== event.result.callId), event.result];
        delete item.toolOutput![event.result.callId];
        break;
      case 'usage':
        item.usage = event.usage;
        break;
      case 'completed':
        item.usage = event.usage;
        item.awaitingModel = false;
        if (event.endTurn !== false) item.streaming = false;
        break;
      case 'verification.updated':
        if (event.continuing) {
          const label = '\n\nHost verification found gaps. The previous response is provisional.\n\n';
          item.content += label;
          appendText(item, 'text', label, action.now);
        }
        break;
      case 'responseDiscarded': {
        const mark = responseMark ?? {parts: [], content: '', reasoning: ''};
        // Tools and hooks already ran: preempting model text cannot erase these observations.
        const known = new Set(mark.parts.flatMap(part => (part.kind === 'tools' ? part.callIds : [])));
        const actual: TranscriptPart[] = [];
        (item.parts ?? []).forEach((part, index) => {
          if (part.kind === 'tools') {
            const callIds = part.callIds.filter(id => !known.has(id));
            if (callIds.length) actual.push({kind: 'tools', callIds});
          } else if (part.kind === 'hook' && index >= mark.parts.length) actual.push(structuredClone(part));
        });
        item.parts = structuredClone(mark.parts);
        item.parts.push(...actual);
        item.content = mark.content;
        item.reasoning = mark.reasoning;
        if (event.reason !== 'lesson')
          notice(
            `Response ${event.reason}${event.attempt ? ` · retry ${event.attempt}/${event.maxRetries ?? '?'}` : ''}`,
          );
        break;
      }
      case 'steered':
        items.push(
          {...item, streaming: false, awaitingModel: false},
          {id: `${event.steerId}:user`, role: 'user', content: event.content},
        );
        return {
          activeId: event.steerId,
          items: [
            ...items,
            {
              id: event.steerId,
              role: 'assistant',
              content: '',
              parts: [],
              streaming: true,
              awaitingModel: true,
              startedAt: action.now,
              ...((item.turnStartedAt ?? item.startedAt) !== undefined
                ? {turnStartedAt: item.turnStartedAt ?? item.startedAt}
                : {}),
              ...(item.model ? {model: item.model} : {}),
            },
            ...tail,
          ],
        };
      case 'inputDeferred':
        notice(`${event.steerIds.length} accepted instruction(s) deferred (${event.reason}).`);
        break;
      case 'context.compacted':
        notice(
          `Context compacted (${event.strategy}${event.fallback ? '; fallback' : ''}): ~${event.tokensBefore} → ~${event.tokensAfter} tokens.`,
        );
        break;
      // Detailed subagent state comes from client.subagents(), not invented from tool output.
      case 'subagent.finished':
        notice(`Subagent ${event.agentType}: ${event.description} · ${event.status}`);
        break;
    }
  }
  return {
    items: [...items, item, ...tail],
    ...(action.type !== 'finish' && state.activeId ? {activeId: state.activeId} : {}),
    ...(responseMark ? {responseMark} : {}),
  };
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
