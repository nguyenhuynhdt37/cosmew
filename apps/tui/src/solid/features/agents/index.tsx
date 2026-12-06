/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {createEffect, createMemo, createSignal, For, Match, Show, Switch} from 'solid-js';
import type {AgentTypeView} from '@cosmew/contracts';
import {useClient} from '../../contexts/client';
import {Box, ListPicker, TextLine} from '../../ui';
import {
  Dialog,
  PickerDialog,
  useDialogSize,
  useDialogRefresh,
  useDialogTask,
  type DialogProps,
} from '../../ui/picker-dialog';
import {typeRow, childRow} from '../../../core/features/agents/logic';
import {AgentConversation} from '../background-tasks/conversation';
import {sessionTasks} from '../../../core/features/background-tasks/tasks';

export {transcriptLines, typeRow, childRow, formatDuration, tokenTotal} from '../../../core/features/agents/logic';

export function AgentsDialog(
  props: DialogProps & {
    embedded?: boolean;
    onSubflowChange?: (locked: boolean) => void;
    onFullscreenChange?: (active: boolean) => void;
  },
) {
  const client = useClient();
  const {revision, refresh} = useDialogRefresh();
  const task = useDialogTask();
  const size = useDialogSize(props);
  const [selected, setSelected] = createSignal<string | null>(null);
  const [inspectedType, setInspectedType] = createSignal<AgentTypeView | null>(null);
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

  createEffect(() => {
    props.onSubflowChange?.(Boolean(selected() || inspectedType() || transcript()));
    props.onFullscreenChange?.(Boolean(child() && transcript() && visibleTask()));
  });

  const rootItems = () => [
    ...children().map(c => ({
      id: c.id,
      label: `${c.status} · ${c.description}`,
      description: `${c.agentType} · ${c.id.slice(0, 8)}`,
      group: 'Child runs',
    })),
    ...report().types.map(t => ({
      id: `type:${t.name}`,
      label: t.name,
      description: `${t.source === 'builtin' ? 'Built-in' : t.source} · ${t.description}`,
      keywords: typeRow(t),
      group: 'Types',
    })),
  ];

  const onRootSelect = (item: {id: string}) => {
    if (item.id.startsWith('type:')) {
      const type = report().types.find(t => `type:${t.name}` === item.id);
      if (type) setInspectedType(type);
      else task.setMessage('Agent type no longer available.');
    } else setSelected(item.id);
  };

  const rootContent = () => (
    <Box flexDirection="column" width="100%" minWidth={0}>
      <Show when={!children().length}>
        <TextLine>No child agents in this session.</TextLine>
        <TextLine>Ask Cosmew to delegate a task.</TextLine>
      </Show>
      <For each={[...report().errors, ...report().warnings]}>{d => <TextLine>{d.code}</TextLine>}</For>
      <ListPicker
        items={rootItems()}
        onSelect={onRootSelect}
        hint={
          size.width < 64 ? 'Enter details · r refresh · Esc close' : 'Enter details · r refresh · / filter · Esc close'
        }
        visibleRows={size.visibleRows}
        onTextKey={(key, query) => {
          if (key === 'r' && !query) {
            refresh();
            return true;
          }
          return false;
        }}
      />
    </Box>
  );

  return (
    <Switch
      fallback={
        <Show when={!props.embedded} fallback={rootContent()}>
          <Dialog title="Agents" width={size.width} visibleRows={size.visibleRows} message={task.message()}>
            {rootContent()}
          </Dialog>
        </Show>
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
      <Match when={inspectedType()}>
        {type => (
          <PickerDialog
            title={`Agent type · ${type().name}`}
            width={size.width}
            visibleRows={2}
            filterable={false}
            items={[{id: 'back', label: 'Back to agents'}]}
            onSelect={() => setInspectedType(null)}
            onCancel={() => setInspectedType(null)}
            hint="Enter or Esc back to agents"
          >
            <TextLine>{`Source: ${type().source === 'builtin' ? 'Built-in' : type().source}`}</TextLine>
            <TextLine>{`Tools: ${type().tools ? type().tools!.join(', ') || 'none' : 'all tools'}`}</TextLine>
            <TextLine>{type().description}</TextLine>
          </PickerDialog>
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
            onCancel={() => setSelected(null)}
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
