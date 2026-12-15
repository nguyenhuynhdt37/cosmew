import {
  appendCall,
  appendText,
  transcriptParts,
  type TranscriptAction,
  type TranscriptItem,
  type TranscriptPart,
  type TranscriptState,
} from '../model';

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
