import {onCleanup} from 'solid-js';
import type {CliRenderer} from '@opentui/core';
import type {ComposerFooterAction} from '../../features/composer/status/types';
import {createPasteState} from '../../features/paste/main';
import type {usePermissions} from '../../features/permissions/use-permissions';
import type {useTranscript} from '../../features/transcript/use-transcript';
import {onSelectionCopied} from '../../platform/selection-copy';
import type {ShellChromeActions, ShellCore, ShellDiffController, ShellRuntimeFlags} from '../types';
import type {ContextHeaderAction} from '../views/context-header';
import type {ShellSession} from './use-shell-session';
import type {ShellSurfaceControls} from './use-shell-surface-controls';

export interface ShellChromeActionsOptions {
  core: ShellCore;
  renderer: CliRenderer;
  permissions: ReturnType<typeof usePermissions>;
  flags: ShellRuntimeFlags;
  shellDiff: ShellDiffController;
  surface: ShellSurfaceControls;
  session: ShellSession;
  transcript: ReturnType<typeof useTranscript>;
}

export function useShellChromeActions(options: ShellChromeActionsOptions): ShellChromeActions {
  const {core, permissions, flags, shellDiff, surface, session, transcript} = options;
  const {status, overlay, detail} = core;
  const {composer, inlineShell, shellCommands, submission} = session;

  onCleanup(
    onSelectionCopied(options.renderer, text => {
      const count = text.split('\n').length;
      if (detail.detailed) surface.setViewerStatus(count > 1 ? `copied ${count} lines` : 'copied to clipboard');
      else composer.flash(count > 1 ? `Copied ${count} lines to clipboard` : 'Copied to clipboard', 2000);
    }),
  );

  const editDraft = () => surface.editComposerDraft(composer);

  const prefillDraft = (text: string) => {
    const current = composer.draft.value;
    const next = current ? (/\s$/.test(current) ? `${current}${text}` : `${current} ${text}`) : text;
    composer.setDraft(createPasteState(next), true);
  };

  const canRunChromeAction = () => core.ready() && !flags.closing && !overlay.active && !detail.detailed;

  const runChromeCommand = (raw: string) => {
    if (!canRunChromeAction()) return;
    shellDiff.blurIfFocused();
    void shellCommands.command(raw);
  };

  const handleHeaderAction = (action: ContextHeaderAction) => {
    if (!canRunChromeAction()) return;
    shellDiff.blurIfFocused();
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

  const handleFooterAction = (action: ComposerFooterAction) => {
    if (!canRunChromeAction()) return;
    shellDiff.blurIfFocused();
    switch (action) {
      case 'interrupt':
        if (inlineShell.shellCall()) composer.interrupt();
        else submission.cancel();
        break;
      case 'mode':
      case 'cycleMode':
        if (status().permissionMode === 'bypassPermissions') void shellCommands.command('/permissions');
        else if (!session.commandBusy()) void permissions.cycleMode();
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
    const current = surface.warning();
    if (!current) return;
    if (current.includes('/permissions')) runChromeCommand('/permissions');
    else if (current.includes('/model')) runChromeCommand('/model');
  };

  const handleTranscriptCycleMode = () => {
    if (!session.commandBusy()) void permissions.cycleMode();
  };

  const handleHeroCycleMode = () => {
    if (status().permissionMode === 'bypassPermissions') void shellCommands.command('/permissions');
    else if (!session.commandBusy()) void permissions.cycleMode();
  };

  const handleSandboxClick = () => runChromeCommand('/sandbox');
  const handleSessionModeClick = () => runChromeCommand('/permissions');
  const handleGoalClick = () => handleFooterAction('goal');
  const handleUpdateClick = () => {
    if (!session.commandBusy()) runChromeCommand('/update');
  };

  return {
    externalEditor: surface.externalEditor,
    editPlan: surface.editPlan,
    runSuspended: surface.runSuspended,
    editDraft,
    readClipboardImage: surface.readClipboardImage,
    readDroppedImages: surface.readDroppedImages,
    remember: surface.remember,
    prefillDraft,
    applyDisplayMode: surface.applyDisplayMode,
    toggleDisplayMode: surface.toggleDisplayMode,
    viewerStatus: surface.viewerStatus,
    setViewerStatus: surface.setViewerStatus,
    selectionMessage: surface.selectionMessage,
    warning: surface.warning,
    extraChromeRows: surface.extraChromeRows,
    runChromeCommand,
    handleHeaderAction,
    handleFooterAction,
    handleWarningClick,
    handleTranscriptCycleMode,
    handleHeroCycleMode,
    handleSandboxClick,
    handleSessionModeClick,
    handleGoalClick,
    handleUpdateClick,
    handleSuspend: surface.handleSuspend,
  };
}
