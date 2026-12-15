/** @jsxImportSource @opentui/solid */
import {usePaste} from '@opentui/solid';
import {createMemo, For, onCleanup, Show} from 'solid-js';
import {useInputEnabled} from '../../../contexts/input-scope';
import {createKeybindings} from '../../../contexts/keymap';
import {useTerminalSize} from '../../../contexts/terminal-size';
import {useTheme} from '../../../contexts/theme';
import {useTranslateText} from '../../../contexts/ui-language';
import {Box, Text} from '../../../ui/primitives/primitives';
import {
  OpenDialogDetailStrip,
  OpenDialogFooter,
  OpenDialogHeader,
  OpenDialogLayout,
  openDialogInset,
  type OpenDialogFooterAction,
} from '../../../ui/dialog/open-dialog';
import {safeText, stringCells, TextLine} from '../../../ui/primitives/text-line';
import {sliceCursorWindow} from '../../../ui/input/text-cursor';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import type {McpForm} from '../types';
import {appendMcpFormText, handleMcpFormKey, resolveFieldCursor, updateFieldCursors} from './server-form-state';

const pasteDecoder = new TextDecoder();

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
