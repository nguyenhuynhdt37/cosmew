import {createSignal, onCleanup, onMount} from 'solid-js';
import type {Message, ModelEvent} from '@cosmew/contracts';
import type {RemoteCosmewClient} from '@cosmew/sdk';
import {callClient, isRemoteClient} from '../../../client-call';
import {useClient} from '../../contexts/client';
import type {ContextBlock} from '../../../core/features/usage/logic';
import {messagesToTranscript, transcriptParts, type TranscriptItem} from '../../../core/features/transcript/logic';
import {createTranscriptBatcher} from '../../../core/features/transcript/stream-batch';

type TailListener = (item: TranscriptItem) => boolean;
export interface TranscriptTailSource {
  subscribe(id: string, part: number, listener: TailListener): () => void;
}

/** Session projection and buffered stream state owned by the mounted Solid scope. */
export function useTranscript(columns?: () => number, onPublish?: () => void) {
  const client = useClient();
  const build = (messages?: readonly Message[], sessionId?: string) => {
    const session = messages === undefined ? client.activeSession() : undefined;
    const id = sessionId ?? session?.id ?? client.status().activeSessionId ?? undefined;
    let record: ReturnType<typeof client.getSession>;
    try {
      record = id && !isRemoteClient(client) ? client.getSession(id) : undefined;
    } catch {
      record = undefined;
    }
    return messagesToTranscript(messages ?? session?.messages ?? [], id, record);
  };
  const initial = {items: build()};
  const [state, setState] = createSignal(initial);
  const tails = new Map<string, TailListener>();
  const batcher = createTranscriptBatcher(
    initial,
    setState,
    columns,
    (item, part) => tails.get(`${item.id}:${part}`)?.(item) ?? false,
    onPublish,
  );
  onCleanup(() => batcher.dispose());
  let generation = 0;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
    generation++;
  });
  const dispatch = (action: Parameters<typeof batcher.apply>[0]) => batcher.apply(action);
  onMount(() => {
    const id = client.activeSession()?.id;
    if (!id || !isRemoteClient(client) || (client as RemoteCosmewClient).activeStreamId?.()) return;
    void callClient(client, 'getSession', id)
      .then(record => {
        // Recovery metadata is a remote read. Never overwrite activity that arrived while it was in flight.
        if (!disposed && generation === 0 && state().items === initial.items && client.activeSession()?.id === id)
          dispatch({
            type: 'reset',
            items: messagesToTranscript(record?.recovery?.messages ?? record?.messages ?? [], id, record),
          });
      })
      .catch(() => {});
  });
  return {
    get items() {
      return state().items;
    },
    tail: {
      subscribe(id: string, part: number, listener: TailListener) {
        const key = `${id}:${part}`;
        tails.set(key, listener);
        const latest = batcher.uncommittedTail();
        // A viewport can remount an active part while the provider is quiet.
        // Hydrate it with the last published text without waking the store.
        if (latest?.id === id && latest.streaming && part === transcriptParts(latest).length - 1) listener(latest);
        return () => {
          if (tails.get(key) === listener) tails.delete(key);
        };
      },
    },
    sync: batcher.sync,
    flush: batcher.flush,
    requestPublish: batcher.requestPublish,
    snapshot: () => batcher.snapshot().items,
    begin(prompt: string, id: string = crypto.randomUUID(), model?: string) {
      generation++;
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
    reset: (messages?: readonly Message[], sessionId?: string) => {
      const current = ++generation;
      dispatch({type: 'reset', items: build(messages, sessionId)});
      const id = sessionId ?? client.activeSession()?.id;
      if (id && isRemoteClient(client) && !(client as RemoteCosmewClient).activeStreamId?.())
        void callClient(client, 'getSession', id)
          .then(record => {
            if (!disposed && generation === current && client.activeSession()?.id === id)
              dispatch({
                type: 'reset',
                items: messagesToTranscript(
                  messages ?? record?.recovery?.messages ?? record?.messages ?? [],
                  id,
                  record,
                ),
              });
          })
          .catch(() => {});
    },
  };
}
