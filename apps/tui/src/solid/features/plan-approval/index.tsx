/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {createMemo, createSignal, mergeProps} from 'solid-js';
import {useClientState} from '../../contexts/client';
import {useKeybindings} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTheme} from '../../contexts/theme';
import {
  ClickableFooterBar,
  DialogBody,
  DialogFrame,
  Markdown,
  TextLine,
  safeText,
  truncateText,
  useDialogRows,
  useUiTheme,
  type FooterActionItem,
} from '../../ui';
import {OptionList} from '../../ui/option-list';
import {stringCells} from '../../../core/ui/text-layout';
import {useDialogSize, useDialogTask, type DialogProps} from '../picker';
import {applyCursorEditKey, insertAtCursor, sliceCursorWindow, useInlinePaste} from '../question/text-cursor';

const FEEDBACK_MAX_LENGTH = 4000;

/** The host cancels the active turn on Escape; closing a view never grants permission. */
export function PlanApprovalDialog(
  input: DialogProps & {
    onCancel: () => void;
    onEdit?: (text: string) => Promise<string | undefined>;
    editorLabel?: string;
    readClipboard?: () => Promise<string | undefined>;
  },
) {
  const props = mergeProps({editorLabel: '$EDITOR'}, input);
  const state = useClientState();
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
      task.setMessage('Tell Cosmew what to change.');
      return;
    }
    void task.run(async () => {
      // Resolve only the live proposal rendered here; a replacement cannot inherit a stale click.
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
      task.setMessage('External editor is unavailable in this host.');
      return;
    }
    void task.run(async () => {
      const text = await props.onEdit!(current.plan);
      if (text === undefined || text === current.plan || client.pendingPlanApproval()?.id !== current.id) return;
      await callClient(client, 'editPlanProposal', text, {id: current.id, expectedRevision: current.revision ?? 1});
      task.setMessage('Plan updated. Review before approving.');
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
      'chat:externalEditor': openPlanEditor,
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
      'confirm:no': handleCancel,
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
      onKey: (input, key) => {
        if (key.eventType === 'release' || task.busy()) return;
        if (cursor() !== 2) {
          if (!key.ctrl && !key.meta && !key.super && /^[123]$/.test(input)) {
            submit(Number(input) - 1);
            return true;
          }
          return;
        }
        const result = applyCursorEditKey(
          {text: feedback(), cursor: feedbackCursor()},
          input,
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
    const base = current?.title ? safeText(current.title) : "Review Cosmew's plan";
    if (rev <= 1) return base;
    const suffix = ` · Revision ${rev}`;
    return `${truncateText(base, Math.max(8, size.width - 2 - suffix.length))}${suffix}`;
  };
  const editInfo = () => {
    if (compact()) return '';
    const path = proposal()?.path;
    if (path) {
      return truncateText(safeText(path), Math.max(16, size.width - 25 - props.editorLabel.length), 'middle');
    }
    return props.onEdit ? '' : 'Plan artifact unavailable in this host';
  };
  const editingFeedback = createMemo(() => cursor() === 2);
  const primaryFooterItems = createMemo<FooterActionItem[]>(() =>
    editingFeedback()
      ? [
          {id: 'submit', keys: 'Enter', label: 'request changes', onTrigger: () => submit()},
          {id: 'cancel', keys: 'Esc', label: 'cancel', onTrigger: handleCancel},
        ]
      : [
          {id: 'select', keys: 'Enter', label: 'to select', onTrigger: () => submit()},
          {id: 'cancel', keys: 'Esc', label: 'to cancel', onTrigger: handleCancel},
        ],
  );
  const feedbackApproveFooterItems: FooterActionItem[] = [
    {id: 'approve-feedback', keys: 'Shift+Tab', label: 'approve with feedback', onTrigger: () => submit(2, true)},
  ];
  const editFooterItems = createMemo<FooterActionItem[]>(() => {
    const info = editInfo();
    return [
      {
        id: 'edit',
        keys: 'ctrl+g',
        label: `to edit in ${props.editorLabel}`,
        onTrigger: props.onEdit ? openPlanEditor : undefined,
      },
      ...(info ? [{id: 'edit-info', label: info}] : []),
    ];
  });
  return (
    <DialogFrame
      width={size.width}
      header={{title: 'Ready to code?'}}
      accent={ui.color('rule')}
      ruleGlyph="▔"
      subject={<TextLine bold>{subjectLine()}</TextLine>}
      body={
        <DialogBody maxRows={Math.max(2, size.visibleRows + 2)} active={!task.busy()}>
          <Markdown text={proposal()?.plan ?? 'No plan waiting.'} width={size.width - 2} />
        </DialogBody>
      }
      options={
        <>
          <OptionList
            width={size.width - 2}
            cursor={cursor()}
            onCursorChange={setCursor}
            isActive={!task.busy()}
            singleLine={compact()}
            items={[
              {
                id: 'acceptEdits',
                label: compact() ? 'Yes, auto-accept edits' : 'Yes, and accept edits automatically (shift+tab)',
              },
              {id: 'manual', label: 'Yes, manually approve edits'},
              {id: 'feedback', label: 'Tell Cosmew what to change'},
            ]}
          />
          {cursor() === 2 ? (
            <TextLine wrap="truncate-end">
              {`Feedback: ${sliceCursorWindow(feedback(), feedbackCursor(), Math.max(4, size.width - 2 - stringCells('Feedback: ')))}`}
            </TextLine>
          ) : feedback().length > 0 ? (
            <TextLine color={color('foregroundMuted')} wrap="truncate-end">
              {`Feedback: ${truncateText(safeText(feedback()), Math.max(4, size.width - 2 - stringCells('Feedback: ')))}`}
            </TextLine>
          ) : null}
          {task.message() ? (
            <TextLine color={color('warning')} wrap="truncate-end">
              {task.message()}
            </TextLine>
          ) : null}
        </>
      }
      footer={
        <>
          <ClickableFooterBar isActive={!task.busy()} wrap items={primaryFooterItems()} />
          {editingFeedback() ? <ClickableFooterBar isActive={!task.busy()} items={feedbackApproveFooterItems} /> : null}
          <ClickableFooterBar isActive={!task.busy()} wrap items={editFooterItems()} />
        </>
      }
    />
  );
}
