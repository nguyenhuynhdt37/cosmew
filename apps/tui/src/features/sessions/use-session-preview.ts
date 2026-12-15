import type {SessionRecord, SessionSummary} from '@cosmew/contracts';
import type {CosmewClient} from '@cosmew/sdk';
import {createEffect, createSignal, onCleanup, type Accessor} from 'solid-js';
import {loadSessionDetail} from './actions';

export function useSessionPreview(client: CosmewClient, activePreviewSession: Accessor<SessionSummary | undefined>) {
  const [previewRecord, setPreviewRecord] = createSignal<SessionRecord | undefined>(undefined);
  const sessionCache = new Map<string, {revision: number; record: SessionRecord | undefined}>();
  let mounted = true;

  onCleanup(() => {
    mounted = false;
  });

  const recordFor = (session: SessionSummary): SessionRecord | undefined => {
    const current = previewRecord();
    if (current?.id === session.id) return current;
    const cached = sessionCache.get(session.id);
    return cached && cached.revision === session.revision ? cached.record : undefined;
  };

  createEffect(() => {
    const current = activePreviewSession();
    if (!current) {
      setPreviewRecord(undefined);
      return;
    }
    const cached = sessionCache.get(current.id);
    if (cached && cached.revision === current.revision) {
      setPreviewRecord(cached.record);
      return;
    }
    setPreviewRecord(undefined);
    const targetId = current.id;
    const targetRevision = current.revision;
    let stale = false;
    onCleanup(() => {
      stale = true;
    });
    void loadSessionDetail(client, targetId)
      .then(record => {
        if (!mounted) return;
        sessionCache.set(targetId, {revision: targetRevision, record});
        if (!stale && activePreviewSession()?.id === targetId) {
          setPreviewRecord(record);
        }
      })
      .catch(() => {
        if (!mounted) return;
        if (!stale && activePreviewSession()?.id === targetId) {
          setPreviewRecord(undefined);
        }
      });
  });

  return {
    sessionCache,
    recordFor,
  };
}
