/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, onMount, Show} from 'solid-js';
import type {UndoPreview} from '@cosmew/sdk';
import {useClient} from '../../contexts/client';
import {createKeybindings, useBindingLabel} from '../../contexts/keymap';
import {KeyHint, Panel, TextLine, safeText} from '../../ui';
import {OptionList} from '../../ui/option-list';
import {useDialogTask} from '../../ui/picker-dialog';

export function UndoDialog(props: {width: number; onCancel(): void; onUndone(draft: string, notice?: string): void}) {
  const client = useClient();
  const task = useDialogTask();
  const [preview, setPreview] = createSignal<UndoPreview | null>();
  const [cursor, setCursor] = createSignal(0);
  const previous = useBindingLabel('MessageSelector', 'rewind:previous');
  const next = useBindingLabel('MessageSelector', 'rewind:next');
  const accept = useBindingLabel('MessageSelector', 'rewind:accept');
  const cancel = useBindingLabel('MessageSelector', 'rewind:cancel');
  const items = createMemo(() => [
    {id: 'undo', label: preview()?.canRestoreFiles ? 'Undo' : 'Undo conversation only', numbered: false},
    {id: 'cancel', label: 'Cancel', numbered: false},
  ]);

  onMount(() => {
    void task.run(async signal => {
      const result = await client.previewUndo();
      if (!signal.aborted) setPreview(result);
    });
  });

  createKeybindings({
    MessageSelector: {
      'rewind:previous': () => {
        setCursor(0);
      },
      'rewind:next': () => {
        setCursor(1);
      },
      'rewind:accept': () => {
        const current = preview();
        if (task.busy()) return;
        if (!current || cursor() === 1) {
          props.onCancel();
          return;
        }
        void task.run(async signal => {
          const result = await client.undoLast(
            {checkpointId: current.checkpointId, scope: current.canRestoreFiles ? 'both' : 'conversation'},
            signal,
          );
          if (signal.aborted) return;
          if (result.restored) props.onUndone(result.draft ?? '', result.learnedLesson?.message);
          else {
            if (['FILES_UNAVAILABLE', 'CHECKPOINT_CONFLICT', 'DENIED', 'MODE_RESTRICTED'].includes(result.code ?? '')) {
              const latest = await client.previewUndo();
              if (signal.aborted) return;
              if (latest?.checkpointId === current.checkpointId) setPreview(latest);
            }
            task.setMessage(result.message ?? 'Undo failed.');
          }
        });
      },
      'rewind:cancel': props.onCancel,
    },
  });

  const question = (current: UndoPreview) => {
    if (!current.canRestoreFiles) return 'Some file changes can’t be restored. Undo your last message only?';
    if (!current.files.length) return 'Undo your last message?';
    return `Undo your last message and the ${current.files.length} file change${current.files.length === 1 ? '' : 's'} it made?`;
  };
  const listedFiles = (files: string[]) => {
    const visible = files.slice(0, 3).map(path => safeText(path).replace(/\s+/g, ' '));
    return `files: ${visible.join(', ')}${files.length > 3 ? ', …' : ''}`;
  };
  return (
    <Panel width={props.width} title="Undo last message" ruleStyle="dialog">
      <Show when={preview()} keyed>
        {current => (
          <>
            <TextLine>{question(current)}</TextLine>
            <Show when={current.files.length}>
              <TextLine wrap="truncate-end">{listedFiles(current.files)}</TextLine>
            </Show>
          </>
        )}
      </Show>
      <Show when={task.busy()}>
        <TextLine>{preview() ? 'Undoing…' : 'Checking the last message…'}</TextLine>
      </Show>
      <Show when={task.message() || preview() === null}>
        <TextLine>{task.message() || 'Nothing to undo yet.'}</TextLine>
      </Show>
      <Show when={preview()}>
        <OptionList items={items()} cursor={cursor()} onCursorChange={setCursor} isActive={!task.busy()} />
      </Show>
      <KeyHint
        keys={preview() ? `${previous()}/${next()} · ${accept()}` : cancel()}
        label={preview() ? `confirm · ${cancel()} cancel` : 'close'}
      />
    </Panel>
  );
}
