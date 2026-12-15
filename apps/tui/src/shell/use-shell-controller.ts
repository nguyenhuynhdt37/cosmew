import {createEffect, createMemo, createSignal, on} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {useRenderer} from '@opentui/solid';
import {type RemoteCosmewClient} from '@cosmew/sdk';
import {useStatus, useClientState} from '../contexts/client';
import {useDisplayMode} from '../contexts/display-mode';
import {useKeyRouter} from '../contexts/keymap';
import {useOverlay} from '../contexts/overlay';
import {useTerminalSize} from '../contexts/terminal-size';
import {useTheme} from '../contexts/theme';
import {usePlan} from '../features/plan/main';
import {usePermissions} from '../features/permissions/use-permissions';
import {useTranscript} from '../features/transcript/use-transcript';
import {useDetailedTranscript} from '../features/transcript/main';
import {useNotices} from '../ui/feedback/notices';
import {TaskNotifications} from '../features/background-tasks/notifications';
import {isRemoteClient} from '../platform/client-call';
import {useShellChromeActions} from './use-shell-chrome-actions';
import {useShellDiff} from './use-shell-diff';
import {useShellKeybindings} from './use-shell-keybindings';
import {useShellLayout} from './use-shell-layout';
import {useShellLifecycle} from './use-shell-lifecycle';
import {useShellSession} from './use-shell-session';
import {useShellTelemetry} from './use-shell-telemetry';
import {useUpdateBanner} from './use-update-banner';
import type {ShellController, ShellPaletteRenderOptions, SolidShellProps} from './types';

export interface ShellControllerOptions {
  renderCommandPalette: (options: ShellPaletteRenderOptions) => JSX.Element;
}

