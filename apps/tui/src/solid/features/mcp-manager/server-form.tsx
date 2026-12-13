/** @jsxImportSource @opentui/solid */
import {useTranslateText} from '../../contexts/ui-language';
import {englishMcpText, type McpTranslate} from '../../../core/features/mcp-manager/copy';
import {usePaste} from '@opentui/solid';
import {createMemo, For, onCleanup, Show} from 'solid-js';
import type {McpManagedServer, McpManagementAction} from '@cosmew/sdk';
import {readClipboardText} from '../../../clipboard';
import type {Key} from '../../../core/hooks/keymap/key';
import {setupNameError} from '../../../core/features/mcp-manager/setup';
import {useInputEnabled} from '../../contexts/input-scope';
import {createKeybindings} from '../../contexts/keymap';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {
  applyCursorEditKey,
  Box,
  insertAtCursor,
  OpenDialogDetailStrip,
  OpenDialogFooter,
  OpenDialogHeader,
  OpenDialogLayout,
  openDialogInset,
  safeText,
  sliceCursorWindow,
  snapCursor,
  stringCells,
  Text,
  TextLine,
  useUiTheme,
  type OpenDialogFooterAction,
} from '../../ui';
import {sanitizePastedEntry} from '../picker';
import {remoteUrlError, suggestedServerName} from './presentation';

