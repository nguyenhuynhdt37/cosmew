import {createSignal, onCleanup, type Accessor} from 'solid-js';
import type {SubagentSummaryView} from '@cosmew/contracts';
import type {CosmewClient} from '../../../contexts/client';
import type {useTranslateText} from '../../../contexts/ui-language';
import {safeText} from '../../../ui/primitives/text-line';
import type {AgentComposeState} from '../conversation-logic';
import {formatSubagentSendError} from './helpers';

interface ComposeCacheEntry {
  value: AgentComposeState;
  listeners: Set<() => void>;
}

// Hộp thoại xin quyền sẽ thay thế overlay tác vụ. Chỉ giữ bản nháp/kết quả giới hạn trong bộ nhớ theo chủ sở hữu.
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

export function useConversationCompose(params: {
  client: CosmewClient;
  taskId: Accessor<string>;
  owned: Accessor<SubagentSummaryView | undefined>;
  tr: ReturnType<typeof useTranslateText>;
}) {
  const {client, taskId, owned, tr} = params;
  const compose = useAgentCompose(client, taskId());
  compose.update({composing: false});

  const draft = () => compose.value().draft;
  const composing = () => compose.value().composing;
  const delivery = () => compose.value().delivery;
  const pending = () => compose.value().pending;
  const sending = () => !!pending();

  const setDraft = (next: string | ((value: string) => string)) =>
    compose.update({draft: typeof next === 'function' ? next(draft()) : next});
  const setComposing = (value: boolean) => compose.update({composing: value});
  const setDelivery = (value: string) => compose.update({delivery: value});

  const sendMessage = async () => {
    if (sending() || !draft().trim()) return;
    const controller = new AbortController();
    compose.update({pending: controller, delivery: 'Sending…'});
    try {
      const result = await client.sendSubagentMessage(taskId(), draft(), controller.signal);
      if (result.status === 'ok') compose.update({draft: '', composing: false, delivery: safeText(result.content)});
      else compose.update({delivery: `${result.code ?? result.status}: ${safeText(result.content)}`});
    } catch (error) {
      compose.update({delivery: formatSubagentSendError(error, controller.signal.aborted, tr)});
    } finally {
      compose.update({pending: null});
    }
  };

  const canMessage = () => Boolean(client.toolsEnabled() && owned() && owned()!.status !== 'closed');
  const openCompose = () => {
    if (!client.toolsEnabled()) {
      setDelivery(
        tr(
          'Cannot message agent: tools are disabled for the current model.',
          'Không thể nhắn tác nhân vì công cụ đang tắt cho mô hình hiện tại.',
        ),
      );
      return;
    }
    const current = owned();
    if (current && current.status !== 'closed') {
      setDelivery('');
      setComposing(true);
    }
  };

  return {draft, composing, delivery, pending, sending, setDraft, setComposing, sendMessage, canMessage, openCompose};
}
