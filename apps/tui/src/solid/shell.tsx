/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, For, onMount, Show, onCleanup} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {BYPASS_PERMISSIONS_WARNING} from '@cosmew/contracts';
import {useStatus, useClientState, type CosmewClient} from './contexts/client';
import {InputScope} from './contexts/input-scope';
import {routeCommand} from '../ink/features/commands';
import {useFeatureDialogs} from './features/picker/shell-dialogs';
import {StartupGate, useStartupGate} from './features/startup-gate';
import {useSubmission} from './features/startup-gate/submission';
import {Plan, usePlan} from './features/plan';
import {usePermissions} from './features/permissions';
import {createKeybindings} from './contexts/keymap';
import {useOverlay} from './contexts/overlay';
import {useTerminalSize} from './contexts/terminal-size';
import {useTheme} from './contexts/theme';
import {Box, Text, TextLine, safeText, LiveDialog} from './ui';
import {ThemesDialog} from './features/themes';
import {HelpDialog} from './features/help';
import {keymapStore} from '../ink/hooks/keymap/store';
import {footerShortcutColumns} from './features/help/logic';
import {useTranscript, useDetailedTranscript} from './features/transcript';
import {TranscriptViewport} from './features/transcript/viewport';
import {Welcome} from './features/welcome';
import {ComposerFooter} from './features/status';
import {useContextMeter} from './features/context-meter';
import {Notices, useNotices} from './features/notices';
import {Diff, DiffSidePanel, useDiff, diffPanelLayout, DIFF_PANEL_RESIZE_MESSAGE} from './features/diff';

export interface SolidAppSlots {
  transcript?: JSX.Element;
  plan?: JSX.Element;
  composer?: JSX.Element;
  status?: JSX.Element;
}

export interface SolidShellProps {
  slots?: SolidAppSlots;
  client?: CosmewClient;
  initialCommand?: string;
  onExit?: () => void;
  onEdit?: (draft: string) => Promise<string | undefined>;
  /** Plan editors preserve markdown bytes; hosts may provide a distinct editor adapter. */
  onEditPlan?: (plan: string) => Promise<string | undefined>;
  planEditorLabel?: string;
  onSuspend?: () => void | Promise<void>;
  suspend?: (work: () => void | Promise<void>) => Promise<void>;
}

