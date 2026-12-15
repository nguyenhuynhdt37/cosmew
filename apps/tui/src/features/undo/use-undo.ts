import {createMemo, createSignal, onMount} from 'solid-js';
import type {UndoPreview} from '@cosmew/sdk';
import {useClient} from '../../contexts/client';
import {createKeybindings, useBindingLabel} from '../../contexts/keymap';
import {useTheme} from '../../contexts/theme';
import {useTranslateText} from '../../contexts/ui-language';
import {useDialogSize, useDialogTask} from '../../ui/dialog/picker-dialog';
import type {FooterActionItem} from '../../ui/layout/action-bar';
import {useUiTheme} from '../../ui/tokens/ui-theme';
import type {UndoDialogProps} from './types';

export function useUndo(props: UndoDialogProps) {
  const client = useClient();
  const tr = useTranslateText();
  const task = useDialogTask();
  const size = useDialogSize(props);
  const {color} = useTheme();
  const ui = useUiTheme();
  const [preview, setPreview] = createSignal<UndoPreview | null>();
  const [cursor, setCursor] = createSignal(0);
  const previous = useBindingLabel('MessageSelector', 'rewind:previous');
  const next = useBindingLabel('MessageSelector', 'rewind:next');
  const accept = useBindingLabel('MessageSelector', 'rewind:accept');
  const cancel = useBindingLabel('MessageSelector', 'rewind:cancel');

  const items = createMemo(() => [
    {
      id: 'undo',
      label: preview()?.canRestoreFiles
        ? tr('Undo', 'Hoàn tác')
        : tr('Undo conversation only', 'Chỉ hoàn tác cuộc trò chuyện'),
    },
    {id: 'cancel', label: tr('Cancel', 'Hủy')},
  ]);

  onMount(() => {
    void task.run(async signal => {
      const result = await client.previewUndo();
      if (!signal.aborted) setPreview(result);
    });
  });

  const confirmUndo = () => {
    const current = preview();
    if (task.busy() || !current) return;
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
        task.setMessage(result.message ?? tr('Undo failed.', 'Hoàn tác thất bại.'));
      }
    });
  };

  const acceptCurrent = () => {
    const current = preview();
    if (task.busy()) return;
    if (!current || cursor() === 1) {
      props.onCancel();
      return;
    }
    confirmUndo();
  };

  createKeybindings({
    MessageSelector: {
      'rewind:previous': () => {
        setCursor(0);
      },
      'rewind:next': () => {
        setCursor(1);
      },
      'rewind:accept': () => {
        acceptCurrent();
      },
      'rewind:cancel': () => {
        props.onCancel();
      },
    },
  });

  createKeybindings(
    {},
    {
      onKey: (input, key) => {
        if (key.eventType === 'release' || task.busy() || !preview()) return;
        if (key.ctrl || key.meta || key.super) return;
        if (input === '1') {
          setCursor(0);
          confirmUndo();
          return true;
        }
        if (input === '2') {
          setCursor(1);
          props.onCancel();
          return true;
        }
      },
    },
  );

  const question = (current: UndoPreview) => {
    if (!current.canRestoreFiles)
      return tr(
        'Some file changes can’t be restored. Undo your last message only?',
        'Không thể khôi phục một số thay đổi tệp. Chỉ hoàn tác tin nhắn cuối?',
      );
    if (!current.files.length) return tr('Undo your last message?', 'Hoàn tác tin nhắn cuối?');
    return tr(
      `Undo your last message and the ${current.files.length} file change${current.files.length === 1 ? '' : 's'} it made?`,
      `Hoàn tác tin nhắn cuối và thay đổi trên ${current.files.length} tệp?`,
    );
  };

  const innerWidth = () => Math.max(4, size.width - 2);
  const muted = () => color('foregroundMuted');
  const hasPreview = createMemo(() => Boolean(preview()));

  const footerItems = createMemo<FooterActionItem[]>(() =>
    hasPreview()
      ? [
          {id: 'move', keys: `${previous()}/${next()}`, label: ''},
          {id: 'accept', keys: accept(), label: tr('confirm', 'xác nhận'), onTrigger: acceptCurrent},
          {
            id: 'cancel',
            keys: cancel(),
            label: tr('cancel', 'hủy'),
            onTrigger: () => {
              if (!task.busy()) props.onCancel();
            },
          },
        ]
      : [
          {
            id: 'close',
            keys: cancel(),
            label: tr('close', 'đóng'),
            onTrigger: () => {
              if (!task.busy()) props.onCancel();
            },
          },
        ],
  );

  return {
    tr,
    task,
    size,
    color,
    ui,
    preview,
    cursor,
    setCursor,
    items,
    question,
    innerWidth,
    muted,
    footerItems,
  };
}
