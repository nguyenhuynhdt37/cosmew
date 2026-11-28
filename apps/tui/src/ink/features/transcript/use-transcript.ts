import {useCallback, useEffect, useMemo, useState} from 'react';
import type {Message, ModelEvent} from '@cosmew/contracts';
import {useFutrynClient} from '../../hooks';
import type {ContextBlock} from '../usage/logic';
import {messagesToTranscript} from './logic';
import {createTranscriptBatcher} from './stream-batch';
export function useTranscript() {
  const client = useFutrynClient();
  const build = useCallback(
    (messages?: readonly Message[], sessionId?: string) => {
      const session = messages === undefined ? client.activeSession() : undefined;
      const id = sessionId ?? session?.id ?? client.status().activeSessionId ?? undefined;
      let record: ReturnType<typeof client.getSession>;
      try {
        record = id ? client.getSession(id) : undefined;
      } catch {
        record = undefined;
      }
      return messagesToTranscript(messages ?? session?.messages ?? [], id, record);
    },
    [client],
  );
  const initial = useMemo(() => ({items: build()}), [build]);
  const [state, setState] = useState(initial);
  const batch = useMemo(() => createTranscriptBatcher(initial, setState), [initial]);
  useEffect(() => () => batch.dispose(), [batch]);
  const dispatch = useCallback((action: Parameters<typeof batch.apply>[0]) => batch.apply(action), [batch]);
  return {
    items: state.items,
    flush: batch.flush,
    snapshot: () => batch.snapshot().items,
    begin: useCallback(
      (prompt: string, id: string = crypto.randomUUID(), model?: string) => {
        dispatch({type: 'begin', prompt, id, now: Date.now(), ...(model ? {model} : {})});
        return id;
      },
      [dispatch],
    ),
    applyEvent: useCallback((event: ModelEvent) => dispatch({type: 'event', event, now: Date.now()}), [dispatch]),
    finish: useCallback(
      (options: {error?: string; cancelled?: boolean} = {}) => dispatch({type: 'finish', ...options, now: Date.now()}),
      [dispatch],
    ),
    addCommand: useCallback(
      (command: string, ...lines: string[]) =>
        dispatch({type: 'command', id: crypto.randomUUID(), command, lines: lines.length ? lines : ['']}),
      [dispatch],
    ),
    beginCommand: useCallback(
      (command: string) => {
        const id = crypto.randomUUID();
        dispatch({type: 'command', id, command, lines: ['Running… · Esc to cancel'], pending: true});
        return id;
      },
      [dispatch],
    ),
    finishCommand: useCallback(
      (id: string, lines: string[]) => dispatch({type: 'commandResult', id, lines}),
      [dispatch],
    ),
    addContext: useCallback(
      (command: string, context: ContextBlock) =>
        dispatch({type: 'command', id: crypto.randomUUID(), command, lines: [], context}),
      [dispatch],
    ),
    addNotice: useCallback((text: string) => dispatch({type: 'notice', text}), [dispatch]),
    addNotification: useCallback((id: string, text: string) => dispatch({type: 'notification', id, text}), [dispatch]),
    reset: useCallback(
      (messages?: readonly Message[], sessionId?: string) => {
        dispatch({type: 'reset', items: build(messages, sessionId)});
      },
      [build, dispatch],
    ),
  };
}
