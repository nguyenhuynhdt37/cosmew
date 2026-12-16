import {
  appendCall,
  appendText,
  transcriptParts,
  type TranscriptAction,
  type TranscriptItem,
  type TranscriptPart,
  type TranscriptState,
} from '../model';

type ModelEventAction = Extract<TranscriptAction, {type: 'event'}>['event'];
type ResponseMark = NonNullable<TranscriptState['responseMark']>;

function applyCommandResult(
  state: TranscriptState,
  action: Extract<TranscriptAction, {type: 'commandResult'}>,
): TranscriptState {
  const index = state.items.findIndex(item => item.id === action.id && item.commandPending);
  if (index < 0) return state;
  const items = [...state.items];
  items[index] = {...items[index]!, commandPending: false, notices: action.lines.slice(-16)};
  return {...state, items};
}

function applyNotification(
  state: TranscriptState,
  action: Extract<TranscriptAction, {type: 'notification'}>,
): TranscriptState {
  if (state.items.some(item => item.id === action.id)) return state;
  const item: TranscriptItem = {id: action.id, role: 'assistant', content: action.text};
  // Sự kiện trực tiếp luôn nhắm vào mục trợ lý cuối cùng. Tác vụ nền hoàn tất không được chiếm chỗ nó.
  const last = state.items.at(-1);
  return {
    ...state,
    items:
      last?.streaming || (last?.startedAt !== undefined && last.finishedAt === undefined)
        ? [...state.items.slice(0, -1), item, last]
        : [...state.items, item],
  };
}

function applyCommand(state: TranscriptState, action: Extract<TranscriptAction, {type: 'command'}>): TranscriptState {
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
}

function applyBegin(state: TranscriptState, action: Extract<TranscriptAction, {type: 'begin'}>): TranscriptState {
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
}

function cloneTargetItem(previous: TranscriptItem): TranscriptItem {
  return {
    ...previous,
    parts: transcriptParts(previous).map(part =>
      part.kind === 'tools' ? {...part, callIds: [...part.callIds]} : {...part},
    ),
    toolCalls: [...(previous.toolCalls ?? [])],
    toolResults: [...(previous.toolResults ?? [])],
    toolOutput: {...previous.toolOutput},
    notices: [...(previous.notices ?? [])],
  };
}

function pushItemNotice(item: TranscriptItem, text: string): void {
  item.notices = [...(item.notices ?? []), text].slice(-16);
}

function applyResponseDiscarded(
  item: TranscriptItem,
  responseMark: ResponseMark | undefined,
  event: Extract<ModelEventAction, {type: 'responseDiscarded'}>,
): void {
  const mark = responseMark ?? {parts: [], content: '', reasoning: ''};
  // Tool và hook đã chạy xong: việc chèn trước văn bản model không thể xóa các quan sát này.
  const known = new Set(mark.parts.flatMap(part => (part.kind === 'tools' ? part.callIds : [])));
  const actual: TranscriptPart[] = [];
  (item.parts ?? []).forEach((part, index) => {
    if (part.kind === 'tools') {
      const callIds = part.callIds.filter(id => !known.has(id));
      if (callIds.length) actual.push({kind: 'tools', callIds});
    } else if (part.kind === 'hook' && index >= mark.parts.length) {
      actual.push(structuredClone(part));
    }
  });
  item.parts = structuredClone(mark.parts);
  item.parts.push(...actual);
  item.content = mark.content;
  item.reasoning = mark.reasoning;
  if (event.reason !== 'lesson') {
    pushItemNotice(
      item,
      `Response ${event.reason}${event.attempt ? ` · retry ${event.attempt}/${event.maxRetries ?? '?'}` : ''}`,
    );
  }
}

function applySteeredEvent(
  items: TranscriptItem[],
  item: TranscriptItem,
  tail: TranscriptItem[],
  event: Extract<ModelEventAction, {type: 'steered'}>,
  now: number,
): TranscriptState {
  const originStart = item.turnStartedAt ?? item.startedAt;
  return {
    activeId: event.steerId,
    items: [
      ...items,
      {...item, streaming: false, awaitingModel: false},
      {id: `${event.steerId}:user`, role: 'user', content: event.content},
      {
        id: event.steerId,
        role: 'assistant',
        content: '',
        parts: [],
        streaming: true,
        awaitingModel: true,
        startedAt: now,
        ...(originStart !== undefined ? {turnStartedAt: originStart} : {}),
        ...(item.model ? {model: item.model} : {}),
      },
      ...tail,
    ],
  };
}

