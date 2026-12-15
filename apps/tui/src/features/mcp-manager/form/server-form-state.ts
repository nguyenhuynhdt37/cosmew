import {readClipboardText} from '../../../platform/clipboard/main';
import {englishMcpText, type McpTranslate} from '../copy';
import type {Key} from '../../../keymap/key';
import {safeText} from '../../../ui/primitives/text-layout';
import {applyCursorEditKey, insertAtCursor, snapCursor} from '../../../ui/input/text-cursor';
import {sanitizePastedEntry} from '../../../ui/dialog/picker-dialog';
import {suggestedServerName} from '../presentation-actions';
import type {McpForm} from '../types';

export const MAX_FORM_FIELD_LENGTH = 4096;

export function resolveFieldCursor(form: McpForm, index: number): number {
  const value = form.values[index] ?? '';
  if (!form.cursors || form.cursorSnapshots?.[index] !== value) return value.length;
  return snapCursor(value, form.cursors[index] ?? value.length);
}

export function updateFieldCursors(
  form: McpForm,
  values: string[],
  at: number,
  cursor: number,
): Pick<McpForm, 'cursors' | 'cursorSnapshots'> {
  const cursors = values.map((_, index) => (index === at ? cursor : resolveFieldCursor(form, index)));
  const cursorSnapshots = [...values];
  return {cursors, cursorSnapshots};
}

function tokenizeNaturalArgs(input: string, allowOptionalCommas = false): string[] | undefined {
  const tokens: string[] = [];
  let current = '';
  let inToken = false;
  let quote: '"' | "'" | null = null;
  let i = 0;

  while (i < input.length) {
    const ch = input[i]!;
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < input.length) {
        current += input[i + 1]!;
        i += 2;
        continue;
      }
      if (ch === quote) {
        quote = null;
        inToken = true;
        i++;
        continue;
      }
      current += ch;
      inToken = true;
      i++;
      continue;
    }
    if (ch === '\\' && i + 1 < input.length) {
      current += input[i + 1]!;
      inToken = true;
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      inToken = true;
      i++;
      continue;
    }
    if (/\s/.test(ch) || (allowOptionalCommas && ch === ',')) {
      if (inToken) {
        tokens.push(current);
        current = '';
        inToken = false;
      }
      i++;
      continue;
    }
    current += ch;
    inToken = true;
    i++;
  }

  if (quote) return undefined;
  if (inToken) tokens.push(current);
  return tokens;
}

/** Parse arguments from either a JSON string array or shell-style space-separated tokens with quotes. */
export function parseMcpArgsInput(
  raw: string,
  tr: McpTranslate = englishMcpText,
): {ok: true; args: string[]} | {ok: false; error: string} {
  const trimmed = raw.trim();
  if (!trimmed) return {ok: true, args: []};

  if (trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed) && parsed.every(arg => typeof arg === 'string')) {
        return {ok: true, args: parsed};
      }
      return {
        ok: false,
        error: tr(
          'Arguments must be a JSON array of strings, for example ["--port", "3000"].',
          'Tham số phải là mảng chuỗi JSON, ví dụ ["--port", "3000"].',
        ),
      };
    } catch {
      if (trimmed.endsWith(']')) {
        const inner = trimmed.slice(1, -1).trim();
        if (!inner) return {ok: true, args: []};
        const tokens = tokenizeNaturalArgs(inner, true);
        if (tokens && tokens.length > 0) return {ok: true, args: tokens};
      }
      return {
        ok: false,
        error: tr(
          'Arguments must be a JSON array of strings, for example ["--port", "3000"].',
          'Tham số phải là mảng chuỗi JSON, ví dụ ["--port", "3000"].',
        ),
      };
    }
  }

  const tokens = tokenizeNaturalArgs(trimmed, false);
  if (!tokens) {
    return {
      ok: false,
      error: tr(
        'Arguments contain an unclosed quote. Close the quote or use a JSON array.',
        'Tham số thiếu dấu nháy đóng. Đóng dấu nháy hoặc dùng mảng JSON.',
      ),
    };
  }
  return {ok: true, args: tokens};
}

