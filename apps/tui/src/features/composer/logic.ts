import {graphemes, previousGrapheme, nextGrapheme, textWidth} from '../../platform/input/text';
import {expandPastes, replaceRange, type PasteState} from '../paste/logic';

export interface VisualRow {
  text: string;
  start: number;
}
/** Bounded view is sliced by the caller around the caret; offsets remain UTF-16. */
export function visualRows(value: string, width: number): VisualRow[] {
  const rows: VisualRow[] = [];
  let offset = 0;
  for (const line of value.split('\n')) {
    let text = '',
      start = offset,
      cells = 0;
    for (const {segment, index} of graphemes(line)) {
      const size = textWidth(segment);
      if (text && cells + size > Math.max(1, width)) {
        rows.push({text, start});
        text = '';
        start = offset + index;
        cells = 0;
      }
      text += segment;
      cells += size;
    }
    rows.push({text, start});
    if (cells >= Math.max(1, width)) rows.push({text: '', start: offset + line.length});
    offset += line.length + 1;
  }
  return rows;
}
export function isBashDraft(state: PasteState): boolean {
  return state.value.startsWith('!') && !state.pastes.some(paste => paste.start === 0);
}
function minBashCursor(state: PasteState): number {
  return isBashDraft(state) ? 1 : 0;
}
export function moveCursor(state: PasteState, direction: -1 | 1, selecting = false): PasteState {
  const min = minBashCursor(state);
  const anchor = state.selectionAnchor;
  const selected = anchor !== undefined && anchor !== state.cursor;
  let cursor =
    selected && !selecting
      ? direction < 0
        ? Math.min(anchor, state.cursor)
        : Math.max(anchor, state.cursor)
      : direction < 0
        ? previousGrapheme(state.value, state.cursor)
        : nextGrapheme(state.value, state.cursor);
  if (direction < 0 || selected) cursor = Math.max(min, cursor);
  for (const paste of state.pastes)
    if (cursor > paste.start && cursor < paste.end) cursor = direction < 0 ? paste.start : paste.end;
  return {...state, cursor, selectionAnchor: selecting ? (anchor ?? state.cursor) : undefined};
}
export type EditAction =
  | 'backspace'
  | 'delete'
  | 'start'
  | 'end'
  | 'killEnd'
  | 'killStart'
  | 'killWord'
  | 'killWordForward'
  | 'deleteWordBack';
