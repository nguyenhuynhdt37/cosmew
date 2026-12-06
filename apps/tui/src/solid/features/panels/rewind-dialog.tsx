/** @jsxImportSource @opentui/solid */
import {usePaste} from '@opentui/solid';
import {createMemo, createSignal, For, Match, onCleanup, Show, Switch} from 'solid-js';
import type {RewindScope} from '@cosmew/sdk';
import {readClipboardText} from '../../../clipboard';
import {useClient} from '../../contexts/client';
import {useInputEnabled} from '../../contexts/input-scope';
import {createKeybindings} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTheme} from '../../contexts/theme';
import {
  backspaceUnicode,
  Box,
  DialogBody,
  DialogFrame,
  KeyHint,
  Panel,
  Text,
  TextLine,
  safeText,
  useDialogRows,
  useUiTheme,
  wrapText,
} from '../../ui';
import {OptionList} from '../../ui/option-list';
import {useDialogRefresh, useDialogSize, useDialogTask, type DialogProps} from '../../ui/picker-dialog';
import {rewindRows} from './logic';

const rewindPasteDecoder = new TextDecoder();

/** SDK owns restore policy, conflict checks, dispatcher writes and conversation forks. */
export function RewindDialog(props: DialogProps & {onCancel?: () => void}) {
  const client = useClient();
  const router = useOverlay();
  const task = useDialogTask();
  const {revision} = useDialogRefresh();
  const theme = useTheme();
  const ui = useUiTheme();
  const size = useDialogSize(props);
  const availableRows = useDialogRows();

  const checkpoints = createMemo(() => {
    revision();
    return client.checkpoints();
  });
  const rows = createMemo(() => rewindRows(checkpoints()));
  const [cursor, setCursor] = createSignal(rows().length);
  const [confirm, setConfirm] = createSignal(false);
  const [scopeCursor, setScopeCursor] = createSignal(0);
  const [summaryFocus, setSummaryFocus] = createSignal(false);
  const [instructions, setInstructions] = createSignal('');

  const max = () => rows().length;
  const at = () => Math.min(cursor(), max());
  const checkpoint = () => checkpoints()[at()];

  const scopes = createMemo<{scope: RewindScope | 'cancel'; label: string; disabled?: boolean}[]>(() => {
    const cp = checkpoint();
    return [
      {
        scope: 'both',
        label: `Restore code and conversation${cp?.restorable ? '' : ' (unavailable: no code restore)'}`,
        disabled: !cp?.restorable,
      },
      {scope: 'conversation', label: 'Restore conversation only'},
      {
        scope: 'code',
        label: `Restore code only${cp?.restorable ? '' : ' (unavailable: no code restore)'}`,
        disabled: !cp?.restorable,
      },
      {scope: 'summarize', label: 'Summarize from here'},
      {scope: 'cancel', label: 'Never mind'},
    ];
  });

  const activate = () => {
    if (task.busy()) return;
    const cp = checkpoint();
    if (!cp) {
      task.setMessage('Nothing to rewind to.');
      return;
    }
    if (!confirm()) {
      setScopeCursor(cp.restorable ? 0 : 1);
      setConfirm(true);
      return;
    }
    const choice = scopes()[scopeCursor()];
    if (!choice) return;
    if (choice.disabled) {
      task.setMessage('Code restore is unavailable for this checkpoint.');
      return;
    }
    const scope = choice.scope;
    if (scope === 'cancel') {
      router.close();
      return;
    }
    if (scope === 'summarize' && !summaryFocus()) {
      setSummaryFocus(true);
      task.setMessage('');
      return;
    }
    void task.run(async signal => {
      const result = await client.rewind(
        {checkpointId: cp.id, scope, ...(scope === 'summarize' ? {instructions: instructions()} : {})},
        signal,
      );
      if (!result.restored) {
        task.setMessage(`Restore failed${result.code ? `: ${result.code}` : '.'}`);
        return;
      }
      router.close();
    });
  };

  createKeybindings({
    MessageSelector: {
      'rewind:previous': () => {
        if (summaryFocus()) return;
        if (confirm()) setScopeCursor(n => Math.max(0, n - 1));
        else setCursor(Math.max(0, at() - 1));
      },
      'rewind:next': () => {
        if (summaryFocus()) return;
        if (confirm()) setScopeCursor(n => Math.min(scopes().length - 1, n + 1));
        else setCursor(Math.min(max(), at() + 1));
      },
      'rewind:first': () => {
        if (summaryFocus()) return;
        if (confirm()) setScopeCursor(0);
        else setCursor(0);
      },
      'rewind:last': () => {
        if (summaryFocus()) return;
        if (confirm()) setScopeCursor(scopes().length - 1);
        else setCursor(max());
      },
      'rewind:accept': activate,
      'rewind:cancel': () => {
        if (task.busy()) router.close();
        else if (summaryFocus()) setSummaryFocus(false);
        else if (confirm()) setConfirm(false);
        else if (props.onCancel) props.onCancel();
        else router.close();
      },
    },
  });

  let mounted = true;
  let readingClipboard = false;
  onCleanup(() => {
    mounted = false;
  });
  const appendInstructions = (raw: string) => {
    const clean = safeText(raw).replace(/\r\n?/g, ' ').replace(/\n/g, ' ');
    if (!clean) return;
    setInstructions(s => (s + clean).slice(0, 4000));
  };
  const summaryInputEnabled = useInputEnabled(() => summaryFocus() && !task.busy());
  usePaste(event => {
    if (!summaryInputEnabled() || event.defaultPrevented || event.propagationStopped) return;
    event.preventDefault();
    event.stopPropagation();
    appendInstructions(rewindPasteDecoder.decode(event.bytes));
  });

  createKeybindings(
    {},
    {
      onKey: (input, key) => {
        if (!summaryFocus() || task.busy() || key.eventType === 'release') return;
        if ((key.ctrl || key.super || key.meta) && input.toLowerCase() === 'v') {
          if (readingClipboard) return true;
          readingClipboard = true;
          void readClipboardText()
            .then(clipboard => {
              if (mounted && summaryInputEnabled() && clipboard) appendInstructions(clipboard);
            })
            .catch(() => undefined)
            .finally(() => {
              readingClipboard = false;
            });
          return true;
        }
        if (
          key.ctrl ||
          key.meta ||
          key.super ||
          key.escape ||
          key.return ||
          key.tab ||
          key.upArrow ||
          key.downArrow ||
          key.leftArrow ||
          key.rightArrow
        )
          return;
        if (key.backspace || key.delete) {
          setInstructions(s => backspaceUnicode(s));
          return true;
        }
        if (input) {
          appendInstructions(input);
          return true;
        }
      },
    },
  );

  const muted = () => theme.color('foregroundMuted');
  const room = () =>
    Math.max(1, Math.min(Math.floor(size.visibleRows / 2), Math.floor(((availableRows() ?? 24) - 6) / 2)));
  const first = () => Math.max(0, Math.min(at() - room() + 1, max() - room()));
  const visibleRows = createMemo(() => rows().slice(first(), first() + room()));

  const checkpointRows = () =>
    wrapText(safeText(checkpoint()?.text || checkpoint()?.prompt || ''), size.width - 2).map(line => line.trimEnd());

  return (
    <Show
      when={confirm() && !summaryFocus()}
      fallback={
        <Panel width={size.width} title="Rewind">
          <TextLine>Restore the code and/or conversation to the point before…</TextLine>
          <Switch
            fallback={
              <Box
                flexDirection="column"
                onMouseScroll={event => {
                  if (!task.busy() && !confirm() && !summaryFocus() && event.scroll) {
                    const delta = event.scroll.direction === 'up' ? -1 : 1;
                    setCursor(n => Math.max(0, Math.min(rows().length, n + delta)));
                  }
                }}
              >
                <For each={visibleRows()}>
                  {(row, index) => (
                    <Box
                      flexDirection="column"
                      onMouseDown={() => {
                        if (!task.busy()) setCursor(first() + index());
                      }}
                    >
                      <Text wrap="truncate-end" color={first() + index() === at() ? ui.color('selected') : undefined}>
                        {`${first() + index() === at() ? '❯' : ' '} ${row.prompt}`}
                      </Text>
                      <Text wrap="truncate-end" color={muted()}>{`    ${row.detail}`}</Text>
                    </Box>
                  )}
                </For>
                <Box
                  onMouseDown={() => {
                    if (!task.busy()) setCursor(max());
                  }}
                >
                  <OptionList
                    width={size.width - 4}
                    cursor={at() === max() ? 0 : -1}
                    items={[{id: 'current', label: 'Current state', numbered: false}]}
                  />
                </Box>
              </Box>
            }
          >
            <Match when={summaryFocus()}>
              <TextLine>Summarize from this checkpoint onward into a new conversation.</TextLine>
              <TextLine color={muted()}>Optional focus (leave blank for a general handoff):</TextLine>
              <TextLine>{`${instructions()}▏`}</TextLine>
            </Match>
          </Switch>
          <Show when={task.message()}>{msg => <TextLine color={theme.color('warning')}>{msg()}</TextLine>}</Show>
          <Show when={task.busy()}>
            <TextLine color={muted()}>{summaryFocus() ? 'Summarizing…' : 'Restoring…'}</TextLine>
          </Show>
          <KeyHint
            keys="Enter"
            label={summaryFocus() ? 'summarize · Esc back' : 'review restore options · Esc cancel'}
          />
        </Panel>
      }
    >
      <DialogFrame
        width={size.width}
        header={{title: 'Rewind · Restore options'}}
        subject={<TextLine bold>{checkpointRows()[0] || '(checkpoint)'}</TextLine>}
        body={
          <DialogBody>
            {checkpointRows().length > 1 ? <TextLine>{checkpointRows().slice(1).join('\n')}</TextLine> : null}
            <TextLine color={muted()}>Shell, MCP and subagent changes are not restored.</TextLine>
          </DialogBody>
        }
        options={
          <OptionList
            width={size.width - 2}
            cursor={scopeCursor()}
            onCursorChange={setScopeCursor}
            isActive={!task.busy()}
            items={scopes().map(item => ({
              id: item.scope,
              label:
                size.width < 60 && item.disabled
                  ? item.scope === 'both'
                    ? 'Code & chat (unavailable)'
                    : 'Code only (unavailable)'
                  : item.label,
              muted: item.disabled,
            }))}
          />
        }
        footer={
          <>
            {task.message() ? (
              <TextLine color={theme.color('warning')} wrap="truncate-end">
                {task.message()}
              </TextLine>
            ) : null}
            {task.busy() ? <TextLine color={muted()}>Restoring…</TextLine> : null}
            <KeyHint keys="Enter" label="select · Esc back" />
          </>
        }
      />
    </Show>
  );
}
