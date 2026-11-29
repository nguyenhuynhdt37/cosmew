/** @jsxImportSource @opentui/solid */
import {callClient, isRemoteClient} from '../../hooks/client-call';
import {createEffect, createMemo, createSignal, onCleanup, type Accessor} from 'solid-js';
import {useClientState, useClientEvents} from '../../contexts/client';
import type {StatusLineProps} from '../../../core/features/status/types';
export type {StatusLineProps} from '../../../core/features/status/types';
export * from './logic';
export function useStatusLine(
  draft: string | Accessor<string> = '',
  workspaceAccess: boolean | Accessor<boolean> = true,
) {
  const state = useClientState();
  const [subagentRevision, refresh] = createSignal(0);
  useClientEvents({subagent: () => refresh(value => value + 1)});
  const [remoteBranch, setRemoteBranch] = createSignal<string | null>();
  let generation = 0;
  onCleanup(() => {
    generation++;
  });
  createEffect(() => {
    const event = state.revision();
    const allowed =
      (typeof workspaceAccess === 'function' ? workspaceAccess() : workspaceAccess) && state.client.toolsEnabled();
    const session = state.client.activeSession()?.id;
    if (!isRemoteClient(state.client)) return;
    if (!allowed) {
      generation++;
      setRemoteBranch(undefined);
      return;
    }
    if (['streaming', 'reasoning', 'tool', 'thinking'].includes(event.kind)) return;
    const request = ++generation;
    void callClient(state.client, 'getWorkspaceDiff')
      .then(report => {
        if (request === generation && state.client.activeSession()?.id === session) setRemoteBranch(report.branch);
      })
      .catch(() => {
        if (request === generation) setRemoteBranch(undefined);
      });
  });
  const data = createMemo(() => {
    state.revision();
    subagentRevision();
    let branch: string | null | undefined;
    if ((typeof workspaceAccess === 'function' ? workspaceAccess() : workspaceAccess) && state.client.toolsEnabled()) {
      try {
        branch = isRemoteClient(state.client) ? remoteBranch() : state.client.getWorkspaceDiff()?.branch;
      } catch {
        /* Backend may not expose Git. */
      }
    }
    return {
      status: state.status(),
      context: state.client.context(typeof draft === 'function' ? draft() : draft),
      usage: state.client.usage(),
      runningAgents: state.client.subagents().filter(agent => agent.status === 'running').length,
      branch,
    };
  });
  return data;
}
/** Compatibility export: the composer owns the single footer row. */
export function StatusLine(_props: StatusLineProps) {
  return null;
}
export {ComposerFooter, SandboxBanner, SessionModeBanner, type ComposerFooterProps} from '../composer/status';
