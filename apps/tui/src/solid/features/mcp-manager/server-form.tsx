/** @jsxImportSource @opentui/solid */
import {usePaste} from '@opentui/solid';
import {For, Show} from 'solid-js';
import type {McpManagedServer, McpManagementAction} from '@cosmew/sdk';
import {readClipboardText} from '../../../clipboard';
import type {Key} from '../../../core/hooks/keymap/key';
import {setupNameError} from '../../../core/features/mcp-manager/setup';
import {useInputEnabled} from '../../contexts/input-scope';
import {useTerminalSize} from '../../contexts/terminal-size';
import {
  applyCursorEditKey,
  insertAtCursor,
  safeText,
  sliceCursorWindow,
  snapCursor,
  stringCells,
  TextLine,
} from '../../ui';
import {sanitizePastedEntry} from '../picker';
import {remoteUrlError, suggestedServerName} from './presentation';

export type McpForm = {
  labels: string[];
  values: string[];
  cursors?: number[];
  cursorSnapshots?: string[];
  at: number;
  secret?: boolean;
  finish: (values: string[]) => void;
  hints?: string[];
  validate?: (values: string[], at: number) => string | undefined;
  suggestName?: boolean;
  initial?: string[];
};

const MAX_FORM_FIELD_LENGTH = 4096;

function resolveFieldCursor(form: McpForm, index: number): number {
  const value = form.values[index] ?? '';
  if (!form.cursors || form.cursorSnapshots?.[index] !== value) return value.length;
  return snapCursor(value, form.cursors[index] ?? value.length);
}

function updateFieldCursors(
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
export function parseMcpArgsInput(raw: string): {ok: true; args: string[]} | {ok: false; error: string} {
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
        error: 'Arguments must be a JSON array of strings, for example ["--port", "3000"].',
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
        error: 'Arguments must be a JSON array of strings, for example ["--port", "3000"].',
      };
    }
  }

  const tokens = tokenizeNaturalArgs(trimmed, false);
  if (!tokens) {
    return {
      ok: false,
      error: 'Arguments contain an unclosed quote. Close the quote or use a JSON array.',
    };
  }
  return {ok: true, args: tokens};
}

export interface McpFormCallbacks {
  openForm: (
    labels: string[],
    finish: McpForm['finish'],
    secret?: boolean,
    initial?: string[],
    guidance?: Pick<McpForm, 'hints' | 'validate' | 'suggestName'>,
  ) => void;
  ask: (action: McpManagementAction, summary: string) => void;
  existingNames: () => string[];
  setMessage: (msg: string) => void;
  setNoticeTone?: (tone: 'info' | 'success' | 'error') => void;
}

export function buildManualServerForm(transport: 'http' | 'stdio', cb: McpFormCallbacks): void {
  const nameError = (name: string) => setupNameError(name, cb.existingNames());
  if (transport === 'http') {
    cb.openForm(
      ['Server URL', 'Server name'],
      values => {
        const url = new URL(values[0]!).href;
        cb.ask(
          {type: 'add', name: values[1]!, config: {transport, url}},
          `Add remote ${values[1]} at ${url}? No download.`,
        );
      },
      false,
      undefined,
      {
        hints: [
          'Paste the MCP endpoint, for example https://developers.openai.com/mcp',
          'A local label for this connection. A name is suggested from the URL; you can change it.',
        ],
        suggestName: true,
        validate: (values, at) => (at === 0 ? remoteUrlError(values[0]!) : nameError(values[1]!)),
      },
    );
    return;
  }

  cb.openForm(
    ['Server name', 'Local executable', 'Arguments as JSON array (or space-separated)'],
    values => {
      const parsed = parseMcpArgsInput(values[2] ?? '');
      if (!parsed.ok) return;
      const args = parsed.args;
      cb.ask(
        {type: 'add', name: values[0]!, config: {transport, command: values[1]!, args}},
        `Add local ${values[0]}: ${values[1]} ${args.join(' ')}? Connecting starts this executable.`,
      );
    },
    false,
    undefined,
    {
      hints: [
        'A short label, for example local-docs',
        'The program to start, for example node or npx',
        'For example ["--port", "3000"] or --port 3000 "/my path". Leave empty for none.',
      ],
      validate: (values, at) => {
        if (at === 0) return nameError(values[0]!);
        if (at === 1 && !values[1]?.trim()) return 'Enter the executable to start.';
        if (at === 2) {
          const parsed = parseMcpArgsInput(values[2] ?? '');
          if (!parsed.ok) return parsed.error;
        }
      },
    },
  );
}

