import {createSignal, type Accessor, type Setter} from 'solid-js';
import type {CliRenderer} from '@opentui/core';
import type {ClientStatus, CosmewClient} from '../contexts/client';
import type {DisplayModeController} from '../contexts/display-mode';
import type {OverlayRouter} from '../contexts/overlay';
import type {TerminalSize} from '../contexts/terminal-size';
import type {ThemeValue} from '../contexts/theme';
import {useComposer} from '../features/composer/use-composer';
import {editorName} from '../features/composer/logic';
import {useNotices} from '../ui/feedback/notices';
import {createPasteState} from '../features/paste/main';
import {useFeatureDialogs} from './dialog-router';
import {usePlan} from '../features/plan/main';
import {useStartupGate} from '../features/startup-gate/main';
import {useSubmission} from '../features/startup-gate/submission';
import {useDetailedTranscript} from '../features/transcript/main';
import {useTranscript} from '../features/transcript/use-transcript';
import {TaskNotifications} from '../features/background-tasks/notifications';
import {callClient} from '../platform/client-call';
import {safeText} from '../ui/primitives/text-line';
import {useInlineShell} from './use-inline-shell';
import {useShellCommands} from './use-shell-commands';
import type {
  ShellChromeActions,
  ShellDiffController,
  ShellGoalChip,
  SolidShellProps,
  UpdateBannerController,
} from './types';

export interface ShellSessionOptions {
  props: SolidShellProps;
  client: CosmewClient;
  theme: ThemeValue;
  status: Accessor<ClientStatus>;
  overlay: OverlayRouter;
  display: DisplayModeController;
  terminal: Accessor<TerminalSize>;
  renderer: CliRenderer;
  detail: ReturnType<typeof useDetailedTranscript>;
  notices: ReturnType<typeof useNotices>;
  notifications: TaskNotifications;
  plan: ReturnType<typeof usePlan>;
  transcript: ReturnType<typeof useTranscript>;
  shellDiff: ShellDiffController;
  updateBanner: UpdateBannerController;
  chrome: ShellChromeActions;
  hostReady: boolean;
  ready: Accessor<boolean>;
  setReady: Setter<boolean>;
  showHero: Accessor<boolean>;
  goalChip: Accessor<ShellGoalChip | undefined>;
  isClosing: () => boolean;
  isMounted: () => boolean;
  setOverlayNotice: Setter<string | undefined>;
  getInputWidth: () => number;
  requestExit: () => void;
  onResetReplay: () => void;
}

export function useShellSession(options: ShellSessionOptions) {
  const {
    props,
    client,
    theme,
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
    ready,
    setReady,
  } = options;

  const [session, setSession] = createSignal(client.status().activeSessionId ?? undefined);

  const reset = () => {
    transcript.reset();
    notifications.reset(client.status().activeSessionId ?? undefined);
    setSession(client.status().activeSessionId ?? undefined);
    shellDiff.reset();
    notices.clearNotices();
    options.onResetReplay();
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
      if (!overlay.active) options.setOverlayNotice(text);
    },
    open: route => dialogs.open(route),
    event: shellDiff.onModelEvent,
  });

  const shellCommands = useShellCommands({
    client,
    theme,
    overlay,
    transcript,
    notices,
    ready,
    isClosing: options.isClosing,
    isMounted: options.isMounted,
    isSubmissionBusy: submission.busy,
    commandBusy: () => submission.busy() || composer.busy || options.goalChip()?.active === true,
    shellCall: inlineShell.shellCall,
    showHero: options.showHero,
    terminalColumns: () => terminal().columns,
    displayMode: display.displayMode,
    setDisplayMode: mode => chrome.applyDisplayMode(mode, true),
    inlineActive: display.inlineActive,
    diffOpen: shellDiff.diffOpen,
    setDiffOpen: shellDiff.setDiffOpen,
    setDiffFocused: shellDiff.setDiffFocused,
    reset,
    submit: submission.submit,
    requestExit: options.requestExit,
    editPlan: chrome.editPlan,
    externalEditor: chrome.externalEditor,
    runSuspended: chrome.runSuspended,
    onEdit: props.onEdit,
    writeTerminal: props.writeTerminal,
    checkForUpdate: props.checkForUpdate,
    runUpdate: props.runUpdate,
    onUpdateCheckResult: result => updateBanner.applyUpdateCheckResult(result, true),
    onUpdateRunResult: updateBanner.applyUpdateRunResult,
    openDialog: (route, args) => dialogs.open(route, args),
    closeDialog: () => dialogs.close(),
  });

  const gate = options.hostReady
    ? undefined
    : useStartupGate({
        detachOnExit: props.detachOnExit,
        onReady: () => {
          setReady(true);
          void callClient(client, 'setUserInputAvailable', true).catch(() => {});
        },
        onExit: options.requestExit,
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
    edit: chrome.editPlan,
    editorLabel: props.planEditorLabel ?? editorName({...process.env, EDITOR: process.env.EDITOR || 'vi'}),
    opened: shellCommands.recordOpened,
  });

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
      return ready() && !overlay.active && !detail.detailed && !shellDiff.diffHasFocus();
    },
    get inputWidth() {
      return options.getInputWidth();
    },
    onToggleTasks: plan.toggleTodos,
    onRewind: () => shellCommands.open('rewind'),
    onEditor: () => void chrome.editDraft(),
    onSuspend: chrome.handleSuspend,
    onSendQueuedNow: () => {
      void submission.sendQueuedNow().catch(() => notices.addNotice('Could not send queued input.'));
    },
    onRedraw: () => renderer.requestRender(),
    onOpenAgents: id => shellCommands.open('background-tasks', id),
    onOpenBackgroundTasks: id => shellCommands.open('background-tasks', id),
    onPasteFocus: () => {
      if (!ready() || !shellDiff.diffHasFocus()) return false;
      shellDiff.setDiffFocused(false);
      return true;
    },
    onReadClipboardImage: chrome.readClipboardImage,
    onReadDroppedImages: chrome.readDroppedImages,
    onRemember: chrome.remember,
    onShellStart: inlineShell.onShellStart,
    onShellError: inlineShell.onShellError,
    onShellOutput: inlineShell.onShellOutput,
    onShellResult: inlineShell.onShellResult,
  });
  props.registerDraft?.(() => composer.content);

  const commandBusy = () => submission.busy() || composer.busy || options.goalChip()?.active === true;
  const canOpenPalette = () => ready() && !options.isClosing() && !overlay.active && !detail.detailed;
  const canUseHero = () => canOpenPalette() && !commandBusy();
  const runCommand = (raw: string) => {
    void shellCommands.command(raw);
  };

  return {
    reset,
    changed,
    inlineShell,
    submission,
    shellCommands,
    gate,
    composer,
    commandBusy,
    canOpenPalette,
    canUseHero,
    runCommand,
  };
}
