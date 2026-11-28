import {createSignal, onCleanup} from 'solid-js';
import type {Message, ModelEvent} from '@cosmew/contracts';
import {useClient} from '../../contexts/client';
import type {ContextBlock} from '../../../ink/features/usage/logic';
import {messagesToTranscript} from '../../../ink/features/transcript/logic';
import {createTranscriptBatcher} from '../../../ink/features/transcript/stream-batch';

/** Session projection and buffered stream state owned by the mounted Solid scope. */
export function useTranscript() {
  const client = useClient();
  const build = (messages?: readonly Message[], sessionId?: string) => {
    const session = messages === undefined ? client.activeSession() : undefined;
    const id = sessionId ?? session?.id ?? client.status().activeSessionId ?? undefined;
    let record: ReturnType<typeof client.getSession>;
    try {
      record = id ? client.getSession(id) : undefined;
    } catch {
      record = undefined;
    }
    return messagesToTranscript(messages ?? session?.messages ?? [], id, record);
  };
  const initial = {items: build()};
  const [state, setState] = createSignal(initial);
  const batch = createTranscriptBatcher(initial, setState);
  onCleanup(() => batch.dispose());
  const dispatch = (action: Parameters<typeof batch.apply>[0]) => batch.apply(action);
  return {
    get items() {
      return state().items;
    },
    flush: batch.flush,
    snapshot: () => batch.snapshot().items,
    begin(prompt: string, id: string = crypto.randomUUID(), model?: string) {
      dispatch({type: 'begin', prompt, id, now: Date.now(), ...(model ? {model} : {})});
      return id;
    },
    applyEvent: (event: ModelEvent) => dispatch({type: 'event', event, now: Date.now()}),
    finish: (options: {error?: string; cancelled?: boolean} = {}) =>
      dispatch({type: 'finish', ...options, now: Date.now()}),
    addCommand: (command: string, ...lines: string[]) =>
      dispatch({type: 'command', id: crypto.randomUUID(), command, lines: lines.length ? lines : ['']}),
    beginCommand(command: string) {
      const id = crypto.randomUUID();
      dispatch({type: 'command', id, command, lines: ['Running… · Esc to cancel'], pending: true});
      return id;
    },
    finishCommand: (id: string, lines: string[]) => dispatch({type: 'commandResult', id, lines}),
    addContext: (command: string, context: ContextBlock) =>
      dispatch({type: 'command', id: crypto.randomUUID(), command, lines: [], context}),
    addNotice: (text: string) => dispatch({type: 'notice', text}),
    addNotification: (id: string, text: string) => dispatch({type: 'notification', id, text}),
    reset: (messages?: readonly Message[], sessionId?: string) =>
      dispatch({type: 'reset', items: build(messages, sessionId)}),
  };
}
