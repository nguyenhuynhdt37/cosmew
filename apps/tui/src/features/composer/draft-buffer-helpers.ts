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
        // Find/replace consume the actual character even if that key has a remap.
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

export function handleDraftEditKey(
  current: PasteState,
  text: string,
  key: Key,
  actions: DraftEditActions,
  callbacks: DraftEditCallbacks,
): boolean {
  if (key.shift && (key.upArrow || key.downArrow) && !key.ctrl && !key.meta) {
    if (callbacks.cycleEffort(key.upArrow)) return true;
    // A model without effort levels: Shift+↑/↓ extends the selection by a line.
    const vertical = verticalMove(current, key.upArrow ? -1 : 1, actions.inputWidth());
    const target = vertical ? vertical.cursor : key.upArrow ? 0 : current.value.length;
    actions.change(moveTo(current, target, true), false);
    return true;
  }
  if (key.meta || key.ctrl) {
    const letter = text.toLowerCase();
    if (key.backspace || (key.meta && key.delete)) actions.kill('deleteWordBack');
    else if (key.leftArrow || key.rightArrow || (key.meta && (letter === 'b' || letter === 'f'))) {
      const left = key.leftArrow || letter === 'b';
      const cursor = left ? wordLeft(current.value, current.cursor) : wordRight(current.value, current.cursor);
      actions.change(moveTo(current, cursor, key.shift), false);
    } else if (key.meta && letter === 'd') actions.kill('killWordForward');
    else if (key.meta && letter === 'y') actions.yankPop();
    else if (key.ctrl && letter === 'y') actions.yankText();
    else if (key.ctrl && letter === 'a') actions.change(edit(current, 'start'), false);
    else if (key.ctrl && letter === 'e') actions.change(edit(current, 'end'), false);
    else if (key.ctrl && letter === 'k') actions.kill('killEnd');
    else if (key.ctrl && letter === 'u') actions.kill('killStart');
    else if (key.ctrl && letter === 'w') actions.kill('killWord');
    return true;
  }
  if (key.leftArrow || key.rightArrow) {
    if (key.rightArrow && !key.shift && callbacks.acceptStartupSuggestion()) return true;
    const next = moveCursor(current, key.leftArrow ? -1 : 1, key.shift);
    const cursorInsideWord = /^\S/.test(next.value.slice(next.cursor));
    actions.change(next, !key.shift && cursorInsideWord);
  } else if (key.home || key.end) {
    if (key.shift) actions.change(moveTo(current, lineEdge(current, key.home ? 'start' : 'end'), true), false);
    else if (!current.value) callbacks.onEmptyHomeEnd?.(key.home ? 'start' : 'end');
    else actions.change(edit(current, key.home ? 'start' : 'end'), false);
  } else if (key.upArrow || key.downArrow || key.pageUp || key.pageDown) return true;
  else if (key.backspace || key.delete) actions.change(edit(current, key.backspace ? 'backspace' : 'delete'));
  else if (text) {
    if (text.length > 1 && /[\r\n]/.test(text)) callbacks.onPasteText(text);
    else {
      const next = insertText(current, safeText(text));
      const code = text === ':' ? emojiShortcode(next.value, next.cursor) : undefined;
      actions.change(code ? replaceRange(next, code.from, next.cursor, code.emoji) : next);
    }
  }
  return true;
}
