import {onCleanup, type Accessor} from 'solid-js';
import {usePaste} from '@opentui/solid';
import {readClipboardText} from '../../../platform/clipboard/main';
import {createKeybindings} from '../../../contexts/keymap';
import {applyCursorEditKey, insertAtCursor, type CursorEditState} from '../../input/text-cursor';
import {findSelectableOption} from './scoring';
import type {OpenDialogSelectKeybind, OpenDialogSelectOption, SelectKeyEvent, SelectMouseState} from './types';

export {buildSelectFooterActions, type BuildSelectFooterActionsParams} from './footer-actions';

const selectPasteDecoder = new TextDecoder();
export const MAX_SEARCH_LENGTH = 512;

export function matchesChord(
  chord: string,
  input: string,
  key: {ctrl?: boolean; meta?: boolean; shift?: boolean; super?: boolean},
): boolean {
  if (!chord) return false;
  const parts = chord.toLowerCase().split('+');
  const main = parts[parts.length - 1] ?? '';
  if (!main) return false;
  const needCtrl = parts.includes('ctrl');
  const needAlt = parts.includes('alt') || parts.includes('meta');
  const needShift = parts.includes('shift');
  if (Boolean(key.ctrl) !== needCtrl) return false;
  if (Boolean(key.meta) !== needAlt) return false;
  const strictShift = needCtrl || needAlt || main === 'space' || /^[a-z0-9]$/.test(main);
  if (strictShift ? needShift !== Boolean(key.shift) : needShift && !key.shift) return false;
  if (main === 'space') return input === ' ';
  return input.toLowerCase() === main;
}

export interface OpenDialogSelectKeybindingsParams<T> {
  isActive: Accessor<boolean>;
  enabled: Accessor<boolean>;
  filterable: Accessor<boolean>;
  spaceMode: Accessor<'always' | 'whenEmpty' | 'off'>;
  hasSpaceHandler: Accessor<boolean>;
  keybinds: Accessor<readonly OpenDialogSelectKeybind<T>[] | undefined>;
  editState: Accessor<CursorEditState>;
  queryText: Accessor<string>;
  filtered: Accessor<readonly OpenDialogSelectOption<T>[]>;
  activeOption: Accessor<OpenDialogSelectOption<T> | undefined>;
  viewportRows: Accessor<number>;
  mouseState: SelectMouseState;
  readClipboard: Accessor<(() => Promise<string | undefined>) | undefined>;
  onRawPaste: Accessor<((text: string) => boolean) | undefined>;
  setKeyboardMode: () => void;
  commitEdit: (next: CursorEditState) => void;
  selectIndex: (next: number, source?: 'keyboard' | 'mouse') => void;
  moveBy: (delta: number, wrap?: boolean) => void;
  activate: (option: OpenDialogSelectOption<T> | undefined) => void;
  triggerSpace: () => boolean;
  cycleTabs: (delta: 1 | -1) => boolean;
  handleClose: () => void;
}

