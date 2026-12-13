/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, For, onCleanup, Show} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {usePaste} from '@opentui/solid';
import {readClipboardText} from '../../clipboard';
import {useInputEnabled} from '../contexts/input-scope';
import {createKeybindings} from '../contexts/keymap';
import {useTheme} from '../contexts/theme';
import {useTranslateText} from '../contexts/ui-language';
import {
  OpenDialogFooter,
  OpenDialogHeader,
  OpenDialogLayout,
  openDialogInset,
  type OpenDialogFooterAction,
} from './open-dialog';
import {Box, Text} from './primitives';
import {
  applyCursorEditKey,
  clampGraphemeLength,
  insertAtCursor,
  sliceCursorWindow,
  snapCursor,
  type CursorEditState,
} from './text-cursor';
import {safeText, wrapText} from './text-line';
import {useUiTheme, type UiThemeToken} from './ui-theme';

const promptPasteDecoder = new TextDecoder();

export interface OpenDialogPromptAction {
  id: string;
  title: string;
  keybind?: string;
  chord?: string;
  tone?: UiThemeToken;
  onTrigger: (helpers: {value: () => string; setValue: (next: string) => void}) => void;
}

export interface OpenDialogPromptProps {
  title: string;
  subtitle?: string;
  description?: string | readonly string[];
  children?: JSX.Element;
  placeholder?: string;
  initialValue?: string;
  /** Mask rendered characters (for API keys, bearer tokens, env secrets). */
  masked?: boolean;
  /** Preserve newlines on paste and allow multi-line snippets (e.g. JSON configs). */
  multiline?: boolean;
  maxLength?: number;
  submitLabel?: string;
  error?: string;
  busy?: boolean;
  busyText?: string;
  actions?: readonly OpenDialogPromptAction[];
  width: number;
  embedded?: boolean;
  isActive?: boolean;
  readClipboard?: () => Promise<string | undefined>;
  onChange?: (value: string) => void;
  onConfirm: (value: string) => void;
  onCancel: () => void;
}

function matchPromptChord(
  chord: string | undefined,
  input: string,
  key: {ctrl?: boolean; meta?: boolean; shift?: boolean},
): boolean {
  if (!chord) return false;
  const parts = chord.toLowerCase().split('+');
  const main = parts[parts.length - 1] ?? '';
  if (!main) return false;
  const needCtrl = parts.includes('ctrl');
  const needMeta = parts.includes('alt') || parts.includes('meta');
  const needShift = parts.includes('shift');
  if (Boolean(key.ctrl) !== needCtrl) return false;
  if (Boolean(key.meta) !== needMeta) return false;
  const strictShift = needCtrl || needMeta || main === 'space' || /^[a-z0-9]$/.test(main);
  if (strictShift ? needShift !== Boolean(key.shift) : needShift && !key.shift) return false;
  return input.toLowerCase() === main;
}

