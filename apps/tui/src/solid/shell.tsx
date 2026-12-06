/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, on, onCleanup, Show} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {useRenderer} from '@opentui/solid';
import {type RemoteCosmewClient} from '@cosmew/sdk';
import {useStatus, useClientState, type CosmewClient} from './contexts/client';
import {InputScope} from './contexts/input-scope';
import {useFeatureDialogs} from './features/picker/shell-dialogs';
import {CommandPaletteDialog} from './features/palette';
import {useStartupGate} from './features/startup-gate';
import {useSubmission} from './features/startup-gate/submission';
import {usePlan} from './features/plan';
import {usePermissions} from './features/permissions';
import {useKeyRouter, useBindingLabel} from './contexts/keymap';
import {useOverlay} from './contexts/overlay';
import {useTerminalSize} from './contexts/terminal-size';
import {useTheme} from './contexts/theme';
import {Box} from './ui';
import {useTranscript, useDetailedTranscript, taskNotificationSummary} from './features/transcript';
import {useComposer, editorName} from './features/composer';
import {createPasteState} from './features/paste';
import {Notices, useNotices} from './features/notices';
import {useDiff, diffPanelLayout, changeReceipt} from './features/diff';
import {TaskNotifications} from '../core/features/background-tasks/notifications';
import {readClipboardImage} from '../clipboard';
import {readDroppedImages} from '../image-drop';
import {paintsCanvas} from '../theme/theme';
import {callClient, isRemoteClient} from '../client-call';
import {createExternalEditor} from './editor';
import {onSelectionCopied} from './selection-copy';
import {safeText} from './ui';
import type {TuiUpdateCheck, TuiUpdateResult} from '../types';
import {ShellOverlayLayer} from './shell/command-choice-dialog';
import {ShellComposerPane, ShellTranscriptPane} from './shell/shell-views';
import {useInlineShell} from './shell/use-inline-shell';
import {useShellCommands} from './shell/use-shell-commands';
import {useShellKeybindings} from './shell/use-shell-keybindings';
import {useShellLifecycle} from './shell/use-shell-lifecycle';
import {useShellTelemetry} from './shell/use-shell-telemetry';
import {useVerificationDrift} from './shell/use-verification-drift';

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
  /** Zero selects natural-height inline rendering. */
  rows?: number;
  onExit?: () => void;
  onEdit?: (draft: string) => Promise<string | undefined>;
  onEditPlan?: (plan: string) => Promise<string | undefined>;
  planEditorLabel?: string;
  onSuspend?: () => void | Promise<void>;
  suspend?: (work: () => void | Promise<void>) => Promise<void>;
  writeTranscript?: (text: string) => void;
  setTerminalTitle?: (title: string) => void;
  detachOnExit?: boolean;
  registerShutdown?: (shutdown: () => Promise<void>) => void;
  checkForUpdate?: (options?: {force?: boolean; signal?: AbortSignal}) => Promise<TuiUpdateCheck | null>;
  runUpdate?: (options?: {targetVersion?: string; force?: boolean; signal?: AbortSignal}) => Promise<TuiUpdateResult>;
  animateMascot?: boolean;
  registerDraft?: (read: () => string) => void;
}

