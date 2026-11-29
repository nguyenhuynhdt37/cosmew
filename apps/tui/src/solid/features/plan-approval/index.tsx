/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {createMemo, createSignal, mergeProps} from 'solid-js';
import {Box, Text} from '../../ui';
import {useClientState} from '../../contexts/client';
import {useKeybindings} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTheme} from '../../contexts/theme';
import {Markdown, Panel, Rule, TextLine, safeText, useUiTheme} from '../../ui';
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
  const proposal = createMemo(() => {
    state.revision();
    return client.pendingPlanApproval();
  });
  const [cursor, setCursor] = createSignal(0);
  const [feedback, setFeedback] = createSignal('');
  const [offset, setOffset] = createSignal(0);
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
    Select: {
      'select:pageDown': () => {
        setOffset(n => Math.min(Math.max(0, (proposal()?.plan.split('\n').length ?? 1) - 1), n + size.visibleRows));
      },
      'select:pageUp': () => {
        setOffset(n => Math.max(0, n - size.visibleRows));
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
  const muted = color('foregroundMuted');
  return (
    <Panel width={size.width} padding={1}>
      <Rule width={size.width - 2} glyph="─" color={ui.color('selected')} />
      <Text bold color={ui.color('rule')}>
        Ready to code?
      </Text>
      <TextLine>Here is Cosmew's plan:</TextLine>
      <Rule width={size.width - 2} glyph="╌" color={ui.color('planDivider')} />
      <Box
        onMouseScroll={event => {
          const scroll = event.scroll;
          if (!task.busy() && scroll)
            setOffset(n =>
              Math.max(
                0,
                Math.min(
                  Math.max(0, (proposal()?.plan.split('\n').length ?? 1) - 1),
                  n + (scroll.direction === 'up' ? -1 : 1),
                ),
              ),
            );
        }}
        flexDirection="column"
        maxHeight={size.visibleRows}
        overflow="hidden"
      >
        <Markdown
          text={proposal()?.plan.split('\n').slice(offset()).join('\n') ?? 'No plan waiting.'}
          width={size.width - 2}
        />
      </Box>
      <Rule width={size.width - 2} glyph="─" color={ui.color('selected')} />
      <TextLine>Would you like to proceed?</TextLine>
      <OptionList
        width={size.width - 2}
        cursor={cursor()}
        onCursorChange={setCursor}
        isActive={!task.busy()}
        items={[
          {id: 'acceptEdits', label: 'Yes, and accept edits automatically'},
          {id: 'manual', label: 'Yes, manually approve edits'},
          {id: 'feedback', label: 'Tell Cosmew what to change'},
        ]}
      />
      {cursor() === 2 ? <TextLine>{`Feedback: ${feedback()}▏`}</TextLine> : null}
      {cursor() === 2 ? (
        <TextLine color={muted}>Enter to request changes · Shift+Tab to approve with feedback</TextLine>
      ) : null}
      {task.message() ? <TextLine color={color('warning')}>{task.message()}</TextLine> : null}
      <TextLine color={muted}>
        {`ctrl+g to edit in ${props.editorLabel} · ${proposal()?.path ?? 'Plan artifact unavailable in this host'}`}
      </TextLine>
      <TextLine color={muted}>Enter to select · PgUp/PgDn plan · Esc to cancel</TextLine>
    </Panel>
  );
}
