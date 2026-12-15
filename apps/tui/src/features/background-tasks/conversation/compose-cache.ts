import {createSignal, onCleanup} from 'solid-js';
import type {AgentComposeState} from '../conversation-logic';
import type {CosmewClient} from '../../../contexts/client';

interface ComposeCacheEntry {
  value: AgentComposeState;
  listeners: Set<() => void>;
}

// Permission dialogs replace the task overlay. Keep only bounded, in-memory, owner-scoped drafts/results.
const composeCaches = new WeakMap<CosmewClient, Map<string, ComposeCacheEntry>>();

function pruneComposeCache(client: CosmewClient, ownedCache: Map<string, ComposeCacheEntry>) {
  const parent = client.activeSession()?.id ?? '';
  for (const [id, item] of ownedCache) {
    if (!client.toolsEnabled() || JSON.parse(id)[0] !== parent) {
      item.value.pending?.abort();
      item.value = {draft: '', composing: false, delivery: '', pending: null};
      ownedCache.delete(id);
      for (const listener of item.listeners) listener();
    }
  }
}

export function useAgentCompose(client: CosmewClient, agentId: string) {
  let cache = composeCaches.get(client);
  if (!cache) {
    composeCaches.set(client, (cache = new Map()));
  }
  const ownedCache = cache;
  pruneComposeCache(client, ownedCache);
  const off = client.onReactiveEvent(() => pruneComposeCache(client, ownedCache));
  onCleanup(off);
  const key = JSON.stringify([client.activeSession()?.id ?? '', agentId]);
  let entry = cache.get(key);
  if (!entry) {
    entry = {value: {draft: '', composing: false, delivery: '', pending: null}, listeners: new Set()};
    cache.set(key, entry);
    if (cache.size > 32) {
      const stale =
        [...cache].find(([id, item]) => id !== key && !item.value.pending) ?? [...cache].find(([id]) => id !== key);
      if (stale) {
        stale[1].value.pending?.abort();
        stale[1].value = {draft: '', composing: false, delivery: '', pending: null};
        cache.delete(stale[0]);
      }
    }
  }
  const current = entry;
  const [value, setValue] = createSignal<AgentComposeState>(current.value);
  const listener = () => setValue(current.value);
  current.listeners.add(listener);
  onCleanup(() => current.listeners.delete(listener));

  const update = (patch: Partial<AgentComposeState>) => {
    current.value = {...current.value, ...patch};
    for (const l of current.listeners) l();
  };
  return {value, update};
}
