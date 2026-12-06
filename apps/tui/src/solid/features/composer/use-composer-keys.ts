import {usePaste} from '@opentui/solid';
import {type Keystroke} from '../../../core/hooks/keymap/keystroke';
import {insertText} from '../../../core/features/composer/logic';
import {useInputEnabled} from '../../contexts/input-scope';
import {createKeybindings} from '../../contexts/keymap';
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
  const searching =
    <T extends unknown[]>(fn: (...args: T) => void) =>
    (...args: T) => {
      if (!historySearch.isOpen()) return false;
      fn(...args);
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
      if (pending === 'replace' || pending === 'find') draftBuffer.applyVim(safeText(text));
      else if (text && !key.shift && !key.return && !key.escape && !key.tab && [...text].length > 1)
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

  createKeybindings(
    {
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
                report('Model picker failed; draft kept.');
              }
            })();
          } else report('Not implemented: model picker is not connected.');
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
          try {
            if (options.onBackgroundTask) options.onBackgroundTask();
            else
              report(
                client.backgroundCurrentTask()
                  ? 'Task moved to background.'
                  : 'No foreground task can be moved to background.',
              );
          } catch {
            report('Task could not be moved to background.');
          }
        }),
        'history:previous': guarded(() => historySearch.navigate(-1)),
        'history:next': guarded(() => {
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
      HistorySearch: {
        'historySearch:previous': searching(() => historySearch.searchMove(1)),
        'historySearch:next': searching(() => historySearch.searchMove(-1)),
        'historySearch:accept': searching(historySearch.acceptSearch),
        'historySearch:cancel': searching(() => historySearch.closeSearch(true)),
        'historySearch:scope': searching(historySearch.cycleScope),
      },
    },
    {isActive: () => options.isActive !== false, onKey},
  );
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