export type McpForm = {
  title?: string;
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

export interface McpFormCallbacks {
  openForm: (
    labels: string[],
    finish: McpForm['finish'],
    secret?: boolean,
    initial?: string[],
    guidance?: Pick<McpForm, 'title' | 'hints' | 'validate' | 'suggestName'>,
  ) => void;
  ask: (action: McpManagementAction, summary: string, opts?: {title?: string; confirmLabel?: string}) => void;
  existingNames: () => string[];
  setMessage: (msg: string) => void;
  setNoticeTone?: (tone: 'info' | 'success' | 'error') => void;
}

export function buildManualServerForm(
  transport: 'http' | 'stdio',
  cb: McpFormCallbacks,
  tr: McpTranslate = englishMcpText,
): void {
  const nameError = (name: string) => setupNameError(name, cb.existingNames(), tr);
  if (transport === 'http') {
    cb.openForm(
      [tr('Web address (URL)', 'Địa chỉ web (URL)'), tr('Display name', 'Tên hiển thị')],
      values => {
        const url = new URL(values[0]!).href;
        cb.ask(
          {type: 'add', name: values[1]!, config: {transport, url, enabled: true}},
          tr(`Add and connect '${values[1]}' (${url})?`, `Thêm và kết nối '${values[1]}' (${url})?`),
          {
            title: tr('Add online MCP server', 'Thêm máy chủ MCP trực tuyến'),
            confirmLabel: tr('Add & connect', 'Thêm và kết nối'),
          },
        );
      },
      false,
      undefined,
      {
        title: tr('Add online MCP server', 'Thêm máy chủ MCP trực tuyến'),
        hints: [
          tr(
            'Paste the MCP URL, for example https://developers.openai.com/mcp',
            'Dán URL máy chủ MCP, ví dụ https://developers.openai.com/mcp',
          ),
          tr(
            'A friendly name for this tool. Auto-suggested from the URL — press Enter to keep it.',
            'Tên dễ nhớ của công cụ, được gợi ý từ URL. Nhấn Enter để giữ tên.',
          ),
        ],
        suggestName: true,
        validate: (values, at) => (at === 0 ? remoteUrlError(values[0]!, tr) : nameError(values[1]!)),
      },
    );
    return;
  }

  cb.openForm(
    [
      tr('Display name', 'Tên hiển thị'),
      tr('Command to run', 'Lệnh cần chạy'),
      tr('Arguments (optional)', 'Tham số (tùy chọn)'),
    ],
    values => {
      const parsed = parseMcpArgsInput(values[2] ?? '', tr);
      if (!parsed.ok) return;
      const args = parsed.args;
      cb.ask(
        {type: 'add', name: values[0]!, config: {transport, command: values[1]!, args, enabled: true}},
        tr(
          `Add and start local tool '${values[0]}' (${values[1]} ${args.join(' ')})?`,
          `Thêm và chạy công cụ cục bộ '${values[0]}' (${values[1]} ${args.join(' ')})?`,
        ),
        {title: tr('Add local MCP server', 'Thêm máy chủ MCP cục bộ'), confirmLabel: tr('Add & start', 'Thêm và chạy')},
      );
    },
    false,
    undefined,
    {
      title: tr('Add local MCP server', 'Thêm máy chủ MCP cục bộ'),
      hints: [
        tr('A short name you will recognize, for example local-docs', 'Tên ngắn dễ nhận ra, ví dụ local-docs'),
        tr('Program name, for example npx, uvx, or node', 'Tên chương trình, ví dụ npx, uvx hoặc node'),
        tr(
          'Extra options, for example -y @modelcontextprotocol/server-filesystem . (leave blank if none)',
          'Tham số bổ sung, ví dụ -y @modelcontextprotocol/server-filesystem . (bỏ trống nếu không có)',
        ),
      ],
      validate: (values, at) => {
        if (at === 0) return nameError(values[0]!);
        if (at === 1 && !values[1]?.trim()) return tr('Enter the command name to run.', 'Nhập tên lệnh cần chạy.');
        if (at === 2) {
          const parsed = parseMcpArgsInput(values[2] ?? '', tr);
          if (!parsed.ok) return parsed.error;
        }
      },
    },
  );
}

export function buildEditServerForm(
  server: McpManagedServer,
  cb: McpFormCallbacks,
  tr: McpTranslate = englishMcpText,
): void {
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
      ? [tr('New web address (URL)', 'Địa chỉ web mới (URL)')]
      : [tr('New command to run', 'Lệnh mới cần chạy'), tr('New arguments (optional)', 'Tham số mới (tùy chọn)')],
    values => {
      try {
        if (server.transport === 'http') {
          const url = new URL(values[0]!);
          if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
            throw new Error();
          cb.ask(
            {type: 'edit', name: server.name, config: {transport: 'http', url: url.href, enabled: server.enabled}},
            tr(
              `Replace ${server.name} endpoint with ${url.href}? Old headers are cleared; stored credential handling follows host policy.`,
              `Đổi điểm cuối của ${server.name} sang ${url.href}? Các tiêu đề HTTP cũ sẽ bị xóa. Thông tin xác thực đã lưu được xử lý theo chính sách của máy chủ.`,
            ),
            {title: tr(`Edit ${server.name}`, `Sửa ${server.name}`), confirmLabel: tr('Replace', 'Thay thế')},
          );
        } else {
          const parsed = parseMcpArgsInput(values[1] ?? '', tr);
          if (!values[0] || !parsed.ok) throw new Error();
          const args = parsed.args;
          cb.ask(
            {
              type: 'edit',
              name: server.name,
              config: {transport: 'stdio', command: values[0]!, args, enabled: server.enabled},
            },
            tr(
              `Replace ${server.name} with ${values[0]} ${args.join(' ')}? Existing environment variables are kept. Connecting starts this executable.`,
              `Thay lệnh của ${server.name} bằng ${values[0]} ${args.join(' ')}? Các biến môi trường hiện tại sẽ được giữ. Khi kết nối, chương trình này sẽ chạy.`,
            ),
            {title: tr(`Edit ${server.name}`, `Sửa ${server.name}`), confirmLabel: tr('Replace', 'Thay thế')},
          );
        }
      } catch {
        cb.setNoticeTone?.('error');
        cb.setMessage(
          tr(
            'Invalid replacement. Use a credential-free HTTP URL or executable and valid arguments.',
            'Giá trị thay thế không hợp lệ. Dùng URL HTTP không chứa thông tin xác thực hoặc chương trình và tham số hợp lệ.',
          ),
        );
      }
    },
    false,
    server.transport === 'http' ? [endpoint] : ['', ''],
    {
      title: tr(`Edit ${server.name}`, `Sửa ${server.name}`),
      hints:
        server.transport === 'stdio'
          ? [
              tr('The program to start, for example node or npx', 'Tên chương trình cần chạy, ví dụ node hoặc npx'),
              tr(
                'For example ["--port", "3000"] or --port 3000 "/my path". Leave empty for none.',
                'Ví dụ ["--port", "3000"] hoặc --port 3000 "/my path". Bỏ trống nếu không có.',
              ),
            ]
          : [
              tr(
                'Enter the replacement http:// or https:// endpoint URL.',
                'Nhập URL điểm cuối http:// hoặc https:// mới.',
              ),
            ],
      validate: (values, at) => {
        if (server.transport === 'http') return remoteUrlError(values[0]!, tr);
        if (at === 0 && !values[0]?.trim())
          return tr('Enter the executable to start.', 'Nhập tên chương trình cần chạy.');
        if (at === 1) {
          const parsed = parseMcpArgsInput(values[1] ?? '', tr);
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
  const theme = useTheme();
  const ui = useUiTheme();
  const terminal = useTerminalSize();
  const enabled = useInputEnabled(() => props.isActive !== false);
  usePaste(event => {
    if (!enabled() || !props.onPaste || event.defaultPrevented || event.propagationStopped) return;
    event.preventDefault();
    event.stopPropagation();
    props.onPaste(pasteDecoder.decode(event.bytes));
  });
  const inset = () => openDialogInset(props.width ?? (terminal().columns || 80));
  const fieldWidth = (label: string) => {
    const columns = props.width ?? (terminal().columns || 80);
    return Math.max(8, columns - inset() * 2 - 4 - stringCells(`${safeText(label)}: `));
  };
  return (
    <Box flexDirection="column" width="100%" minWidth={0} gap={1}>
      <For each={props.form.labels}>
        {(label, index) => {
          const active = () => index() === props.form.at;
          const raw = () => props.form.values[index()] ?? '';
          const cursor = () => resolveFieldCursor(props.form, index());
          const activeDisplay = createMemo(() => {
            if (props.form.secret) {
              const masked = '•'.repeat(Math.min(raw().length, 48));
              return sliceCursorWindow(masked, masked.length, fieldWidth(label));
            }
            return sliceCursorWindow(raw(), cursor(), fieldWidth(label));
          });
          return (
            <Box
              flexDirection="row"
              width="100%"
              minWidth={0}
              paddingLeft={1}
              paddingRight={1}
              backgroundColor={active() && theme.colors ? theme.color('backgroundPanel') : undefined}
            >
              <Text bold={active()} color={active() ? ui.color('accent') : theme.color('foregroundMuted')}>
                {active() ? (theme.colors ? '┃ ' : '> ') : '  '}
              </Text>
              <Text bold={active()} color={active() ? theme.color('foreground') : theme.color('foregroundMuted')}>
                {`${safeText(label)}: `}
              </Text>
              <Show
                when={active()}
                fallback={
                  <Text color={theme.color('foregroundMuted')} wrap="truncate-end">
                    {props.form.secret ? '•'.repeat(Math.min(raw().length, 48)) : safeText(raw()) || '—'}
                  </Text>
                }
              >
                <Text color={theme.color('foreground')} wrap="truncate-end">
                  {activeDisplay()}
                </Text>
              </Show>
            </Box>
          );
        }}
      </For>
      <Show when={props.form.hints?.[props.form.at]}>
        {hint => <TextLine color={theme.color('foregroundMuted')}>{hint()}</TextLine>}
      </Show>
    </Box>
  );
}

/** Full-viewport OpenCode multi-field form dialog wrapping McpServerFormView with live validation and keyboard shortcuts. */
export function OpenMcpFormDialog(props: {
  form: McpForm;
  width: number;
  embedded?: boolean;
  error?: string;
  noticeTone?: 'info' | 'success' | 'error';
  busy?: boolean;
  readClipboard?: () => Promise<string | undefined>;
  setForm: (updater: (current: McpForm | undefined) => McpForm | undefined) => void;
  setMessage: (msg: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const tr = useTranslateText();
  const inset = () => openDialogInset(props.width);
  let mounted = true;
  onCleanup(() => {
    mounted = false;
  });

  const active = () => !props.busy;

  createKeybindings(
    {
      Select: {
        'select:cancel': props.onCancel,
        'select:accept': props.onSubmit,
      },
    },
    {
      isActive: active,
      rawFirst: true,
      onKey: (input, key) => {
        if (key.eventType === 'release' || key.escape || key.return) return false;
        if (!key.ctrl && !key.meta && !key.super && (input || key.backspace || key.delete)) {
          return Boolean(
            handleMcpFormKey(input, key, props.setForm, props.setMessage, {
              isActive: active,
              isMounted: () => mounted,
              readClipboard: props.readClipboard,
            }),
          );
        }
        return false;
      },
    },
  );

  createKeybindings(
    {},
    {
      isActive: active,
      onKey: (input, key) => {
        if (key.eventType === 'release' || key.escape || key.return) return false;
        return Boolean(
          handleMcpFormKey(input, key, props.setForm, props.setMessage, {
            isActive: active,
            isMounted: () => mounted,
            readClipboard: props.readClipboard,
          }),
        );
      },
    },
  );

  const isLastStep = () => props.form.at + 1 >= props.form.labels.length;

  const secondaryFooter = createMemo<OpenDialogFooterAction[]>(() => [
    ...(props.form.labels.length > 1
      ? [
          {
            id: 'switch-fields',
            title: tr('switch fields', 'đổi trường'),
            keybind: 'tab',
            onTrigger: () => {
              props.setMessage('');
              props.setForm(cur => (cur ? {...cur, at: (cur.at + 1) % cur.labels.length} : cur));
            },
          },
        ]
      : []),
    {
      id: 'clear',
      title: tr('clear', 'xóa'),
      keybind: 'ctrl+u',
      onTrigger: () => {
        props.setMessage('');
        props.setForm(cur => {
          if (!cur) return cur;
          const values = [...cur.values];
          values[cur.at] = '';
          return {...cur, values, ...updateFieldCursors(cur, values, cur.at, 0)};
        });
      },
    },
  ]);

  const primaryFooter = createMemo<OpenDialogFooterAction[]>(() => [
    {id: 'back', title: tr('back', 'quay lại'), keybind: 'esc', onTrigger: props.onCancel},
    {
      id: 'submit',
      title: isLastStep() ? tr('confirm', 'xác nhận') : tr('next', 'tiếp theo'),
      keybind: 'enter',
      tone: 'accent',
      onTrigger: props.onSubmit,
    },
  ]);

  return (
    <OpenDialogLayout
      width={props.width}
      embedded={props.embedded}
      header={
        <OpenDialogHeader
          title={props.form.title ?? tr('MCP server settings', 'Thiết lập máy chủ MCP')}
          subtitle={
            props.form.labels.length > 1
              ? tr(
                  `Step ${props.form.at + 1}/${props.form.labels.length}`,
                  `Bước ${props.form.at + 1}/${props.form.labels.length}`,
                )
              : undefined
          }
          closeLabel={tr('esc back', 'esc quay lại')}
          width={props.width}
          isActive={active()}
          onClose={props.onCancel}
        />
      }
      detail={
        <OpenDialogDetailStrip
          notice={props.error ? {text: props.error, tone: props.noticeTone ?? 'error'} : undefined}
          width={props.width}
          inset={inset()}
        />
      }
      footer={
        <OpenDialogFooter
          width={props.width}
          inset={inset()}
          isActive={active()}
          secondary={secondaryFooter()}
          primary={primaryFooter()}
        />
      }
    >
      <Box flexDirection="column" width="100%" minWidth={0} paddingTop={1} paddingLeft={inset()} paddingRight={inset()}>
        <McpServerFormView
          form={props.form}
          width={props.width}
          isActive={active()}
          onPaste={raw => {
            props.setMessage('');
            appendMcpFormText(raw, props.setForm, true);
          }}
        />
      </Box>
    </OpenDialogLayout>
  );
}
