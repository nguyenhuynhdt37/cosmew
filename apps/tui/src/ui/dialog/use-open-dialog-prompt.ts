import {createEffect, createMemo, createSignal} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {useInputEnabled} from '../../contexts/input-scope';
import {useTranslateText} from '../../contexts/ui-language';
import {openDialogInset, type OpenDialogFooterAction} from './open-dialog';
import {
  computeMultilinePreview,
  normalizePromptText,
  useOpenDialogPromptKeybindings,
  type MultilinePreviewState,
  type OpenDialogPromptAction,
} from './open-dialog-prompt-helpers';
import {
  clampGraphemeLength,
  insertAtCursor,
  sliceCursorWindow,
  snapCursor,
  type CursorEditState,
} from '../input/text-cursor';
import {safeText, wrapText} from '../primitives/text-line';

export interface OpenDialogPromptProps {
  title: string;
  subtitle?: string;
  description?: string | readonly string[];
  children?: JSX.Element;
  placeholder?: string;
  initialValue?: string;
  /** Che các ký tự hiển thị (dùng cho API key, bearer token, bí mật biến môi trường). */
  masked?: boolean;
  /** Giữ nguyên dấu xuống dòng khi dán và cho phép đoạn mã nhiều dòng (vd cấu hình JSON). */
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

export function useOpenDialogPrompt(props: OpenDialogPromptProps) {
  const tr = useTranslateText();
  const busyText = () => props.busyText ?? tr('Working…', 'Đang xử lý…');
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

  return {
    tr,
    busyText,
    inset,
    edit,
    descriptionLines,
    renderedSingleLine,
    renderedMultiline,
    secondaryFooter,
    primaryFooter,
  };
}
