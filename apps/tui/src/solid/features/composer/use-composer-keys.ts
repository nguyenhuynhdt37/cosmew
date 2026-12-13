import {usePaste, useRenderer} from '@opentui/solid';
import type {KeyEvent} from '@opentui/core';
import {createComputed, onCleanup} from 'solid-js';
import {lookup} from '../../../core/hooks/keymap/keymap';
import {keymapStore} from '../../../core/hooks/keymap/store';
import {type Keystroke} from '../../../core/hooks/keymap/keystroke';
import {insertText} from '../../../core/features/composer/logic';
import {useTranslateText} from '../../contexts/ui-language';
import {callClient} from '../../../client-call';
import {graphemes} from '../../../input/text';
import {useInputEnabled} from '../../contexts/input-scope';
import {createKeybindings, useKeyRouter, type ContextHandlers} from '../../contexts/keymap';
import type {CosmewClient} from '../../contexts/client';
import type {Key} from '../../core/key';
import {safeText} from '../../ui';
import type {ComposerOptions} from './types';
import type {useComposerCompletions} from './use-composer-completions';
import type {useComposerControls} from './use-composer-controls';
import type {useComposerSubmit} from './use-composer-submit';
import type {useDraftBuffer} from './use-draft-buffer';
import type {useHistorySearch} from './use-history-search';
import type {useImageAttachments} from './use-image-attachments';

const pasteDecoder = new TextDecoder();

export interface ComposerKeysOptions {
  options: ComposerOptions;
  client: CosmewClient;
  draftBuffer: ReturnType<typeof useDraftBuffer>;
  historySearch: ReturnType<typeof useHistorySearch>;
  images: ReturnType<typeof useImageAttachments>;
  submitController: ReturnType<typeof useComposerSubmit>;
  completions: ReturnType<typeof useComposerCompletions>;
  controls: ReturnType<typeof useComposerControls>;
  enter: () => void;
  dismissShortcuts: () => boolean;
  hasShortcutsRef: () => boolean;
  openShortcuts: () => void;
  report: (message: string) => void;
}

