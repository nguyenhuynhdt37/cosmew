/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {createMemo, createSignal, For, Match, Show, Switch} from 'solid-js';
import {useClient} from '../../contexts/client';
import {TextLine} from '../../ui';
import {PickerDialog, useDialogSize, useDialogRefresh, useDialogTask, type DialogProps} from '../../ui/picker-dialog';
import {typeRow, childRow} from './logic';
import {AgentConversation} from '../background-tasks/conversation';
import {sessionTasks} from '../background-tasks/tasks';

export {transcriptLines, typeRow, childRow, formatDuration, tokenTotal} from './logic';

export function AgentsDialog(props: DialogProps) {
  const client = useClient();
  const {revision, refresh} = useDialogRefresh();
  const task = useDialogTask();
  const size = useDialogSize(props);
  const [selected, setSelected] = createSignal<string | null>(null);
  const [transcript, setTranscript] = createSignal(false);

  const report = createMemo(() => {
    revision();
    return client.agentTypes();
  });
  const children = createMemo(() => {
    revision();
    return client.subagents();
  });
  const child = createMemo(() => {
    const listed = children().find(c => c.id === selected());
    return listed ? (client.inspectSubagent(listed.id) ?? listed) : undefined;
  });
  const visibleTask = createMemo(() => {
    const c = child();
    return c ? sessionTasks(client).find(item => item.id === c.id) : undefined;
  });

  return (
    <Switch
      fallback={
        <PickerDialog
          title="Agents"
          width={size.width}
          visibleRows={size.visibleRows}
          message={task.message()}
          items={[
            {id: '__refresh', label: 'Refresh', group: 'Actions'},
            ...report().types.map(t => ({
              id: `type:${t.name}`,
              label: t.name,
              description: `${t.source === 'builtin' ? 'Built-in' : t.source} · ${t.description}`,
              keywords: typeRow(t),
              group: 'Types',
            })),
            ...children().map(c => ({
              id: c.id,
              label: `${c.status} · ${c.description}`,
              description: `${c.agentType} · ${c.id.slice(0, 8)}`,
              group: 'Child runs',
            })),
          ]}
          onSelect={item => {
            if (item.id === '__refresh') refresh();
            else if (item.id.startsWith('type:')) {
              const type = report().types.find(t => `type:${t.name}` === item.id);
              task.setMessage(type ? typeRow(type) : 'Agent type no longer available.');
            } else setSelected(item.id);
          }}
        >
          <Show when={!children().length}>
            <TextLine>No child agents in this session.</TextLine>
            <TextLine>Ask Cosmew to delegate a task.</TextLine>
          </Show>
          <For each={[...report().errors, ...report().warnings]}>{d => <TextLine>{d.code}</TextLine>}</For>
        </PickerDialog>
      }
    >
      <Match when={child() && transcript() && visibleTask() ? {child: child()!, task: visibleTask()!} : undefined}>
        {data => (
          <AgentConversation
            task={data().task}
            width={size.width}
            onBack={() => {
              setTranscript(false);
            }}
            message={task.message()}
            onStop={() => {
              if (data().child.status !== 'running') return;
              void task.run(async () => {
                task.setMessage(
                  (await callClient(client, 'stopSubagent', data().child.id))
                    ? 'Stopping agent…'
                    : 'Agent is not running.',
                );
                refresh();
              });
            }}
          />
        )}
      </Match>
      <Match when={child()}>
        {c => (
          <PickerDialog
            title={`Agent · ${c().id}`}
            width={size.width}
            visibleRows={3}
            message={task.message()}
            items={[
              {id: 'transcript', label: 'View transcript'},
              {id: 'stop', label: 'Stop agent', disabled: c().status !== 'running'},
              {id: 'back', label: 'Back to agents'},
            ]}
            onSelect={item => {
              if (item.id === 'back') setSelected(null);
              else if (item.id === 'transcript') setTranscript(true);
              else
                void task.run(async () => {
                  task.setMessage(
                    (await callClient(client, 'stopSubagent', c().id)) ? 'Stopping agent…' : 'Agent is not running.',
                  );
                  refresh();
                });
            }}
          >
            <TextLine>{childRow(c(), false)}</TextLine>
          </PickerDialog>
        )}
      </Match>
    </Switch>
  );
}