/** Sole owner of turns, command tasks and shutdown; feature dialogs only mediate SDK operations. */
export function SolidShell(props: SolidShellProps) {
  const theme = useTheme();
  const status = useStatus();
  const overlay = useOverlay();
  const nativeTerminal = useTerminalSize();
  const terminal = createMemo(() => ({...nativeTerminal(), rows: props.rows ?? nativeTerminal().rows}));
  const fullscreen = () => terminal().rows > 0;
  const renderer = useRenderer();
  const previousActivityKey = useBindingLabel('Transcript', 'transcript:focusPrevious');
  const nextActivityKey = useBindingLabel('Transcript', 'transcript:focusNext');
  const toggleActivityKey = useBindingLabel('Transcript', 'transcript:toggleItem');
  const [focusedActivity, setFocusedActivity] = createSignal<string>();
  const [scrollBack, setScrollBack] = createSignal(0);
  const router = useKeyRouter();
  const state = useClientState();
  const client = state.client;

  const detail = useDetailedTranscript(false);
  const notices = useNotices(3, {subscribeSubagents: false, durationMs: 8000});
  const notifications = new TaskNotifications();
  const plan = usePlan();
  const permissions = usePermissions();
  const remote = props.detachOnExit && isRemoteClient(client) ? (client as RemoteCosmewClient) : undefined;
  const hostReady = props.client === undefined || (!!remote && remote.workspaceTrusted() && remote.toolsEnabled());
  const [ready, setReady] = createSignal(hostReady);

  const [diffOpen, setDiffOpen] = createSignal(false);
  const [diffFocused, setDiffFocused] = createSignal(false);
  const [session, setSession] = createSignal(client.status().activeSessionId ?? undefined);
  const [viewerStatus, setViewerStatus] = createSignal<string>();
  createEffect(() => {
    if (viewerStatus()) {
      const timer = setTimeout(() => setViewerStatus(undefined), 4000);
      onCleanup(() => clearTimeout(timer));
    }
  });
  const [textSelection, setTextSelection] = createSignal(false);
  const [overlayExitHint, setOverlayExitHint] = createSignal<string>();
  const diff = useDiff(() => diffOpen());
  const layout = () => diffPanelLayout(terminal().columns, diffOpen() && !detail.detailed);
  const diffHasFocus = () => diffFocused() && layout().visible && !overlay.active && !detail.detailed;

  createEffect(
    on(
      () => overlay.active?.id,
      (id, previousId) => {
        if (id && id !== previousId && detail.detailed) detail.setDetailed(false);
      },
      {defer: true},
    ),
  );

  let closing = false;
  let mounted = true;
  let autoDiffOpened = false;

  const transcript = useTranscript(
    () => Math.max(1, layout().mainWidth - 2),
    () => telemetry.syncUsageOnPublish(),
  );

  const selectionMessage = () =>
    `Text selection enabled: drag to select, ${process.platform === 'darwin' ? 'Cmd+C' : 'Ctrl+Shift+C'} to copy. ctrl+q resumes mouse scrolling.`;
  const warning = () =>
    [
      status().permissionMode === 'bypassPermissions' ? 'Bypass active · review with /permissions' : undefined,
      ready() && status().activeModel && !status().toolsEnabled
        ? 'Chat only: project tools are unavailable for this model. Choose /model or refresh model metadata.'
        : undefined,
    ]
      .filter(Boolean)
      .join('\n') || undefined;

  const telemetry = useShellTelemetry({
    client,
    status,
    revision: state.revision,
    theme,
    overlay,
    terminal,
    fullscreen,
    ready,
    detailed: () => detail.detailed,
    transcriptEmpty: () => transcript.items.length === 0,
    extraChromeRows: () => {
      const cols = Math.max(1, terminal().columns);
      const warningLines = warning() ? warning()!.split('\n').length : 0;
      const noticeLines = notices
        .notices()
        .reduce((sum, item) => sum + Math.max(1, Math.ceil(item.text.length / Math.max(1, cols - 2))), 0);
      return (
        warningLines +
        noticeLines +
        (textSelection() ? 1 : 0) +
        (status().mode !== 'chat' ? 1 : 0) +
        (status().sandbox.enabled && status().sandboxBlockedOperations > 0 ? 1 : 0)
      );
    },
    setTerminalTitle: props.setTerminalTitle,
  });
  telemetry.bindTranscriptUsage(transcript.requestPublish);

  const goalChip = createMemo(() => {
    state.revision();
    const goal = typeof client.goal === 'function' ? client.goal() : null;
    if (goal?.status === 'active') return {label: `◎ goal ${goal.turnsCompleted}/${goal.maxTurns}`, active: true};
    if (goal?.status === 'paused')
      return {label: `◎ goal paused ${goal.turnsCompleted}/${goal.maxTurns}`, active: false};
  });

  const externalEditor = createExternalEditor({suspend: props.suspend});
  const editPlan = props.onEditPlan ?? (text => externalEditor(text, true));
  const drift = useVerificationDrift({client, revision: state.revision, notices, isMounted: () => mounted});

  const reset = () => {
    drift.resetDrift();
    transcript.reset();
    notifications.reset(client.status().activeSessionId ?? undefined);
    setSession(client.status().activeSessionId ?? undefined);
    setDiffOpen(false);
    setDiffFocused(false);
    autoDiffOpened = false;
    notices.clearNotices();
  };
  const changed = () => {
    if ((client.status().activeSessionId ?? undefined) !== session()) reset();
  };

  const inlineShell = useInlineShell({
    client,
    transcript,
    notices,
    setSession,
    getComposerContent: () => composer.content,
  });

  const submission = useSubmission({
    detachOnExit: props.detachOnExit,
    settled: () => setSession(client.status().activeSessionId ?? undefined),
    ready,
    transcript,
    notice: notices.addNotice,
    open: route => dialogs.open(route),
    event: event => {
      if (event.type === 'toolResult' && changeReceipt(event.result).changes.length) {
        if (terminal().columns >= 110 && !autoDiffOpened) {
          autoDiffOpened = true;
          setDiffOpen(true);
        }
        void diff.refresh();
      }
    },
  });

  const runSuspended = async (work: () => void | Promise<void>) => {
    try {
      if (props.suspend) await props.suspend(work);
      else await work();
      return true;
    } catch {
      notices.addNotice('Terminal action failed; try again.');
      return false;
    }
  };

  const shellCommands = useShellCommands({
    client,
    theme,
    overlay,
    transcript,
    notices,
    ready,
    isClosing: () => closing,
    isMounted: () => mounted,
    isSubmissionBusy: submission.busy,
    commandBusy: () => submission.busy() || composer.busy || goalChip()?.active === true,
    shellCall: inlineShell.shellCall,
    showHero: telemetry.showHero,
    terminalColumns: () => terminal().columns,
    diffOpen,
    setDiffOpen,
    setDiffFocused,
    reset,
    submit: submission.submit,
    requestExit: () => lifecycle.requestExit(),
    editPlan,
    externalEditor,
    runSuspended,
    onEdit: props.onEdit,
    checkForUpdate: props.checkForUpdate,
    runUpdate: props.runUpdate,
    markResumeDriftNotice: drift.markResumeDriftNotice,
    openDialog: (route, args) => dialogs.open(route, args),
    closeDialog: () => dialogs.close(),
  });

  const gate = hostReady
    ? undefined
    : useStartupGate({
        detachOnExit: props.detachOnExit,
        onReady: () => {
          setReady(true);
          void callClient(client, 'setUserInputAvailable', true).catch(() => {});
        },
        onExit: () => lifecycle.requestExit(),
      });

  const dialogs = useFeatureDialogs({
    detachOnExit: props.detachOnExit,
    width: () => terminal().columns,
    ready,
    busy: submission.busy,
    notice: text => {
      drift.markResumeDriftNotice(text);
      notices.addNotice(text);
    },
    command: raw => {
      void shellCommands.command(raw);
    },
    changed,
    restoreDraft: text => composer.setDraft(createPasteState(safeText(text)), false),
    cancelTurn: submission.cancel,
    closePanel: shellCommands.closeOverlay,
    edit: editPlan,
    editorLabel: props.planEditorLabel ?? editorName({...process.env, EDITOR: process.env.EDITOR || 'vi'}),
    opened: shellCommands.recordOpened,
  });

  const editDraft = async () => {
    try {
      let edited: string | undefined;
      if (props.onEdit)
        await runSuspended(async () => {
          edited = await props.onEdit!(composer.content);
        });
      else edited = await externalEditor(composer.content);
      if (edited !== undefined) composer.setDraft(createPasteState(edited));
    } catch {
      notices.addNotice('Could not open the editor; the draft is unchanged.');
    }
  };

  const composer = useComposer({
    get transcriptItems() {
      return transcript.items.some(
        item => item.toolCalls?.length || item.parts?.some(part => part.kind === 'reasoning'),
      );
    },
    onSubmit: submission.submit,
    onCommand: shellCommands.command,
    get busy() {
      return submission.busy();
    },
    get workspaceAccess() {
      return ready();
    },
    get isActive() {
      return ready() && !overlay.active && !detail.detailed && !diffHasFocus();
    },
    get inputWidth() {
      return Math.max(1, terminal().columns - 3);
    },
    onToggleTasks: plan.toggleTodos,
    onRewind: () => shellCommands.open('rewind'),
    onEditor: () => void editDraft(),
    onSuspend: () => {
      if (props.onSuspend) void runSuspended(() => props.onSuspend!());
    },
    onSendQueuedNow: () => {
      void submission.sendQueuedNow().catch(() => notices.addNotice('Could not send queued input.'));
    },
    onRedraw: () => renderer.requestRender(),
    onOpenAgents: id => shellCommands.open('background-tasks', id),
    onOpenBackgroundTasks: id => shellCommands.open('background-tasks', id),
    onPasteFocus: () => {
      if (!ready() || !diffHasFocus()) return false;
      setDiffFocused(false);
      return true;
    },
    onReadClipboardImage: () => readClipboardImage(),
    onReadDroppedImages: readDroppedImages,
    onRemember: async content => {
      const result = await client.writeMemory({
        name: `note-${crypto.randomUUID().slice(0, 8)}`,
        description: content.replace(/\s+/g, ' ').slice(0, 300),
        type: 'feedback',
        content,
      });
      notices.addNotice(result.content);
      return result.status === 'ok';
    },
    onShellStart: inlineShell.onShellStart,
    onShellError: inlineShell.onShellError,
    onShellOutput: inlineShell.onShellOutput,
    onShellResult: inlineShell.onShellResult,
  });
  props.registerDraft?.(() => composer.content);

  onCleanup(
    onSelectionCopied(renderer, text => {
      const count = text.split('\n').length;
      if (detail.detailed) setViewerStatus(count > 1 ? `copied ${count} lines` : 'copied to clipboard');
      else composer.flash(count > 1 ? `Copied ${count} lines to clipboard` : 'Copied to clipboard', 2000);
    }),
  );

  const lifecycle = useShellLifecycle({
    client,
    remote,
    hostReady,
    initialCommand: props.initialCommand,
    detachOnExit: props.detachOnExit,
    registerShutdown: props.registerShutdown,
    onExit: props.onExit,
    checkForUpdate: props.checkForUpdate,
    renderer,
    theme,
    overlay,
    status,
    revision: state.revision,
    terminal,
    ready,
    detailDetailed: () => detail.detailed,
    transcript,
    notices,
    notifications,
    submission,
    composer,
    commands: shellCommands.commands,
    shellCall: inlineShell.shellCall,
    diffOpen,
    setDiffOpen,
    setDiffFocused,
    verification: drift.verification,
    markResumeDriftNotice: drift.markResumeDriftNotice,
    changed,
    command: shellCommands.command,
    pulseActivity: telemetry.pulseActivity,
    setActivityActive: telemetry.setActivityActive,
    setActivityTick: telemetry.setActivityTick,
    stopHeartbeat: telemetry.stopHeartbeat,
    isMounted: () => mounted,
    setMounted: value => (mounted = value),
    isClosing: () => closing,
    setClosing: value => (closing = value),
  });

  const commandBusy = () => submission.busy() || composer.busy || goalChip()?.active === true;
  const canOpenPalette = () => ready() && !closing && !overlay.active && !detail.detailed;
  const canUseHero = () => canOpenPalette() && !commandBusy();

  useShellKeybindings({
    client,
    renderer,
    overlay,
    router,
    notices,
    plan,
    permissions,
    transcript,
    composer,
    submission,
    shellCall: inlineShell.shellCall,
    commands: shellCommands.commands,
    ready,
    isClosing: () => closing,
    detailed: () => detail.detailed,
    setDetailed: detail.setDetailed,
    toggleDetailed: detail.toggleDetailed,
    diffVisible: () => layout().visible,
    diffFocused,
    setDiffFocused,
    textSelection,
    setTextSelection,
    canOpenPalette,
    openCommandPalette: () =>
      overlay.open('palette', () => (
        <CommandPaletteDialog
          width={terminal().columns}
          busy={commandBusy()}
          onClose={shellCommands.closeOverlay}
          onSelect={selected => {
            shellCommands.closeOverlay();
            void shellCommands.command(selected);
          }}
        />
      )),
    closeOverlay: shellCommands.closeOverlay,
    command: shellCommands.command,
    requestExit: lifecycle.requestExit,
    gateExit: gate?.exit,
    setOverlayExitHint,
  });

  const toastInTranscript = () => !scrollBack() && !composer.search && !props.slots?.transcript;
  const userTurnCount = createMemo(
    () => transcript.items.filter(item => item.role === 'user' && !taskNotificationSummary(item.content)).length,
  );
  const activityPhase = createMemo(() => status().phase);

  return (
    <Box
      flexDirection="column"
      width={terminal().columns}
      height={fullscreen() ? terminal().rows : undefined}
      backgroundColor={
        paintsCanvas(theme.appearance.theme, theme.engine.colorCapability) ? theme.color('background') : undefined
      }
    >
      <InputScope active={!overlay.active || detail.detailed}>
        <ShellTranscriptPane
          slot={props.slots?.transcript}
          client={client}
          theme={theme}
          overlay={overlay}
          status={status}
          terminal={terminal}
          fullscreen={fullscreen}
          ready={ready}
          detailed={() => detail.detailed}
          verbose={telemetry.appliedVerbose}
          showTurnDuration={telemetry.appliedShowTurnDuration}
          diffHasFocus={diffHasFocus}
          diffVisible={layout().visible}
          diffPanelWidth={layout().panelWidth}
          mainWidth={layout().mainWidth}
          diff={diff}
          transcript={transcript}
          composer={composer}
          notices={notices}
          gate={gate}
          viewerStatus={viewerStatus}
          setViewerStatus={setViewerStatus}
          working={submission.busy() || composer.busy}
          textSelection={textSelection}
          selectionMessage={selectionMessage}
          toastInTranscript={toastInTranscript}
          scrollBack={scrollBack}
          showHero={telemetry.showHero}
          heroRows={telemetry.heroRows}
          heroMetadata={telemetry.heroMetadata}
          canUseHero={canUseHero}
          animateMascot={() =>
            Boolean(props.animateMascot) && theme.animate && !theme.appearance.animations.reducedMotion
          }
          onActivityFocus={setFocusedActivity}
          onScrollBack={setScrollBack}
          onExitDetailed={() => detail.setDetailed(false)}
          externalEditor={externalEditor}
          suspend={props.suspend}
          runSuspended={runSuspended}
          writeTranscript={props.writeTranscript}
          onCommand={raw => void shellCommands.command(raw)}
          onPrefill={text => {
            const current = composer.draft.value;
            const next = current ? (/\s$/.test(current) ? `${current}${text}` : `${current} ${text}`) : text;
            composer.setDraft(createPasteState(next), true);
          }}
          onCycleMode={() => {
            if (!commandBusy()) void permissions.cycleMode();
          }}
          onSetDiffOpen={setDiffOpen}
          onSetDiffFocused={setDiffFocused}
        />
        {props.slots?.plan}
        <Show when={ready()}>
          <InputScope active={!overlay.active && !detail.detailed}>
            <Box
              flexDirection="column"
              flexShrink={0}
              visible={!overlay.active && !detail.detailed}
              maxHeight={overlay.active || detail.detailed ? 0 : undefined}
              overflow="hidden"
              onMouseDown={() => {
                if (diffHasFocus()) setDiffFocused(false);
              }}
            >
              <Show when={scrollBack() > 0 && !overlay.active && !detail.detailed && notices.notices().length > 0}>
                <Notices notices={notices.notices()} width={terminal().columns} />
              </Show>
              <ShellComposerPane
                theme={theme}
                status={status}
                terminal={terminal}
                fullscreen={fullscreen}
                composerSlot={props.slots?.composer}
                planSlot={props.slots?.plan}
                statusSlot={props.slots?.status}
                composer={composer}
                sessionUsage={telemetry.sessionUsage}
                toastInTranscript={toastInTranscript}
                transcriptHint={
                  focusedActivity() || scrollBack()
                    ? `${previousActivityKey()}/${nextActivityKey()} focus · ${toggleActivityKey()} toggle`
                    : undefined
                }
                warning={warning()}
                textSelection={textSelection}
                selectionMessage={selectionMessage}
                verificationChip={drift.verificationChip()}
                goalChip={goalChip()}
                activity={lifecycle.activity}
                activityTick={telemetry.activityTick}
                activityPhase={activityPhase}
                userTurnCount={userTurnCount}
                submissionBusy={submission.busy()}
                plan={plan}
              />
            </Box>
          </InputScope>
        </Show>
      </InputScope>
      <ShellOverlayLayer
        overlay={overlay}
        columns={terminal().columns}
        rows={terminal().rows > 0 ? terminal().rows : undefined}
        detailed={detail.detailed}
        hidden={detail.detailed}
        overlayExitHint={overlayExitHint()}
        textSelection={textSelection()}
        selectionMessage={selectionMessage()}
      />
    </Box>
  );
}

export const Shell = SolidShell;