export function useShellController(props: SolidShellProps, options: ShellControllerOptions): ShellController {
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
  const [textSelection, setTextSelection] = createSignal(false);
  const [overlayExitHint, setOverlayExitHint] = createSignal<string>();

  const updateBanner = useUpdateBanner({initialUpdateCheck: props.initialUpdateCheck});
  const shellDiff = useShellDiff({
    terminal,
    overlay,
    isDetailed: () => detail.detailed,
    inlineActive: display.inlineActive,
  });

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

  const chrome = useShellChromeActions({
    client,
    renderer,
    status,
    overlay,
    display,
    terminal,
    notices,
    permissions,
    ready,
    isClosing: () => closing,
    isDetailed: () => detail.detailed,
    setDetailed: detail.setDetailed,
    textSelection,
    setTextSelection,
    visibleUpdateBanner: updateBanner.visibleUpdateBanner,
    closeDiff: shellDiff.close,
    blurDiffIfFocused: shellDiff.blurIfFocused,
    getComposer: () => session.composer,
    isCommandBusy: () => session.commandBusy(),
    hasShellCall: () => Boolean(session.inlineShell.shellCall()),
    runCommand: raw => session.shellCommands.command(raw),
    cancelSubmission: () => session.submission.cancel(),
    syncTranscript: () => transcript.sync(),
    onEdit: props.onEdit,
    onEditPlan: props.onEditPlan,
    onSuspend: props.onSuspend,
    suspend: props.suspend,
  });

  const transcript = useTranscript(
    () => Math.max(1, shellDiff.layout().mainWidth - 2),
    () => telemetry.syncUsageOnPublish(),
  );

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
      void chrome.applyDisplayMode(mode, false);
    },
    ready,
    detailed: () => detail.detailed,
    transcriptEmpty: () => transcript.items.length === 0,
    extraChromeRows: chrome.extraChromeRows,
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

  const session = useShellSession({
    props,
    client,
    theme,
    status,
    overlay,
    display,
    terminal,
    renderer,
    detail,
    notices,
    notifications,
    plan,
    transcript,
    shellDiff,
    updateBanner,
    chrome,
    hostReady,
    ready,
    setReady,
    showHero: telemetry.showHero,
    goalChip,
    isClosing: () => closing,
    isMounted: () => mounted,
    setOverlayNotice,
    getInputWidth: () => layout.composerInputWidth(),
    requestExit: () => lifecycle.requestExit(),
    onResetReplay: () => layout.inlineScrollback.resetForReplay(),
  });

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
    onUpdateCheck: result => updateBanner.applyUpdateCheckResult(result, false),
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
    submission: session.submission,
    composer: session.composer,
    commands: session.shellCommands.commands,
    shellCall: session.inlineShell.shellCall,
    diffOpen: shellDiff.diffOpen,
    setDiffOpen: shellDiff.setDiffOpen,
    setDiffFocused: shellDiff.setDiffFocused,
    changed: session.changed,
    command: session.shellCommands.command,
    pulseActivity: telemetry.pulseActivity,
    setActivityActive: telemetry.setActivityActive,
    setActivityTick: telemetry.setActivityTick,
    stopHeartbeat: telemetry.stopHeartbeat,
    isMounted: () => mounted,
    setMounted: value => (mounted = value),
    isClosing: () => closing,
    setClosing: value => (closing = value),
  });

  useShellKeybindings({
    client,
    renderer,
    overlay,
    router,
    notices,
    plan,
    permissions,
    transcript,
    composer: session.composer,
    submission: session.submission,
    shellCall: session.inlineShell.shellCall,
    commands: session.shellCommands.commands,
    ready,
    isClosing: () => closing,
    detailed: () => detail.detailed,
    setDetailed: detail.setDetailed,
    toggleDetailed: detail.toggleDetailed,
    diffVisible: () => shellDiff.layout().visible,
    diffFocused: shellDiff.diffFocused,
    setDiffFocused: shellDiff.setDiffFocused,
    textSelection,
    setTextSelection,
    inlineActive: display.inlineActive,
    onSyncMousePolicy: selected => display.syncMousePolicy(selected),
    onToggleDisplayMode: chrome.toggleDisplayMode,
    canOpenPalette: session.canOpenPalette,
    openCommandPalette: () =>
      overlay.open(
        'palette',
        () =>
          options.renderCommandPalette({
            width: () => terminal().columns,
            busy: session.commandBusy,
            onClose: session.shellCommands.closeOverlay,
            onSelect: selected => {
              session.shellCommands.closeOverlay();
              void session.shellCommands.command(selected);
            },
          }),
        {fullScreen: true},
      ),
    closeOverlay: session.shellCommands.closeOverlay,
    command: session.shellCommands.command,
    requestExit: lifecycle.requestExit,
    gateExit: session.gate?.exit,
    setOverlayExitHint,
  });

  const layout = useShellLayout({
    props,
    theme,
    status,
    overlay,
    display,
    terminal,
    fullscreen,
    ready,
    detail,
    notices,
    plan,
    transcript,
    composer: session.composer,
    diffVisible: () => shellDiff.layout().visible,
    submissionBusy: session.submission.busy,
    shellCall: session.inlineShell.shellCall,
    showHero: telemetry.showHero,
    heroMetadata: telemetry.heroMetadata,
    appliedVerbose: telemetry.appliedVerbose,
    appliedShowTurnDuration: telemetry.appliedShowTurnDuration,
    welcomeUpdateHint: updateBanner.welcomeUpdateHint,
    visibleUpdateBanner: updateBanner.visibleUpdateBanner,
    warning: chrome.warning,
    scrollBack,
    focusedActivity,
  });

  return {
    client,
    theme,
    status,
    overlay,
    display,
    terminal,
    fullscreen,
    ready,
    detail,
    notices,
    plan,
    gate: session.gate,
    transcript,
    composer: session.composer,
    shellDiff,
    updateBanner,
    chrome,
    inlineScrollbackActive: layout.inlineScrollback.scrollbackActive,
    liveItems: layout.inlineScrollback.liveItems,
    appliedVerbose: telemetry.appliedVerbose,
    appliedShowTurnDuration: telemetry.appliedShowTurnDuration,
    showHero: telemetry.showHero,
    heroRows: telemetry.heroRows,
    heroMetadata: telemetry.heroMetadata,
    sessionUsage: telemetry.sessionUsage,
    activity: lifecycle.activity,
    activityTick: telemetry.activityTick,
    activityPhase: layout.activityPhase,
    userTurnCount: layout.userTurnCount,
    submissionBusy: session.submission.busy,
    textSelection,
    overlayExitHint,
    overlayNotice,
    scrollBack,
    setScrollBack,
    setFocusedActivity,
    goalChip,
    homeStageWidth: layout.homeStageWidth,
    homeStageActive: layout.homeStageActive,
    showContextHeader: layout.showContextHeader,
    toastInTranscript: layout.toastInTranscript,
    canUseHero: session.canUseHero,
    animateMascot: layout.animateMascot,
    transcriptHint: layout.transcriptHint,
    runCommand: session.runCommand,
  };
}
