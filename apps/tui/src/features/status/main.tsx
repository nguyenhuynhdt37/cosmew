/** @jsxImportSource @opentui/solid */
import {callClient, isRemoteClient} from '../../platform/client-call';
import {createEffect, createMemo, createSignal, onCleanup, type Accessor} from 'solid-js';
import {useClientState, useClientEvents} from '../../contexts/client';
export {
  compactShortcutLine,
  contextCells,
  contextLeft,
  fitShortcutWidths,
  footerSuffix,
  formatTokens,
  modeLine,
  modeParts,
  shortcutWidths,
  twoColumnShortcutRows,
} from './logic';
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
export {ComposerFooter} from '../composer/status/footer';
export {SandboxBanner, SessionModeBanner, UpdateBanner} from '../composer/status/banners';
export {formatUpdateBannerLayout} from '../composer/status/helpers';
export type {ComposerFooterProps, UpdateBannerProps, UpdateBannerState} from '../composer/status/types';
