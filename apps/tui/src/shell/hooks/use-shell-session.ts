import {createSignal, type Accessor, type Setter} from 'solid-js';
import type {CliRenderer} from '@opentui/core';
import {TaskNotifications} from '../../features/background-tasks/notifications';
import {editorName} from '../../features/composer/logic';
import {useComposer} from '../../features/composer/hooks/use-composer';
import {createPasteState} from '../../features/paste/main';
import {useSideQuestion} from '../../features/side-question/main';
import {useStartupGate} from '../../features/startup-gate/main';
import {useSubmission} from '../../features/startup-gate/submission';
import type {useTranscript} from '../../features/transcript/use-transcript';
import {callClient} from '../../platform/client-call';
import {copyToClipboard} from '../../platform/clipboard/main';
import {safeText} from '../../ui/primitives/text-line';
import {useFeatureDialogs} from '../dialogs/dialog-router';
import type {
  ShellCore,
  ShellDiffController,
  ShellGoalChip,
  ShellRuntimeFlags,
  SolidShellProps,
  UpdateBannerController,
} from '../types';
import {useInlineShell} from './use-inline-shell';
import type {ShellSurfaceControls} from './use-shell-surface-controls';
import {useShellCommands} from './use-shell-commands';

export interface ShellSessionOptions {
  core: ShellCore;
  props: SolidShellProps;
  renderer: CliRenderer;
  notifications: TaskNotifications;
  transcript: ReturnType<typeof useTranscript>;
  shellDiff: ShellDiffController;
  updateBanner: UpdateBannerController;
  surface: ShellSurfaceControls;
  hostReady: boolean;
  setReady: Setter<boolean>;
  showHero: Accessor<boolean>;
  goalChip: Accessor<ShellGoalChip | undefined>;
  flags: ShellRuntimeFlags;
  setOverlayNotice: Setter<string | undefined>;
  getInputWidth: () => number;
  requestExit: () => void;
  onResetReplay: () => void;
}

export function useShellSession(options: ShellSessionOptions) {
  const {core, props, renderer, notifications, transcript, shellDiff, updateBanner, surface, setReady, flags} = options;
  const {client, theme, overlay, display, terminal, detail, notices, plan, ready} = core;

  const [session, setSession] = createSignal(client.status().activeSessionId ?? undefined);

  const copyText = async (text: string): Promise<boolean> => {
    if (!text) return false;
    if (props.copyText) return props.copyText(text);
    const terminalWrite =
      props.writeTerminal ??
      (process.stdout.isTTY
        ? (sequence: string) => {
            process.stdout.write(sequence);
          }
        : undefined);
    if (!terminalWrite) return false;
    return copyToClipboard(text, {terminal: terminalWrite});
  };

  const sideQuestion = useSideQuestion({
    client,
    copyText,
    isMounted: () => flags.mounted && !flags.closing,
    onErrorNotice: message => notices.addNotice(message),
  });

  const reset = () => {
    sideQuestion.dismiss();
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
    isClosing: () => flags.closing,
    isMounted: () => flags.mounted,
    isSubmissionBusy: submission.busy,
    commandBusy: () => submission.busy() || composer.busy || options.goalChip()?.active === true,
    shellCall: inlineShell.shellCall,
    showHero: options.showHero,
    terminalColumns: () => terminal().columns,
    displayMode: display.displayMode,
    setDisplayMode: mode => surface.applyDisplayMode(mode, true),
    inlineActive: display.inlineActive,
    diffOpen: shellDiff.diffOpen,
    setDiffOpen: shellDiff.setDiffOpen,
    setDiffFocused: shellDiff.setDiffFocused,
    reset,
    submit: submission.submit,
    requestExit: options.requestExit,
    editPlan: surface.editPlan,
    externalEditor: surface.externalEditor,
    runSuspended: surface.runSuspended,
    onEdit: props.onEdit,
    writeTerminal: props.writeTerminal,
    copyText,
    startSideQuestion: sideQuestion.ask,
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
    edit: surface.editPlan,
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
    onEditor: () => void surface.editComposerDraft(composer),
    onSuspend: surface.handleSuspend,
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
    onReadClipboardImage: surface.readClipboardImage,
    onReadDroppedImages: surface.readDroppedImages,
    onRemember: surface.remember,
    onShellStart: inlineShell.onShellStart,
    onShellError: inlineShell.onShellError,
    onShellOutput: inlineShell.onShellOutput,
    onShellResult: inlineShell.onShellResult,
  });
  props.registerDraft?.(() => composer.content);

  const commandBusy = () => submission.busy() || composer.busy || options.goalChip()?.active === true;
  const canOpenPalette = () => ready() && !flags.closing && !overlay.active && !detail.detailed;
  const canUseHero = () => canOpenPalette() && !commandBusy();
  const runCommand = (raw: string) => {
    void shellCommands.command(raw);
  };

  return {
    reset,
    changed,
    sideQuestion,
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

export type ShellSession = ReturnType<typeof useShellSession>;
