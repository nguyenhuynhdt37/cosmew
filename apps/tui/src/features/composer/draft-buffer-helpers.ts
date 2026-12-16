import {VIM_COMMANDS} from '../../keymap/defaults';
import {isPrintable, type Keystroke} from '../../keymap/keystroke';
import {
  edit,
  emojiShortcode,
  insertText,
  lineEdge,
  moveCursor,
  moveTo,
  verticalMove,
  wordLeft,
  wordRight,
  type EditAction,
} from './logic';
import type {VimState} from './vim';
import type {Key} from '../../platform/input/opentui-key';
import {safeText} from '../../ui/primitives/text-line';
import {replaceRange, type PasteState} from '../paste/main';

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

export function createVimBindings(
  getVim: () => VimState,
  applyVim: (token: string) => boolean,
): {
  modalBindings: Record<string, (stroke: Keystroke) => boolean>;
  insertBindings: Record<string, (stroke: Keystroke) => boolean>;
} {
  const modalBindings = Object.fromEntries(
    VIM_COMMANDS.map(({token}) => [
      `vim:${token === ' ' ? 'space' : token}`,
      (stroke: Keystroke) => {
        // Tìm/thay thế tiêu thụ đúng ký tự thực tế ngay cả khi phím đó đã được gán lại.
        const pending = getVim().pending?.kind;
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
  return {modalBindings, insertBindings};
}

export interface DraftEditCallbacks {
  cycleEffort: (up: boolean) => boolean;
  acceptStartupSuggestion: () => boolean;
  onEmptyHomeEnd?: (edge: 'start' | 'end') => void;
  onPasteText: (text: string) => void;
}

export interface DraftEditActions {
  inputWidth: () => number;
  change: (next: PasteState, showMenu?: boolean) => void;
  kill: (action: EditAction) => void;
  yankText: () => void;
  yankPop: () => void;
}

function handleModifiedDraftKey(current: PasteState, text: string, key: Key, actions: DraftEditActions): void {
  const letter = text.toLowerCase();
  if (key.backspace || (key.meta && key.delete)) {
    actions.kill('deleteWordBack');
    return;
  }
  if (key.leftArrow || key.rightArrow || (key.meta && (letter === 'b' || letter === 'f'))) {
    const left = key.leftArrow || letter === 'b';
    const cursor = left ? wordLeft(current.value, current.cursor) : wordRight(current.value, current.cursor);
    actions.change(moveTo(current, cursor, key.shift), false);
    return;
  }
  if (key.meta && letter === 'd') return actions.kill('killWordForward');
  if (key.meta && letter === 'y') return actions.yankPop();
  if (!key.ctrl) return;

  switch (letter) {
    case 'y':
      actions.yankText();
      return;
    case 'a':
      actions.change(edit(current, 'start'), false);
      return;
    case 'e':
      actions.change(edit(current, 'end'), false);
      return;
    case 'k':
      actions.kill('killEnd');
      return;
    case 'u':
      actions.kill('killStart');
      return;
    case 'w':
      actions.kill('killWord');
      return;
  }
}

function handleHorizontalDraftKey(
  current: PasteState,
  key: Key,
  actions: DraftEditActions,
  callbacks: DraftEditCallbacks,
): void {
  if (key.rightArrow && !key.shift && callbacks.acceptStartupSuggestion()) return;
  const next = moveCursor(current, key.leftArrow ? -1 : 1, key.shift);
  const cursorInsideWord = /^\S/.test(next.value.slice(next.cursor));
  actions.change(next, !key.shift && cursorInsideWord);
}

function handleHomeEndDraftKey(
  current: PasteState,
  key: Key,
  actions: DraftEditActions,
  callbacks: DraftEditCallbacks,
): void {
  const edge = key.home ? 'start' : 'end';
  if (key.shift) {
    actions.change(moveTo(current, lineEdge(current, edge), true), false);
    return;
  }
  if (!current.value) {
    callbacks.onEmptyHomeEnd?.(edge);
    return;
  }
  actions.change(edit(current, edge), false);
}

function handleDraftTextInsert(
  current: PasteState,
  text: string,
  actions: DraftEditActions,
  callbacks: DraftEditCallbacks,
): void {
  if (text.length > 1 && /[\r\n]/.test(text)) {
    callbacks.onPasteText(text);
    return;
  }
  const next = insertText(current, safeText(text));
  const code = text === ':' ? emojiShortcode(next.value, next.cursor) : undefined;
  actions.change(code ? replaceRange(next, code.from, next.cursor, code.emoji) : next);
}

export function handleDraftEditKey(
  current: PasteState,
  text: string,
  key: Key,
  actions: DraftEditActions,
  callbacks: DraftEditCallbacks,
): boolean {
  if (key.shift && (key.upArrow || key.downArrow) && !key.ctrl && !key.meta) {
    if (callbacks.cycleEffort(key.upArrow)) return true;
    // Model không có mức effort: Shift+↑/↓ mở rộng vùng chọn thêm một dòng.
    const vertical = verticalMove(current, key.upArrow ? -1 : 1, actions.inputWidth());
    const target = vertical ? vertical.cursor : key.upArrow ? 0 : current.value.length;
    actions.change(moveTo(current, target, true), false);
    return true;
  }
  if (key.meta || key.ctrl) {
    handleModifiedDraftKey(current, text, key, actions);
    return true;
  }
  if (key.leftArrow || key.rightArrow) {
    handleHorizontalDraftKey(current, key, actions, callbacks);
    return true;
  }
  if (key.home || key.end) {
    handleHomeEndDraftKey(current, key, actions, callbacks);
    return true;
  }
  if (key.upArrow || key.downArrow || key.pageUp || key.pageDown) return true;
  if (key.backspace || key.delete) {
    actions.change(edit(current, key.backspace ? 'backspace' : 'delete'));
    return true;
  }
  if (text) handleDraftTextInsert(current, text, actions, callbacks);
  return true;
}
