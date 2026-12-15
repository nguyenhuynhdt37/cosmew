import {createEffect, createMemo, createSignal, on} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {useRenderer} from '@opentui/solid';
import type {RemoteCosmewClient} from '@cosmew/sdk';
import {useClientState, useStatus} from '../../contexts/client';
import {useDisplayMode} from '../../contexts/display-mode';
import {useKeyRouter} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {TaskNotifications} from '../../features/background-tasks/notifications';
import {usePermissions} from '../../features/permissions/use-permissions';
import {usePlan} from '../../features/plan/main';
import {useDetailedTranscript} from '../../features/transcript/main';
import {useTranscript} from '../../features/transcript/use-transcript';
import {isRemoteClient} from '../../platform/client-call';
import {useNotices} from '../../ui/feedback/notices';
import type {ShellController, ShellCore, ShellPaletteRenderOptions, ShellRuntimeFlags, SolidShellProps} from '../types';
import {useShellChromeActions} from './use-shell-chrome-actions';
import {useShellDiff} from './use-shell-diff';
import {useShellKeybindings} from './use-shell-keybindings';
import {useShellLayout} from './use-shell-layout';
import {useShellLifecycle} from './use-shell-lifecycle';
import {useShellSession} from './use-shell-session';
import {useShellTelemetry} from './use-shell-telemetry';
import {useUpdateBanner} from './use-update-banner';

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
  const router = useKeyRouter();
  const state = useClientState();
  const client = state.client;

  const [focusedActivity, setFocusedActivity] = createSignal<string>();
  const [scrollBack, setScrollBack] = createSignal(0);
  const [overlayNotice, setOverlayNotice] = createSignal<string | undefined>(undefined);
  const [textSelection, setTextSelection] = createSignal(false);
  const [overlayExitHint, setOverlayExitHint] = createSignal<string>();

  const detail = useDetailedTranscript(false);
  const notices = useNotices(3, {subscribeSubagents: false, durationMs: 8000});
  const notifications = new TaskNotifications();
  const plan = usePlan();
  const permissions = usePermissions();
  const remote = props.detachOnExit && isRemoteClient(client) ? (client as RemoteCosmewClient) : undefined;
  const hostReady = props.client === undefined || (!!remote && remote.workspaceTrusted() && remote.toolsEnabled());
  const [ready, setReady] = createSignal(hostReady);

  const core: ShellCore = {client, theme, status, overlay, display, terminal, fullscreen, ready, detail, notices, plan};
  const flags: ShellRuntimeFlags = {closing: false, mounted: true};

  createEffect(() => {
    if (!overlay.active) setOverlayNotice(undefined);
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

  const updateBanner = useUpdateBanner({initialUpdateCheck: props.initialUpdateCheck});
  const shellDiff = useShellDiff({
    terminal,
    overlay,
    isDetailed: () => detail.detailed,
    inlineActive: display.inlineActive,
  });

  const chrome = useShellChromeActions({
    core,
    props,
    renderer,
    permissions,
    flags,
    textSelection,
    setTextSelection,
    visibleUpdateBanner: updateBanner.visibleUpdateBanner,
    shellDiff,
    getComposer: () => session.composer,
    isCommandBusy: () => session.commandBusy(),
    hasShellCall: () => Boolean(session.inlineShell.shellCall()),
    runCommand: raw => session.shellCommands.command(raw),
    cancelSubmission: () => session.submission.cancel(),
    syncTranscript: () => transcript.sync(),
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
    core,
    props,
    renderer,
    notifications,
    transcript,
    shellDiff,
    updateBanner,
    chrome,
    hostReady,
    setReady,
    showHero: telemetry.showHero,
    goalChip,
    flags,
    setOverlayNotice,
    getInputWidth: () => layout.composerInputWidth(),
    requestExit: () => lifecycle.requestExit(),
    onResetReplay: () => layout.inlineScrollback.resetForReplay(),
  });

  const lifecycle = useShellLifecycle({
    core,
    props,
    renderer,
    remote,
    hostReady,
    revision: state.revision,
    notifications,
    transcript,
    session,
    shellDiff,
    telemetry,
    updateBanner,
    flags,
  });

  useShellKeybindings({
    core,
    router,
    permissions,
    transcript,
    session,
    shellDiff,
    chrome,
    flags,
    textSelection,
    setTextSelection,
    renderCommandPalette: options.renderCommandPalette,
    requestExit: lifecycle.requestExit,
    setOverlayExitHint,
  });

  const layout = useShellLayout({
    core,
    props,
    transcript,
    session,
    shellDiff,
    telemetry,
    updateBanner,
    warning: chrome.warning,
    scrollBack,
    focusedActivity,
  });

  return {
    ...core,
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
