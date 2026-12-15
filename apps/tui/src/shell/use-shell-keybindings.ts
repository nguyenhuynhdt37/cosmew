import type {CliRenderer} from '@opentui/core';
import {createEffect, on, onCleanup, type Accessor} from 'solid-js';
import {callClient} from '../platform/client-call';
import type {CosmewClient} from '../contexts/client';
import {createKeybindings, type useKeyRouter} from '../contexts/keymap';
import type {OverlayRouter} from '../contexts/overlay';
import {useTranslateText} from '../contexts/ui-language';
import {completionContext} from '../features/autocomplete/main';
import type {ComposerController} from '../features/composer/use-composer';
import type {useNotices} from '../ui/feedback/notices';
import type {usePermissions} from '../features/permissions/use-permissions';
import type {usePlan} from '../features/plan/main';
import type {useTranscript} from '../features/transcript/use-transcript';
import {useOverlayDismissals} from './use-overlay-dismissals';

export interface ShellKeybindingsOptions {
  client: CosmewClient;
  renderer: CliRenderer;
  overlay: OverlayRouter;
  router: ReturnType<typeof useKeyRouter>;
  notices: ReturnType<typeof useNotices>;
  plan: ReturnType<typeof usePlan>;
  permissions: ReturnType<typeof usePermissions>;
  transcript: ReturnType<typeof useTranscript>;
  composer: ComposerController;
  submission: {
    busy: () => boolean;
    cancel: () => void;
  };
  shellCall: () => unknown;
  commands: Map<AbortController, Promise<unknown>>;
  ready: Accessor<boolean>;
  isClosing: () => boolean;
  detailed: Accessor<boolean>;
  setDetailed: (value: boolean) => void;
  toggleDetailed: () => void;
  diffVisible: () => boolean;
  diffFocused: Accessor<boolean>;
  setDiffFocused: (value: boolean) => void;
  textSelection: Accessor<boolean>;
  setTextSelection: (fn: (prev: boolean) => boolean) => void;
  inlineActive?: () => boolean;
  onSyncMousePolicy?: (textSelection: boolean) => void;
  onToggleDisplayMode?: () => void;
  canOpenPalette: () => boolean;
  openCommandPalette: () => void;
  closeOverlay: () => void;
  command: (raw: string) => Promise<boolean | void>;
  requestExit: () => void;
  gateExit?: () => void;
  setOverlayExitHint?: (hint: string | undefined) => void;
}

