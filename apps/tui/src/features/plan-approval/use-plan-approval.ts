import {createMemo, createSignal, mergeProps} from 'solid-js';
import {useClientState} from '../../contexts/client';
import {useKeybindings} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTheme} from '../../contexts/theme';
import {useTranslateText} from '../../contexts/ui-language';
import {callClient} from '../../platform/client-call';
import {useDialogRows} from '../../ui/dialog/dialog-layout';
import {useDialogSize, useDialogTask} from '../../ui/dialog/picker-dialog';
import {applyCursorEditKey, insertAtCursor, sliceCursorWindow, useInlinePaste} from '../../ui/input/text-cursor';
import type {FooterActionItem} from '../../ui/layout/action-bar';
import {stringCells} from '../../ui/primitives/text-layout';
import {safeText, truncateText} from '../../ui/primitives/text-line';
import {useUiTheme} from '../../ui/tokens/ui-theme';
import {FEEDBACK_MAX_LENGTH, type PlanApprovalDialogProps} from './types';

export function usePlanApproval(input: PlanApprovalDialogProps) {
  const props = mergeProps({editorLabel: '$EDITOR'}, input);
  const state = useClientState();
  const tr = useTranslateText();
  const client = state.client;
  const router = useOverlay();
  const owner = router.active?.content;
  const close = () => {
    if (router.active?.content === owner) router.close();
  };
  const task = useDialogTask();
  const size = useDialogSize(props);
  const {color} = useTheme();
  const ui = useUiTheme();
  const rows = useDialogRows();
  const compact = () => (rows() ?? 24) < 18 || size.width < 48;
  const proposal = createMemo(() => {
    state.revision();
    return client.pendingPlanApproval();
  });
  const [cursor, setCursor] = createSignal(0);
  const [feedback, setFeedback] = createSignal('');
  const [feedbackCursor, setFeedbackCursor] = createSignal(0);

  const applyFeedbackEdit = (next?: {text: string; cursor: number}) => {
    if (!next) return;
    if (next.text !== feedback() && task.message()) task.setMessage('');
    setFeedback(next.text);
    setFeedbackCursor(next.cursor);
  };

  const pasteFeedbackFromClipboard = useInlinePaste({
    active: () => !task.busy() && cursor() === 2,
    readClipboard: props.readClipboard,
    onText: raw =>
      applyFeedbackEdit(insertAtCursor({text: feedback(), cursor: feedbackCursor()}, raw, true, FEEDBACK_MAX_LENGTH)),
  });

  const submit = (choice = cursor(), approveWithFeedback = false) => {
    const current = proposal();
    if (!current || task.busy()) return;
    if (choice === 2 && !feedback().trim()) {
      setCursor(2);
      task.setMessage(tr('Tell Cosmew what to change.', 'Cho Cosmew biết cần sửa gì.'));
      return;
    }
    void task.run(async () => {
      // Chỉ xử lý đề xuất hiện hành đang hiển thị ở đây; đề xuất thay thế không thể kế thừa thao tác cũ.
      if (client.pendingPlanApproval()?.id !== current.id) return;
      await callClient(
        client,
        'resolvePlanApproval',
        choice === 0
          ? 'acceptEdits'
          : choice === 1
            ? 'manual'
            : approveWithFeedback
              ? {mode: 'acceptEdits', feedback: feedback()}
              : {feedback: feedback()},
      );
      close();
    });
  };

  const cancel = () => {
    if (task.busy()) return;
    props.onCancel();
    close();
  };

  const openPlanEditor = () => {
    const current = proposal();
    if (!current || task.busy()) return;
    if (!props.onEdit) {
      task.setMessage(
        tr('External editor is unavailable in this host.', 'Trình soạn thảo ngoài không khả dụng trên máy chủ này.'),
      );
      return;
    }
    void task.run(async () => {
      const text = await props.onEdit!(current.plan);
      if (text === undefined || text === current.plan || client.pendingPlanApproval()?.id !== current.id) return;
      await callClient(client, 'editPlanProposal', text, {id: current.id, expectedRevision: current.revision ?? 1});
      task.setMessage(
        tr('Plan updated. Review before approving.', 'Đã cập nhật kế hoạch. Hãy xem lại trước khi duyệt.'),
      );
    });
  };

  const handleCancel = () => {
    if (task.busy()) return;
    if (cursor() === 2 || feedback().length > 0) {
      setFeedback('');
      setFeedbackCursor(0);
      task.setMessage('');
      if (cursor() === 2) setCursor(1);
      return;
    }
    cancel();
  };

  useKeybindings({
    Chat: {
      'chat:externalEditor': () => {
        openPlanEditor();
      },
    },
    Confirmation: {
      'confirm:previous': () => {
        if (task.busy()) return;
        setCursor(c => Math.max(0, c - 1));
      },
      'confirm:next': () => {
        if (task.busy()) return;
        setCursor(c => Math.min(2, c + 1));
      },
      'confirm:yes': () => {
        if (task.busy()) return;
        submit();
      },
      'confirm:no': () => {
        handleCancel();
      },
      'confirm:amend': () => {
        if (task.busy()) return;
        setCursor(c => (c === 2 ? 1 : 2));
      },
      'confirm:cycleMode': () => {
        if (task.busy()) return;
        if (cursor() === 2) submit(2, true);
        else if (cursor() === 1) setCursor(0);
        else submit(0);
      },
    },
  });

  useKeybindings(
    {},
    {
      onKey: (inputKey, key) => {
        if (key.eventType === 'release' || task.busy()) return;
        if (cursor() !== 2) {
          if (!key.ctrl && !key.meta && !key.super && /^[123]$/.test(inputKey)) {
            submit(Number(inputKey) - 1);
            return true;
          }
          return;
        }
        const result = applyCursorEditKey(
          {text: feedback(), cursor: feedbackCursor()},
          inputKey,
          key,
          FEEDBACK_MAX_LENGTH,
          pasteFeedbackFromClipboard,
        );
        if (result.next) applyFeedbackEdit(result.next);
        return result.handled ? true : undefined;
      },
    },
  );

  const subjectLine = () => {
    const current = proposal();
    const rev = current?.revision ?? 1;
    const base = current?.title ? safeText(current.title) : tr("Review Cosmew's plan", 'Xem lại kế hoạch của Cosmew');
    if (rev <= 1) return base;
    const suffix = `${tr(' · Revision', ' · Bản sửa')} ${rev}`;
    return `${truncateText(base, Math.max(8, size.width - 2 - stringCells(suffix)))}${suffix}`;
  };

  const editInfo = () => {
    if (compact()) return '';
    const path = proposal()?.path;
    if (path) {
      return truncateText(safeText(path), Math.max(16, size.width - 25 - props.editorLabel.length), 'middle');
    }
    return props.onEdit ? '' : tr('Plan artifact unavailable in this host', 'Máy chủ này không cung cấp tệp kế hoạch');
  };

  const feedbackPrefix = () => tr('Feedback: ', 'Góp ý: ');
  const feedbackWidth = () => Math.max(4, size.width - 2 - stringCells(feedbackPrefix()));
  const activeFeedbackLine = () =>
    `${feedbackPrefix()}${sliceCursorWindow(feedback(), feedbackCursor(), feedbackWidth())}`;
  const previewFeedbackLine = () => `${feedbackPrefix()}${truncateText(safeText(feedback()), feedbackWidth())}`;
  const editingFeedback = createMemo(() => cursor() === 2);

  const optionItems = createMemo(() => [
    {
      id: 'acceptEdits',
      label: compact()
        ? tr('Yes, auto-accept edits', 'Có, tự duyệt sửa tệp')
        : tr('Yes, and accept edits automatically (shift+tab)', 'Có, tự duyệt sửa tệp (Shift+Tab)'),
    },
    {id: 'manual', label: tr('Yes, manually approve edits', 'Có, duyệt từng sửa đổi')},
    {id: 'feedback', label: tr('Tell Cosmew what to change', 'Góp ý để Cosmew sửa')},
  ]);

  const primaryFooterItems = createMemo<FooterActionItem[]>(() =>
    editingFeedback()
      ? [
          {id: 'submit', keys: 'Enter', label: tr('request changes', 'yêu cầu sửa'), onTrigger: () => submit()},
          {id: 'cancel', keys: 'Esc', label: tr('cancel', 'hủy'), onTrigger: handleCancel},
        ]
      : [
          {id: 'select', keys: 'Enter', label: tr('to select', 'chọn'), onTrigger: () => submit()},
          {id: 'cancel', keys: 'Esc', label: tr('to cancel', 'hủy'), onTrigger: handleCancel},
        ],
  );

  const feedbackApproveFooterItems = createMemo<FooterActionItem[]>(() => [
    {
      id: 'approve-feedback',
      keys: 'Shift+Tab',
      label: tr('approve with feedback', 'duyệt kèm góp ý'),
      onTrigger: () => submit(2, true),
    },
  ]);

  const editFooterItems = createMemo<FooterActionItem[]>(() => {
    const info = editInfo();
    return [
      {
        id: 'edit',
        keys: 'ctrl+g',
        label: `${tr('to edit in', 'sửa bằng')} ${props.editorLabel}`,
        onTrigger: props.onEdit ? openPlanEditor : undefined,
      },
      ...(info ? [{id: 'edit-info', label: info}] : []),
    ];
  });

  return {
    tr,
    task,
    size,
    color,
    ui,
    compact,
    proposal,
    cursor,
    setCursor,
    feedback,
    subjectLine,
    activeFeedbackLine,
    previewFeedbackLine,
    editingFeedback,
    optionItems,
    primaryFooterItems,
    feedbackApproveFooterItems,
    editFooterItems,
  };
}
