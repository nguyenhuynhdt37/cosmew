import type {Key} from './key';

/** Một lần nhấn phím kèm phím bổ trợ. `alt` cũng đại diện cho Option và Meta; `super` đại diện cho Cmd/Win. */
export interface Keystroke {
  key: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  super: boolean;
}
export type Chord = readonly Keystroke[];
export type ParseResult<T> = {ok: true; value: T} | {ok: false; error: string};

const MODIFIERS: Record<string, 'ctrl' | 'alt' | 'shift' | 'super'> = {
  ctrl: 'ctrl',
  control: 'ctrl',
  alt: 'alt',
  opt: 'alt',
  option: 'alt',
  meta: 'alt',
  shift: 'shift',
  cmd: 'super',
  command: 'super',
  super: 'super',
  win: 'super',
};
const KEY_ALIASES: Record<string, string> = {
  esc: 'escape',
  escape: 'escape',
  enter: 'enter',
  return: 'enter',
  tab: 'tab',
  space: 'space',
  up: 'up',
  down: 'down',
  left: 'left',
  right: 'right',
  pageup: 'pageup',
  pagedown: 'pagedown',
  home: 'home',
  end: 'end',
  backspace: 'backspace',
  delete: 'delete',
  del: 'delete',
  f1: 'f1',
  f2: 'f2',
  f3: 'f3',
  f4: 'f4',
  f5: 'f5',
  f6: 'f6',
  f7: 'f7',
  f8: 'f8',
  f9: 'f9',
  f10: 'f10',
  f11: 'f11',
  f12: 'f12',
};
const DISPLAY: Record<string, string> = {
  escape: 'esc',
  pageup: 'PgUp',
  pagedown: 'PgDn',
  up: '↑',
  down: '↓',
  left: '←',
  right: '→',
  f1: 'F1',
  f2: 'F2',
  f3: 'F3',
  f4: 'F4',
  f5: 'F5',
  f6: 'F6',
  f7: 'F7',
  f8: 'F8',
  f9: 'F9',
  f10: 'F10',
  f11: 'F11',
  f12: 'F12',
};

