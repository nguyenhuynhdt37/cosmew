/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, Match, Show, Switch} from 'solid-js';
import {lessonExplanation} from '@cosmew/contracts';
import {useClient} from '../../contexts/client';
import {useKeymap} from '../../contexts/keymap';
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

function DetailBackKey(props: {onBack: () => void}) {
  useKeymap({close: props.onBack});
  return null;
}

export function MemoryDialog(props: DialogProps) {
  const client = useClient();
  const {revision, refresh} = useDialogRefresh();
  const task = useDialogTask();
  const size = useDialogSize(props);
  const [selected, setSelected] = createSignal<string | null>(null);
  const [detail, setDetail] = createSignal<string | null>(null);
  const [deleting, setDeleting] = createSignal(false);
  const [showLessons, setShowLessons] = createSignal(false);
  const [lessonId, setLessonId] = createSignal<string>();
  const [seeEvidence, setSeeEvidence] = createSignal(false);
  const lessons = createMemo(() => {
    revision();
    return client.lessons();
  });
  const lesson = createMemo(() => lessons().find(item => item.id === lessonId()));
  const scope = (item: NonNullable<ReturnType<typeof lesson>>) =>
    item.scope.kind === 'path' ? item.scope.glob : item.scope.tool + ' · ' + item.scope.key.slice(0, 12);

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
            ...entries().map(e => ({
              id: e.name,
              label: e.name,
              description: `${e.type} · ${memoryUsage(e)} · ${e.description}${e.last_usage ? ` · ${e.last_usage}` : ''}`,
            })),
            {id: '__open', label: 'Open memory folder'},
            {id: '__lessons', label: 'Lessons', description: `${lessons().length} learned in this workspace`},
          ]}
          onSelect={item => {
            if (item.id === '__open') void task.run(() => client.openMemoryDirectory());
            else if (item.id === '__lessons') setShowLessons(true);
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
      <Match when={showLessons() && seeEvidence() && lesson()}>
        <Dialog title="Lesson evidence" width={size.width} visibleRows={size.visibleRows}>
          <Detail
            text={lesson()!.evidenceRefs.join('\n') || 'No detections recorded since reset.'}
            visibleRows={size.visibleRows}
            onBack={() => setSeeEvidence(false)}
          />
          <DetailBackKey onBack={() => setSeeEvidence(false)} />
          <TextLine>Enter back · ↑↓ scroll · Esc back</TextLine>
        </Dialog>
      </Match>
      <Match when={showLessons() && lesson()}>
        {entry => (
          <PickerDialog
            title={`Lesson · ${entry().level} · ${scope(entry())}`}
            width={size.width}
            visibleRows={size.visibleRows}
            filterable={false}
            message={task.message() || lessonExplanation(entry())}
            items={[
              {id: 'evidence', label: 'View evidence', description: `${entry().stats.detections} detections`},
              {id: 'disable', label: 'Disable lesson'},
              {id: 'delete', label: 'Delete lesson'},
              {id: 'reset', label: 'Reset lesson'},
              {id: 'back', label: 'Back to lessons'},
            ]}
            onCancel={() => {
              task.setMessage('');
              setLessonId(undefined);
            }}
            onSelect={item => {
              if (item.id === 'back') setLessonId(undefined);
              else if (item.id === 'evidence') setSeeEvidence(true);
              else {
                const id = entry().id;
                void task.run(async signal => {
                  if (item.id === 'disable') await client.disableLesson(id);
                  else if (item.id === 'delete') await client.deleteLesson(id);
                  else if (item.id === 'reset') await client.resetLesson(id);
                  if (signal.aborted) return;
                  setLessonId(undefined);
                  refresh();
                });
              }
            }}
          />
        )}
      </Match>
      <Match when={showLessons()}>
        <PickerDialog
          title="Lessons"
          width={size.width}
          visibleRows={size.visibleRows}
          message={task.message() || (!lessons().length ? 'No lessons learned in this workspace.' : '')}
          items={[
            ...lessons().map(item => ({
              id: item.id,
              label: `${item.level} · ${scope(item)}`,
              description: lessonExplanation(item),
            })),
            {id: '__back', label: 'Back to memories'},
          ]}
          onCancel={() => {
            task.setMessage('');
            setShowLessons(false);
          }}
          onSelect={item => (item.id === '__back' ? setShowLessons(false) : setLessonId(item.id))}
        />
      </Match>
      <Match when={detail() !== null}>
        <Dialog
          title={`Memory · ${selected()}`}
          width={size.width}
          visibleRows={size.visibleRows}
          message={task.message()}
        >
          <Detail text={detail()!} visibleRows={size.visibleRows} onBack={() => setDetail(null)} />
          <DetailBackKey onBack={() => setDetail(null)} />
          <TextLine>Enter back · ↑↓ scroll · Esc back</TextLine>
        </Dialog>
      </Match>
      <Match when={entry() && deleting() ? entry() : undefined}>
        {e => (
          <PickerDialog
            title="Delete memory?"
            width={size.width}
            visibleRows={size.visibleRows}
            filterable={false}
            message={task.message()}
            items={[
              {id: 'cancel', label: 'Keep memory'},
              {id: 'delete', label: `Delete ${e().name}`},
            ]}
            onCancel={() => {
              task.setMessage('');
              setDeleting(false);
            }}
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
            filterable={false}
            message={task.message()}
            items={[
              {id: 'read', label: 'Read memory'},
              {id: 'delete', label: 'Delete memory'},
              {id: 'back', label: 'Back to memories'},
            ]}
            onCancel={() => {
              task.setMessage('');
              setSelected(null);
            }}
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
