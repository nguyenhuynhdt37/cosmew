import {usePaste} from '@opentui/solid';
import {onCleanup, type Accessor} from 'solid-js';
import {readClipboardText} from '../../platform/clipboard/main';
import type {Key} from '../../platform/input/opentui-key';
import {graphemes, safeText, stringCells} from '../primitives/text-layout';
import {nextGrapheme, previousGrapheme} from '../../platform/input/text';
import {useInputEnabled} from '../../contexts/input-scope';
import {backspaceUnicode} from './use-filterable-list';

export interface CursorEditState {
  text: string;
  cursor: number;
}

const pasteDecoder = new TextDecoder();
const WORD_CLUSTER = /^[\p{L}\p{N}_]/u;

/** Keep a UTF-16 offset aligned to a valid grapheme boundary inside `text`. */
export function snapCursor(text: string, at: number): number {
  const clamped = Math.max(0, Math.min(at, text.length));
  return clamped === text.length ? text.length : Math.min(text.length, previousGrapheme(text, clamped + 1));
}

/** Trim `text` to at most `maxLength` UTF-16 code units without splitting a grapheme cluster. */
export function clampGraphemeLength(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  let end = 0;
  for (const {index, segment} of graphemes.segment(text)) {
    if (index + segment.length > maxLength) break;
    end = index + segment.length;
  }
  return text.slice(0, end);
}

/** Normalize typed or pasted text for single-line dialog fields without losing internal spaces. */
export function sanitizeInlineInput(raw: string, fromPaste: boolean): string {
  if (!fromPaste) return safeText(raw).replace(/[\r\n]/g, '');
  return safeText(raw)
    .replace(/\r\n?/g, '\n')
    .replace(/^\n+|\n+$/g, '')
    .replace(/\n+/g, ' ');
}

/** Insert `raw` at `cursor` within `maxLength`, advancing the cursor to the end of inserted text. */
export function insertAtCursor(
  state: CursorEditState,
  raw: string,
  fromPaste: boolean,
  maxLength: number,
): CursorEditState | undefined {
  const clean = sanitizeInlineInput(raw, fromPaste);
  if (!clean) return undefined;
  const at = snapCursor(state.text, state.cursor);
  const text = clampGraphemeLength(state.text.slice(0, at) + clean + state.text.slice(at), maxLength);
  return {text, cursor: snapCursor(text, at + clean.length)};
}

/** Remove the grapheme cluster immediately before `cursor`. */
export function backspaceAtCursor(state: CursorEditState): CursorEditState | undefined {
  const at = snapCursor(state.text, state.cursor);
  if (at === 0) return undefined;
  const before = backspaceUnicode(state.text.slice(0, at));
  return {text: before + state.text.slice(at), cursor: before.length};
}

/** Remove the grapheme cluster immediately after `cursor`. */
export function deleteAtCursor(state: CursorEditState): CursorEditState | undefined {
  const at = snapCursor(state.text, state.cursor);
  if (at >= state.text.length) return undefined;
  return {text: state.text.slice(0, at) + state.text.slice(nextGrapheme(state.text, at)), cursor: at};
}

/** Remove trailing whitespace and the preceding word before `cursor`, keeping grapheme boundaries intact. */
export function deleteWordAtCursor(state: CursorEditState): CursorEditState | undefined {
  const at = snapCursor(state.text, state.cursor);
  if (at === 0) return undefined;
  const segments = [...graphemes.segment(state.text.slice(0, at))];
  let end = segments.length;
  while (end > 0 && /^\s+$/.test(segments[end - 1]!.segment)) end--;
  if (end > 0) {
    const isWord = WORD_CLUSTER.test(segments[end - 1]!.segment);
    while (end > 0) {
      const seg = segments[end - 1]!.segment;
      if (/^\s+$/.test(seg) || WORD_CLUSTER.test(seg) !== isWord) break;
      end--;
    }
  }
  const start = end < segments.length ? segments[end]!.index : at;
  if (start === at) return undefined;
  return {text: state.text.slice(0, start) + state.text.slice(at), cursor: start};
}

