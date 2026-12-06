/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, For, Match, onCleanup, Show, Switch} from 'solid-js';
import {lessonExplanation} from '@cosmew/contracts';
import {useClient} from '../../contexts/client';
import {useKeymap} from '../../contexts/keymap';
import {useTheme} from '../../contexts/theme';
import {Box, safeText, TextLine} from '../../ui';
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
  const theme = useTheme();
  const {revision, refresh} = useDialogRefresh();
  const task = useDialogTask();
  const size = useDialogSize(props);
  const [selected, setSelected] = createSignal<string | null>(null);
  const [detail, setDetail] = createSignal<string | null>(null);
  const [deleting, setDeleting] = createSignal(false);
  const [deletePreview, setDeletePreview] = createSignal<string | null>(null);
  const previewCache = new Map<string, string>();
  let mounted = true;
  onCleanup(() => {
    mounted = false;
  });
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
        {e => {
          const previewLines = () =>
            (deletePreview() ?? '')
              .split('\n')
              .map(line => safeText(line).trimEnd())
              .filter(Boolean)
              .slice(0, 4);
          return (
            <PickerDialog
              title="Delete memory?"
              width={size.width}
              visibleRows={size.visibleRows}
              filterable={false}
              initialItem="cancel"
              rememberSelection={false}
              message={task.message()}
              items={[
                {id: 'cancel', label: 'Keep memory'},
                {id: 'delete', label: `Delete ${e().name}`},
              ]}
              onCancel={() => {
                task.setMessage('');
                setDeletePreview(null);
                setDeleting(false);
              }}
              onSelect={item =>
                void task.run(async signal => {
                  if (item.id === 'delete') {
                    const result = await client.deleteMemory(e().name);
                    if (signal.aborted) return;
                    task.setMessage(result.content);
                    if (result.status !== 'ok') return;
                    previewCache.delete(e().name);
                  }
                  setDeletePreview(null);
                  setSelected(null);
                  setDeleting(false);
                  refresh();
                })
              }
            >
              <TextLine color={theme.color('warning')}>{`${e().name} · ${e().type} · ${memoryUsage(e())}`}</TextLine>
              <TextLine color={theme.color('foregroundMuted')}>{e().description}</TextLine>
              <Show when={previewLines().length > 0}>
                <Box flexDirection="column" minWidth={0}>
                  <For each={previewLines()}>
                    {line => (
                      <TextLine
                        color={theme.color('foregroundMuted')}
                        width={Math.max(8, size.width - 4)}
                        wrap="truncate-end"
                      >
                        {`│ ${line}`}
                      </TextLine>
                    )}
                  </For>
                </Box>
              </Show>
            </PickerDialog>
          );
        }}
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
              if (item.id === 'delete') {
                const name = e().name;
                const cached = previewCache.get(name) ?? null;
                setDeletePreview(cached);
                setDeleting(true);
                if (cached === null) {
                  void client
                    .readMemory(name)
                    .then(result => {
                      if (!mounted) return;
                      if (result.status === 'ok') {
                        previewCache.set(name, result.content);
                        if (deleting() && selected() === name) setDeletePreview(result.content);
                      }
                    })
                    .catch(() => {});
                }
              } else if (item.id === 'back') setSelected(null);
              else
                void task.run(async signal => {
                  const result = await client.readMemory(e().name);
                  if (signal.aborted) return;
                  if (result.status !== 'ok') {
                    task.setMessage(result.content);
                    return;
                  }
                  previewCache.set(e().name, result.content);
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