export function submitMcpFormStep(
  currentForm: McpForm,
  opts: {
    existingNames: () => string[];
    setForm: (form: McpForm | undefined) => void;
    setNoticeTone: (tone: 'info' | 'success' | 'error') => void;
    setMessage: (msg: string) => void;
    hasConfirmation: () => boolean;
    onConfirmedForm: (form: McpForm) => void;
  },
): void {
  const error = currentForm.validate?.(currentForm.values, currentForm.at);
  if (error) {
    opts.setNoticeTone('error');
    opts.setMessage(error);
    return;
  }
  opts.setMessage('');
  if (currentForm.at + 1 < currentForm.labels.length) {
    const values = [...currentForm.values];
    const cursors = values.map((_, i) => resolveFieldCursor(currentForm, i));
    if (currentForm.suggestName && currentForm.at === 0 && !values[1]) {
      values[1] = suggestedServerName(values[0]!, opts.existingNames());
      cursors[1] = values[1]!.length;
    }
    opts.setForm({...currentForm, values, cursors, cursorSnapshots: [...values], at: currentForm.at + 1});
    return;
  }
  for (let at = 0; at < currentForm.labels.length; at++) {
    const fieldError = currentForm.validate?.(currentForm.values, at);
    if (fieldError) {
      opts.setForm({...currentForm, at});
      opts.setNoticeTone('error');
      opts.setMessage(fieldError);
      return;
    }
  }
  opts.setForm(undefined);
  currentForm.finish(currentForm.values);
  if (opts.hasConfirmation()) opts.onConfirmedForm(currentForm);
}

let readingFormClipboard = false;

/** Insert typed or pasted text at the active cursor position with sanitization and length bounds. */
export function appendMcpFormText(
  raw: string,
  setForm: (updater: (current: McpForm | undefined) => McpForm | undefined) => void,
  fromPaste = false,
): void {
  setForm(current => {
    if (!current) return current;
    const clean = fromPaste ? sanitizePastedEntry(raw, Boolean(current.secret)) : safeText(raw).replace(/[\r\n]+/g, '');
    if (!clean) return current;
    const values = [...current.values];
    const text = values[current.at] ?? '';
    const cursor = resolveFieldCursor(current, current.at);
    const next = insertAtCursor({text, cursor}, clean, false, MAX_FORM_FIELD_LENGTH);
    if (!next) return current;
    let nextCursor = next.cursor;
    if (fromPaste && current.secret && !text) {
      const trimmed = next.text.trim().slice(0, MAX_FORM_FIELD_LENGTH);
      values[current.at] = trimmed;
      nextCursor = trimmed.length;
    } else {
      values[current.at] = next.text;
    }
    return {...current, values, ...updateFieldCursors(current, values, current.at, nextCursor)};
  });
}

export function handleMcpFormKey(
  text: string,
  key: Key,
  setForm: (updater: (current: McpForm | undefined) => McpForm | undefined) => void,
  setMessage: (msg: string) => void,
  opts?: {
    isActive?: () => boolean;
    isMounted?: () => boolean;
    readClipboard?: () => Promise<string | undefined>;
  },
): boolean | undefined {
  const triggerPaste = () => {
    if (readingFormClipboard) return;
    readingFormClipboard = true;
    const reader = opts?.readClipboard ?? readClipboardText;
    void Promise.resolve()
      .then(() => reader())
      .then(clipboard => {
        if ((opts?.isMounted ? opts.isMounted() : true) && (opts?.isActive ? opts.isActive() : true) && clipboard) {
          setMessage('');
          appendMcpFormText(clipboard, setForm, true);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        readingFormClipboard = false;
      });
  };
  if (key.tab) {
    setMessage('');
    setForm(current =>
      current
        ? {...current, at: (current.at + (key.shift ? current.labels.length - 1 : 1)) % current.labels.length}
        : current,
    );
    return true;
  }
  let handled = false;
  let textChanged = false;
  setForm(current => {
    if (!current) return current;
    const values = [...current.values];
    const value = values[current.at] ?? '';
    const cursor = resolveFieldCursor(current, current.at);
    const result = applyCursorEditKey({text: value, cursor}, text, key, MAX_FORM_FIELD_LENGTH, triggerPaste);
    handled = result.handled;
    if (!result.next) return current;
    textChanged = result.next.text !== value;
    values[current.at] = result.next.text;
    return {...current, values, ...updateFieldCursors(current, values, current.at, result.next.cursor)};
  });
  if (textChanged) setMessage('');
  return handled ? true : undefined;
}
