import {useTranslateText} from '../../contexts/ui-language';
import {createEffect, createSignal, on, onCleanup} from 'solid-js';
import {VIM_COMMANDS} from '../../../core/hooks/keymap/defaults';
import {isPrintable, type Keystroke} from '../../../core/hooks/keymap/keystroke';
import {
  edit,
  editSpan,
  emojiShortcode,
  insertText,
  lineEdge,
  moveCursor,
  moveTo,
  spanText,
  verticalMove,
  wordLeft,
  wordRight,
  type EditAction,
} from '../../../core/features/composer/logic';
import {createVimState, reconcileVim, stepVim, vimSelection, type VimState} from '../../../core/features/composer/vim';
import type {CosmewClient} from '../../contexts/client';
import type {Key} from '../../core/key';
import {safeText} from '../../ui';
import {createPasteState, expandPastes, insertPaste, replaceRange, type PasteState} from '../paste';

export interface DraftBufferOptions {
  client: CosmewClient;
  initialValue?: string;
  inputWidth: () => number;
  rerender: () => void;
  report: (message: string) => void;
  onDraftUpdated?: (previous: PasteState, next: PasteState, showMenu: boolean) => void;
  onEscapeAtClear?: () => void;
  onVimCommand?: {
    dismissShortcuts: () => boolean;
    isBlocked: () => boolean;
    clearSelectedImage: () => void;
    dismissMenu: () => void;
    onSubmit: () => void;
    onSearchOpen: () => void;
    onOlderHistory: () => void;
    onNewerHistory: (current: PasteState) => void;
    onHelp: () => void;
  };
}

export function vimPendingLabel(state: VimState): string {
  if (state.mode === 'INSERT') return '';
  const {pending, count} = state;
  if (!pending) return count ? String(count) : '';
  if (pending.kind === 'operator') {
    return `${pending.typed ? pending.count : ''}${pending.op}${count ? count : ''}`;
  }
  const prefixCount = pending.count > 1 ? String(pending.count) : '';
  if (pending.kind === 'object' || pending.kind === 'find' || pending.kind === 'g') {
    return `${pending.op ?? ''}${prefixCount}${pending.key}`;
  }
  return `${prefixCount}${pending.key}`;
}

