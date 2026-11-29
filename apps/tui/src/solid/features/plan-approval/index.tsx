/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {createMemo, createSignal, mergeProps} from 'solid-js';
import {useClientState} from '../../contexts/client';
import {useKeybindings} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTheme} from '../../contexts/theme';
import {
  DialogBody,
  DialogFrame,
  KeyHint,
  Markdown,
  TextLine,
  safeText,
  truncateText,
  useDialogRows,
  useUiTheme,
} from '../../ui';
import {OptionList} from '../../ui/option-list';
import {useDialogSize, useDialogTask, type DialogProps} from '../picker';

/** The host cancels the active turn on Escape; closing a view never grants permission. */
export function PlanApprovalDialog(
  input: DialogProps & {
    onCancel: () => void;
    onEdit?: (text: string) => Promise<string | undefined>;
    editorLabel?: string;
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
    props.onCancel();
    close();
  };
  useKeybindings({
    Chat: {
      'chat:externalEditor': () => {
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
      },
    },
    Confirmation: {
      'confirm:previous': () => {
        setCursor(c => Math.max(0, c - 1));
      },
      'confirm:next': () => {
        setCursor(c => Math.min(2, c + 1));
      },
      'confirm:yes': () => submit(),
      'confirm:no': cancel,
      'confirm:amend': () => {
        setCursor(c => (c === 2 ? 1 : 2));
      },
      'confirm:cycleMode': () => {
        if (cursor() === 2) submit(2, true);
        else submit(0);
      },
    },
  });
  useKeybindings(
    {},
    {
      onKey: (input, key) => {
        if (
          key.eventType === 'release' ||
          key.ctrl ||
          key.meta ||
          key.escape ||
          key.return ||
          key.tab ||
          key.upArrow ||
          key.downArrow ||
          key.leftArrow ||
          key.rightArrow
        )
          return;
        if (cursor() !== 2) {
          if (/^[123]$/.test(input)) submit(Number(input) - 1);
          return;
        }
        if (key.backspace || key.delete) setFeedback(s => Array.from(s).slice(0, -1).join(''));
        else if (input) setFeedback(s => (s + safeText(input).replace(/\n/g, ' ')).slice(0, 4000));
      },
    },
  );
  return (
    <DialogFrame
      width={size.width}
      header={{title: 'Ready to code?'}}
      accent={ui.color('rule')}
      ruleGlyph="▔"
      subject={<TextLine bold>Review Cosmew's plan</TextLine>}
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
              {id: 'acceptEdits', label: compact() ? 'Yes, auto-accept edits' : 'Yes, and accept edits automatically'},
              {id: 'manual', label: 'Yes, manually approve edits'},
              {id: 'feedback', label: 'Tell Cosmew what to change'},
            ]}
          />
          {cursor() === 2 ? <TextLine wrap="truncate-end">{`Feedback: ${feedback()}▏`}</TextLine> : null}
          {task.message() ? (
            <TextLine color={color('warning')} wrap="truncate-end">
              {task.message()}
            </TextLine>
          ) : null}
        </>
      }
      footer={
        <>
          {cursor() === 2 ? (
            <KeyHint keys="Enter" label="request changes · Esc cancel" essential />
          ) : (
            <KeyHint keys="Enter" label="to select · Esc to cancel" essential />
          )}
          {cursor() === 2 ? <KeyHint keys="Shift+Tab" label="approve with feedback" /> : null}
          <KeyHint
            keys="ctrl+g"
            label={`to edit in ${props.editorLabel}${compact() ? '' : ` · ${truncateText(safeText(proposal()?.path ?? 'Plan artifact unavailable in this host'), Math.max(16, size.width - 25 - props.editorLabel.length), 'middle')}`}`}
          />
        </>
      }
    />
  );
}