export function useShellKeybindings(options: ShellKeybindingsOptions): void {
  const {client, renderer, overlay, notices, plan, permissions, transcript, composer, submission} = options;
  const tr = useTranslateText();

  createKeybindings(
    {
      Global: {
        'app:commandPalette': options.openCommandPalette,
      },
    },
    {isActive: options.canOpenPalette},
  );

  let dialogPress: {key: string; at: number} | undefined;
  let dialogPressTimer: ReturnType<typeof setTimeout> | undefined;
  const clearDialogPress = () => {
    dialogPress = undefined;
    clearTimeout(dialogPressTimer);
    dialogPressTimer = undefined;
    options.setOverlayExitHint?.(undefined);
  };
  createEffect(
    on(
      () => overlay.active?.id,
      () => clearDialogPress(),
      {defer: true},
    ),
  );
  onCleanup(clearDialogPress);

  const dialogExit = (key: 'Ctrl-C' | 'Ctrl-D') => {
    const now = Date.now();
    if (dialogPress?.key === key && now - dialogPress.at < 1500) {
      clearDialogPress();
      options.closeOverlay();
    } else {
      dialogPress = {key, at: now};
      const message = tr(`Press ${key} again to close`, `Nhấn ${key} lần nữa để đóng`);
      if (options.setOverlayExitHint) options.setOverlayExitHint(message);
      else notices.addNotice(message);
      clearTimeout(dialogPressTimer);
      dialogPressTimer = setTimeout(clearDialogPress, 1500);
      dialogPressTimer.unref?.();
    }
  };

  const pauseActiveGoal = () => {
    if (typeof client.goal === 'function' && client.goal()?.status === 'active')
      void callClient(client, 'pauseGoal', 'Paused on Esc; run /goal resume to continue.').catch(() => {});
  };

  const stopWork = () => {
    if (composer.shortcuts || composer.selectedImage !== null) {
      composer.interrupt();
      return;
    }
    if (options.shellCall()) {
      composer.interrupt();
      return;
    }
    if (!submission.busy()) {
      if (composer.search || composer.items.length > 0) {
        composer.interrupt();
        return;
      }
      if (options.commands.size > 0) {
        pauseActiveGoal();
        for (const abort of options.commands.keys()) abort.abort();
        return;
      }
      pauseActiveGoal();
      composer.interrupt();
      return;
    }
    if (composer.interrupt()) return;
    pauseActiveGoal();
    submission.cancel();
  };

  createKeybindings({
    Global: {
      'app:toggleTextSelection': () => {
        if (options.inlineActive?.()) {
          notices.addNotice('Native terminal text selection and scrollback are always active in Inline mode.');
          return;
        }
        options.setTextSelection(value => !value);
        if (options.onSyncMousePolicy) options.onSyncMousePolicy(options.textSelection());
        else renderer.useMouse = !options.textSelection();
        if (!options.textSelection()) notices.addNotice('Mouse scrolling resumed.');
      },
      'app:toggleDisplayMode': () => {
        if (!options.ready() || options.isClosing() || overlay.active || options.detailed()) return;
        options.onToggleDisplayMode?.();
      },
      'app:interrupt': () => {
        if (options.detailed()) queueMicrotask(() => options.setDetailed(false));
        else if (overlay.active) dialogExit('Ctrl-C');
        else if (!options.ready()) options.gateExit?.();
        else if (submission.busy() || options.shellCall() || composer.busy || options.commands.size) stopWork();
        else if (composer.confirmExit()) options.requestExit();
      },
      'app:exit': () => {
        if (options.detailed()) return false;
        if (overlay.active) dialogExit('Ctrl-D');
        else if (!options.ready()) options.gateExit?.();
        else if (composer.pressEof()) options.requestExit();
      },
      'app:toggleTodos': () => {
        if (!overlay.active && !options.detailed()) plan.toggleTodos();
      },
      'app:toggleTranscript': () => {
        if (composer.shortcuts) {
          composer.interrupt();
          return;
        }
        if (options.ready()) {
          transcript.sync();
          options.toggleDetailed();
        }
      },
    },
    Chat: {
      'chat:cancel': () => {
        if (options.detailed()) queueMicrotask(() => options.setDetailed(false));
        else if (overlay.active) {
          if (!overlay.active.trapEscape) options.closeOverlay();
        } else if (!options.ready()) options.gateExit?.();
        else stopWork();
      },
      'chat:cycleMode': () => {
        if (composer.shortcuts) composer.interrupt();
        else if (options.ready() && !overlay.active && !composer.busy) permissions.cycleMode();
      },
    },
    DiffPanel: {
      'diff:focus': stroke => {
        if (!options.diffVisible() || overlay.active || options.detailed()) return false;
        if (options.diffFocused()) {
          options.setDiffFocused(false);
          return;
        }
        const plainTab = stroke.key === 'tab' && !stroke.ctrl && !stroke.alt && !stroke.shift && !stroke.super;
        const ctx = completionContext(composer.draft.value, composer.draft.cursor);
        const completionActive =
          !composer.search &&
          !composer.shortcuts &&
          composer.selectedTask === undefined &&
          (!composer.vimMode || composer.vimMode === 'INSERT') &&
          (composer.items.length > 0 ||
            Boolean(composer.completionError) ||
            /^\s*\//.test(composer.draft.value) ||
            Boolean(ctx?.midPrompt && !ctx.query));
        if (plainTab && completionActive) return false;
        options.setDiffFocused(true);
      },
      'diff:blur': () => {
        if (!options.diffFocused()) return false;
        options.setDiffFocused(false);
      },
    },
  });
  useOverlayDismissals(overlay, options.closeOverlay, () => options.detailed());

  options.router?.configure({
    onNotice: text => composer.flash(text, 1500),
    onCommand: name => {
      if (!options.ready() || overlay.active || options.isClosing()) return false;
      void options.command(`/${name}`);
    },
  });
}
