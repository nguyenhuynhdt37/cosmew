import {createEffect, createSignal, onCleanup, type Accessor} from 'solid-js';
import type {CliRenderer} from '@opentui/core';
import type {DisplayMode} from '@cosmew/sdk';
import type {ClientStatus, CosmewClient} from '../contexts/client';
import type {DisplayModeController} from '../contexts/display-mode';
import type {OverlayRouter} from '../contexts/overlay';
import type {TerminalSize} from '../contexts/terminal-size';
import type {ComposerController} from '../features/composer/use-composer';
import type {ComposerFooterAction, UpdateBannerState} from '../features/composer/status/types';
import type {useNotices} from '../ui/feedback/notices';
import {createPasteState} from '../features/paste/main';
import type {usePermissions} from '../features/permissions/use-permissions';
import {callClient} from '../platform/client-call';
import {readClipboardImage} from '../platform/clipboard/main';
import {readDroppedImages} from '../platform/image-drop';
import {createExternalEditor} from '../platform/editor';
import {onSelectionCopied} from '../platform/selection-copy';
import type {ContextHeaderAction} from './context-header';
import type {ShellChromeActions} from './types';

export interface ShellChromeActionsOptions {
  client: CosmewClient;
  renderer: CliRenderer;
  status: Accessor<ClientStatus>;
  overlay: OverlayRouter;
  display: DisplayModeController;
  terminal: Accessor<TerminalSize>;
  notices: ReturnType<typeof useNotices>;
  permissions: ReturnType<typeof usePermissions>;
  ready: Accessor<boolean>;
  isClosing: () => boolean;
  isDetailed: () => boolean;
  setDetailed: (value: boolean) => void;
  textSelection: Accessor<boolean>;
  setTextSelection: (value: boolean) => void;
  visibleUpdateBanner: Accessor<UpdateBannerState | undefined>;
  closeDiff: () => void;
  blurDiffIfFocused: () => void;
  getComposer: () => ComposerController;
  isCommandBusy: () => boolean;
  hasShellCall: () => boolean;
  runCommand: (raw: string) => Promise<boolean | void>;
  cancelSubmission: () => void;
  syncTranscript: () => void;
  onEdit?: (draft: string) => Promise<string | undefined>;
  onEditPlan?: (plan: string) => Promise<string | undefined>;
  onSuspend?: () => void | Promise<void>;
  suspend?: (work: () => void | Promise<void>) => Promise<void>;
}

