import {createEffect, on, onCleanup, type Accessor} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {createKeybindings, type useKeyRouter} from '../../contexts/keymap';
import {useTranslateText} from '../../contexts/ui-language';
import {completionContext} from '../../features/autocomplete/main';
import type {usePermissions} from '../../features/permissions/use-permissions';
import {canHandleSideQuestionShortcut} from '../../features/side-question/main';
import type {useTranscript} from '../../features/transcript/use-transcript';
import {callClient} from '../../platform/client-call';
import type {
  ShellChromeActions,
  ShellCore,
  ShellDiffController,
  ShellPaletteRenderOptions,
  ShellRuntimeFlags,
} from '../types';
import {useOverlayDismissals} from './use-overlay-dismissals';
import type {ShellSession} from './use-shell-session';

export interface ShellKeybindingsOptions {
  core: ShellCore;
  router: ReturnType<typeof useKeyRouter>;
  permissions: ReturnType<typeof usePermissions>;
  transcript: ReturnType<typeof useTranscript>;
  session: ShellSession;
  shellDiff: ShellDiffController;
  chrome: ShellChromeActions;
  flags: ShellRuntimeFlags;
  textSelection: Accessor<boolean>;
  setTextSelection: (fn: (prev: boolean) => boolean) => void;
  renderCommandPalette: (options: ShellPaletteRenderOptions) => JSX.Element;
  requestExit: () => void;
  setOverlayExitHint?: (hint: string | undefined) => void;
}

