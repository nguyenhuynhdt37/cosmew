/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, Match, Show, Switch} from 'solid-js';
import {useClient} from '../../contexts/client';
import {TextLine} from '../../ui';
import {
  Dialog,
  PickerDialog,
  Detail,
  useDialogSize,
  useDialogRefresh,
  useDialogTask,
  type DialogProps,
} from '../../ui/picker-dialog';

export function MemoryDialog(props: DialogProps) {
  const client = useClient();
  const {revision, refresh} = useDialogRefresh();
  const task = useDialogTask();
  const size = useDialogSize(props);
  const [selected, setSelected] = createSignal<string | null>(null);
  const [detail, setDetail] = createSignal<string | null>(null);
  const [deleting, setDeleting] = createSignal(false);

  const entries = createMemo(() => {
    revision();
    return client.memories();
  });
  const entry = createMemo(() => entries().find(e => e.name === selected()));
  const memoryUsage = (memory: NonNullable<ReturnType<typeof entry>>) => {
    const count = memory.usage_count;
    return count
      ? `${memory.unused ? 'unused recently · ' : ''}used ${count} ${count === 1 ? 'time' : 'times'}`
      : 'unused';
  };

  return (
    <Switch
      fallback={
        <PickerDialog
          title="Memory"
          width={size.width}
          visibleRows={size.visibleRows}
          message={task.message() || (!client.memoryDirectory() ? 'Memories disabled.' : '')}
          items={[
            {id: '__open', label: 'Open memory folder'},
            ...entries().map(e => ({
              id: e.name,
              label: e.name,
              description: `${e.type} · ${memoryUsage(e)} · ${e.description}${e.last_usage ? ` · ${e.last_usage}` : ''}`,
            })),
          ]}
          onSelect={item => {
            if (item.id === '__open') void task.run(() => client.openMemoryDirectory());
            else setSelected(item.id);
          }}
        >
          <Show when={!entries().length && client.memoryDirectory()}>
            <TextLine>No saved memories yet.</TextLine>
            <TextLine>Ask Cosmew to remember a detail.</TextLine>
          </Show>
        </PickerDialog>
      }
    >
      <Match when={detail() !== null}>
        <Dialog
          title={`Memory · ${selected()}`}
          width={size.width}
          visibleRows={size.visibleRows}
          message={task.message()}
        >
          <Detail text={detail()!} visibleRows={size.visibleRows} onBack={() => setDetail(null)} />
          <TextLine>Enter back · ↑↓ scroll · Esc close</TextLine>
        </Dialog>
      </Match>
      <Match when={entry() && deleting() ? entry() : undefined}>
        {e => (
          <PickerDialog
            title="Delete memory?"
            width={size.width}
            visibleRows={size.visibleRows}
            message={task.message()}
            items={[
              {id: 'cancel', label: 'Keep memory'},
              {id: 'delete', label: `Delete ${e().name}`},
            ]}
            onSelect={item =>
              void task.run(async signal => {
                if (item.id === 'delete') {
                  const result = await client.deleteMemory(e().name);
                  if (signal.aborted) return;
                  task.setMessage(result.content);
                  if (result.status !== 'ok') return;
                }
                setSelected(null);
                setDeleting(false);
                refresh();
              })
            }
          />
        )}
      </Match>
      <Match when={entry()}>
        {e => (
          <PickerDialog
            title={e().name}
            width={size.width}
            visibleRows={size.visibleRows}
            message={task.message()}
            items={[
              {id: 'read', label: 'Read memory'},
              {id: 'delete', label: 'Delete memory'},
              {id: 'back', label: 'Back to memories'},
            ]}
            onSelect={item => {
              if (item.id === 'delete') setDeleting(true);
              else if (item.id === 'back') setSelected(null);
              else
                void task.run(async signal => {
                  const result = await client.readMemory(e().name);
                  if (signal.aborted) return;
                  if (result.status !== 'ok') {
                    task.setMessage(result.content);
                    return;
                  }
                  setDetail(result.content);
                  refresh();
                });
            }}
          >
            <TextLine>{`${e().type} · ${memoryUsage(e())} · ${e().description}${e().last_usage ? ` · ${e().last_usage}` : ''}`}</TextLine>
          </PickerDialog>
        )}
      </Match>
    </Switch>
  );
}
