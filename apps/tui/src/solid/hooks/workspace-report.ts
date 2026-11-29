import {createEffect, createSignal, onCleanup} from 'solid-js';
import type {WorkspaceDiffReport} from '@cosmew/sdk';
import {useClientState} from '../contexts/client';
import {callClient, isRemoteClient} from './client-call';

/** Presentation-only facade for shared synchronous report formatters. */
export function useWorkspaceReportClient() {
  const state = useClientState();
  const client = state.client;
  if (!isRemoteClient(client)) return client;
  const empty: WorkspaceDiffReport = {
    workspace: client.workspace(),
    gitAvailable: false,
    state: 'error',
    message: 'Workspace diff unavailable',
    files: [],
    totalAdditions: 0,
    totalDeletions: 0,
  };
  const [report, setReport] = createSignal(empty);
  let generation = 0;
  onCleanup(() => {
    generation++;
  });
  createEffect(() => {
    const event = state.revision();
    const session = client.activeSession()?.id;
    if (!client.toolsEnabled()) {
      generation++;
      setReport(empty);
      return;
    }
    if (['streaming', 'reasoning', 'tool', 'thinking'].includes(event.kind)) return;
    const request = ++generation;
    void callClient(client, 'getWorkspaceDiff')
      .then(value => {
        if (request === generation && client.activeSession()?.id === session) setReport(value);
      })
      .catch(() => {
        if (request === generation) setReport(empty);
      });
  });
  return new Proxy(client, {
    get(target, key, receiver) {
      if (key === 'getWorkspaceDiff') return () => report();
      const value = Reflect.get(target, key, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
