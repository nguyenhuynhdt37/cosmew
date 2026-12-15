/** @jsxImportSource @opentui/solid */
import {Match, Show, Switch} from 'solid-js';
import {OpenDialogSelect} from '../../ui/dialog/open-dialog-select/main';
import {OpenDialogTabs, openDialogInset} from '../../ui/dialog/open-dialog';
import {AgentConversation} from '../background-tasks/conversation/main';
import type {AgentsDialogProps} from './types';
import {useAgents} from './use-agents';
import {AgentRunSummaryView, AgentTranscriptUnavailableView, AgentTypeDetailView} from './views/agent-detail-views';
import {AgentRunActionsView} from './views/agent-run-actions-view';

export function AgentsDialog(props: AgentsDialogProps) {
  const vm = useAgents(props);

  return (
    <Switch
      fallback={
        <OpenDialogSelect
          title="Agents"
          searchInTitle
          placeholder="Search agents…"
          options={vm.rootOptions()}
          tabs={props.embedded ? undefined : vm.agentTabs()}
          selectedTab={props.embedded ? undefined : vm.tab()}
          onSelectTab={props.embedded ? undefined : vm.setTab}
          subheader={
            props.embedded ? (
              <OpenDialogTabs
                tabs={vm.agentTabs()}
                selected={vm.tab()}
                onSelect={vm.setTab}
                width={Math.max(16, vm.size.width - openDialogInset(vm.size.width) * 2)}
                isActive={!vm.selectedRunId() && !vm.inspectedType() && !vm.transcript()}
              />
            ) : undefined
          }
          emptyText={
            vm.tab() === 'types'
              ? 'No agent types available.'
              : 'No child agents in this session. Ask Cosmew to delegate a task.'
          }
          noMatchText="No matching agents"
          notice={vm.rootNotice()}
          detailLines={vm.rootDetailLines}
          selectLabel={active => (active?.value.kind === 'run' ? 'open' : 'profile')}
          keybinds={vm.rootKeybinds()}
          onHighlight={vm.setHighlightedRoot}
          onSelect={vm.selectRootOption}
          onClose={vm.closeDialog}
          width={vm.size.width}
          embedded={props.embedded}
        />
      }
    >
      <Match when={vm.transcript() && (!vm.child() || !vm.visibleTask())}>
        <AgentTranscriptUnavailableView
          toolsEnabled={vm.client.toolsEnabled()}
          width={vm.size.width}
          embedded={props.embedded}
          onBack={() => vm.setTranscript(false)}
        />
      </Match>

      <Match
        when={
          vm.child() && vm.transcript() && vm.visibleTask() ? {child: vm.child()!, task: vm.visibleTask()!} : undefined
        }
      >
        {data => (
          <Show when={data().child.id} keyed>
            {_id => (
              <AgentConversation
                task={data().task}
                fallbackChild={data().child}
                width={vm.size.width}
                onBack={() => vm.setTranscript(false)}
                onSwitch={vm.children().length > 1 ? vm.switchSibling : undefined}
                agentPosition={
                  vm.children().length > 0 && vm.siblingIndex() >= 0
                    ? `${vm.siblingIndex() + 1}/${vm.children().length}`
                    : undefined
                }
                message={vm.task.message()}
                onStop={() => vm.stopRun(data().child)}
              />
            )}
          </Show>
        )}
      </Match>

      <Match when={vm.inspectedType()}>
        {type => (
          <AgentTypeDetailView
            type={type()}
            errors={vm.report().errors}
            warnings={vm.report().warnings}
            width={vm.size.width}
            embedded={props.embedded}
            onClose={vm.returnToRoot}
          />
        )}
      </Match>

      <Match when={vm.child() && vm.inspectingRunSummary() ? vm.child()! : undefined}>
        {run => (
          <AgentRunSummaryView
            run={run()}
            now={vm.now()}
            width={vm.size.width}
            embedded={props.embedded}
            onOpenTranscript={() => {
              vm.setInspectingRunSummary(false);
              vm.setTranscript(true);
            }}
            onStop={vm.stopRun}
            onClose={() => vm.setInspectingRunSummary(false)}
          />
        )}
      </Match>

      <Match when={vm.child()}>
        {run => (
          <AgentRunActionsView
            run={run()}
            now={vm.now()}
            childrenCount={vm.children().length}
            siblingIndex={vm.siblingIndex()}
            message={vm.task.message()}
            width={vm.size.width}
            embedded={props.embedded}
            onSwitchSibling={vm.switchSibling}
            onOpenTranscript={() => vm.setTranscript(true)}
            onOpenSummary={() => vm.setInspectingRunSummary(true)}
            onStop={vm.stopRun}
            onBack={vm.returnToRoot}
          />
        )}
      </Match>
    </Switch>
  );
}