/** `ctrl+k`, `Option+P`, `shift+tab`. Một chữ in hoa đứng riêng chỉ là chữ cái đó (không phân biệt hoa/thường). */
export function parseKeystroke(text: string): ParseResult<Keystroke> {
  const original = text;
  const stroke: Keystroke = {key: '', ctrl: false, alt: false, shift: false, super: false};
  let rest = text.trim();
  if (!rest) return {ok: false, error: 'Empty key'};
  for (;;) {
    const match = /^([A-Za-z]+)\+(.*)$/s.exec(rest);
    if (!match) break;
    const modifier = MODIFIERS[match[1]!.toLowerCase()];
    // Một chữ cái trước `+` theo sau bởi văn bản khác vẫn có thể là lỗi gõ (`ctrl+x+y`): báo phím bổ trợ không hợp lệ.
    if (!modifier) return {ok: false, error: `Unknown modifier "${match[1]}" in "${original}"`};
    stroke[modifier] = true;
    rest = match[2]!;
  }
  if (!rest) return {ok: false, error: `Missing key after the modifier in "${original}"`};
  if (/\s/.test(rest)) return {ok: false, error: `Unexpected space in "${original}"`};
  const named = KEY_ALIASES[rest.toLowerCase()];
  if (named) stroke.key = named;
  else if ([...rest].length === 1) stroke.key = rest.toLowerCase();
  else return {ok: false, error: `Unknown key "${rest}" in "${original}"`};
  return {ok: true, value: stroke};
}
/** Tổ hợp (chord) là các phím cách nhau bởi khoảng trắng (`ctrl+x ctrl+k`). Khoảng trắng trong `ctrl+ k` được báo lỗi, không đoán. */
export function parseChord(text: string): ParseResult<Chord> {
  const trimmed = text.trim();
  if (/\+\s/.test(trimmed))
    return {
      ok: false,
      error: `A space follows "+" in "${text}": write the modifier and key together, for example ctrl+k`,
    };
  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (!parts.length) return {ok: false, error: 'Empty key'};
  const strokes: Keystroke[] = [];
  for (const part of parts) {
    const parsed = parseKeystroke(part);
    if (!parsed.ok) return parsed;
    strokes.push(parsed.value);
  }
  return {ok: true, value: strokes};
}
/** Văn bản chuẩn hóa không phân biệt hoa/thường; hai cách viết của cùng một phím cho định dạng giống hệt nhau. */
export function formatKeystroke(stroke: Keystroke): string {
  return [stroke.ctrl && 'ctrl', stroke.alt && 'alt', stroke.shift && 'shift', stroke.super && 'cmd', stroke.key]
    .filter(Boolean)
    .join('+');
}
export function formatChord(chord: Chord): string {
  return chord.map(formatKeystroke).join(' ');
}
/** Văn bản hiển thị trợ giúp: `ctrl+x ctrl+k`, kiểu `opt+p` trên macOS do phía caller tự xử lý. */
export function displayKeystroke(stroke: Keystroke): string {
  const key = DISPLAY[stroke.key] ?? stroke.key;
  return [stroke.ctrl && 'ctrl', stroke.alt && 'alt', stroke.shift && 'shift', stroke.super && 'cmd', key]
    .filter(Boolean)
    .join('+');
}
export function displayChord(chord: Chord): string {
  return chord.map(displayKeystroke).join(' ');
}
export function sameKeystroke(a: Keystroke, b: Keystroke): boolean {
  return a.key === b.key && a.ctrl === b.ctrl && a.alt === b.alt && a.shift === b.shift && a.super === b.super;
}
/** Các phím không được phép gán: terminal gửi cùng byte với phím khác (Ctrl+M = Enter ...) hoặc ứng dụng cần giữ riêng. */
export const RESERVED_KEYSTROKES: readonly string[] = ['ctrl+c', 'ctrl+d', 'ctrl+m', 'ctrl+[', 'ctrl+i', 'ctrl+h'];
export function isReserved(stroke: Keystroke): boolean {
  return RESERVED_KEYSTROKES.includes(formatKeystroke(stroke));
}
/** Phím gõ ký tự (không có ctrl/alt/super): ô nhập văn bản tiêu thụ nó trước mọi phím tắt một chữ cái. */
export function isPrintable(stroke: Keystroke): boolean {
  return !stroke.ctrl && !stroke.alt && !stroke.super && (stroke.key === 'space' || [...stroke.key].length === 1);
}
/** Dịch phím terminal đã giải mã; trả về undefined với sự kiện nhả phím và đầu vào nhiều ký tự (dán). */
export function fromInk(input: string, key: Key): Keystroke | undefined {
  if (key.eventType === 'release') return undefined;
  const stroke: Keystroke = {key: '', ctrl: key.ctrl, alt: key.meta, shift: key.shift, super: key.super};
  if (key.upArrow) stroke.key = 'up';
  else if (key.downArrow) stroke.key = 'down';
  else if (key.leftArrow) stroke.key = 'left';
  else if (key.rightArrow) stroke.key = 'right';
  else if (key.pageUp) stroke.key = 'pageup';
  else if (key.pageDown) stroke.key = 'pagedown';
  else if (key.home) stroke.key = 'home';
  else if (key.end) stroke.key = 'end';
  else if (key.return) stroke.key = 'enter';
  else if (key.escape) stroke.key = 'escape';
  else if (key.tab) stroke.key = 'tab';
  else if (key.backspace) stroke.key = 'backspace';
  else if (key.delete) stroke.key = 'delete';
  else if (input === '\n' && !key.ctrl) {
    // Ký tự xuống dòng (Ctrl+J) có thể đến sau khi giải mã dưới dạng văn bản thuần.
    stroke.ctrl = true;
    stroke.key = 'j';
  } else if (input === ' ') stroke.key = 'space';
  else if ([...input].length === 1) {
    const lower = input.toLowerCase();
    stroke.key = lower;
    if (lower !== input) stroke.shift = true;
  } else return undefined;
  return stroke;
}
