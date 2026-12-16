import type {KeyEvent} from '@opentui/core';
import {lookup} from '../../keymap/keymap';
import {keymapStore} from '../../keymap/store';
import type {Keystroke} from '../../keymap/keystroke';
import type {ContextHandlers} from '../../contexts/keymap';
import type {CosmewClient} from '../../contexts/client';
import type {useDraftBuffer} from './hooks/use-draft-buffer';
import type {useHistorySearch} from './hooks/use-history-search';
import type {useImageAttachments} from './hooks/use-image-attachments';

export function createVimBindingWrapper(deps: {
  client: CosmewClient;
  draftBuffer: ReturnType<typeof useDraftBuffer>;
  historySearch: ReturnType<typeof useHistorySearch>;
  images: ReturnType<typeof useImageAttachments>;
  hasShortcutsRef: () => boolean;
}) {
  const {client, draftBuffer, historySearch, images, hasShortcutsRef} = deps;
  const wrappedVim = new WeakMap<
    Record<string, (stroke: Keystroke) => boolean>,
    Record<string, (stroke: Keystroke) => boolean>
  >();
  return (bindings: Record<string, (stroke: Keystroke) => boolean>) => {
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
}

export function createSearchKeyHandlers(
  historySearch: ReturnType<typeof useHistorySearch>,
  dismissShortcuts: () => boolean,
): ContextHandlers {
  return {
    HistorySearch: {
      'historySearch:previous': () => {
        historySearch.searchMove(-1);
      },
      'historySearch:next': () => {
        historySearch.searchMove(1);
      },
      'historySearch:pageUp': () => {
        historySearch.searchPage(-1);
      },
      'historySearch:pageDown': () => {
        historySearch.searchPage(1);
      },
      'historySearch:accept': () => {
        historySearch.acceptSearch();
      },
      'historySearch:cancel': () => {
        historySearch.closeSearch(true);
      },
      'historySearch:scope': () => {
        historySearch.cycleScope(1);
      },
      'historySearch:scopePrevious': () => {
        historySearch.cycleScope(-1);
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
        historySearch.searchMove(-1);
        return true;
      },
      'history:next': () => {
        historySearch.searchMove(1);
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
}

export function shouldSwallowSearchCtrlX(event: KeyEvent, searchEnabled: boolean): boolean {
  if (
    event.eventType === 'release' ||
    !searchEnabled ||
    !event.ctrl ||
    event.meta ||
    event.option ||
    event.super ||
    event.shift ||
    event.name.toLowerCase() !== 'x'
  ) {
    return false;
  }
  const stroke: Keystroke = {key: 'x', ctrl: true, alt: false, shift: false, super: false};
  const keymap = keymapStore.get();
  return !lookup(keymap, 'HistorySearch', [stroke]) && lookup(keymap, 'Global', [stroke]) !== 'history:search';
}
