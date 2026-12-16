import {createEffect, createSignal, onCleanup, type Accessor} from 'solid-js';
import type {DisplayMode} from '@cosmew/sdk';
import type {ComposerController} from '../../features/composer/hooks/use-composer';
import type {UpdateBannerState} from '../../features/composer/status/types';
import {createPasteState} from '../../features/paste/main';
import {callClient} from '../../platform/client-call';
import {readClipboardImage} from '../../platform/clipboard/main';
import {createExternalEditor} from '../../platform/editor';
import {readDroppedImages} from '../../platform/image-drop';
import type {ShellCore, ShellDiffController, SolidShellProps} from '../types';

export interface ShellSurfaceControlsOptions {
  core: ShellCore;
  props: SolidShellProps;
  shellDiff: ShellDiffController;
  textSelection: Accessor<boolean>;
  setTextSelection: (value: boolean) => void;
  visibleUpdateBanner: Accessor<UpdateBannerState | undefined>;
}

/** Các điều khiển shell độc lập với phiên, tạo ở thượng nguồn telemetry và session trong DAG bộ điều khiển. */
export function useShellSurfaceControls(options: ShellSurfaceControlsOptions) {
  const {core, props, shellDiff} = options;
  const {client, status, display, notices} = core;

  const [viewerStatus, setViewerStatus] = createSignal<string>();
  createEffect(() => {
    if (viewerStatus()) {
      const timer = setTimeout(() => setViewerStatus(undefined), 4000);
      onCleanup(() => clearTimeout(timer));
    }
  });

  const externalEditor = createExternalEditor({suspend: props.suspend});
  const editPlan = props.onEditPlan ?? (text => externalEditor(text, true));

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

  const editComposerDraft = async (composer: ComposerController) => {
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

  const applyDisplayMode = async (mode: DisplayMode, persist = true) => {
    if (mode === 'inline') {
      shellDiff.close();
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
      core.ready() && status().activeModel && !status().toolsEnabled
        ? 'Chat only: project tools are unavailable for this model. Choose /model or refresh model metadata.'
        : undefined,
    ]
      .filter(Boolean)
      .join('\n') || undefined;

  const extraChromeRows = () => {
    const cols = Math.max(1, core.terminal().columns);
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

  const handleSuspend = () => {
    if (props.onSuspend) void runSuspended(() => props.onSuspend!());
  };

  return {
    externalEditor,
    editPlan,
    runSuspended,
    editComposerDraft,
    readClipboardImage: () => readClipboardImage(),
    readDroppedImages,
    remember,
    applyDisplayMode,
    toggleDisplayMode,
    viewerStatus,
    setViewerStatus,
    selectionMessage,
    warning,
    extraChromeRows,
    handleSuspend,
  };
}

export type ShellSurfaceControls = ReturnType<typeof useShellSurfaceControls>;