export function useOpenDialogSelectKeybindings<T>(params: OpenDialogSelectKeybindingsParams<T>): void {
  const appendSearchText = (raw: string, fromPaste: boolean) => {
    if (fromPaste && params.onRawPaste()?.(raw)) return true;
    if (!params.filterable()) return false;
    const next = insertAtCursor(params.editState(), raw, fromPaste, MAX_SEARCH_LENGTH);
    if (!next) return false;
    params.setKeyboardMode();
    params.mouseState.origin = undefined;
    params.commitEdit(next);
    return true;
  };

  let mounted = true;
  let pasting = false;
  onCleanup(() => {
    mounted = false;
  });

  const pasteFromClipboard = () => {
    if (pasting) return;
    pasting = true;
    void Promise.resolve()
      .then(() => (params.readClipboard() ?? readClipboardText)())
      .then(text => {
        if (mounted && params.enabled() && text) appendSearchText(text, true);
      })
      .catch(() => {})
      .finally(() => {
        pasting = false;
      });
  };

  const shouldTriggerSpace = (input: string, key: {ctrl?: boolean}) =>
    input === ' ' &&
    params.spaceMode() !== 'off' &&
    params.hasSpaceHandler() &&
    (Boolean(key.ctrl) ||
      params.spaceMode() === 'always' ||
      (params.spaceMode() === 'whenEmpty' && params.queryText().length === 0));

  const applySearchEdit = (input: string, key: SelectKeyEvent) => {
    const applied = applyCursorEditKey(params.editState(), input, key, MAX_SEARCH_LENGTH, pasteFromClipboard);
    if (!applied.handled) return false;
    if (applied.next) {
      params.setKeyboardMode();
      params.mouseState.origin = undefined;
      params.commitEdit(applied.next);
    }
    return true;
  };

  usePaste(event => {
    if (!params.enabled() || event.defaultPrevented || event.propagationStopped) return;
    const decoded = selectPasteDecoder.decode(event.bytes);
    if (!decoded) return;
    if (params.onRawPaste()?.(decoded)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (!params.filterable()) return;
    event.preventDefault();
    event.stopPropagation();
    appendSearchText(decoded, true);
  });

  const jumpFirst = () => {
    params.selectIndex(findSelectableOption(params.filtered(), 0, 1), 'keyboard');
  };
  const jumpLast = () => {
    const list = params.filtered();
    params.selectIndex(findSelectableOption(list, Math.max(0, list.length - 1), -1), 'keyboard');
  };

  const handleKeyInput = (input: string, key: SelectKeyEvent) => {
    if (key.eventType === 'release') return false;
    if (shouldTriggerSpace(input, key)) return params.triggerSpace();

    // Phím tắt riêng của hộp thoại (Ctrl+A, Ctrl+B, Ctrl+G, Ctrl+I, Ctrl+R, v.v.) ưu tiên hơn phím tắt readline.
    const current = params.activeOption();
    for (const kb of params.keybinds() ?? []) {
      const hidden = typeof kb.hidden === 'function' ? kb.hidden(current) : Boolean(kb.hidden);
      const disabled = typeof kb.disabled === 'function' ? kb.disabled(current) : Boolean(kb.disabled);
      if (!hidden && !disabled && matchesChord(kb.chord, input, key)) {
        kb.onTrigger(current);
        return true;
      }
    }

    if (key.tab) return params.cycleTabs(key.shift ? -1 : 1);

    if (key.home && params.queryText().length === 0) {
      jumpFirst();
      return true;
    }
    if (key.end && params.queryText().length === 0) {
      jumpLast();
      return true;
    }

    if (params.filterable()) {
      if (applySearchEdit(input, key)) return true;
    } else if ((key.ctrl || key.super || key.meta) && input.toLowerCase() === 'v' && params.onRawPaste()) {
      pasteFromClipboard();
      return true;
    }

    return false;
  };

  const isPlainFilterChar = (stroke: {key: string; ctrl?: boolean; alt?: boolean; super?: boolean}) =>
    params.filterable() && stroke.key.length === 1 && !stroke.ctrl && !stroke.alt && !stroke.super;

  createKeybindings(
    () => ({
      Select: {
        'select:previous': stroke => {
          if (isPlainFilterChar(stroke)) return false;
          params.moveBy(-1, true);
        },
        'select:next': stroke => {
          if (isPlainFilterChar(stroke)) return false;
          params.moveBy(1, true);
        },
        'select:pageUp': () => {
          params.moveBy(-Math.max(1, Math.floor(params.viewportRows() * 0.8)), false);
        },
        'select:pageDown': () => {
          params.moveBy(Math.max(1, Math.floor(params.viewportRows() * 0.8)), false);
        },
        'select:first': stroke => {
          if (params.filterable() && (params.queryText().length > 0 || isPlainFilterChar(stroke))) return false;
          jumpFirst();
        },
        'select:last': stroke => {
          if (params.filterable() && (params.queryText().length > 0 || isPlainFilterChar(stroke))) return false;
          jumpLast();
        },
        'select:accept': () => {
          params.activate(params.activeOption());
        },
        'select:cancel': () => {
          if (params.filterable() && params.queryText().length > 0) {
            params.commitEdit({text: '', cursor: 0});
            return;
          }
          params.handleClose();
        },
      },
      Tabs: {
        'tabs:next': stroke => (stroke.key === 'right' ? false : params.cycleTabs(1)),
        'tabs:previous': stroke => (stroke.key === 'left' ? false : params.cycleTabs(-1)),
      },
    }),
    {
      isActive: params.isActive,
      rawFirst: true,
      onKey: (input, key) => {
        // Phím ký tự in được (và Space) ưu tiên hơn phím tắt một chữ cái bên ngoài khi đang tìm kiếm/bật tắt.
        if (shouldTriggerSpace(input, key)) return params.triggerSpace();
        if (params.filterable() && !key.ctrl && !key.meta && !key.super && input) {
          return applySearchEdit(input, key);
        }
        return false;
      },
    },
  );

  createKeybindings(
    {},
    {
      isActive: params.isActive,
      onKey: (input, key) => handleKeyInput(input, key),
    },
  );
}
