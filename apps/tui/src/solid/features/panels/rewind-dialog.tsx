/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, For, Match, Show, Switch} from 'solid-js';
import type {RewindScope} from '@cosmew/sdk';
import {useClient} from '../../contexts/client';
import {createKeybindings} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {
  applyCursorEditKey,
  Box,
  BreadcrumbBar,
  DialogBody,
  DialogFrame,
  insertAtCursor,
  InspectorActions,
  KeyHint,
  MasterDetailPane,
  Panel,
  canSplitMasterDetail,
  sliceCursorWindow,
  Text,
  TextLine,
  safeText,
  useDialogFullScreen,
  useDialogRows,
  useInlinePaste,
  useMasterDetailFocus,
  useUiTheme,
  wrapText,
  type InspectorActionItem,
} from '../../ui';
import {OptionList} from '../../ui/option-list';
import {useDialogRefresh, useDialogSize, useDialogTask, type DialogProps} from '../../ui/picker-dialog';
import {rewindRows} from './logic';

const SUMMARY_MAX_LENGTH = 4000;

/** SDK owns restore policy, conflict checks, dispatcher writes and conversation forks. */
export function RewindDialog(
  props: DialogProps & {onCancel?: () => void; readClipboard?: () => Promise<string | undefined>},
) {
  const client = useClient();
  const router = useOverlay();
  const task = useDialogTask();
  const {revision} = useDialogRefresh();
  const theme = useTheme();
  const ui = useUiTheme();
  const size = useDialogSize(props);
  const terminal = useTerminalSize();
  const availableRows = useDialogRows();
  const fullScreen = useDialogFullScreen();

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
  const [instructionsCursor, setInstructionsCursor] = createSignal(0);

  const max = () => rows().length;
  const at = () => Math.min(cursor(), max());
  const checkpoint = () => checkpoints()[at()];
  const currentRow = () => rows()[at()];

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

  const cancelDialog = () => {
    if (props.onCancel) props.onCancel();
    else router.close();
  };

  const activateScope = (index = scopeCursor()) => {
    if (task.busy()) return;
    const cp = checkpoint();
    if (!cp) return;
    const choice = scopes()[index];
    if (!choice) return;
    if (choice.disabled) {
      task.setMessage('Code restore is unavailable for this checkpoint.');
      return;
    }
    const scope = choice.scope;
    if (scope === 'cancel') {
      cancelDialog();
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
        task.setMessage(result.message ?? `Restore failed${result.code ? `: ${result.code}` : '.'}`);
        return;
      }
      router.close();
    });
  };

  const activate = () => {
    if (task.busy()) return;
    const cp = checkpoint();
    if (!cp) {
      task.setMessage('Nothing to rewind to.');
      return;
    }
    if (!confirm()) {
      setScopeCursor(cp.restorable ? 0 : 1);
      setInstructions('');
      setInstructionsCursor(0);
      setConfirm(true);
      return;
    }
    activateScope();
  };

  const effectiveRows = () => availableRows() ?? terminal().rows ?? 24;
  const canMainSplit = () =>
    !confirm() && !summaryFocus() && canSplitMasterDetail(Math.max(20, size.width - 4), effectiveRows(), 88, 18);
  const canConfirmSplit = () =>
    confirm() && canSplitMasterDetail(Math.max(20, size.width - 4), effectiveRows(), 88, 18);
  const backToCheckpoints = () => {
    if (task.busy()) return;
    setSummaryFocus(false);
    setConfirm(false);
    task.setMessage('');
  };

  const inspectorActions = createMemo<InspectorActionItem[]>(() =>
    checkpoint()
      ? [
          {
            id: 'review',
            label: 'Review restore options…',
            tone: 'accent',
            hint: 'Enter',
            onTrigger: activate,
          },
        ]
      : [],
  );

  const focus = useMasterDetailFocus({
    enabled: canMainSplit,
    actions: inspectorActions,
  });

  createKeybindings(
    {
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
          else if (confirm()) {
            setConfirm(false);
            task.setMessage('');
          } else cancelDialog();
        },
      },
    },
    {isActive: () => !focus.detailFocused()},
  );

  const applyInstructionsEdit = (next?: {text: string; cursor: number}) => {
    if (!next) return;
    setInstructions(next.text);
    setInstructionsCursor(next.cursor);
  };
  const pasteInstructionsFromClipboard = useInlinePaste({
    active: () => summaryFocus() && !task.busy(),
    readClipboard: props.readClipboard,
    onText: raw =>
      applyInstructionsEdit(
        insertAtCursor({text: instructions(), cursor: instructionsCursor()}, raw, true, SUMMARY_MAX_LENGTH),
      ),
  });

  createKeybindings(
    {},
    {
      onKey: (input, key) => {
        if (task.busy() || key.eventType === 'release') return;
        if (summaryFocus()) {
          const result = applyCursorEditKey(
            {text: instructions(), cursor: instructionsCursor()},
            input,
            key,
            SUMMARY_MAX_LENGTH,
            pasteInstructionsFromClipboard,
          );
          if (result.next) applyInstructionsEdit(result.next);
          return result.handled ? true : undefined;
        }
        if (confirm() && !key.ctrl && !key.meta && !key.super && /^[1-5]$/.test(input)) {
          const index = Number(input) - 1;
          setScopeCursor(index);
          activateScope(index);
          return true;
        }
      },
    },
  );

  const muted = () => theme.color('foregroundMuted');
  const compactConfirm = () => effectiveRows() < 18;
  const room = () =>
    Math.max(
      1,
      Math.min(
        fullScreen() ? Math.max(6, Math.floor((effectiveRows() - 6) / 2)) : Math.floor(size.visibleRows / 2),
        Math.floor((effectiveRows() - 6) / 2),
      ),
    );
  const first = () => Math.max(0, Math.min(at() - room() + 1, max() - room()));
  const visibleRows = createMemo(() => rows().slice(first(), first() + room()));

  const checkpointRows = () =>
    wrapText(safeText(checkpoint()?.text || checkpoint()?.prompt || ''), size.width - 2).map(line => line.trimEnd());

  const scopeItems = (optionWidth: number) =>
    scopes().map(item => ({
      id: item.scope,
      label:
        optionWidth < 56 && item.disabled
          ? item.scope === 'both'
            ? 'Code & chat (unavailable)'
            : 'Code only (unavailable)'
          : item.label,
      muted: item.disabled,
    }));

  const renderConfirmDetailCard = (detailWidth: number) => {
    const cp = checkpoint();
    const row = currentRow();
    const wrapWidth = Math.max(16, detailWidth - 2);
    const fullPrompt = safeText(cp?.text || cp?.prompt || '(checkpoint)');
    const fileLines = row?.fileLines ?? [];
    return (
      <Box flexDirection="column" width={detailWidth} minWidth={0}>
        <Text bold color={theme.color('accent')} wrap="truncate-end">
          Checkpoint details
        </Text>
        <Show when={row?.meta}>{meta => <TextLine color={muted()}>{safeText(meta())}</TextLine>}</Show>
        <Box marginTop={1} flexDirection="column" minWidth={0}>
          <For each={wrapText(fullPrompt, wrapWidth)}>{line => <TextLine>{line}</TextLine>}</For>
        </Box>
        <Box marginTop={1} flexDirection="column" minWidth={0}>
          <Show
            when={cp?.restorable}
            fallback={
              <>
                <TextLine color={theme.color('warning')}>⚠ Code restore is unavailable for this checkpoint.</TextLine>
                <TextLine color={muted()}>Conversation restore and summarize remain available.</TextLine>
              </>
            }
          >
            <TextLine color={muted()}>
              {`Affected files: ${cp?.files ?? 0}${cp?.files ? '' : ' (no workspace file changes recorded)'}`}
            </TextLine>
            <Show when={fileLines.length > 0}>
              <For each={fileLines}>
                {line => (
                  <TextLine color={muted()} wrap="truncate-end">
                    {safeText(line)}
                  </TextLine>
                )}
              </For>
            </Show>
          </Show>
        </Box>
        <Box marginTop={1} flexDirection="column" minWidth={0}>
          <TextLine color={muted()}>Shell, MCP and subagent changes are not restored.</TextLine>
        </Box>
      </Box>
    );
  };

  return (
    <Switch
      fallback={
        <Panel width={size.width} title="Rewind">
          <TextLine>Restore the code and/or conversation to the point before…</TextLine>
          <Switch
            fallback={
              <MasterDetailPane
                width={Math.max(20, size.width - 4)}
                rows={effectiveRows()}
                minSplitWidth={88}
                masterRatio={0.48}
                masterMin={42}
                focus={focus}
                actions={inspectorActions()}
                master={masterWidth => (
                  <Box
                    flexDirection="column"
                    width={masterWidth}
                    minWidth={0}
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
                          <Text
                            wrap="truncate-end"
                            color={first() + index() === at() ? ui.color('selected') : undefined}
                          >
                            {`${first() + index() === at() ? '❯' : ' '} ${row.prompt}`}
                          </Text>
                          <Text wrap="truncate-end" color={muted()}>{`    ${row.meta}`}</Text>
                        </Box>
                      )}
                    </For>
                    <Box
                      onMouseDown={() => {
                        if (!task.busy()) setCursor(max());
                      }}
                    >
                      <OptionList
                        width={masterWidth}
                        cursor={at() === max() ? 0 : -1}
                        isActive={!focus.detailFocused()}
                        items={[{id: 'current', label: 'Current state', numbered: false}]}
                      />
                    </Box>
                  </Box>
                )}
                detail={detailWidth => {
                  const cp = checkpoint();
                  if (!cp) {
                    return (
                      <Box flexDirection="column" width={detailWidth} minWidth={0}>
                        <Text bold color={theme.color('accent')}>
                          Current state
                        </Text>
                        <TextLine color={muted()}>
                          Keep working from the latest conversation and workspace state.
                        </TextLine>
                      </Box>
                    );
                  }
                  const cpLines = wrapText(safeText(cp.text || cp.prompt || ''), Math.max(16, detailWidth - 2));
                  return (
                    <Box flexDirection="column" width={detailWidth} minWidth={0}>
                      <Text bold color={theme.color('accent')}>
                        Checkpoint preview
                      </Text>
                      <Show when={currentRow()}>{r => <TextLine color={muted()}>{safeText(r().meta)}</TextLine>}</Show>
                      <Box marginTop={1} flexDirection="column" minWidth={0}>
                        <For each={cpLines.slice(0, 6)}>{line => <TextLine>{line}</TextLine>}</For>
                      </Box>
                      <Show when={(currentRow()?.fileLines.length ?? 0) > 0}>
                        <Box marginTop={1} flexDirection="column" minWidth={0}>
                          <TextLine color={muted()}>Files changed:</TextLine>
                          <For each={(currentRow()?.fileLines ?? []).slice(0, 6)}>
                            {line => <TextLine color={muted()}>{safeText(line)}</TextLine>}
                          </For>
                        </Box>
                      </Show>
                      <Box marginTop={1} flexDirection="column" minWidth={0}>
                        <TextLine color={muted()}>Shell, MCP and subagent changes are not restored.</TextLine>
                      </Box>
                      <InspectorActions
                        actions={inspectorActions()}
                        focused={focus.detailFocused()}
                        cursor={focus.actionCursor()}
                        onInvoke={idx => focus.invokeAction(idx)}
                      />
                    </Box>
                  );
                }}
              />
            }
          >
            <Match when={summaryFocus()}>
              <BreadcrumbBar
                backLabel="Checkpoints"
                current="Restore options"
                onBack={backToCheckpoints}
                isActive={!task.busy()}
                compact={size.width < 52}
              />
              <TextLine>Summarize from this checkpoint onward into a new conversation.</TextLine>
              <TextLine color={muted()}>Optional focus (leave blank for a general handoff):</TextLine>
              <TextLine wrap="truncate-end">
                {sliceCursorWindow(instructions(), instructionsCursor(), Math.max(4, size.width - 4))}
              </TextLine>
            </Match>
          </Switch>
          <Show when={task.message()}>{msg => <TextLine color={theme.color('warning')}>{msg()}</TextLine>}</Show>
          <Show when={task.busy()}>
            <TextLine color={muted()}>{summaryFocus() ? 'Summarizing…' : 'Restoring…'}</TextLine>
          </Show>
          <KeyHint
            keys={canMainSplit() && focus.detailFocused() ? '↑/↓' : 'Enter'}
            label={
              summaryFocus()
                ? 'summarize · Esc back'
                : canMainSplit() && focus.detailFocused()
                  ? 'action · Enter apply · ←/Esc back to list'
                  : 'review restore options · Esc cancel'
            }
          />
        </Panel>
      }
    >
      <Match when={canConfirmSplit()}>
        <Panel width={size.width} title="Rewind · Restore options">
          <BreadcrumbBar
            backLabel="Checkpoints"
            current="Restore options"
            onBack={backToCheckpoints}
            isActive={!task.busy()}
            compact={size.width < 52}
          />
          <MasterDetailPane
            width={Math.max(20, size.width - 4)}
            rows={effectiveRows()}
            minSplitWidth={88}
            minSplitRows={18}
            masterRatio={0.5}
            masterMin={42}
            arrowFocus={false}
            master={masterWidth => (
              <Box flexDirection="column" width={masterWidth} minWidth={0}>
                <OptionList
                  width={masterWidth}
                  cursor={scopeCursor()}
                  onCursorChange={setScopeCursor}
                  isActive={!task.busy() && !summaryFocus()}
                  items={scopeItems(masterWidth)}
                />
                <Show when={summaryFocus()}>
                  <Box marginTop={1} flexDirection="column" minWidth={0}>
                    <TextLine>Summarize from this checkpoint onward into a new conversation.</TextLine>
                    <TextLine color={muted()}>Optional focus (leave blank for a general handoff):</TextLine>
                    <TextLine wrap="truncate-end">
                      {sliceCursorWindow(instructions(), instructionsCursor(), Math.max(4, masterWidth - 2))}
                    </TextLine>
                  </Box>
                </Show>
              </Box>
            )}
            detail={renderConfirmDetailCard}
          />
          <Show when={task.message()}>
            {msg => (
              <TextLine color={theme.color('warning')} wrap="truncate-end">
                {msg()}
              </TextLine>
            )}
          </Show>
          <Show when={task.busy()}>
            <TextLine color={muted()}>{summaryFocus() ? 'Summarizing…' : 'Restoring…'}</TextLine>
          </Show>
          <KeyHint keys="Enter" label={summaryFocus() ? 'summarize · Esc back' : 'select · Esc back'} />
        </Panel>
      </Match>
      <Match when={confirm() && !summaryFocus()}>
        <DialogFrame
          width={size.width}
          header={{title: 'Rewind · Restore options'}}
          subject={
            <>
              <BreadcrumbBar
                backLabel="Checkpoints"
                current="Restore options"
                onBack={backToCheckpoints}
                isActive={!task.busy()}
                compact={size.width < 52}
              />
              <TextLine bold>{checkpointRows()[0] || '(checkpoint)'}</TextLine>
            </>
          }
          body={
            <DialogBody active={!task.busy()}>
              {checkpointRows().length > 1 ? <TextLine>{checkpointRows().slice(1).join('\n')}</TextLine> : null}
              {compactConfirm() ? (
                currentRow()?.filesSummary ? (
                  <TextLine color={muted()} wrap="truncate-end">
                    {currentRow()!.filesSummary}
                  </TextLine>
                ) : null
              ) : (
                <For each={currentRow()?.fileLines ?? []}>
                  {line => (
                    <TextLine color={muted()} wrap="truncate-end">
                      {safeText(line)}
                    </TextLine>
                  )}
                </For>
              )}
              <TextLine color={muted()}>Shell, MCP and subagent changes are not restored.</TextLine>
            </DialogBody>
          }
          options={
            <OptionList
              width={size.width - 2}
              cursor={scopeCursor()}
              onCursorChange={setScopeCursor}
              isActive={!task.busy()}
              items={scopeItems(size.width)}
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
      </Match>
    </Switch>
  );
}