/** Apply single-line cursor movement, grapheme/readline deletion, paste shortcut, or text insertion. */
export function applyCursorEditKey(
  state: CursorEditState,
  input: string,
  key: Pick<
    Key,
    | 'ctrl'
    | 'meta'
    | 'super'
    | 'escape'
    | 'return'
    | 'tab'
    | 'upArrow'
    | 'downArrow'
    | 'leftArrow'
    | 'rightArrow'
    | 'home'
    | 'end'
    | 'backspace'
    | 'delete'
  >,
  maxLength: number,
  onPaste: () => void,
): {handled: boolean; next?: CursorEditState} {
  const lower = input.toLowerCase();
  if ((key.ctrl || key.super || key.meta) && lower === 'v') {
    onPaste();
    return {handled: true};
  }
  if (key.ctrl && !key.meta && !key.super) {
    if (lower === 'a') return {handled: true, next: {text: state.text, cursor: 0}};
    if (lower === 'e') return {handled: true, next: {text: state.text, cursor: state.text.length}};
    if (lower === 'u') {
      const at = snapCursor(state.text, state.cursor);
      return {handled: true, next: at > 0 ? {text: state.text.slice(at), cursor: 0} : undefined};
    }
    if (lower === 'k') {
      const at = snapCursor(state.text, state.cursor);
      return {handled: true, next: at < state.text.length ? {text: state.text.slice(0, at), cursor: at} : undefined};
    }
    if (lower === 'w') return {handled: true, next: deleteWordAtCursor(state)};
  }
  if (key.meta && key.backspace) {
    return {handled: true, next: deleteWordAtCursor(state)};
  }
  if (key.ctrl || key.meta || key.super || key.escape || key.return || key.tab || key.upArrow || key.downArrow) {
    return {handled: false};
  }
  if (key.leftArrow) {
    return {
      handled: true,
      next: {text: state.text, cursor: previousGrapheme(state.text, snapCursor(state.text, state.cursor))},
    };
  }
  if (key.rightArrow) {
    return {
      handled: true,
      next: {text: state.text, cursor: nextGrapheme(state.text, snapCursor(state.text, state.cursor))},
    };
  }
  if (key.home) {
    return {handled: true, next: {text: state.text, cursor: 0}};
  }
  if (key.end) {
    return {handled: true, next: {text: state.text, cursor: state.text.length}};
  }
  if (key.backspace) {
    return {handled: true, next: backspaceAtCursor(state)};
  }
  if (key.delete) {
    return {handled: true, next: deleteAtCursor(state)};
  }
  if (input) {
    return {handled: true, next: insertAtCursor(state, input, input.length > 1 || /[\r\n]/.test(input), maxLength)};
  }
  return {handled: false};
}

/** Wire bracketed paste and serialized Ctrl+V/Cmd+V clipboard reads for a focused inline field. */
export function useInlinePaste(options: {
  active: Accessor<boolean>;
  readClipboard?: () => Promise<string | undefined>;
  onText: (raw: string) => void;
}) {
  let pasting = false;
  let mounted = true;
  onCleanup(() => {
    mounted = false;
  });
  const enabled = useInputEnabled(options.active);
  usePaste(event => {
    if (!enabled() || event.defaultPrevented || event.propagationStopped) return;
    event.preventDefault();
    event.stopPropagation();
    options.onText(pasteDecoder.decode(event.bytes));
  });
  return () => {
    if (pasting) return;
    pasting = true;
    const reader = options.readClipboard ?? readClipboardText;
    void Promise.resolve()
      .then(() => reader())
      .then(text => {
        if (mounted && enabled() && text) options.onText(text);
      })
      .catch(() => {
        /* Clipboard unavailable on this host; ignore silently. */
      })
      .finally(() => {
        pasting = false;
      });
  };
}

/** Render `raw` with `▏` at `rawCursor`, sliding a cell-bounded window around the caret when wider than `maxCells`. */
export function sliceCursorWindow(raw: string, rawCursor: number, maxCells: number): string {
  const text = safeText(raw);
  const segments = [...graphemes.segment(text)].map(({index, segment}) => ({
    index,
    segment,
    width: stringCells(segment),
  }));
  const limit = Math.max(1, Math.floor(maxCells));
  const clamped = Math.max(0, Math.min(rawCursor, text.length));
  let caretSeg = segments.length;
  for (let i = 0; i < segments.length; i++) {
    if (segments[i]!.index >= clamped) {
      caretSeg = i;
      break;
    }
  }
  const totalWidth = segments.reduce((sum, item) => sum + item.width, 0);
  if (totalWidth + 1 <= limit) {
    return `${segments
      .slice(0, caretSeg)
      .map(item => item.segment)
      .join('')}▏${segments
      .slice(caretSeg)
      .map(item => item.segment)
      .join('')}`;
  }
  if (limit === 1) return '▏';
  const budget = limit - 1;
  let left = caretSeg;
  let right = caretSeg;
  let used = 0;
  const fits = (nextLeft: number, nextRight: number, nextUsed: number) =>
    nextUsed + (nextLeft > 0 ? 1 : 0) + (nextRight < segments.length ? 1 : 0) <= budget;
  const rightBudget = Math.max(1, Math.floor(budget / 3));
  let rightUsed = 0;
  while (right < segments.length) {
    const seg = segments[right]!;
    if (rightUsed + seg.width > rightBudget && rightUsed > 0) break;
    if (!fits(left, right + 1, used + seg.width)) break;
    rightUsed += seg.width;
    used += seg.width;
    right++;
  }
  while (left > 0) {
    const seg = segments[left - 1]!;
    if (!fits(left - 1, right, used + seg.width)) break;
    used += seg.width;
    left--;
  }
  while (right < segments.length) {
    const seg = segments[right]!;
    if (!fits(left, right + 1, used + seg.width)) break;
    used += seg.width;
    right++;
  }
  if (left > 0 && right < segments.length && budget < 2) {
    return '…▏';
  }
  return `${left > 0 ? '…' : ''}${segments
    .slice(left, caretSeg)
    .map(item => item.segment)
    .join('')}▏${segments
    .slice(caretSeg, right)
    .map(item => item.segment)
    .join('')}${right < segments.length ? '…' : ''}`;
}