export function useShellChromeActions(options: ShellChromeActionsOptions): ShellChromeActions {
  const {client, status, overlay, display, notices, permissions} = options;

  const [viewerStatus, setViewerStatus] = createSignal<string>();
  createEffect(() => {
    if (viewerStatus()) {
      const timer = setTimeout(() => setViewerStatus(undefined), 4000);
      onCleanup(() => clearTimeout(timer));
    }
  });

  const externalEditor = createExternalEditor({suspend: options.suspend});
  const editPlan = options.onEditPlan ?? (text => externalEditor(text, true));

  const runSuspended = async (work: () => void | Promise<void>) => {
    try {
      if (options.suspend) await options.suspend(work);
      else await work();
      return true;
    } catch {
      notices.addNotice('Terminal action failed; try again.');
      return false;
    }
  };

  const editDraft = async () => {
    const composer = options.getComposer();
    try {
      let edited: string | undefined;
      if (options.onEdit)
        await runSuspended(async () => {
          edited = await options.onEdit!(composer.content);
        });
      else edited = await externalEditor(composer.content);
      if (edited !== undefined) composer.setDraft(createPasteState(edited));
    } catch {
      notices.addNotice('Could not open the editor; the draft is unchanged.');
    }
  };

  onCleanup(
    onSelectionCopied(options.renderer, text => {
      const count = text.split('\n').length;
      if (options.isDetailed()) setViewerStatus(count > 1 ? `copied ${count} lines` : 'copied to clipboard');
      else options.getComposer().flash(count > 1 ? `Copied ${count} lines to clipboard` : 'Copied to clipboard', 2000);
    }),
  );

  const remember = async (content: string) => {
    const result = await client.writeMemory({
      name: `note-${crypto.randomUUID().slice(0, 8)}`,
      description: content.replace(/\s+/g, ' ').slice(0, 300),
      type: 'feedback',
      content,
    });
    notices.addNotice(result.content);
    return result.status === 'ok';
  };

  const prefillDraft = (text: string) => {
    const composer = options.getComposer();
    const current = composer.draft.value;
    const next = current ? (/\s$/.test(current) ? `${current}${text}` : `${current} ${text}`) : text;
    composer.setDraft(createPasteState(next), true);
  };

  const applyDisplayMode = async (mode: DisplayMode, persist = true) => {
    if (mode === 'inline') {
      options.closeDiff();
      options.setTextSelection(false);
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

  const selectionMessage = () =>
    `Text selection enabled: drag to select, ${process.platform === 'darwin' ? 'Cmd+C' : 'Ctrl+Shift+C'} to copy. ctrl+q resumes mouse scrolling.`;

  const warning = () =>
    [
      status().permissionMode === 'bypassPermissions' ? 'Bypass active · review with /permissions' : undefined,
      options.ready() && status().activeModel && !status().toolsEnabled
        ? 'Chat only: project tools are unavailable for this model. Choose /model or refresh model metadata.'
        : undefined,
    ]
      .filter(Boolean)
      .join('\n') || undefined;

  const extraChromeRows = () => {
    const cols = Math.max(1, options.terminal().columns);
    const currentWarning = warning();
    const warningLines = currentWarning ? currentWarning.split('\n').length : 0;
    const noticeLines = notices
      .notices()
      .reduce((sum, item) => sum + Math.max(1, Math.ceil(item.text.length / Math.max(1, cols - 2))), 0);
    return (
      warningLines +
      noticeLines +
      (options.textSelection() ? 1 : 0) +
      (status().mode !== 'chat' ? 1 : 0) +
      (status().sandbox.enabled && status().sandboxBlockedOperations > 0 ? 1 : 0) +
      (options.visibleUpdateBanner() ? 1 : 0)
    );
  };

  const canRunChromeAction = () => options.ready() && !options.isClosing() && !overlay.active && !options.isDetailed();

  const runChromeCommand = (raw: string) => {
    if (!canRunChromeAction()) return;
    options.blurDiffIfFocused();
    void options.runCommand(raw);
  };

  const handleHeaderAction = (action: ContextHeaderAction) => {
    if (!canRunChromeAction()) return;
    options.blurDiffIfFocused();
    switch (action) {
      case 'sessions':
        void options.runCommand('/resume');
        break;
      case 'diff':
        void options.runCommand('/diff');
        break;
      case 'tasks':
        void options.runCommand('/tasks');
        break;
      case 'view':
        void options.runCommand('/view');
        break;
    }
  };

  const handleFooterAction = (action: ComposerFooterAction) => {
    if (!canRunChromeAction()) return;
    options.blurDiffIfFocused();
    switch (action) {
      case 'interrupt':
        if (options.hasShellCall()) options.getComposer().interrupt();
        else options.cancelSubmission();
        break;
      case 'mode':
      case 'cycleMode':
        if (status().permissionMode === 'bypassPermissions') void options.runCommand('/permissions');
        else if (!options.isCommandBusy()) void permissions.cycleMode();
        break;
      case 'model':
        void options.runCommand('/model');
        break;
      case 'effort':
      case 'effortCommand':
        void options.runCommand('/effort');
        break;
      case 'fast':
        void options.runCommand('/fast');
        break;
      case 'usage':
      case 'compact':
        void options.runCommand('/usage');
        break;
      case 'tasks':
        void options.runCommand('/tasks');
        break;
      case 'goal':
        void options.runCommand('/goal');
        break;
      case 'transcript':
        options.syncTranscript();
        options.setDetailed(true);
        break;
      case 'help':
        void options.runCommand('/help');
        break;
      case 'displayMode':
        void options.runCommand('/view');
        break;
    }
  };

  const handleWarningClick = () => {
    const current = warning();
    if (!current) return;
    if (current.includes('/permissions')) runChromeCommand('/permissions');
    else if (current.includes('/model')) runChromeCommand('/model');
  };

  const handleTranscriptCycleMode = () => {
    if (!options.isCommandBusy()) void permissions.cycleMode();
  };

  const handleHeroCycleMode = () => {
    if (status().permissionMode === 'bypassPermissions') void options.runCommand('/permissions');
    else if (!options.isCommandBusy()) void permissions.cycleMode();
  };

  const handleSandboxClick = () => runChromeCommand('/sandbox');
  const handleSessionModeClick = () => runChromeCommand('/permissions');
  const handleGoalClick = () => handleFooterAction('goal');
  const handleUpdateClick = () => {
    if (!options.isCommandBusy()) runChromeCommand('/update');
  };
  const handleSuspend = () => {
    if (options.onSuspend) void runSuspended(() => options.onSuspend!());
  };

  return {
    externalEditor,
    editPlan,
    runSuspended,
    editDraft,
    readClipboardImage: () => readClipboardImage(),
    readDroppedImages,
    remember,
    prefillDraft,
    applyDisplayMode,
    toggleDisplayMode,
    viewerStatus,
    setViewerStatus,
    selectionMessage,
    warning,
    extraChromeRows,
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
    handleSuspend,
  };
}