/** Transitional Solid composition; feature ports share the SDK snapshot and central keymap. */
export function SolidShell(props: SolidShellProps) {
  const theme = useTheme();
  const status = useStatus();
  const overlay = useOverlay();
  const terminal = useTerminalSize();
  const [draft, setDraft] = createSignal('');
  const transcript = useTranscript();
  const clientState = useClientState();
  const preferences = createMemo(() => {
    clientState.revision();
    return clientState.client.userPreferences();
  });
  const verbose = createMemo(() => preferences().verbose);
  const detail = useDetailedTranscript(verbose());
  createEffect(() => detail.setDetailed(verbose()));
  const notices = useNotices();
  const context = useContextMeter(draft);
  const [diffOpen, setDiffOpen] = createSignal(false);
  const [diffFocused, setDiffFocused] = createSignal(false);
  const diff = useDiff(() => diffOpen() || overlay.active?.id === 'diff');
  const diffLayout = () => diffPanelLayout(terminal().columns, diffOpen());
  const [shortcuts, setShortcuts] = createSignal(false);
  const [keymapRevision, refreshKeymap] = createSignal(0);
  onCleanup(keymapStore.subscribe(() => refreshKeymap(value => value + 1)));
  const shortcutColumns = () => {
    keymapRevision();
    return footerShortcutColumns(true);
  };
  const [exitPending, setExitPending] = createSignal(false);
  const [notice, setNotice] = createSignal('');
  const client = clientState.client;
  // SolidApp supplies client and owns startup. Context-only component embedding
  // leaves startup to its host; toolsEnabled never stands in for folder consent.
  const hostReady = props.client === undefined;
  const [ready, setReady] = createSignal(hostReady);
  const plan = usePlan();
  const permissions = usePermissions();
  let gateExit: (() => void) | undefined;
  const gate = () => {
    const state = useStartupGate({onReady: () => setReady(true), onExit: () => props.onExit?.()});
    gateExit = state.exit;
    return (
      <Show when={!overlay.active}>
        <StartupGate state={state} width={terminal().columns} />
      </Show>
    );
  };
  const submission = useSubmission({
    ready,
    transcript,
    notice: notices.addNotice,
    open: route => {
      dialogs.open(route);
    },
    accepted: () => {
      setDraft('');
      setExitPending(false);
    },
  });
  const dialogs = useFeatureDialogs({
    width: () => terminal().columns,
    ready,
    busy: submission.busy,
    notice: setNotice,
    command: value => {
      void command(value);
    },
    changed: () => transcript.reset(),
    cancelTurn: submission.cancel,
    edit: props.onEditPlan ?? (props.onEdit ? text => props.onEdit!(text) : undefined),
    editorLabel: props.planEditorLabel,
  });
  onMount(() => client.setUserInputAvailable(true));
  onCleanup(() => {
    client.setUserInputAvailable(false);
    for (const request of client.listPendingPermissions()) client.dismissPermissionDialog(request.approvalId);
    for (const request of client.listPendingQuestions()) client.dismissQuestion(request.questionId);
    client.revokeToolGrants();
    client.setToolsEnabled(false);
  });
  createEffect(() => {
    if (diffOpen() && terminal().columns < 110) {
      setDiffOpen(false);
      setDiffFocused(false);
      setNotice(DIFF_PANEL_RESIZE_MESSAGE);
    }
  });
  let lastInterrupt = 0;
  const command = async (value: string) => {
    setShortcuts(false);
    const raw = value.trim() === '?' ? '/help' : value;
    await routeCommand(
      {
        // The legacy command host names the concrete SDK class; it uses only its public interface.
        client: client as Parameters<typeof routeCommand>[0]['client'],
        busy: () => submission.busy() || submission.checking(),
        open: (route, args) => {
          if (route === 'diff') {
            if (terminal().columns >= 110) setDiffOpen(value => !value);
            else
              overlay.open('diff', () => (
                <Diff
                  report={diff.report()}
                  width={terminal().columns}
                  isActive
                  onRefresh={() => {
                    void diff.refresh();
                  }}
                />
              ));
          } else if (!dialogs.open(route, args)) setNotice(`The Solid shell does not yet support /${safeText(route)}.`);
        },
        notice: setNotice,
        reset: () => transcript.reset(),
        setTheme: id => theme.engine.setTheme(id),
        submit: submission.submit,
        exit: () => props.onExit?.(),
      },
      raw,
    );
  };
  onMount(() => {
    if (props.initialCommand) void command(props.initialCommand);
  });
  let dialogPress: {key: 'Ctrl-C' | 'Ctrl-D'; at: number} | undefined;
  const interrupt = (label: 'Ctrl-C' | 'Ctrl-D' = 'Ctrl-C') => {
    if (overlay.active) {
      const now = Date.now();
      if (dialogPress?.key === label && now - dialogPress.at < 1500) {
        dialogPress = undefined;
        if (overlay.active.id.startsWith('plan:')) submission.cancel();
        overlay.close();
      } else {
        dialogPress = {key: label, at: now};
        notices.addNotice(`Press ${label} again to close`);
      }
      return;
    }
    if (!ready()) {
      gateExit?.();
      return;
    }
    if (submission.busy() || submission.checking()) {
      submission.cancel();
      return;
    }
    if (detail.detailed) {
      detail.setDetailed(false);
      return;
    }
    if (draft()) {
      setDraft('');
      setExitPending(false);
      lastInterrupt = 0;
      return;
    }
    const now = Date.now();
    if (lastInterrupt && now - lastInterrupt < 800) {
      props.onExit?.();
      return;
    }
    lastInterrupt = now;
    setExitPending(true);
  };
  const runSuspended = async (work: () => void | Promise<void>) => {
    try {
      if (props.suspend) await props.suspend(work);
      else await work();
    } catch {
      setNotice('Terminal action failed; try again.');
    }
  };
  createKeybindings({
    DiffPanel: {
      'diff:focus': () => {
        if (!diffLayout().visible || overlay.active || detail.detailed) return false;
        setDiffFocused(true);
      },
      'diff:blur': () => {
        if (!diffFocused()) return false;
        setDiffFocused(false);
      },
    },
    Global: {
      'app:interrupt': () => interrupt(),
      'app:toggleTodos': () => {
        if (!overlay.active) plan.toggleTodos();
      },
      'app:toggleTranscript': () => {
        if (!overlay.active) detail.toggleDetailed();
      },
      'app:exit': () => {
        if (overlay.active || !draft()) interrupt('Ctrl-D');
      },
    },
    Chat: {
      'chat:cycleMode': () => {
        if (ready() && !overlay.active && !submission.busy() && !submission.checking()) permissions.cycleMode();
      },
      'chat:cancel': () => {
        if (overlay.active) {
          if (overlay.active.id.startsWith('plan:')) submission.cancel();
          overlay.close();
        } else if (!ready()) gateExit?.();
        else if (submission.busy() || submission.checking()) submission.cancel();
        else if (detail.detailed) detail.setDetailed(false);
        else setShortcuts(false);
      },
    },
    Select: {
      'select:cancel': () => {
        if (!overlay.active) return false;
        if (overlay.active.id.startsWith('plan:')) submission.cancel();
        overlay.close();
      },
    },
    Help: {
      'help:dismiss': () => {
        if (!shortcuts()) return false;
        setShortcuts(false);
      },
    },
  });
  createKeybindings(
    {
      Chat: {
        'chat:submit': () => {
          const value = draft();
          if (value.trim().startsWith('/') || value.trim() === '?') {
            setDraft('');
            setExitPending(false);
            void command(value);
          } else if (value.trim()) void submission.submit(value);
        },
        'chat:newline': () => {
          setDraft(value => value + '\n');
        },
        'chat:externalEditor': () => {
          if (props.onEdit)
            void runSuspended(async () => {
              const edited = await props.onEdit!(draft());
              if (edited !== undefined) setDraft(edited);
            });
        },
        'chat:suspend': () => {
          if (props.onSuspend) void runSuspended(() => props.onSuspend!());
        },
      },
    },
    {
      isActive: () => ready() && !overlay.active && !detail.detailed && !diffFocused(),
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
        if (key.backspace || key.delete) {
          setDraft(value => Array.from(value).slice(0, -1).join(''));
          return true;
        }
        if (input === '?' && !draft()) {
          setShortcuts(value => !value);
          return true;
        }
        if (input) {
          setDraft(value => (value + safeText(input)).slice(0, 65536));
          setExitPending(false);
          return true;
        }
      },
    },
  );
  return (
    <Box flexDirection="column" width={terminal().columns} height={terminal().rows}>
      <InputScope active={ready() && !overlay.active}>
        <Box flexDirection="row" flexGrow={1} minHeight={overlay.active ? 2 : 1}>
          {props.slots?.transcript ?? (
            <Box flexDirection="column" flexGrow={1} minHeight={1}>
              <Show when={overlay.active}>
                <Box height={1} flexShrink={0}>
                  <Text bold color={theme.color('accent')}>
                    Cosmew
                  </Text>
                </Box>
              </Show>
              <TranscriptViewport
                items={transcript.items}
                width={diffLayout().mainWidth}
                detailed={detail.detailed}
                isActive={!overlay.active && !diffFocused()}
                activityKeys={detail.detailed || (!draft() && !shortcuts())}
                showTurnDuration={preferences().showTurnDuration}
                model={status().selection?.modelId}
                onExitDetailed={() => detail.setDetailed(false)}
              >
                <Welcome status={status()} width={diffLayout().mainWidth} />
                <TextLine color={theme.color('foregroundMuted')}>Solid + OpenTUI · /theme · /help</TextLine>
                <Show when={status().permissionMode === 'bypassPermissions'}>
                  <TextLine color={theme.color('error')}>{BYPASS_PERMISSIONS_WARNING}</TextLine>
                </Show>
                <Notices notices={notices.notices()} width={diffLayout().mainWidth} />
              </TranscriptViewport>
            </Box>
          )}
          <Show when={diffLayout().visible}>
            <DiffSidePanel
              report={diff.report()}
              width={diffLayout().panelWidth}
              height={Math.max(1, terminal().rows - 3)}
              isActive={!overlay.active && !detail.detailed}
              focused={diffFocused()}
              onClose={() => {
                setDiffOpen(false);
                setDiffFocused(false);
              }}
              onFocus={() => setDiffFocused(true)}
              onBlur={() => setDiffFocused(false)}
              onNotice={setNotice}
              onChangeBase={base => {
                void diff.refresh(base);
              }}
            />
          </Show>
        </Box>
      </InputScope>
      {props.slots?.plan ?? (
        <Show when={submission.busy() && plan.todosVisible}>
          <Plan plan={plan.plan} width={terminal().columns} />
        </Show>
      )}
      <Show when={!hostReady}>{gate()}</Show>
      <Show
        when={ready() && !overlay.active}
        fallback={
          <Show when={overlay.active} keyed>
            {entry => (
              <LiveDialog rows={Math.max(1, terminal().rows - 2)}>
                {entry.id === 'theme' ? (
                  <ThemesDialog />
                ) : entry.id === 'help' ? (
                  <HelpDialog
                    onCommand={value => {
                      void command(value);
                    }}
                  />
                ) : typeof entry.content === 'function' ? (
                  entry.content()
                ) : (
                  entry.content
                )}
              </LiveDialog>
            )}
          </Show>
        }
      >
        <Show when={shortcuts()}>
          <Show
            when={terminal().columns >= 97}
            fallback={<For each={shortcutColumns().flat()}>{row => <TextLine>{row}</TextLine>}</For>}
          >
            <Box flexDirection="row">
              <For each={shortcutColumns()}>
                {(column, at) => (
                  <Box flexDirection="column" width={[24, 35, 34][at()]}>
                    <For each={column}>{row => <TextLine>{row}</TextLine>}</For>
                  </Box>
                )}
              </For>
            </Box>
          </Show>
        </Show>
        <Show when={notice()}>
          <TextLine color={theme.color('warning')}>{notice()}</TextLine>
        </Show>
        <Show when={!detail.detailed}>
          <InputScope active={ready() && !overlay.active}>
            {props.slots?.composer ?? <TextLine>{`❯ ${draft()}▏`}</TextLine>}
            {props.slots?.status ?? (
              <ComposerFooter
                mode={status().permissionMode}
                width={terminal().columns}
                context={{usedTokens: context().estimateTokens, modelLimitTokens: context().limitTokens ?? null}}
                message={exitPending() ? 'Press Ctrl+C again to exit' : undefined}
                transcriptHint="? for shortcuts"
              />
            )}
          </InputScope>
        </Show>
      </Show>
    </Box>
  );
}
export const Shell = SolidShell;
