/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import type {McpManagedServer, McpManagementAction} from '@cosmew/sdk';
import type {Key} from '../../../core/hooks/keymap/key';
import {setupNameError} from '../../../core/features/mcp-manager/setup';
import {backspaceUnicode, safeText, TextLine} from '../../ui';
import {remoteUrlError, suggestedServerName} from './presentation';

export type McpForm = {
  labels: string[];
  values: string[];
  at: number;
  secret?: boolean;
  finish: (values: string[]) => void;
  hints?: string[];
  validate?: (values: string[], at: number) => string | undefined;
  suggestName?: boolean;
  initial?: string[];
};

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
    ['Server name', 'Local executable', 'Arguments as JSON array (or empty)'],
    values => {
      const args = values[2] ? (JSON.parse(values[2]) as string[]) : [];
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
        'For example ["/path/to/server.js"]. Leave empty for no arguments.',
      ],
      validate: (values, at) => {
        if (at === 0) return nameError(values[0]!);
        if (at === 1 && !values[1]?.trim()) return 'Enter the executable to start.';
        if (at === 2) {
          try {
            const args: unknown = values[2] ? JSON.parse(values[2]) : [];
            if (!Array.isArray(args) || !args.every(arg => typeof arg === 'string')) throw new Error();
          } catch {
            return 'Arguments must be a JSON array of strings, for example ["--port", "3000"].';
          }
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
      : ['Replacement local executable', 'Replacement arguments as JSON array (or empty)'],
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
          const args: unknown = values[1] ? JSON.parse(values[1]) : [];
          if (!values[0] || !Array.isArray(args) || !args.every(arg => typeof arg === 'string')) throw new Error();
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
        cb.setMessage('Invalid replacement. Use a credential-free HTTP URL or executable and JSON string arguments.');
      }
    },
    false,
    server.transport === 'http' ? [endpoint] : ['', ''],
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
    if (currentForm.suggestName && currentForm.at === 0 && !values[1]) {
      values[1] = suggestedServerName(values[0]!, opts.existingNames());
    }
    opts.setForm({...currentForm, values, at: currentForm.at + 1});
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

export function handleMcpFormKey(
  text: string,
  key: Key,
  setForm: (updater: (current: McpForm | undefined) => McpForm | undefined) => void,
  setMessage: (msg: string) => void,
): boolean | undefined {
  if (key.tab) {
    setMessage('');
    setForm(current =>
      current
        ? {...current, at: (current.at + (key.shift ? current.labels.length - 1 : 1)) % current.labels.length}
        : current,
    );
    return true;
  }
  if (key.upArrow || key.downArrow || key.leftArrow || key.rightArrow) return;
  setForm(current => {
    if (!current) return current;
    const values = [...current.values];
    values[current.at] =
      key.backspace || key.delete
        ? backspaceUnicode(values[current.at]!)
        : (values[current.at] + safeText(text).replace(/\n/g, '')).slice(0, 4096);
    return {...current, values};
  });
  return true;
}

export function McpServerFormView(props: {form: McpForm}) {
  return (
    <>
      <For each={props.form.labels}>
        {(label, index) => (
          <TextLine>
            {`${index() === props.form.at ? '❯' : ' '} ${label}: ${props.form.secret ? '•'.repeat(Math.min(props.form.values[index()]!.length, 48)) : props.form.values[index()]}${index() === props.form.at ? '▏' : ''}`}
          </TextLine>
        )}
      </For>
      <Show when={props.form.hints?.[props.form.at]}>{hint => <TextLine>{hint()}</TextLine>}</Show>
    </>
  );
}
