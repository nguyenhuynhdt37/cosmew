import {useTranslateText} from '../../../contexts/ui-language';
import {createEffect, createSignal, on, onCleanup} from 'solid-js';
import {editSpan, insertText, spanText, type EditAction} from '../logic';
import {createVimState, reconcileVim, stepVim, vimSelection, type VimState} from '../vim';
import type {CosmewClient} from '../../../contexts/client';
import type {Key} from '../../../platform/input/opentui-key';
import {safeText} from '../../../ui/primitives/text-line';
import {createPasteState, expandPastes, insertPaste, replaceRange, type PasteState} from '../../paste/main';
import {createVimBindings, handleDraftEditKey, vimPendingLabel, type DraftEditCallbacks} from '../draft-buffer-helpers';

export {vimPendingLabel};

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

export function useDraftBuffer(options: DraftBufferOptions) {
  const tr = useTranslateText();
  const {client} = options;
  const [vimEnabled, setVimEnabled] = createSignal(client.editorMode() === 'vim');
  onCleanup(client.subscribeEditorMode(() => setVimEnabled(client.editorMode() === 'vim')));

  let vim: VimState = createVimState();
  let insertUndo = false;
  /** Văn bản bị xóa bởi Ctrl+K/U/W/Alt+D, Ctrl+C và Esc Esc, mới nhất trước; Ctrl+Y dán mục mới nhất, Alt+Y xoay vòng. */
  let killRing: string[] = [];
  let yank: {start: number; length: number; index: number} | null = null;
  /** True khi lệnh trước là lệnh cắt (kill): lệnh cắt tiếp theo sẽ nối vào cùng mục kill ring (Emacs/readline). */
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
    // Cắt một phần dòng (Ctrl+U / Ctrl+K) cũng hiển thị gợi ý Ctrl+Y trên thanh, tương tự khi xóa ô nhập.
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

  const {modalBindings, insertBindings} = createVimBindings(() => vim, applyVim);

  const handleEditKey = (text: string, key: Key, callbacks: DraftEditCallbacks): boolean =>
    handleDraftEditKey(
      draftRef,
      text,
      key,
      {inputWidth: options.inputWidth, change, kill, yankText, yankPop},
      callbacks,
    );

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
