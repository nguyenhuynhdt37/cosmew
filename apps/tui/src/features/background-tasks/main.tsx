/** @jsxImportSource @opentui/solid */
import {Match, Show, Switch} from 'solid-js';
import {useClient} from '../../contexts/client';
import {useDialogRefresh} from '../../ui/dialog/picker-dialog';
import {AgentConversation} from './conversation/main';
import type {TaskDialogProps} from './types';
import {useBackgroundTasks} from './use-background-tasks';
import {TaskListView} from './views/task-list-view';
import {TaskOutputView} from './views/task-output-view';

export function BackgroundTasksDialog(props: TaskDialogProps) {
  const client = useClient();
  const {revision} = useDialogRefresh();
  const sessionKey = () => {
    revision();
    return client.activeSession()?.id ?? 'no-session';
  };
  return (
    <Show when={sessionKey()} keyed>
      {_ => <SessionTasks {...props} />}
    </Show>
  );
}

function SessionTasks(props: TaskDialogProps) {
  const state = useBackgroundTasks(props);

  return (
    <Switch fallback={<TaskListView state={state} />}>
      <Match when={state.current()?.kind === 'agent' ? state.current() : undefined}>
        {agentTask => (
          <Show when={agentTask().id} keyed>
            {id => (
              <AgentConversation
                task={agentTask()}
                width={state.size.width}
                onBack={state.back}
                backLabel={props.initialTaskId ? state.tr('Main chat', 'Cuộc trò chuyện chính') : 'Task list'}
                onSwitch={state.switchAgent}
                agentPosition={`${state.agents().findIndex(item => item.id === id) + 1}/${state.agents().length}`}
                presentation={state.getPresentation(id)}
                onPresentation={value => state.savePresentation(id, value)}
                onStop={() => state.closeTask()}
                message={state.task.message()}
              />
            )}
          </Show>
        )}
      </Match>
      <Match when={state.current()}>{item => <TaskOutputView state={state} item={item()} />}</Match>
    </Switch>
  );
}