export function useDraftBuffer(options: DraftBufferOptions) {
  const tr = useTranslateText();
  const {client} = options;
  const [vimEnabled, setVimEnabled] = createSignal(client.editorMode() === 'vim');
  onCleanup(client.subscribeEditorMode(() => setVimEnabled(client.editorMode() === 'vim')));

  let vim: VimState = createVimState();
  let insertUndo = false;
  /** Text removed by Ctrl+K/U/W/Alt+D, Ctrl+C and Esc Esc, newest first; Ctrl+Y pastes the newest, Alt+Y cycles. */
  let killRing: string[] = [];
  let yank: {start: number; length: number; index: number} | null = null;
  /** True while the previous command was a kill: the next kill joins the same ring entry (Emacs/readline). */
  let lastKill = false;
  const [deletedHint, setDeletedHint] = createSignal(false);
  let undo: PasteState[] = [];
  let redo: PasteState[] = [];
  let stash: PasteState | null = null;

  const [draft, setDraft] = createSignal<PasteState>(createPasteState(safeText(options.initialValue ?? '')));
  let draftRef = draft();
  const update = (next: PasteState) => {
    draftRef = next;
    setDraft(next);
  };

  createEffect(
    on(
      vimEnabled,
      () => {
        vim = createVimState();
        insertUndo = false;
        if (draftRef.selectionAnchor !== undefined) update({...draftRef, selectionAnchor: undefined});
        options.rerender();
      },
      {defer: true},
    ),
  );

  const rememberUndo = (previous: PasteState, groupInsert: boolean) => {
    redo = [];
    if (groupInsert && insertUndo) return;
    undo.push(previous);
    if (undo.length > 100) undo.shift();
    insertUndo = groupInsert;
  };

  const change = (next: PasteState, showMenu = true, keepYank = false, keepKill = false, fromVim = false) => {
    if (!keepYank) yank = null;
    if (!keepKill) lastKill = false;
    const previous = draftRef;
    if (previous.value !== next.value || previous.pastes !== next.pastes) {
      rememberUndo(previous, vimEnabled() && vim.mode === 'INSERT');
    }
    if (vimEnabled() && !fromVim) {
      const reconciled = reconcileVim(vim, previous, next);
      if (reconciled.state !== vim) {
        vim = reconciled.state;
        options.rerender();
      }
      next = reconciled.draft;
    }
    options.onEscapeAtClear?.();
    if (previous.value !== next.value) setDeletedHint(false);
    update(next);
    options.onDraftUpdated?.(previous, next, showMenu);
  };

  const pushKill = (text: string, backward = false) => {
    if (!text) return;
    const [top, ...rest] = killRing;
    killRing =
      lastKill && top !== undefined ? [backward ? text + top : top + text, ...rest] : [text, ...killRing].slice(0, 10);
  };

  const remember = (state: PasteState) => {
    pushKill(expandPastes(state));
  };

  const kill = (action: EditAction) => {
    const current = draftRef;
    const span = editSpan(current, action);
    if (!span) return;
    pushKill(spanText(current, span[0], span[1]), action !== 'killEnd' && action !== 'killWordForward');
    change(replaceRange(current, span[0], span[1], ''), false, false, true);
    lastKill = true;
    // Killing a line part (Ctrl+U / Ctrl+K) offers Ctrl+Y in the slot, like clearing the input does.
    if (action === 'killStart' || action === 'killEnd') setDeletedHint(true);
  };

  const yankText = () => {
    const current = draftRef;
    const text = killRing[0];
    if (!text) return;
    const start = Math.min(current.cursor, current.selectionAnchor ?? current.cursor);
    change(insertText(current, text), false, true);
    yank = {start, length: text.length, index: 0};
  };

  const yankPop = () => {
    const current = draftRef;
    const last = yank;
    const ring = killRing;
    if (!last || ring.length < 2 || current.cursor !== last.start + last.length) return;
    const index = (last.index + 1) % ring.length;
    change(replaceRange(current, last.start, last.start + last.length, ring[index]!), false, true);
    yank = {start: last.start, length: ring[index]!.length, index};
  };

  const undoEdit = (forward = false) => {
    const source = forward ? redo : undo;
    const destination = forward ? undo : redo;
    const previous = source.pop();
    if (!previous) return false;
    const current = draftRef;
    destination.push(current);
    insertUndo = false;
    if (vimEnabled()) vim = {...vim, insert: undefined, column: undefined};
    update(vimEnabled() ? reconcileVim(vim, current, previous).draft : previous);
    options.onDraftUpdated?.(current, previous, false);
    return true;
  };

  const stashPrompt = () => {
    const current = draftRef;
    if (current.value) {
      if (stash) {
        options.report(
          tr(
            'A prompt is already stashed; restore it from an empty input first.',
            'Đã có lời nhắc cất tạm. Hãy khôi phục nó từ ô nhập trống trước.',
          ),
        );
        return;
      }
      stash = current;
      change(createPasteState(), false);
      options.report(
        tr(
          'Prompt stashed. Press Ctrl+S on empty input to restore.',
          'Đã cất tạm lời nhắc. Nhấn Ctrl+S khi ô nhập trống để khôi phục.',
        ),
      );
    } else if (stash) {
      change(stash, false);
      stash = null;
      options.report(tr('Prompt restored.', 'Đã khôi phục lời nhắc.'));
    }
  };

  const pasteIntoDraft = (text: string) => {
    const current = draftRef;
    const selection = vimEnabled() ? vimSelection(vim, current) : undefined;
    if (selection) {
      vim = {...vim, mode: 'NORMAL', anchor: undefined, pending: undefined, count: 0};
      options.rerender();
    }
    change(
      insertPaste(selection ? {...current, selectionAnchor: selection[0], cursor: selection[1]} : current, text),
      false,
    );
  };

  const resetAfterSubmit = (snapshot: PasteState) => {
    undo = [];
    redo = [];
    insertUndo = false;
    if (vimEnabled())
      vim = {
        ...createVimState(),
        mode: vim.mode,
        register: vim.register,
        find: vim.find,
      };
    if (draftRef === snapshot) update(createPasteState());
  };

  const applyVim = (token: string) => {
    const vimHandlers = options.onVimCommand;
    if (!vimEnabled() || !vimHandlers || vimHandlers.isBlocked()) return false;
    if (vimHandlers.dismissShortcuts()) return true;
    const current = draftRef;
    const before = vim;
    if (before.mode === 'INSERT' && token !== 'escape' && token !== 'enter') return false;
    const result = stepVim(before, current, token, options.inputWidth());
    if (result.consumed === false) return false;
    vim = result.state;
    if (result.state.mode !== 'INSERT' || before.mode !== 'INSERT') insertUndo = false;
    if (result.draft !== current) change(result.draft, false, false, false, true);
    if (result.state !== before) options.rerender();
    if (token === 'escape') {
      vimHandlers.clearSelectedImage();
      vimHandlers.dismissMenu();
    }
    switch (result.effect) {
      case 'submit':
        vimHandlers.onSubmit();
        break;
      case 'undo':
        undoEdit();
        break;
      case 'redo':
        if (!undoEdit(true)) vimHandlers.onSearchOpen();
        break;
      case 'history':
        vimHandlers.onSearchOpen();
        break;
      case 'older':
        vimHandlers.onOlderHistory();
        break;
      case 'newer':
        vimHandlers.onNewerHistory(current);
        break;
      case 'help':
        vimHandlers.onHelp();
        break;
    }
    return true;
  };

  const modalBindings = Object.fromEntries(
    VIM_COMMANDS.map(({token}) => [
      `vim:${token === ' ' ? 'space' : token}`,
      (stroke: Keystroke) => {
        // Find/replace consume the actual character even if that key has a remap.
        const pending = vim.pending?.kind;
        if (
          (pending === 'replace' || pending === 'find') &&
          !stroke.ctrl &&
          !stroke.alt &&
          !stroke.super &&
          stroke.key !== 'escape' &&
          stroke.key !== 'enter'
        ) {
          const char = stroke.key === 'space' ? ' ' : stroke.shift ? stroke.key.toUpperCase() : stroke.key;
          return applyVim(isPrintable(stroke) ? char : '');
        }
        return applyVim(token);
      },
    ]),
  );
  const insertBindings = {'vim:escape': modalBindings['vim:escape']!, 'vim:enter': modalBindings['vim:enter']!};

  const handleEditKey = (
    text: string,
    key: Key,
    callbacks: {
      cycleEffort: (up: boolean) => boolean;
      acceptStartupSuggestion: () => boolean;
      onEmptyHomeEnd?: (edge: 'start' | 'end') => void;
      onPasteText: (text: string) => void;
    },
  ): boolean => {
    const current = draftRef;
    if (key.shift && (key.upArrow || key.downArrow) && !key.ctrl && !key.meta) {
      if (callbacks.cycleEffort(key.upArrow)) return true;
      // A model without effort levels: Shift+↑/↓ extends the selection by a line.
      const vertical = verticalMove(current, key.upArrow ? -1 : 1, options.inputWidth());
      const target = vertical ? vertical.cursor : key.upArrow ? 0 : current.value.length;
      change(moveTo(current, target, true), false);
      return true;
    }
    if (key.meta || key.ctrl) {
      const letter = text.toLowerCase();
      if (key.backspace || (key.meta && key.delete)) kill('deleteWordBack');
      else if (key.leftArrow || key.rightArrow || (key.meta && (letter === 'b' || letter === 'f'))) {
        const left = key.leftArrow || letter === 'b';
        const cursor = left ? wordLeft(current.value, current.cursor) : wordRight(current.value, current.cursor);
        change(moveTo(current, cursor, key.shift), false);
      } else if (key.meta && letter === 'd') kill('killWordForward');
      else if (key.meta && letter === 'y') yankPop();
      else if (key.ctrl && letter === 'y') yankText();
      else if (key.ctrl && letter === 'a') change(edit(current, 'start'), false);
      else if (key.ctrl && letter === 'e') change(edit(current, 'end'), false);
      else if (key.ctrl && letter === 'k') kill('killEnd');
      else if (key.ctrl && letter === 'u') kill('killStart');
      else if (key.ctrl && letter === 'w') kill('killWord');
      return true;
    }
    if (key.leftArrow || key.rightArrow) {
      if (key.rightArrow && !key.shift && callbacks.acceptStartupSuggestion()) return true;
      const next = moveCursor(current, key.leftArrow ? -1 : 1, key.shift);
      const cursorInsideWord = /^\S/.test(next.value.slice(next.cursor));
      change(next, !key.shift && cursorInsideWord);
    } else if (key.home || key.end) {
      if (key.shift) change(moveTo(current, lineEdge(current, key.home ? 'start' : 'end'), true), false);
      else if (!current.value) callbacks.onEmptyHomeEnd?.(key.home ? 'start' : 'end');
      else change(edit(current, key.home ? 'start' : 'end'), false);
    } else if (key.upArrow || key.downArrow || key.pageUp || key.pageDown) return true;
    else if (key.backspace || key.delete) change(edit(current, key.backspace ? 'backspace' : 'delete'));
    else if (text) {
      if (text.length > 1 && /[\r\n]/.test(text)) callbacks.onPasteText(text);
      else {
        const next = insertText(current, safeText(text));
        const code = text === ':' ? emojiShortcode(next.value, next.cursor) : undefined;
        change(code ? replaceRange(next, code.from, next.cursor, code.emoji) : next);
      }
    }
    return true;
  };

  return {
    draft,
    get current() {
      return draftRef;
    },
    update,
    change,
    vimEnabled,
    get vim() {
      return vim;
    },
    get vimPending() {
      return vimEnabled() ? vimPendingLabel(vim) : '';
    },
    setVim: (next: VimState) => {
      vim = next;
    },
    clearVimColumn: () => {
      vim = {...vim, column: undefined};
    },
    applyVim,
    vimBindings: () => (vimEnabled() ? (vim.mode === 'INSERT' ? insertBindings : modalBindings) : undefined),
    reconcileDraft: (from: PasteState, to: PasteState) => (vimEnabled() ? reconcileVim(vim, from, to).draft : to),
    deletedHint,
    setDeletedHint,
    remember,
    undoEdit,
    stashPrompt,
    pasteIntoDraft,
    resetAfterSubmit,
    handleEditKey,
  };
}