export function useShellKeybindings(options: ShellKeybindingsOptions): void {
  const {core, permissions, transcript, session, shellDiff, chrome, flags} = options;
  const {client, overlay, display, terminal, notices, plan, ready, detail} = core;
  const {composer, submission, shellCommands, inlineShell, sideQuestion} = session;
  const tr = useTranslateText();

  createKeybindings(
    {
      Global: {
        'app:commandPalette': () => {
          overlay.open(
            'palette',
            () =>
              options.renderCommandPalette({
                width: () => terminal().columns,
                busy: session.commandBusy,
                onClose: shellCommands.closeOverlay,
                onSelect: selected => {
                  shellCommands.closeOverlay();
                  void shellCommands.command(selected);
                },
              }),
            {fullScreen: true},
          );
        },
      },
    },
    {isActive: session.canOpenPalette},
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
      shellCommands.closeOverlay();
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
    if (inlineShell.shellCall()) {
      composer.interrupt();
      return;
    }
    if (composer.search || composer.items.length > 0) {
      composer.interrupt();
      return;
    }
    if (sideQuestion.open()) {
      sideQuestion.dismiss();
      return;
    }
    if (!submission.busy()) {
      if (shellCommands.commands.size > 0) {
        pauseActiveGoal();
        for (const abort of shellCommands.commands.keys()) abort.abort();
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
        if (display.inlineActive()) {
          notices.addNotice('Native terminal text selection and scrollback are always active in Inline mode.');
          return;
        }
        options.setTextSelection(value => !value);
        display.syncMousePolicy(options.textSelection());
        if (!options.textSelection()) notices.addNotice('Mouse scrolling resumed.');
      },
      'app:toggleDisplayMode': () => {
        if (!ready() || flags.closing || overlay.active || detail.detailed) return;
        chrome.toggleDisplayMode();
      },
      'app:interrupt': () => {
        if (detail.detailed) queueMicrotask(() => detail.setDetailed(false));
        else if (overlay.active) dialogExit('Ctrl-C');
        else if (!ready()) session.gate?.exit();
        else if (composer.shortcuts || composer.search) composer.interrupt();
        else if (sideQuestion.open()) sideQuestion.dismiss();
        else if (submission.busy() || inlineShell.shellCall() || composer.busy || shellCommands.commands.size)
          stopWork();
        else if (composer.confirmExit()) options.requestExit();
      },
      'app:exit': () => {
        if (detail.detailed) return false;
        if (overlay.active) dialogExit('Ctrl-D');
        else if (!ready()) session.gate?.exit();
        else if (composer.pressEof()) options.requestExit();
      },
      'app:toggleTodos': () => {
        if (!overlay.active && !detail.detailed) plan.toggleTodos();
      },
      'app:toggleTranscript': () => {
        if (composer.shortcuts) {
          composer.interrupt();
          return;
        }
        if (ready()) {
          transcript.sync();
          detail.toggleDetailed();
        }
      },
    },
    Chat: {
      'chat:cancel': () => {
        if (detail.detailed) queueMicrotask(() => detail.setDetailed(false));
        else if (overlay.active) {
          if (!overlay.active.trapEscape) shellCommands.closeOverlay();
        } else if (!ready()) session.gate?.exit();
        else stopWork();
      },
      'chat:cycleMode': () => {
        if (composer.shortcuts) composer.interrupt();
        else if (ready() && !overlay.active && !composer.busy) permissions.cycleMode();
      },
    },
    DiffPanel: {
      'diff:focus': stroke => {
        if (!shellDiff.layout().visible || overlay.active || detail.detailed) return false;
        if (shellDiff.diffFocused()) {
          shellDiff.setDiffFocused(false);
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
        shellDiff.setDiffFocused(true);
      },
      'diff:blur': () => {
        if (!shellDiff.diffFocused()) return false;
        shellDiff.setDiffFocused(false);
      },
    },
  });
  useOverlayDismissals(overlay, shellCommands.closeOverlay, () => detail.detailed);

  const sideQuestionShortcuts = () =>
    canHandleSideQuestionShortcut({
      state: sideQuestion.state(),
      overlayActive: Boolean(overlay.active),
      detailed: detail.detailed,
      composerEmpty: !composer.content && !composer.draft.value && client.imageAttachments().length === 0,
      hasAttachments: client.imageAttachments().length > 0,
      autocompleteOpen: composer.items.length > 0,
      searchOpen: Boolean(composer.search),
      shortcutsOpen: composer.shortcuts,
      inlineShellActive: Boolean(inlineShell.shellCall()),
      footerFocused: composer.selectedTask !== undefined,
      diffFocused: shellDiff.diffHasFocus(),
    });

  createKeybindings(
    {
      Vim: {
        'vim:escape': () => {
          if (!sideQuestion.open() || composer.draft.value) return false;
          sideQuestion.dismiss();
          return true;
        },
        'vim:enter': () => {
          if (!sideQuestionShortcuts().canDismiss) return false;
          sideQuestion.dismiss();
          return true;
        },
        'vim:space': () => {
          if (!sideQuestionShortcuts().canDismiss) return false;
          sideQuestion.dismiss();
          return true;
        },
        'vim:c': () => {
          if (!sideQuestionShortcuts().canCopy) return false;
          void sideQuestion.copy();
          return true;
        },
      },
      Chat: {
        'chat:submit': () => {
          if (!sideQuestionShortcuts().canDismiss) return false;
          sideQuestion.dismiss();
          return true;
        },
      },
    },
    {
      isActive: () =>
        ready() &&
        !flags.closing &&
        sideQuestion.open() &&
        !overlay.active &&
        !detail.detailed &&
        !composer.search &&
        !composer.shortcuts &&
        !inlineShell.shellCall() &&
        !shellDiff.diffHasFocus() &&
        composer.selectedTask === undefined,
      rawFirst: true,
      onKey: (text, key, stroke) => {
        if (key.eventType === 'release' || key.ctrl || key.meta || key.super || key.hyper || stroke?.alt) return false;
        const {canDismiss, canCopy} = sideQuestionShortcuts();
        if (!key.shift && (text === ' ' || stroke?.key === 'space') && canDismiss) {
          sideQuestion.dismiss();
          return true;
        }
        if (!key.shift && text === 'c' && canCopy) {
          void sideQuestion.copy();
          return true;
        }
        if (key.return && !key.shift && canDismiss) {
          sideQuestion.dismiss();
          return true;
        }
        return false;
      },
    },
  );

  options.router?.configure({
    onNotice: text => composer.flash(text, 1500),
    onCommand: name => {
      if (!ready() || overlay.active || flags.closing) return false;
      void shellCommands.command(`/${name}`);
    },
  });
}