function applyModelEvent(
  item: TranscriptItem,
  event: ModelEventAction,
  now: number,
  responseMark: ResponseMark | undefined,
): ResponseMark | undefined {
  switch (event.type) {
    case 'lesson.learned':
      pushItemNotice(item, event.message);
      return responseMark;
    case 'hook.ran':
      item.parts!.push({kind: 'hook', event});
      return responseMark;
    case 'started':
      item.awaitingModel = true;
      return {
        content: item.content,
        reasoning: item.reasoning ?? '',
        parts: structuredClone(item.parts ?? []),
      };
    case 'textDelta':
      item.content += event.text;
      appendText(item, 'text', event.text, now);
      item.awaitingModel = false;
      return responseMark;
    case 'reasoningDelta':
      item.reasoning = (item.reasoning ?? '') + event.text;
      appendText(item, 'reasoning', event.text, now);
      item.awaitingModel = false;
      return responseMark;
    case 'toolCallComplete':
      appendCall(item, event.call);
      item.awaitingModel = false;
      return responseMark;
    case 'toolOutputDelta':
      item.toolOutput![event.callId] = ((item.toolOutput![event.callId] ?? '') + event.text).slice(-262144);
      return responseMark;
    case 'toolResult':
      item.toolResults = [...item.toolResults!.filter(result => result.callId !== event.result.callId), event.result];
      delete item.toolOutput![event.result.callId];
      return responseMark;
    case 'usage':
      item.usage = event.usage;
      return responseMark;
    case 'completed':
      item.usage = event.usage;
      item.awaitingModel = false;
      if (event.endTurn !== false) item.streaming = false;
      return responseMark;
    case 'responseDiscarded':
      applyResponseDiscarded(item, responseMark, event);
      return responseMark;
    case 'inputDeferred':
      pushItemNotice(item, `${event.steerIds.length} accepted instruction(s) deferred (${event.reason}).`);
      return responseMark;
    case 'context.compacted':
      pushItemNotice(
        item,
        `Context compacted (${event.strategy}${event.fallback ? '; fallback' : ''}): ~${event.tokensBefore} → ~${event.tokensAfter} tokens.`,
      );
      return responseMark;
    // Trạng thái subagent chi tiết đến từ client.subagents(), không tự dựng từ đầu ra tool.
    case 'subagent.finished':
      pushItemNotice(item, `Subagent ${event.agentType}: ${event.description} · ${event.status}`);
      return responseMark;
    default:
      return responseMark;
  }
}

/** Reducer trình bày turn bất biến. Host cấp các sự kiện sendMessage của SDK; tự nó không bao giờ gửi lệnh. */
export function reduceTranscript(state: TranscriptState, action: TranscriptAction): TranscriptState {
  switch (action.type) {
    case 'reset':
      return {items: action.items};
    case 'commandResult':
      return applyCommandResult(state, action);
    case 'notification':
      return applyNotification(state, action);
    case 'command':
      return applyCommand(state, action);
    case 'begin':
      return applyBegin(state, action);
    default:
      break;
  }

  const activeIndex = state.activeId ? state.items.findIndex(item => item.id === state.activeId) : -1;
  const targetIndex = activeIndex >= 0 ? activeIndex : state.items.length - 1;
  const previous = state.items[targetIndex];
  if (!previous) {
    return action.type === 'notice'
      ? {items: [{id: 'notice:0', role: 'assistant', content: '', notices: [action.text]}]}
      : state;
  }

  const item = cloneTargetItem(previous);
  const items = state.items.slice(0, targetIndex);
  const tail = state.items.slice(targetIndex + 1);
  let responseMark = state.responseMark;

  if (action.type === 'notice') {
    pushItemNotice(item, action.text);
  } else if (action.type === 'finish') {
    item.streaming = false;
    item.awaitingModel = false;
    item.durationMs = Math.max(0, action.now - (item.turnStartedAt ?? item.startedAt ?? action.now));
    item.finishedAt = action.now;
    if (action.cancelled) item.interrupted = true;
    else if (action.error) item.errorText = action.error;
  } else if (action.type === 'event') {
    if (action.event.type === 'steered') {
      return applySteeredEvent(items, item, tail, action.event, action.now);
    }
    responseMark = applyModelEvent(item, action.event, action.now, responseMark);
  }

  return {
    items: [...items, item, ...tail],
    ...(action.type !== 'finish' && state.activeId ? {activeId: state.activeId} : {}),
    ...(responseMark ? {responseMark} : {}),
  };
}
