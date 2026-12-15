/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, For, Show} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {useInputEnabled} from '../../contexts/input-scope';
import {useTheme} from '../../contexts/theme';
import {useTranslateText} from '../../contexts/ui-language';
import {
  OpenDialogFooter,
  OpenDialogHeader,
  OpenDialogLayout,
  openDialogInset,
  type OpenDialogFooterAction,
} from './open-dialog';
import {
  computeMultilinePreview,
  normalizePromptText,
  useOpenDialogPromptKeybindings,
  type MultilinePreviewState,
  type OpenDialogPromptAction,
} from './open-dialog-prompt-helpers';
import {Box, Text} from '../primitives/primitives';
import {
  clampGraphemeLength,
  insertAtCursor,
  sliceCursorWindow,
  snapCursor,
  type CursorEditState,
} from '../input/text-cursor';
import {safeText, wrapText} from '../primitives/text-line';
import {useUiTheme} from '../tokens/ui-theme';

export type {OpenDialogPromptAction} from './open-dialog-prompt-helpers';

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

/** Full-viewport prompt dialog modeled after OpenCode's DialogPrompt with immediate typing, paste, masking, and inline validation. */
export function OpenDialogPrompt(props: OpenDialogPromptProps) {
  const tr = useTranslateText();
  const busyText = () => props.busyText ?? tr('Working…', 'Đang xử lý…');
  const theme = useTheme();
  const ui = useUiTheme();
  const enabled = useInputEnabled(() => props.isActive !== false && !props.busy);
  const maxLength = () => props.maxLength ?? (props.multiline ? 32768 : 2048);
  const normalizeText = (raw: string) => normalizePromptText(raw, Boolean(props.multiline), maxLength());
  const initialText = normalizeText(props.initialValue ?? '');
  const [edit, setEdit] = createSignal<CursorEditState>({text: initialText, cursor: initialText.length});
  let lastInitialValue = initialText;
  let dirty = false;

  createEffect(() => {
    const nextInitial = normalizeText(props.initialValue ?? '');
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
    const clean = normalizeText(raw);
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

  const submit = () => {
    if (props.busy) return;
    props.onConfirm(edit().text);
  };

  const helpers = {
    value: () => edit().text,
    setValue,
  };

  useOpenDialogPromptKeybindings({
    isActive: () => props.isActive !== false,
    busy: () => Boolean(props.busy),
    enabled,
    multiline: () => Boolean(props.multiline),
    maxLength,
    edit,
    actions: () => props.actions,
    readClipboard: () => props.readClipboard,
    helpers,
    commitEdit,
    insertRaw,
    submit,
    onCancel: () => props.onCancel(),
  });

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
    (prev: MultilinePreviewState) => computeMultilinePreview(edit(), fieldWidth(), prev),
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