export function buildEditServerForm(server: McpManagedServer, cb: McpFormCallbacks): void {
  let endpoint = '';
  if (server.transport === 'http' && server.endpoint) {
    try {
      const url = new URL(server.endpoint);
      if (!url.username && !url.password && !url.search && !url.hash) endpoint = url.href;
    } catch {
      /* Redacted or unavailable endpoint: request explicit replacement. */
    }
  }
  cb.openForm(
    server.transport === 'http'
      ? ['Replacement HTTP endpoint (no credentials)']
      : ['Replacement local executable', 'Replacement arguments as JSON array (or space-separated)'],
    values => {
      try {
        if (server.transport === 'http') {
          const url = new URL(values[0]!);
          if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
            throw new Error();
          cb.ask(
            {type: 'edit', name: server.name, config: {transport: 'http', url: url.href, enabled: server.enabled}},
            `Replace ${server.name} endpoint with ${url.href}? Old headers are cleared; stored credential handling follows host policy.`,
          );
        } else {
          const parsed = parseMcpArgsInput(values[1] ?? '');
          if (!values[0] || !parsed.ok) throw new Error();
          const args = parsed.args;
          cb.ask(
            {
              type: 'edit',
              name: server.name,
              config: {transport: 'stdio', command: values[0]!, args, enabled: server.enabled},
            },
            `Replace ${server.name} with ${values[0]} ${args.join(' ')}? Existing environment variables are kept. Connecting starts this executable.`,
          );
        }
      } catch {
        cb.setNoticeTone?.('error');
        cb.setMessage('Invalid replacement. Use a credential-free HTTP URL or executable and valid arguments.');
      }
    },
    false,
    server.transport === 'http' ? [endpoint] : ['', ''],
    {
      hints:
        server.transport === 'stdio'
          ? [
              'The program to start, for example node or npx',
              'For example ["--port", "3000"] or --port 3000 "/my path". Leave empty for none.',
            ]
          : undefined,
      validate: (values, at) => {
        if (server.transport === 'http') return remoteUrlError(values[0]!);
        if (at === 0 && !values[0]?.trim()) return 'Enter the executable to start.';
        if (at === 1) {
          const parsed = parseMcpArgsInput(values[1] ?? '');
          if (!parsed.ok) return parsed.error;
        }
      },
    },
  );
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

const pasteDecoder = new TextDecoder();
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

export function McpServerFormView(props: {
  form: McpForm;
  width?: number;
  isActive?: boolean;
  onPaste?: (raw: string) => void;
}) {
  const terminal = useTerminalSize();
  const enabled = useInputEnabled(() => props.isActive !== false);
  usePaste(event => {
    if (!enabled() || !props.onPaste || event.defaultPrevented || event.propagationStopped) return;
    event.preventDefault();
    event.stopPropagation();
    props.onPaste(pasteDecoder.decode(event.bytes));
  });
  const fieldWidth = (label: string) => {
    const columns = props.width ?? (terminal().columns || 80);
    return Math.max(8, columns - 4 - stringCells(`❯ ${safeText(label)}: `));
  };
  return (
    <>
      <For each={props.form.labels}>
        {(label, index) => {
          const active = () => index() === props.form.at;
          const raw = () => props.form.values[index()] ?? '';
          const cursor = () => resolveFieldCursor(props.form, index());
          const display = () => {
            if (props.form.secret) {
              const masked = '•'.repeat(Math.min(raw().length, 48));
              return active() ? sliceCursorWindow(masked, masked.length, fieldWidth(label)) : masked;
            }
            return active() ? sliceCursorWindow(raw(), cursor(), fieldWidth(label)) : safeText(raw());
          };
          return <TextLine>{`${active() ? '❯' : ' '} ${label}: ${display()}`}</TextLine>;
        }}
      </For>
      <Show when={props.form.hints?.[props.form.at]}>{hint => <TextLine>{hint()}</TextLine>}</Show>
    </>
  );
}
