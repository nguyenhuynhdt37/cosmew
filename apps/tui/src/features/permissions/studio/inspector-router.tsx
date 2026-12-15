/** @jsxImportSource @opentui/solid */
import {Match, Switch} from 'solid-js';
import {BlockedInspector, WorkspaceInspector} from './blocked-workspace-inspector';
import {ModeTrustInspector} from './mode-trust-inspector';
import {RulesInspector} from './rules-inspector';
import type {useRulesStudio} from './use-rules-studio';

export type RulesStudioController = ReturnType<typeof useRulesStudio>;

export function StudioInspectorRouter(props: {studio: RulesStudioController; detailWidth: number}) {
  const showModeTrust = () => {
    if (props.studio.tab() !== 'Mode & Trust') return false;
    const id = props.studio.highlight();
    return id.startsWith('mode:') || props.studio.snapshot().pendingTrust.some(p => id.endsWith(`:${p.path}`));
  };

  return (
    <Switch
      fallback={
        <WorkspaceInspector
          highlight={props.studio.highlight()}
          workspace={props.studio.statusInfo().workspace}
          detailWidth={props.detailWidth}
        />
      }
    >
      <Match when={props.studio.tab() === 'Rules'}>
        <RulesInspector
          highlight={props.studio.highlight()}
          snapshot={props.studio.snapshot()}
          counts={props.studio.ruleCounts()}
          untrustedExplanation={props.studio.untrustedExplanation()}
          detailWidth={props.detailWidth}
          effectiveRows={props.studio.effectiveRows()}
          actions={props.studio.mainInspectorActions()}
          detailFocused={props.studio.focus.detailFocused()}
          actionCursor={props.studio.focus.actionCursor()}
          quickFixActive={!props.studio.adding() && !props.studio.remove() && !props.studio.task.busy()}
          onInvokeAction={idx => props.studio.focus.invokeAction(idx)}
          onOpenModeTrust={() => props.studio.selectTab('Mode & Trust')}
        />
      </Match>
      <Match when={showModeTrust()}>
        <ModeTrustInspector
          highlight={props.studio.highlight()}
          snapshot={props.studio.snapshot()}
          permissionMode={props.studio.permissionMode()}
          sessionGrantCount={props.studio.sessionGrantCount()}
          detailWidth={props.detailWidth}
          effectiveRows={props.studio.effectiveRows()}
          actions={props.studio.mainInspectorActions()}
          detailFocused={props.studio.focus.detailFocused()}
          actionCursor={props.studio.focus.actionCursor()}
          onInvokeAction={idx => props.studio.focus.invokeAction(idx)}
        />
      </Match>
      <Match when={props.studio.tab() === 'Blocked'}>
        <BlockedInspector
          highlight={props.studio.highlight()}
          blocked={props.studio.blocked()}
          detailWidth={props.detailWidth}
        />
      </Match>
    </Switch>
  );
}