export function useComposerKeys(deps: ComposerKeysOptions) {
  const tr = useTranslateText();
  const {
    options,
    client,
    draftBuffer,
    historySearch,
    images,
    submitController,
    completions,
    controls,
    enter,
    dismissShortcuts,
    hasShortcutsRef,
    openShortcuts,
    report,
  } = deps;
  const {menu, items, selected, context, canComplete, completionActive, acceptStartupSuggestion, acceptCompletion} =
    completions;

  /** Every composer binding first closes the `?` table and is ignored while the history search owns the keys. */
  const guarded = (fn: (stroke: Keystroke) => void) => (stroke: Keystroke) => {
    if (dismissShortcuts() || historySearch.isOpen()) return;
    fn(stroke);
  };
  const listing = (fn: () => void) => () => {
    if (!items().length || historySearch.isOpen()) return false;
    fn();
  };

  /** Everything no binding wants: typing, cursor keys and the readline-style editing keys. Returns true when consumed. */
  const onKey = (text: string, key: Key): boolean => {
    if (key.eventType === 'release') return true;
    if (hasShortcutsRef()) {
      dismissShortcuts();
      return true;
    }
    if (historySearch.handleSearchKey(text, key)) return true;
    const current = draftBuffer.current;
    if (images.handleImageKey(key, current.cursor)) return true;
    if (key.super || key.hyper) return true;
    if (
      draftBuffer.vimEnabled() &&
      draftBuffer.vim.mode !== 'INSERT' &&
      controls.footer() === null &&
      !key.ctrl &&
      !key.meta
    ) {
      // The router has already tried remappable commands. Only character arguments
      // and coalesced text that cannot represent a single key reach this fallback.
      const pending = draftBuffer.vim.pending?.kind;
      const cleanText = safeText(text);
      if (pending === 'replace' || pending === 'find') draftBuffer.applyVim(cleanText);
      else if (
        draftBuffer.vim.mode === 'NORMAL' &&
        !draftBuffer.vim.pending &&
        !draftBuffer.vim.count &&
        text === '?' &&
        (!current.value || keymapStore.get().bindings.get('Vim')?.get('?') === 'vim:?')
      ) {
        if (!current.value) openShortcuts();
        else draftBuffer.applyVim('?');
      } else if (text && !key.shift && !key.return && !key.escape && !key.tab && graphemes(cleanText).length > 1)
        draftBuffer.pasteIntoDraft(text);
      else if (draftBuffer.vim.pending || draftBuffer.vim.count) draftBuffer.applyVim('');
      return true;
    }

    if (!draftBuffer.vimEnabled() && !key.ctrl && !key.meta && text === '?' && !current.value) {
      openShortcuts();
      return true;
    }
    if (key.escape || key.return || key.tab) return true;
    return draftBuffer.handleEditKey(text, key, {
      cycleEffort: controls.cycleEffort,
      acceptStartupSuggestion,
      onEmptyHomeEnd: options.onEmptyHomeEnd,
      onPasteText: draftBuffer.pasteIntoDraft,
    });
  };

  const wrappedVim = new WeakMap<
    Record<string, (stroke: Keystroke) => boolean>,
    Record<string, (stroke: Keystroke) => boolean>
  >();
  const wrapVim = (bindings: Record<string, (stroke: Keystroke) => boolean>) => {
    let wrapped = wrappedVim.get(bindings);
    if (wrapped) return wrapped;
    wrapped = Object.fromEntries(
      Object.entries(bindings).map(([action, handler]) => [
        action,
        (stroke: Keystroke) => {
          if (!hasShortcutsRef() && !historySearch.isOpen()) {
            if (images.selectedImage() !== null) {
              if (
                stroke.key === 'backspace' ||
                stroke.key === 'delete' ||
                stroke.key === 'escape' ||
                stroke.key === 'up' ||
                stroke.key === 'left' ||
                stroke.key === 'right' ||
                stroke.key === 'down'
              ) {
                return false;
              }
              if (stroke.key !== 'enter') images.setSelectedImage(null);
            } else if (
              stroke.key === 'left' &&
              !stroke.ctrl &&
              !stroke.alt &&
              !stroke.super &&
              draftBuffer.current.cursor === 0 &&
              client.imageAttachments().length > 0 &&
              !draftBuffer.vim.pending &&
              !draftBuffer.vim.count &&
              draftBuffer.vim.mode === 'NORMAL'
            ) {
              return false;
            }
          }
          return handler(stroke);
        },
      ]),
    );
    wrappedVim.set(bindings, wrapped);
    return wrapped;
  };

  const composerHandlers: ContextHandlers = {
    Global: {
      'history:search': () => {
        if (!dismissShortcuts()) historySearch.searchOpen();
      },
      'app:toggleTodos': guarded(() => controls.bridge(options.onToggleTasks, 'task visibility is not connected')),
    },
    get Vim() {
      const bindings = draftBuffer.vimBindings();
      return bindings ? wrapVim(bindings) : undefined;
    },
    Chat: {
      'chat:submit': guarded(() => enter()),
      'chat:queueSubmit': guarded(() => void submitController.submit()),
      'chat:sendNow': guarded(submitController.sendNow),
      'chat:newline': guarded(() => draftBuffer.change(insertText(draftBuffer.current, '\n'), false)),
      'chat:modelPicker': guarded(() => {
        if (options.onCommand) {
          void (async () => {
            try {
              await options.onCommand!('/model');
            } catch {
              report(tr('Model picker failed; draft kept.', 'Không mở được bộ chọn mô hình. Bản nháp vẫn được giữ.'));
            }
          })();
        } else report(tr('Not implemented: model picker is not connected.', 'Phiên này chưa hỗ trợ bộ chọn mô hình.'));
      }),
      'chat:fastMode': guarded(() => void controls.toggleFastMode()),
      'chat:thinkingToggle': guarded(() => void controls.toggleThinking()),
      'chat:clearInput': guarded(() => controls.bridge(options.onRedraw, 'screen redraw bridge')),
      'chat:undo': guarded(() => draftBuffer.undoEdit()),
      'chat:externalEditor': guarded(() => controls.bridge(options.onEditor, '$EDITOR bridge')),
      'chat:stash': guarded(draftBuffer.stashPrompt),
      'chat:imagePaste': guarded(images.pasteClipboardImage),
      'chat:suspend': guarded(() => controls.bridge(options.onSuspend, 'terminal suspend bridge')),
      'chat:killAgents': guarded(controls.killAgents),
      'task:background': guarded(() => {
        void (async () => {
          try {
            const moved = await callClient(client, 'backgroundCurrentTask');
            report(
              moved
                ? tr('Task moved to background.', 'Đã chuyển tác vụ sang chạy nền.')
                : tr('No foreground task can be moved to background.', 'Không có tác vụ nào để chuyển sang chạy nền.'),
            );
          } catch {
            report(tr('Task could not be moved to background.', 'Không chuyển được tác vụ sang chạy nền.'));
          }
        })();
      }),
      'history:previous': guarded(() => {
        if (images.selectedImage() !== null) return;
        historySearch.navigate(-1);
      }),
      'history:next': guarded(() => {
        if (images.selectedImage() !== null) {
          images.setSelectedImage(null);
          return;
        }
        // Down on an empty input with nothing to scroll to moves focus to the footer's agent entry.
        if (!draftBuffer.current.value && !historySearch.isNavigating() && controls.runningTasks().length)
          controls.setFooter(0);
        else historySearch.navigate(1);
      }),
    },
    Footer: {
      'footer:next': controls.inFooter(() => controls.moveFooter(1)),
      'footer:previous': controls.inFooter(() => controls.moveFooter(-1)),
      'footer:up': controls.inFooter(() => controls.setFooter(null)),
      'footer:clearSelection': controls.inFooter(() => controls.setFooter(null)),
      'footer:down': controls.inFooter(controls.openFooter),
      'footer:open': controls.inFooter(controls.openFooter),
      'footer:close': controls.closeFooter,
      'footer:stop': controls.closeFooter,
    },
    Autocomplete: {
      'autocomplete:accept': () => {
        if (dismissShortcuts()) return true;
        if (historySearch.isOpen()) return false;
        const ctx = context();
        if (canComplete() && ctx?.midPrompt && !ctx.query && (!menu.expanded || menu.dismissed)) {
          menu.setDismissed(false);
          menu.setExpanded(true);
          return true;
        }
        const list = items();
        const item = list[selected()] ?? list[0];
        if (!item) return acceptStartupSuggestion();
        acceptCompletion(item);
        return true;
      },
      'autocomplete:dismiss': () => {
        if (!completionActive() || historySearch.isOpen()) return false;
        menu.setDismissed(true);
        return true;
      },
      'autocomplete:previous': listing(() => {
        const list = items();
        const current = selected();
        menu.setSelected(current <= 0 ? list.length - 1 : current - 1);
      }),
      'autocomplete:next': listing(() => {
        const list = items();
        menu.setSelected((selected() + 1) % list.length);
      }),
    },
  };

  const searchHandlers: ContextHandlers = {
    HistorySearch: {
      'historySearch:previous': () => {
        historySearch.searchMove(1);
      },
      'historySearch:next': () => {
        historySearch.searchMove(-1);
      },
      'historySearch:accept': () => {
        historySearch.acceptSearch();
      },
      'historySearch:cancel': () => {
        historySearch.closeSearch(true);
      },
      'historySearch:scope': () => {
        historySearch.cycleScope();
      },
    },
    DiffPanel: {
      'diff:focus': () => true,
      'diff:blur': () => true,
      'diff:scrollUp': () => true,
      'diff:scrollDown': () => true,
    },
    Chat: {
      'chat:cycleMode': () => true,
      'chat:cancel': () => {
        historySearch.closeSearch(true);
        return true;
      },
      'history:previous': () => {
        historySearch.searchMove(1);
        return true;
      },
      'history:next': () => {
        historySearch.searchMove(-1);
        return true;
      },
    },
    Global: {
      'history:search': () => {
        if (!dismissShortcuts()) historySearch.searchOpen();
      },
      'app:toggleTranscript': () => true,
      'app:toggleTodos': () => true,
    },
  };

  const sharedRouter = useKeyRouter();
  const searchEnabled = useInputEnabled(() => options.isActive !== false && !!historySearch.search());
  if (sharedRouter) {
    createKeybindings(composerHandlers, {
      isActive: () => options.isActive !== false && !historySearch.search(),
      onKey,
    });
    createComputed(() => {
      if (!searchEnabled()) return;
      // Register on open so this modal layer outranks outer shell bindings (Shift+Tab, Ctrl+O) in the same context.
      const reg = sharedRouter.register({
        active: true,
        rawFirst: true,
        handlers: searchHandlers,
        onKey: (text, key) => historySearch.handleSearchKey(text, key),
      });
      // Non-printable unbound keys (Backspace, Ctrl+U) skip rawFirst and fall through to standard raws().
      const fallback = sharedRouter.register({
        active: true,
        handlers: {},
        onKey: (text, key) => historySearch.handleSearchKey(text, key),
      });
      onCleanup(() => {
        reg.dispose();
        fallback.dispose();
      });
    });
  } else {
    createKeybindings(() => (historySearch.search() ? searchHandlers : composerHandlers), {
      isActive: () => options.isActive !== false,
      onKey: (text, key) => (historySearch.search() ? historySearch.handleSearchKey(text, key) : onKey(text, key)),
    });
  }

  let renderer: ReturnType<typeof useRenderer> | undefined;
  try {
    renderer = useRenderer();
  } catch {
    renderer = undefined;
  }
  if (renderer?.keyInput?.prependListener) {
    const swallowCtrlX = (event: KeyEvent) => {
      if (
        event.eventType === 'release' ||
        !searchEnabled() ||
        !event.ctrl ||
        event.meta ||
        event.option ||
        event.super ||
        event.shift ||
        event.name.toLowerCase() !== 'x'
      ) {
        return;
      }
      const stroke: Keystroke = {key: 'x', ctrl: true, alt: false, shift: false, super: false};
      const keymap = keymapStore.get();
      if (!lookup(keymap, 'HistorySearch', [stroke]) && lookup(keymap, 'Global', [stroke]) !== 'history:search') {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    renderer.keyInput.prependListener('keypress', swallowCtrlX);
    onCleanup(() => renderer?.keyInput?.off('keypress', swallowCtrlX));
  }
  // OpenTUI separates bracketed paste from keystrokes. Respect the input scope.
  const pasteEnabled = useInputEnabled();
  usePaste(event => {
    if (!pasteEnabled() || event.defaultPrevented || event.propagationStopped) return;
    if (options.isActive === false && !options.onPasteFocus?.()) return;
    event.preventDefault();
    event.stopPropagation();
    images.pasteDroppedImages(pasteDecoder.decode(event.bytes));
  });
}
