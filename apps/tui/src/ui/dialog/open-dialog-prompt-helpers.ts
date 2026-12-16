import {onCleanup, type Accessor} from 'solid-js';
import {usePaste} from '@opentui/solid';
import {readClipboardText} from '../../platform/clipboard/main';
import {createKeybindings} from '../../contexts/keymap';
import {
  applyCursorEditKey,
  clampGraphemeLength,
  sliceCursorWindow,
  snapCursor,
  type CursorEditState,
} from '../input/text-cursor';
import {safeText} from '../primitives/text-line';
import type {UiThemeToken} from '../tokens/ui-theme';

const promptPasteDecoder = new TextDecoder();

export interface OpenDialogPromptAction {
  id: string;
  title: string;
  keybind?: string;
  chord?: string;
  tone?: UiThemeToken;
  onTrigger: (helpers: {value: () => string; setValue: (next: string) => void}) => void;
}

export interface MultilinePreviewState {
  startLine: number;
  preview: string[];
  hiddenAbove: number;
  hiddenBelow: number;
}

export function normalizePromptText(raw: string, multiline: boolean, maxLength: number): string {
  return multiline
    ? clampGraphemeLength(safeText(raw).replace(/\r\n?/g, '\n'), maxLength)
    : clampGraphemeLength(safeText(raw).replace(/[\r\n]/g, ''), maxLength);
}

export function matchPromptChord(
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

export function computeMultilinePreview(
  cur: CursorEditState,
  width: number,
  prev: MultilinePreviewState,
): MultilinePreviewState {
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
}

export interface OpenDialogPromptKeybindingsParams {
  isActive: Accessor<boolean>;
  busy: Accessor<boolean>;
  enabled: Accessor<boolean>;
  multiline: Accessor<boolean>;
  maxLength: Accessor<number>;
  edit: Accessor<CursorEditState>;
  actions: Accessor<readonly OpenDialogPromptAction[] | undefined>;
  readClipboard: Accessor<(() => Promise<string | undefined>) | undefined>;
  helpers: {value: () => string; setValue: (next: string) => void};
  commitEdit: (next: CursorEditState) => void;
  insertRaw: (raw: string, fromPaste: boolean) => void;
  submit: () => void;
  onCancel: () => void;
}

export function useOpenDialogPromptKeybindings(params: OpenDialogPromptKeybindingsParams): void {
  let mounted = true;
  let pasting = false;
  onCleanup(() => {
    mounted = false;
  });

  const pasteClipboard = () => {
    if (pasting) return;
    pasting = true;
    void Promise.resolve()
      .then(() => (params.readClipboard() ?? readClipboardText)())
      .then(text => {
        if (mounted && params.enabled() && text) params.insertRaw(text, true);
      })
      .catch(() => {})
      .finally(() => {
        pasting = false;
      });
  };

  usePaste(event => {
    if (!params.enabled() || event.defaultPrevented || event.propagationStopped) return;
    event.preventDefault();
    event.stopPropagation();
    const decoded = promptPasteDecoder.decode(event.bytes);
    if (decoded) params.insertRaw(decoded, true);
  });

  createKeybindings(
    {
      Select: {
        'select:cancel': () => {
          params.onCancel();
        },
        'select:accept': stroke => {
          if (params.multiline() && (stroke.shift || stroke.alt)) {
            params.insertRaw('\n', false);
            return;
          }
          params.submit();
        },
      },
    },
    {
      isActive: () => params.isActive() && !params.busy(),
      rawFirst: true,
      onKey: (input, key) => {
        if (key.eventType === 'release') return false;
        if (!key.ctrl && !key.meta && !key.super && input) {
          const applied = applyCursorEditKey(params.edit(), input, key, params.maxLength(), pasteClipboard);
          if (applied.handled) {
            if (applied.next) params.commitEdit(applied.next);
            return true;
          }
        }
        return false;
      },
    },
  );

  // Khi đang bận, giữ các handler huỷ cấp Select của cha (hạng 6) chạm tới được, đồng thời giữ phím Esc trước khi
  // useOverlayDismissals cấp Chat của SolidShell (hạng 3) kịp đóng overlay đang mở giữa lúc lưu.
  createKeybindings(
    {
      Chat: {
        'chat:cancel': () => {},
      },
    },
    {
      isActive: () => params.busy(),
    },
  );

  createKeybindings(
    {},
    {
      isActive: () => params.isActive() && !params.busy(),
      onKey: (input, key) => {
        if (key.eventType === 'release') return false;
        if (key.return) {
          if (params.multiline() && (key.shift || key.meta)) {
            params.insertRaw('\n', false);
            return true;
          }
          params.submit();
          return true;
        }
        for (const action of params.actions() ?? []) {
          if (matchPromptChord(action.chord, input, key)) {
            action.onTrigger(params.helpers);
            return true;
          }
        }
        if (params.multiline() && key.ctrl && input.toLowerCase() === 'j') {
          params.insertRaw('\n', false);
          return true;
        }
        const applied = applyCursorEditKey(params.edit(), input, key, params.maxLength(), pasteClipboard);
        if (applied.handled) {
          if (applied.next) params.commitEdit(applied.next);
          return true;
        }
        return false;
      },
    },
  );
}