const WORD = /[\p{L}\p{N}\p{M}]/u;
function prevChar(value: string, at: number): {ch: string; step: number} {
  if (at >= 2) {
    const low = value.charCodeAt(at - 1);
    const high = value.charCodeAt(at - 2);
    if (low >= 0xdc00 && low <= 0xdfff && high >= 0xd800 && high <= 0xdbff) {
      return {ch: value.slice(at - 2, at), step: 2};
    }
  }
  return {ch: value[at - 1]!, step: 1};
}
function nextChar(value: string, at: number): {ch: string; step: number} {
  const cp = value.codePointAt(at)!;
  const step = cp > 0xffff ? 2 : 1;
  return {ch: value.slice(at, at + step), step};
}
/** Start of the word before `cursor`: letters and digits make a word, punctuation and spaces separate (Alt+B). */
export function wordLeft(value: string, cursor: number): number {
  let at = cursor;
  while (at > 0) {
    const prev = prevChar(value, at);
    if (WORD.test(prev.ch)) break;
    at -= prev.step;
  }
  while (at > 0) {
    const prev = prevChar(value, at);
    if (!WORD.test(prev.ch)) break;
    at -= prev.step;
  }
  return at;
}
/** End of the word after `cursor` (Alt+F / Alt+D). */
export function wordRight(value: string, cursor: number): number {
  let at = cursor;
  while (at < value.length) {
    const next = nextChar(value, at);
    if (WORD.test(next.ch)) break;
    at += next.step;
  }
  while (at < value.length) {
    const next = nextChar(value, at);
    if (!WORD.test(next.ch)) break;
    at += next.step;
  }
  return at;
}
/** Span a deleting action removes, or undefined when it only moves the cursor or has nothing to remove. */
export function editSpan(state: PasteState, action: EditAction): [number, number] | undefined {
  const {value, cursor, selectionAnchor} = state;
  if ((action === 'backspace' || action === 'delete') && selectionAnchor !== undefined && selectionAnchor !== cursor)
    return [Math.min(cursor, selectionAnchor), Math.max(cursor, selectionAnchor)];
  const start = cursor === 0 ? 0 : value.lastIndexOf('\n', cursor - 1) + 1;
  const at = value.indexOf('\n', cursor);
  const end = at < 0 ? value.length : at;
  let from = cursor;
  let to = cursor;
  switch (action) {
    case 'backspace':
      from = isBashDraft(state) && cursor === 1 ? 0 : moveCursor(state, -1).cursor;
      break;
    case 'delete':
      to = moveCursor(state, 1).cursor;
      break;
    case 'killStart':
      // Repeating at the start of a line joins it to the previous one.
      from = cursor === start ? Math.max(0, cursor - 1) : start;
      break;
    case 'killEnd':
      to = cursor === end ? Math.min(value.length, end + 1) : end;
      break;
    case 'killWord':
      from = value.slice(0, cursor).replace(/\S+\s*$/, '').length;
      break;
    case 'killWordForward':
      to = wordRight(value, cursor);
      break;
    case 'deleteWordBack':
      from = wordLeft(value, cursor);
      break;
    default:
      return undefined;
  }
  if (isBashDraft(state) && cursor >= 1 && !(action === 'backspace' && cursor === 1)) {
    from = Math.max(1, from);
  }
  for (const paste of state.pastes) {
    if (from > paste.start && from < paste.end) from = paste.start;
    if (to > paste.start && to < paste.end) to = paste.end;
  }
  return from >= to ? undefined : [from, to];
}
export function edit(state: PasteState, action: EditAction): PasteState {
  if (action === 'start' || action === 'end') {
    const {value, cursor} = state;
    const rawStart = cursor === 0 ? 0 : value.lastIndexOf('\n', cursor - 1) + 1;
    const start = Math.max(minBashCursor(state), rawStart);
    const at = value.indexOf('\n', cursor);
    return {...state, cursor: action === 'start' ? start : at < 0 ? value.length : at, selectionAnchor: undefined};
  }
  const span = editSpan(state, action);
  return span ? replaceRange(state, span[0], span[1], '') : state;
}
/** Move the caret to `cursor`; with `selecting` the original position stays as the selection anchor. */
export function moveTo(state: PasteState, cursor: number, selecting = false): PasteState {
  let at = Math.max(minBashCursor(state), Math.min(state.value.length, cursor));
  for (const paste of state.pastes)
    if (at > paste.start && at < paste.end) at = cursor < state.cursor ? paste.start : paste.end;
  return {...state, cursor: at, selectionAnchor: selecting ? (state.selectionAnchor ?? state.cursor) : undefined};
}
/** Logical line edges (not wrapped rows) for Shift+Home / Shift+End. */
export function lineEdge(state: PasteState, edge: 'start' | 'end'): number {
  const {value, cursor} = state;
  if (edge === 'start') {
    const start = cursor === 0 ? 0 : value.lastIndexOf('\n', cursor - 1) + 1;
    return Math.max(minBashCursor(state), start);
  }
  const at = value.indexOf('\n', cursor);
  return at < 0 ? value.length : at;
}
export function insertText(state: PasteState, text: string): PasteState {
  return replaceRange(state, state.cursor, state.selectionAnchor ?? state.cursor, text);
}
export function verticalMove(state: PasteState, direction: -1 | 1, width: number): PasteState | null {
  const prefix = isBashDraft(state) ? 1 : 0;
  const displayValue = prefix ? state.value.slice(prefix) : state.value;
  const displayCursor = Math.max(0, state.cursor - prefix);
  const rows = visualRows(displayValue, width);
  const row = rows.findLastIndex(item => item.start <= displayCursor);
  const target = rows[row + direction];
  if (!target) return null;
  const column = textWidth(displayValue.slice(rows[row]!.start, displayCursor));
  let cells = 0,
    cursor = prefix + target.start;
  for (const {segment} of graphemes(target.text)) {
    cells += textWidth(segment);
    if (cells > column) break;
    cursor += segment.length;
  }
  for (const paste of state.pastes)
    if (cursor > paste.start && cursor < paste.end) cursor = direction < 0 ? paste.start : paste.end;
  return {...state, cursor, selectionAnchor: undefined};
}
/** Text of a span with collapsed paste markers expanded (what a kill puts on the ring). */
export function spanText(state: PasteState, from: number, to: number): string {
  const pastes = state.pastes
    .filter(paste => paste.start >= from && paste.end <= to)
    .map(paste => ({...paste, start: paste.start - from, end: paste.end - from}));
  return expandPastes({...state, value: state.value.slice(from, to), pastes, cursor: 0, selectionAnchor: undefined});
}
/** `:name:` shortcodes the prompt turns into emoji (a small fixed table; unknown names stay literal). */
export const EMOJI: Readonly<Record<string, string>> = {
  smile: '😄',
  grin: '😁',
  joy: '😂',
  wink: '😉',
  blush: '😊',
  heart: '❤️',
  '+1': '👍',
  thumbsup: '👍',
  '-1': '👎',
  thumbsdown: '👎',
  fire: '🔥',
  rocket: '🚀',
  tada: '🎉',
  eyes: '👀',
  thinking: '🤔',
  warning: '⚠️',
  white_check_mark: '✅',
  x: '❌',
  bug: '🐛',
  sparkles: '✨',
  wave: '👋',
  pray: '🙏',
  clap: '👏',
  '100': '💯',
  bulb: '💡',
  memo: '📝',
  lock: '🔒',
  key: '🔑',
  zap: '⚡',
  star: '⭐',
  coffee: '☕',
  pizza: '🍕',
  sob: '😭',
  cry: '😢',
  sunglasses: '😎',
  muscle: '💪',
  ok_hand: '👌',
  hammer: '🔨',
  wrench: '🔧',
  package: '📦',
};
/** `:name:` just completed before `cursor`: the span to replace and its emoji, or undefined. */
export function emojiShortcode(value: string, cursor: number): {from: number; emoji: string} | undefined {
  const match = /(?:^|\s):([a-z0-9_+-]{1,32}):$/.exec(value.slice(0, cursor));
  const emoji = match ? EMOJI[match[1]!] : undefined;
  return match && emoji ? {from: cursor - match[1]!.length - 2, emoji} : undefined;
}
/** Editor named in the multi-line hint: `$VISUAL`/`$EDITOR` when set, else the literal variable. */
export function editorName(env: Record<string, string | undefined> = process.env): string {
  const raw = (env.VISUAL || env.EDITOR || '').trim().split(/\s+/)[0] ?? '';
  const name = raw.split('/').pop() ?? '';
  if (!name) return '$EDITOR';
  return (
    (
      {code: 'VS Code', cursor: 'Cursor', vim: 'Vim', nvim: 'Neovim', nano: 'nano', emacs: 'Emacs'} as Record<
        string,
        string
      >
    )[name] ?? name
  );
}
