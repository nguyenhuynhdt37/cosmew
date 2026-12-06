/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {createMemo, createSignal, Match, onCleanup, Show, Switch} from 'solid-js';
import {useClient} from '../../contexts/client';
import {createKeybindings, useBindingLabel} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTerminalSize} from '../../contexts/terminal-size';
import {KeyHint, TextLine} from '../../ui';
import {
  Dialog,
  PickerDialog,
  useDialogRefresh,
  useDialogSize,
  useDialogTask,
  type DialogProps,
} from '../../ui/picker-dialog';
import {TaskOutput} from './output';
import {sessionTasks, taskStatusLabel} from '../../../core/features/background-tasks/tasks';
import {AgentConversation, type AgentPresentation} from './conversation';

const marks = {running: '●', done: '✔', failed: '✘', stopped: '■'} as const;

/** Snapshot/control only: the shell remains the sole owner of SDK turns and notifications. */
export type TaskDialogProps = DialogProps & {initialTaskId?: string};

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
  const client = useClient();
  const overlay = useOverlay();
  const presentations = new Map<string, AgentPresentation>();
  const size = useDialogSize(props);
  const {revision, refresh} = useDialogRefresh();
  const task = useDialogTask();
  const terminal = useTerminalSize();
  const stopKey = useBindingLabel('Footer', 'footer:close');
  const backKey = useBindingLabel('Select', 'select:cancel');
  const followKey = useBindingLabel('Select', 'select:last');

  onCleanup(client.onBackgroundTaskEvent(() => refresh()));

  const tasks = createMemo(() => {
    revision();
    return sessionTasks(client);
  });

  const [selected, setSelected] = createSignal<string | null>(props.initialTaskId ?? null);
  const [cursor, setCursor] = createSignal(
    Math.max(
      0,
      tasks().findIndex(item => item.id === props.initialTaskId),
    ),
  );

  const current = createMemo(() => tasks().find(item => item.id === selected()));
  const highlighted = createMemo(() => {
    const list = tasks();
    return list[Math.min(cursor(), Math.max(0, list.length - 1))];
  });

  const back = () => {
    if (props.initialTaskId) overlay.close();
    else setSelected(null);
  };

  const agents = createMemo(() => tasks().filter(item => item.kind === 'agent'));
  const switchAgent = (delta: number) => {
    const list = agents();
    if (list.length < 2) return;
    const index = list.findIndex(item => item.id === selected());
    setSelected(list[(index + delta + list.length) % list.length]!.id);
  };

  const closeTask = () => {
    const target = current() ?? highlighted();
    if (!target || target.status !== 'running') return;
    void task.run(async () => {
      const stopped = target.foreground
        ? await callClient(client, 'stopSubagent', target.id)
        : await client.stopBackgroundTask(target.id);
      task.setMessage(stopped ? 'Stopping task…' : 'Task is no longer running.');
      refresh();
    });
  };

  createKeybindings({
    Select: {
      'select:cancel': () => {
        if (!selected()) return false;
        back();
      },
    },
    Footer: {
      'footer:close': closeTask,
      'footer:stop': closeTask,
    },
  });

  return (
    <Switch
      fallback={
        <PickerDialog
          title="Background tasks & agents"
          width={size.width}
          visibleRows={size.visibleRows}
          message={task.message()}
          filterable={false}
          cursor={cursor()}
          onCursorChange={setCursor}
          hint={
            tasks().length
              ? `↑/↓ move · Enter output · ${backKey()} close${highlighted()?.status === 'running' ? `\n${stopKey()} stop running task` : ''}`
              : `Enter refresh · ${backKey()} close`
          }
          items={
            tasks().length
              ? tasks().map(item => ({
                  id: item.id,
                  label: `${item.waitingForPermission ? '◷' : marks[item.status]} ${taskStatusLabel(item)} · ${item.description}`,
                  description: `${item.kind}${item.foreground ? ' · foreground' : ''} · ${item.id}`,
                }))
              : [{id: '__refresh', label: 'No background tasks', description: ''}]
          }
          onSelect={item => {
            if (item.id === '__refresh') refresh();
            else setSelected(item.id);
          }}
        >
          <Show when={!tasks().length}>
            <TextLine>Track commands and agents here.</TextLine>
            <TextLine>Ctrl+B moves a running task here.</TextLine>
          </Show>
        </PickerDialog>
      }
    >
      <Match when={current()?.kind === 'agent' ? current() : undefined}>
        {agentTask => (
          <Show when={agentTask().id} keyed>
            {id => (
              <AgentConversation
                task={agentTask()}
                width={size.width}
                onBack={back}
                backLabel={props.initialTaskId ? 'Main chat' : 'Task list'}
                onSwitch={switchAgent}
                agentPosition={`${agents().findIndex(item => item.id === id) + 1}/${agents().length}`}
                presentation={presentations.get(id)}
                onPresentation={value => {
                  presentations.delete(id);
                  presentations.set(id, value);
                  if (presentations.size > 32) presentations.delete(presentations.keys().next().value!);
                }}
                onStop={closeTask}
                message={task.message()}
              />
            )}
          </Show>
        )}
      </Match>
      <Match when={current()}>
        {item => (
          <Dialog title={item().description} width={size.width} visibleRows={size.visibleRows} message={task.message()}>
            <TextLine>{`${item().status[0]!.toUpperCase()}${item().status.slice(1)}${item().exitCode == null ? '' : ` · Exit ${item().exitCode}`}`}</TextLine>
            <Show when={item().id} keyed>
              {_ => (
                <TaskOutput
                  text={item().outputTail}
                  width={Math.max(1, size.width - 2)}
                  visibleRows={Math.max(1, Math.min(size.visibleRows, (terminal().rows || 24) - 9))}
                  onBack={back}
                />
              )}
            </Show>
            <KeyHint keys="↑/↓" label={`scroll · ${followKey()} follow latest`} />
            <KeyHint
              keys={`${backKey()}/Enter`}
              label={`back${item().status === 'running' ? ` · ${stopKey()} stop` : ''}`}
            />
          </Dialog>
        )}
      </Match>
    </Switch>
  );
}