/** Full-viewport prompt dialog modeled after OpenCode's DialogPrompt with immediate typing, paste, masking, and inline validation. */
export function OpenDialogPrompt(props: OpenDialogPromptProps) {
  const tr = useTranslateText();
  const busyText = () => props.busyText ?? tr('Working…', 'Đang xử lý…');
  const theme = useTheme();
  const ui = useUiTheme();
  const enabled = useInputEnabled(() => props.isActive !== false && !props.busy);
  const maxLength = () => props.maxLength ?? (props.multiline ? 32768 : 2048);
  const normalizePromptText = (raw: string) =>
    props.multiline
      ? clampGraphemeLength(safeText(raw).replace(/\r\n?/g, '\n'), maxLength())
      : clampGraphemeLength(safeText(raw).replace(/[\r\n]/g, ''), maxLength());
  const initialText = normalizePromptText(props.initialValue ?? '');
  const [edit, setEdit] = createSignal<CursorEditState>({text: initialText, cursor: initialText.length});
  let lastInitialValue = initialText;
  let dirty = false;

  createEffect(() => {
    const nextInitial = normalizePromptText(props.initialValue ?? '');
    if (nextInitial === lastInitialValue) return;
    lastInitialValue = nextInitial;
    if (!dirty) {
      setEdit({text: nextInitial, cursor: nextInitial.length});
    }
  });

  const inset = () => openDialogInset(props.width);
  const fieldWidth = () => Math.max(16, props.width - inset() * 2 - 4);

  const commitEdit = (next: CursorEditState) => {
    dirty = true;
    setEdit(next);
    props.onChange?.(next.text);
  };

  const setValue = (raw: string) => {
    const clean = normalizePromptText(raw);
    commitEdit({text: clean, cursor: clean.length});
  };

  const insertRaw = (raw: string, fromPaste: boolean) => {
    if (props.multiline) {
      const clean = safeText(raw).replace(/\r\n?/g, '\n');
      if (!clean) return;
      const cur = edit();
      const at = snapCursor(cur.text, cur.cursor);
      const merged = clampGraphemeLength(cur.text.slice(0, at) + clean + cur.text.slice(at), maxLength());
      commitEdit({text: merged, cursor: snapCursor(merged, at + clean.length)});
      return;
    }
    const next = insertAtCursor(edit(), raw, fromPaste, maxLength());
    if (next) commitEdit(next);
  };

  let mounted = true;
  let pasting = false;
  onCleanup(() => {
    mounted = false;
  });

  const pasteClipboard = () => {
    if (pasting) return;
    pasting = true;
    void Promise.resolve()
      .then(() => (props.readClipboard ?? readClipboardText)())
      .then(text => {
        if (mounted && enabled() && text) insertRaw(text, true);
      })
      .catch(() => {})
      .finally(() => {
        pasting = false;
      });
  };

  usePaste(event => {
    if (!enabled() || event.defaultPrevented || event.propagationStopped) return;
    event.preventDefault();
    event.stopPropagation();
    const decoded = promptPasteDecoder.decode(event.bytes);
    if (decoded) insertRaw(decoded, true);
  });

  const submit = () => {
    if (props.busy) return;
    props.onConfirm(edit().text);
  };

  const helpers = {
    value: () => edit().text,
    setValue,
  };

  createKeybindings(
    {
      Select: {
        'select:cancel': () => props.onCancel(),
        'select:accept': stroke => {
          if (props.multiline && (stroke.shift || stroke.alt)) {
            insertRaw('\n', false);
            return;
          }
          submit();
        },
      },
    },
    {
      isActive: () => props.isActive !== false && !props.busy,
      rawFirst: true,
      onKey: (input, key) => {
        if (key.eventType === 'release') return false;
        if (!key.ctrl && !key.meta && !key.super && input) {
          const applied = applyCursorEditKey(edit(), input, key, maxLength(), pasteClipboard);
          if (applied.handled) {
            if (applied.next) commitEdit(applied.next);
            return true;
          }
        }
        return false;
      },
    },
  );

  // While busy, keep parent Select-level cancel handlers (rank 6) reachable while trapping Esc before
  // SolidShell's Chat-level useOverlayDismissals (rank 3) can dismiss the active overlay mid-save.
  createKeybindings(
    {
      Chat: {
        'chat:cancel': () => {},
      },
    },
    {
      isActive: () => Boolean(props.busy),
    },
  );

  createKeybindings(
    {},
    {
      isActive: () => props.isActive !== false && !props.busy,
      onKey: (input, key) => {
        if (key.eventType === 'release') return false;
        if (key.return) {
          if (props.multiline && (key.shift || key.meta)) {
            insertRaw('\n', false);
            return true;
          }
          submit();
          return true;
        }
        for (const action of props.actions ?? []) {
          if (matchPromptChord(action.chord, input, key)) {
            action.onTrigger(helpers);
            return true;
          }
        }
        if (props.multiline && key.ctrl && input.toLowerCase() === 'j') {
          insertRaw('\n', false);
          return true;
        }
        const applied = applyCursorEditKey(edit(), input, key, maxLength(), pasteClipboard);
        if (applied.handled) {
          if (applied.next) commitEdit(applied.next);
          return true;
        }
        return false;
      },
    },
  );

  const descriptionLines = createMemo(() => {
    if (!props.description) return [];
    const list = typeof props.description === 'string' ? [props.description] : [...props.description];
    return list.flatMap(line => wrapText(safeText(line), Math.max(16, props.width - inset() * 2)));
  });

  const renderedSingleLine = createMemo(() => {
    const cur = edit();
    const raw = props.masked ? '•'.repeat(Array.from(cur.text).length) : cur.text;
    const cursorPos = props.masked ? Array.from(cur.text.slice(0, cur.cursor)).length : cur.cursor;
    return sliceCursorWindow(raw, cursorPos, fieldWidth());
  });

  const renderedMultiline = createMemo(
    (prev: {startLine: number; preview: string[]; hiddenAbove: number; hiddenBelow: number}) => {
      const cur = edit();
      const raw = cur.text;
      const at = snapCursor(raw, cur.cursor);
      const lines = raw.split('\n');
      const beforeCursor = raw.slice(0, at);
      const lastNl = beforeCursor.lastIndexOf('\n');
      const cursorLine = beforeCursor.split('\n').length - 1;
      const cursorCol = lastNl >= 0 ? at - lastNl - 1 : at;
      const maxPreview = 10;
      const maxStart = Math.max(0, lines.length - maxPreview);
      let startLine = Math.max(0, Math.min(prev.startLine, maxStart));
      if (cursorLine < startLine) startLine = cursorLine;
      else if (cursorLine >= startLine + maxPreview) startLine = cursorLine - maxPreview + 1;
      startLine = Math.max(0, Math.min(startLine, maxStart));
      const endLine = Math.min(lines.length, startLine + maxPreview);
      const width = fieldWidth();
      const preview = lines.slice(startLine, endLine).map((line, offset) => {
        const lineIndex = startLine + offset;
        if (lineIndex !== cursorLine) return line || ' ';
        return sliceCursorWindow(line, cursorCol, width);
      });
      return {
        startLine,
        preview,
        hiddenAbove: startLine,
        hiddenBelow: Math.max(0, lines.length - endLine),
      };
    },
    {startLine: 0, preview: [], hiddenAbove: 0, hiddenBelow: 0},
  );

  const secondaryFooter = (): OpenDialogFooterAction[] =>
    (props.actions ?? []).map(action => ({
      id: action.id,
      title: action.title,
      keybind: action.keybind,
      tone: action.tone,
      disabled: props.busy,
      onTrigger: () => action.onTrigger(helpers),
    }));

  const primaryFooter = (): OpenDialogFooterAction[] =>
    props.busy
      ? [{id: 'busy', title: busyText(), disabled: true}]
      : [
          {id: 'cancel', title: tr('cancel', 'hủy'), keybind: 'esc', onTrigger: props.onCancel},
          {
            id: 'submit',
            title: (props.submitLabel ?? tr('submit', 'gửi')).toLowerCase(),
            keybind: 'enter',
            tone: 'accent',
            onTrigger: submit,
          },
        ];

  return (
    <OpenDialogLayout
      width={props.width}
      embedded={props.embedded}
      header={
        <OpenDialogHeader
          title={props.title}
          subtitle={props.subtitle}
          closeLabel={tr('esc back', 'esc quay lại')}
          width={props.width}
          isActive={!props.busy}
          onClose={props.onCancel}
        />
      }
      footer={
        <OpenDialogFooter
          width={props.width}
          inset={inset()}
          isActive={!props.busy}
          secondary={secondaryFooter()}
          primary={primaryFooter()}
        />
      }
    >
      <Box
        flexDirection="column"
        width="100%"
        minWidth={0}
        paddingTop={1}
        paddingLeft={inset()}
        paddingRight={inset()}
        gap={1}
      >
        <Show when={descriptionLines().length > 0}>
          <Box flexDirection="column" width="100%" minWidth={0}>
            <For each={descriptionLines()}>{line => <Text color={theme.color('foregroundMuted')}>{line}</Text>}</For>
          </Box>
        </Show>

        {props.children}

        <Box
          flexDirection="column"
          width="100%"
          minWidth={0}
          paddingLeft={2}
          paddingRight={2}
          paddingTop={1}
          paddingBottom={1}
          backgroundColor={theme.colors ? theme.color('backgroundPanel') : undefined}
        >
          <Show
            when={props.multiline && edit().text.includes('\n')}
            fallback={
              <Show
                when={edit().text.length > 0}
                fallback={
                  <Text color={theme.color('foregroundMuted')} wrap="truncate-end">
                    <Text color={ui.color('accent')}>{'▏'}</Text>
                    {safeText(props.placeholder ?? tr('Type or paste value…', 'Nhập hoặc dán giá trị…'))}
                  </Text>
                }
              >
                <Text color={theme.color('foreground')} wrap="truncate-end">
                  {renderedSingleLine()}
                </Text>
              </Show>
            }
          >
            <Show when={renderedMultiline().hiddenAbove > 0}>
              <Text color={theme.color('foregroundMuted')}>
                {tr(
                  `… ${renderedMultiline().hiddenAbove} line${renderedMultiline().hiddenAbove === 1 ? '' : 's'} above`,
                  `… còn ${renderedMultiline().hiddenAbove} dòng phía trên`,
                )}
              </Text>
            </Show>
            <For each={renderedMultiline().preview}>
              {line => (
                <Text color={theme.color('foreground')} wrap="truncate-end">
                  {line}
                </Text>
              )}
            </For>
            <Show when={renderedMultiline().hiddenBelow > 0}>
              <Text color={theme.color('foregroundMuted')}>
                {tr(
                  `… +${renderedMultiline().hiddenBelow} more lines`,
                  `… còn ${renderedMultiline().hiddenBelow} dòng phía dưới`,
                )}
              </Text>
            </Show>
          </Show>
        </Box>

        <Show when={props.error}>
          {err => (
            <For each={wrapText(safeText(err()), Math.max(16, props.width - inset() * 2))}>
              {line => <Text color={ui.color('error')}>{line}</Text>}
            </For>
          )}
        </Show>

        <Show when={props.busy}>
          <Text color={ui.color('accent')}>{`… ${safeText(busyText())}`}</Text>
        </Show>
      </Box>
    </OpenDialogLayout>
  );
}
