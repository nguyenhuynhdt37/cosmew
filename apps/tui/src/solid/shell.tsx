/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, on, onCleanup, Show} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {useRenderer} from '@opentui/solid';
import {type DisplayMode, type RemoteCosmewClient} from '@cosmew/sdk';
import {useStatus, useClientState, type CosmewClient} from './contexts/client';
import {useDisplayMode} from './contexts/display-mode';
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
import {
  ComposerView,
  useComposer,
  editorName,
  visualRows,
  type ComposerFooterAction,
  type UpdateBannerState,
} from './features/composer';
import {HomeStage} from './features/welcome';
import {createPasteState} from './features/paste';
import {Notices, useNotices} from './features/notices';
import {useDiff, diffPanelLayout, changeReceipt} from './features/diff';
import {diffStats} from '../core/ui/diff-logic';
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
import {FullscreenContextHeader, type ContextHeaderAction} from './shell/context-header';
import {computeInlineFooterHeight, useInlineScrollback} from './shell/inline-scrollback';
import {ShellComposerPane, ShellTranscriptPane} from './shell/shell-views';
import {useInlineShell} from './shell/use-inline-shell';
import {useShellCommands} from './shell/use-shell-commands';
import {useShellKeybindings} from './shell/use-shell-keybindings';
import {useShellLifecycle} from './shell/use-shell-lifecycle';
import {useShellTelemetry} from './shell/use-shell-telemetry';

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
  writeTerminal?: (sequence: string) => void;
  setTerminalTitle?: (title: string) => void;
  detachOnExit?: boolean;
  registerShutdown?: (shutdown: () => Promise<void>) => void;
  initialUpdateCheck?: TuiUpdateCheck | null;
  updateCheckDelayMs?: number;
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
  const display = useDisplayMode();
  const nativeTerminal = useTerminalSize();
  const terminal = createMemo(() => ({
    ...nativeTerminal(),
    rows: props.rows ?? nativeTerminal().rows,
    terminalRows: props.rows ?? nativeTerminal().terminalRows,
  }));
  const fullscreen = () => terminal().rows > 0;
  const renderer = useRenderer();
  const previousActivityKey = useBindingLabel('Transcript', 'transcript:focusPrevious');
  const nextActivityKey = useBindingLabel('Transcript', 'transcript:focusNext');
  const toggleActivityKey = useBindingLabel('Transcript', 'transcript:toggleItem');
  const [focusedActivity, setFocusedActivity] = createSignal<string>();
  const [scrollBack, setScrollBack] = createSignal(0);
  const [overlayNotice, setOverlayNotice] = createSignal<string | undefined>(undefined);
  createEffect(() => {
    if (!overlay.active) setOverlayNotice(undefined);
  });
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
  const [updateBanner, setUpdateBanner] = createSignal<UpdateBannerState | undefined>(
    props.initialUpdateCheck?.updateAvailable
      ? {
          kind: 'available',
          currentVersion: props.initialUpdateCheck.currentVersion,
          latestVersion: props.initialUpdateCheck.latestVersion,
        }
      : undefined,
  );
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = createSignal<string | undefined>(undefined);
  const visibleUpdateBanner = createMemo<UpdateBannerState | undefined>(() => {
    const current = updateBanner();
    if (!current) return undefined;
    if (current.kind === 'available' && dismissedUpdateVersion() === current.latestVersion) return undefined;
    return current;
  });
  const welcomeUpdateHint = createMemo(() => {
    const current = visibleUpdateBanner();
    return current?.kind === 'available'
      ? {currentVersion: current.currentVersion, latestVersion: current.latestVersion}
      : undefined;
  });
  const applyUpdateCheckResult = (result: TuiUpdateCheck | null, explicit = false) => {
    if (!result) return;
    if (result.updateAvailable) {
      const current = updateBanner();
      if (!explicit && current?.kind === 'updated') return;
      if (explicit) setDismissedUpdateVersion(undefined);
      setUpdateBanner({
        kind: 'available',
        currentVersion: result.currentVersion,
        latestVersion: result.latestVersion,
      });
      return;
    }
    if (updateBanner()?.kind === 'available') {
      setUpdateBanner(undefined);
    }
  };
  const applyUpdateRunResult = (result: TuiUpdateResult) => {
    if (result.status === 'updated' && result.targetVersion) {
      setDismissedUpdateVersion(undefined);
      setUpdateBanner({kind: 'updated', version: result.targetVersion});
    } else if (result.status === 'scheduled') {
      setDismissedUpdateVersion(result.targetVersion);
      setUpdateBanner(undefined);
    } else if (result.status === 'up-to-date' && updateBanner()?.kind === 'available') {
      setUpdateBanner(undefined);
    }
  };
  const dismissUpdateBanner = () => {
    const current = updateBanner();
    if (!current) return;
    if (current.kind === 'available') setDismissedUpdateVersion(current.latestVersion);
    else setUpdateBanner(undefined);
  };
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
  const layout = () => diffPanelLayout(terminal().columns, diffOpen() && !detail.detailed && !display.inlineActive());
  const diffHasFocus = () => diffFocused() && layout().visible && !overlay.active && !detail.detailed;
  const [trackedChanges, setTrackedChanges] = createSignal({files: 0, additions: 0, deletions: 0});
  const trackedChangePaths = new Set<string>();
  const headerDiffSummary = createMemo(() => {
    const report = diff.report();
    if (report.files.length > 0) {
      return {files: report.files.length, additions: report.totalAdditions, deletions: report.totalDeletions};
    }
    return trackedChanges();
  });

  const applyDisplayMode = async (mode: DisplayMode, persist = true) => {
    if (mode === 'inline') {
      setDiffOpen(false);
      setDiffFocused(false);
      setTextSelection(false);
      display.syncMousePolicy(false);
    }
    display.setDisplayMode(mode);
    if (persist) {
      await callClient(client, 'updateUserPreferences', {displayMode: mode}).catch(() => {});
    }
  };
  const toggleDisplayMode = () => {
    const next: DisplayMode = display.displayMode() === 'inline' ? 'fullscreen' : 'inline';
    void applyDisplayMode(next, true).then(() => {
      notices.addNotice(
        next === 'inline'
          ? 'Switched to Inline mode (native terminal scrollback · Alt+V to switch back).'
          : 'Switched to Fullscreen workspace (Alt+V to switch back).',
      );
    });
  };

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
    inlineActive: display.inlineActive,
    onDisplayModePreferenceChange: mode => {
      void applyDisplayMode(mode, false);
    },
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
        (status().sandbox.enabled && status().sandboxBlockedOperations > 0 ? 1 : 0) +
        (visibleUpdateBanner() ? 1 : 0)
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

  const inlineScrollback = useInlineScrollback({
    items: () => transcript.items,
    ready,
    theme,
    status,
    heroMetadata: telemetry.heroMetadata,
    updateAvailable: welcomeUpdateHint,
    verbose: telemetry.appliedVerbose,
    showTurnDuration: telemetry.appliedShowTurnDuration,
    model: () => status().selection?.modelId,
    columns: () => terminal().columns,
    terminalRows: () => terminal().terminalRows,
  });

  createEffect(() => {
    display.setTemporaryFullscreen(Boolean(overlay.active?.fullScreen || detail.detailed));
  });

  const reset = () => {
    transcript.reset();
    notifications.reset(client.status().activeSessionId ?? undefined);
    setSession(client.status().activeSessionId ?? undefined);
    setDiffOpen(false);
    setDiffFocused(false);
    autoDiffOpened = false;
    trackedChangePaths.clear();
    setTrackedChanges({files: 0, additions: 0, deletions: 0});
    notices.clearNotices();
    inlineScrollback.resetForReplay();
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
    notice: text => {
      notices.addNotice(text);
      if (!overlay.active) setOverlayNotice(text);
    },
    open: route => dialogs.open(route),
    event: event => {
      if (event.type === 'toolResult') {
        const receipt = changeReceipt(event.result);
        if (receipt.changes.length) {
          let added = 0;
          let removed = 0;
          for (const change of receipt.changes) {
            if (change.path) trackedChangePaths.add(change.path);
            const stats = diffStats(change.diff);
            added += stats.added;
            removed += stats.removed;
          }
          setTrackedChanges(prev => ({
            files: trackedChangePaths.size,
            additions: prev.additions + added,
            deletions: prev.deletions + removed,
          }));
          if (!display.inlineActive() && terminal().columns >= 110 && !autoDiffOpened) {
            autoDiffOpened = true;
            setDiffOpen(true);
          }
          void diff.refresh();
        }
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
    displayMode: display.displayMode,
    setDisplayMode: mode => applyDisplayMode(mode, true),
    inlineActive: display.inlineActive,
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
    writeTerminal: props.writeTerminal,
    checkForUpdate: props.checkForUpdate,
    runUpdate: props.runUpdate,
    onUpdateCheckResult: result => applyUpdateCheckResult(result, true),
    onUpdateRunResult: applyUpdateRunResult,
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
    notice: text => notices.addNotice(text),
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

  const homeStageWidth = () => Math.max(64, Math.min(terminal().columns - 4, 92));
  const isHomeStageBase = createMemo(
    () =>
      fullscreen() &&
      !display.inlineActive() &&
      !props.slots?.transcript &&
      !props.slots?.composer &&
      !props.slots?.plan &&
      !props.slots?.status &&
      ready() &&
      telemetry.showHero() &&
      !overlay.active &&
      !detail.detailed &&
      !layout().visible &&
      !submission.busy() &&
      !inlineShell.shellCall() &&
      terminal().columns >= 88 &&
      terminal().rows >= 26,
  );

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
      return Math.max(1, isHomeStageBase() ? homeStageWidth() - 4 : terminal().columns - 3);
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
    updateCheckDelayMs: props.updateCheckDelayMs,
    onUpdateCheck: result => applyUpdateCheckResult(result, false),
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
  const homeStageActive = createMemo(
    () =>
      isHomeStageBase() &&
      !composer.search &&
      !composer.shortcuts &&
      !composer.busy &&
      composer.tasks.length === 0 &&
      status().mode === 'chat',
  );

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
    inlineActive: display.inlineActive,
    onSyncMousePolicy: selected => display.syncMousePolicy(selected),
    onToggleDisplayMode: toggleDisplayMode,
    canOpenPalette,
    openCommandPalette: () =>
      overlay.open(
        'palette',
        () => (
          <CommandPaletteDialog
            width={terminal().columns}
            busy={commandBusy()}
            onClose={shellCommands.closeOverlay}
            onSelect={selected => {
              shellCommands.closeOverlay();
              void shellCommands.command(selected);
            }}
          />
        ),
        {fullScreen: true},
      ),
    closeOverlay: shellCommands.closeOverlay,
    command: shellCommands.command,
    requestExit: lifecycle.requestExit,
    gateExit: gate?.exit,
    setOverlayExitHint,
  });

  const toastInTranscript = () => !scrollBack() && !composer.search && !props.slots?.transcript;
  createEffect(() => {
    if (!display.inlineActive()) return;
    const cols = Math.max(1, terminal().columns);
    const termRows = Math.max(8, terminal().terminalRows);
    const maxEditorRows = termRows < 16 ? 1 : 6;
    const editorRows = visualRows(composer.draft.value, Math.max(1, cols - 3)).length;
    const bannerRows =
      (warning() ? warning()!.split('\n').length : 0) +
      (status().mode !== 'chat' ? 1 : 0) +
      (status().sandbox.enabled && status().sandboxBlockedOperations > 0 ? 1 : 0) +
      (visibleUpdateBanner() ? 1 : 0) +
      (status().sessionTitle ? 1 : 0);
    const noticeRows = notices.notices().length + (toastInTranscript() && !composer.exitKey && composer.toast ? 1 : 0);
    const height = computeInlineFooterHeight({
      terminalRows: termRows,
      ready: ready(),
      hasInContextOverlay: Boolean(overlay.active && !overlay.active.fullScreen && !detail.detailed),
      overlayId: overlay.active?.id,
      liveItemCount: inlineScrollback.liveItems().length,
      working: submission.busy() || composer.busy || Boolean(inlineShell.shellCall()),
      composerVisualRows: editorRows,
      composerMaxRows: maxEditorRows,
      autocompleteItems: composer.items.length,
      hasShortcuts: composer.shortcuts,
      hasSearch: Boolean(composer.search),
      hasPlan: !props.slots?.plan && plan.todosVisible && (plan.plan?.items.length ?? 0) > 0,
      planSteps: plan.plan?.items.length ?? 0,
      queuedCount: composer.queued.length,
      bannerRows,
      noticeRows,
    });
    display.setFooterHeight(height);
  });

  const showContextHeader = createMemo(
    () =>
      fullscreen() &&
      !display.inlineActive() &&
      !props.slots?.transcript &&
      ready() &&
      !telemetry.showHero() &&
      !overlay.active &&
      !detail.detailed &&
      terminal().rows >= 18,
  );
  const handleHeaderAction = (action: ContextHeaderAction) => {
    if (!ready() || closing || overlay.active || detail.detailed) return;
    if (diffHasFocus()) setDiffFocused(false);
    switch (action) {
      case 'sessions':
        void shellCommands.command('/resume');
        break;
      case 'diff':
        void shellCommands.command('/diff');
        break;
      case 'tasks':
        void shellCommands.command('/tasks');
        break;
      case 'view':
        void shellCommands.command('/view');
        break;
    }
  };

  const userTurnCount = createMemo(
    () => transcript.items.filter(item => item.role === 'user' && !taskNotificationSummary(item.content)).length,
  );
  const activityPhase = createMemo(() => status().phase);
  const runChromeCommand = (raw: string) => {
    if (!ready() || closing || overlay.active || detail.detailed) return;
    if (diffHasFocus()) setDiffFocused(false);
    void shellCommands.command(raw);
  };
  const handleFooterAction = (action: ComposerFooterAction) => {
    if (!ready() || closing || overlay.active || detail.detailed) return;
    if (diffHasFocus()) setDiffFocused(false);
    switch (action) {
      case 'interrupt':
        if (inlineShell.shellCall()) composer.interrupt();
        else submission.cancel();
        break;
      case 'mode':
      case 'cycleMode':
        if (status().permissionMode === 'bypassPermissions') void shellCommands.command('/permissions');
        else if (!commandBusy()) void permissions.cycleMode();
        break;
      case 'model':
        void shellCommands.command('/model');
        break;
      case 'effort':
      case 'effortCommand':
        void shellCommands.command('/effort');
        break;
      case 'fast':
        void shellCommands.command('/fast');
        break;
      case 'usage':
      case 'compact':
        void shellCommands.command('/usage');
        break;
      case 'tasks':
        void shellCommands.command('/tasks');
        break;
      case 'goal':
        void shellCommands.command('/goal');
        break;
      case 'transcript':
        transcript.sync();
        detail.setDetailed(true);
        break;
      case 'help':
        void shellCommands.command('/help');
        break;
      case 'displayMode':
        void shellCommands.command('/view');
        break;
    }
  };
  const handleWarningClick = () => {
    const current = warning();
    if (!current) return;
    if (current.includes('/permissions')) runChromeCommand('/permissions');
    else if (current.includes('/model')) runChromeCommand('/model');
  };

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
        <Show
          when={homeStageActive()}
          fallback={
            <>
              <Show when={showContextHeader()}>
                <FullscreenContextHeader
                  workspace={status().workspace}
                  sessionTitle={status().sessionTitle ?? undefined}
                  diffFiles={headerDiffSummary().files}
                  diffAdditions={headerDiffSummary().additions}
                  diffDeletions={headerDiffSummary().deletions}
                  diffOpen={diffOpen()}
                  runningTasks={Math.max(composer.tasks.length, composer.backgroundShells)}
                  taskBreakdown={composer.taskBreakdown}
                  displayMode={display.displayMode()}
                  width={terminal().columns}
                  onAction={handleHeaderAction}
                />
              </Show>
              <ShellTranscriptPane
                slot={props.slots?.transcript}
                client={client}
                theme={theme}
                overlay={overlay}
                status={status}
                terminal={terminal}
                fullscreen={fullscreen}
                displayMode={display.displayMode}
                inlineScrollbackActive={inlineScrollback.scrollbackActive}
                liveItems={inlineScrollback.liveItems}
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
                updateAvailable={welcomeUpdateHint}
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
                    <Show
                      when={scrollBack() > 0 && !overlay.active && !detail.detailed && notices.notices().length > 0}
                    >
                      <Notices notices={notices.notices()} width={terminal().columns} />
                    </Show>
                    <ShellComposerPane
                      theme={theme}
                      status={status}
                      terminal={terminal}
                      fullscreen={fullscreen}
                      displayMode={display.displayMode}
                      hideSessionTitle={showContextHeader}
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
                      updateBanner={visibleUpdateBanner()}
                      textSelection={textSelection}
                      selectionMessage={selectionMessage}
                      goalChip={goalChip()}
                      activity={lifecycle.activity}
                      activityTick={telemetry.activityTick}
                      activityPhase={activityPhase}
                      userTurnCount={userTurnCount}
                      submissionBusy={submission.busy()}
                      plan={plan}
                      onFooterAction={handleFooterAction}
                      onSandboxClick={() => runChromeCommand('/sandbox')}
                      onSessionModeClick={() => runChromeCommand('/permissions')}
                      onWarningClick={handleWarningClick}
                      onUpdateClick={() => {
                        if (!commandBusy()) runChromeCommand('/update');
                      }}
                      onUpdateDismiss={dismissUpdateBanner}
                    />
                  </Box>
                </InputScope>
              </Show>
            </>
          }
        >
          <HomeStage
            status={status()}
            width={terminal().columns}
            rows={terminal().rows}
            stageWidth={homeStageWidth()}
            displayMode={display.displayMode()}
            updateAvailable={welcomeUpdateHint()}
            recentSessions={telemetry.heroMetadata()?.recentSessions}
            skillCount={telemetry.heroMetadata()?.skillCount}
            mcpConnected={telemetry.heroMetadata()?.mcpConnected}
            mcpTotal={telemetry.heroMetadata()?.mcpTotal}
            animateMascot={Boolean(props.animateMascot) && theme.animate && !theme.appearance.animations.reducedMotion}
            autocompleteOpen={composer.items.length > 0}
            notices={notices.notices()}
            toast={!composer.exitKey && composer.toast ? composer.toast : undefined}
            warning={warning()}
            exitKey={composer.exitKey}
            textSelection={textSelection()}
            selectionMessage={selectionMessage()}
            sandboxBlockedOperations={status().sandboxBlockedOperations}
            goalChip={goalChip()}
            onCommand={canUseHero() ? raw => void shellCommands.command(raw) : undefined}
            onResumeSession={canUseHero() ? sessionId => void shellCommands.command(`/resume ${sessionId}`) : undefined}
            onPrefill={
              canUseHero()
                ? text => {
                    const current = composer.draft.value;
                    const next = current ? (/\s$/.test(current) ? `${current}${text}` : `${current} ${text}`) : text;
                    composer.setDraft(createPasteState(next), true);
                  }
                : undefined
            }
            onCycleMode={
              canUseHero()
                ? () => {
                    if (status().permissionMode === 'bypassPermissions') void shellCommands.command('/permissions');
                    else if (!commandBusy()) void permissions.cycleMode();
                  }
                : undefined
            }
            onWarningClick={handleWarningClick}
            onSandboxClick={() => runChromeCommand('/sandbox')}
            onGoalClick={() => handleFooterAction('goal')}
            composer={
              <ComposerView
                controller={composer}
                usage={telemetry.sessionUsage()}
                toastInTranscript
                width={homeStageWidth()}
                maxRows={terminal().rows < 30 ? 3 : 6}
                showHints={false}
                fullscreen
                heroStage
                displayMode={display.displayMode()}
                warning={warning()}
                updateBanner={visibleUpdateBanner()}
                goalChip={goalChip()}
                onFooterAction={handleFooterAction}
                onSandboxClick={() => runChromeCommand('/sandbox')}
                onSessionModeClick={() => runChromeCommand('/permissions')}
                onWarningClick={handleWarningClick}
                onUpdateClick={() => {
                  if (!commandBusy()) runChromeCommand('/update');
                }}
                onUpdateDismiss={dismissUpdateBanner}
              />
            }
          />
        </Show>
      </InputScope>
      <ShellOverlayLayer
        overlay={overlay}
        columns={terminal().columns}
        rows={
          overlay.active?.fullScreen
            ? terminal().terminalRows > 0
              ? terminal().terminalRows
              : undefined
            : terminal().rows > 0
              ? terminal().rows
              : undefined
        }
        detailed={detail.detailed}
        hidden={detail.detailed}
        overlayExitHint={overlayExitHint()}
        overlayNotice={overlay.active?.fullScreen ? overlayNotice() : undefined}
        textSelection={textSelection()}
        selectionMessage={selectionMessage()}
      />
    </Box>
  );
}

export const Shell = SolidShell;
