import type {SessionRecord} from '@cosmew/contracts';
import {createEffect, createMemo, createResource, createSignal, on, onCleanup} from 'solid-js';
import {useClientEvents, type CosmewClient, type useClientState} from '../../../contexts/client';
import {callClient, isRemoteClient} from '../../../platform/client-call';
import {activityIds as itemActivityIds} from '../../transcript/presentation';
import {childConversation} from '../conversation-logic';
import type {AgentConversationProps} from './types';

export function useConversationData(
  props: AgentConversationProps,
  client: CosmewClient,
  state: ReturnType<typeof useClientState>,
) {
  const [remoteTick, setRemoteTick] = createSignal(0);
  const bumpRemote = () => {
    if (isRemoteClient(client)) setRemoteTick(n => n + 1);
  };
  useClientEvents({
    subagent: bumpRemote,
    interaction: bumpRemote,
    reactive: event => {
      if (['tool', 'streaming', 'done', 'error', 'interrupted'].includes(event.kind)) bumpRemote();
    },
  });
  onCleanup(client.onBackgroundTaskEvent(bumpRemote));

  const [now, setNow] = createSignal(Date.now());
  const currentOwned = createMemo(() => {
    state.revision();
    return client.subagents().find(child => child.id === props.task.id) ?? props.fallbackChild;
  });
  const isRunning = () => (currentOwned()?.status ?? props.task.status) === 'running';
  createEffect(() => {
    if (!isRunning()) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    (timer as {unref?: () => void}).unref?.();
    onCleanup(() => clearInterval(timer));
  });

  const [cachedRemote, setCachedRemote] = createSignal<SessionRecord | undefined>(undefined);
  createEffect(
    on(
      () => props.task.id,
      () => setCachedRemote(undefined),
    ),
  );
  const [remoteRecord] = createResource(
    () => {
      const owned = currentOwned();
      if (!isRemoteClient(client) || !owned) return false as const;
      return `${owned.id}:${owned.status}:${owned.toolCount}:${owned.steps.length}:${owned.summary.length}:${state.revision()}:${remoteTick()}`;
    },
    async key => {
      const id = key.split(':')[0] || props.task.id;
      const loaded = await callClient(client, 'getSession', id).catch(() => undefined);
      if (loaded) setCachedRemote(loaded);
      return loaded;
    },
  );

  const data = createMemo(() => {
    const owned = currentOwned();
    const record = isRemoteClient(client)
      ? (remoteRecord() ?? cachedRemote())
      : owned
        ? client.getSession(owned.id)
        : undefined;
    return {
      owned,
      conversation: owned
        ? childConversation({getSession: () => record}, owned)
        : {items: [{id: 'task-output', role: 'assistant' as const, content: props.task.outputTail}], snapshot: true},
    };
  });

  const activityIds = createMemo(() => data().conversation.items.flatMap(itemActivityIds));

  return {now, currentOwned, isRunning, data, activityIds};
}
