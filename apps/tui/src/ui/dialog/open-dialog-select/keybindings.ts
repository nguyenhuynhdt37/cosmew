import {onCleanup, type Accessor} from 'solid-js';
import {usePaste} from '@opentui/solid';
import {readClipboardText} from '../../../platform/clipboard/main';
import {createKeybindings} from '../../../contexts/keymap';
import type {OpenDialogFooterAction, OpenDialogTabItem} from '../open-dialog';
import {applyCursorEditKey, insertAtCursor, type CursorEditState} from '../../input/text-cursor';
import {findSelectableOption} from './scoring';
import type {OpenDialogSelectKeybind, OpenDialogSelectOption, SelectKeyEvent, SelectMouseState} from './types';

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

  const handleKeyInput = (input: string, key: SelectKeyEvent) => {
    if (key.eventType === 'release') return false;

    // 1. Space toggle (smart mode: always in MCP, whenEmpty in Plugins/Hooks; Ctrl+Space always toggles).
    if (input === ' ' && params.spaceMode() !== 'off' && params.hasSpaceHandler()) {
      if (
        key.ctrl ||
        params.spaceMode() === 'always' ||
        (params.spaceMode() === 'whenEmpty' && params.queryText().length === 0)
      ) {
        return params.triggerSpace();
      }
    }

    // 2. Custom dialog keybinds (Ctrl+A, Ctrl+B, Ctrl+G, Ctrl+I, Ctrl+R, etc.) win over readline shortcuts.
    const current = params.activeOption();
    for (const kb of params.keybinds() ?? []) {
      const hidden = typeof kb.hidden === 'function' ? kb.hidden(current) : Boolean(kb.hidden);
      const disabled = typeof kb.disabled === 'function' ? kb.disabled(current) : Boolean(kb.disabled);
      if (!hidden && !disabled && matchesChord(kb.chord, input, key)) {
        kb.onTrigger(current);
        return true;
      }
    }

    // 3. Tab / Shift+Tab switches view tabs when provided.
    if (key.tab) {
      return params.cycleTabs(key.shift ? -1 : 1);
    }

    // 4. Navigation keys not already routed via Select bindings.
    if (key.home && params.queryText().length === 0) {
      params.selectIndex(findSelectableOption(params.filtered(), 0, 1), 'keyboard');
      return true;
    }
    if (key.end && params.queryText().length === 0) {
      const list = params.filtered();
      params.selectIndex(findSelectableOption(list, Math.max(0, list.length - 1), -1), 'keyboard');
      return true;
    }

    // 5. Always-on live search editing (typing, backspace, cursor moves, paste).
    if (params.filterable()) {
      const applied = applyCursorEditKey(params.editState(), input, key, MAX_SEARCH_LENGTH, pasteFromClipboard);
      if (applied.handled) {
        if (applied.next) {
          params.setKeyboardMode();
          params.mouseState.origin = undefined;
          params.commitEdit(applied.next);
        }
        return true;
      }
    } else if ((key.ctrl || key.super || key.meta) && input.toLowerCase() === 'v' && params.onRawPaste()) {
      pasteFromClipboard();
      return true;
    }

    return false;
  };

  createKeybindings(
    () => ({
      Select: {
        'select:previous': stroke => {
          if (params.filterable() && stroke.key.length === 1 && !stroke.ctrl && !stroke.alt && !stroke.super) {
            return false;
          }
          params.moveBy(-1, true);
        },
        'select:next': stroke => {
          if (params.filterable() && stroke.key.length === 1 && !stroke.ctrl && !stroke.alt && !stroke.super) {
            return false;
          }
          params.moveBy(1, true);
        },
        'select:pageUp': () => params.moveBy(-Math.max(1, Math.floor(params.viewportRows() * 0.8)), false),
        'select:pageDown': () => params.moveBy(Math.max(1, Math.floor(params.viewportRows() * 0.8)), false),
        'select:first': stroke => {
          if (
            params.filterable() &&
            (params.queryText().length > 0 || (stroke.key.length === 1 && !stroke.ctrl && !stroke.alt))
          ) {
            return false;
          }
          params.selectIndex(findSelectableOption(params.filtered(), 0, 1), 'keyboard');
        },
        'select:last': stroke => {
          if (
            params.filterable() &&
            (params.queryText().length > 0 || (stroke.key.length === 1 && !stroke.ctrl && !stroke.alt))
          ) {
            return false;
          }
          const list = params.filtered();
          params.selectIndex(findSelectableOption(list, Math.max(0, list.length - 1), -1), 'keyboard');
        },
        'select:accept': () => params.activate(params.activeOption()),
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
        // Printable keys (and Space) win over outer single-letter bindings when search/toggle is active.
        if (input === ' ' && params.spaceMode() !== 'off' && params.hasSpaceHandler()) {
          if (
            key.ctrl ||
            params.spaceMode() === 'always' ||
            (params.spaceMode() === 'whenEmpty' && params.queryText().length === 0)
          ) {
            return params.triggerSpace();
          }
        }
        if (params.filterable() && !key.ctrl && !key.meta && !key.super && input) {
          const applied = applyCursorEditKey(params.editState(), input, key, MAX_SEARCH_LENGTH, pasteFromClipboard);
          if (applied.handled) {
            if (applied.next) {
              params.setKeyboardMode();
              params.mouseState.origin = undefined;
              params.commitEdit(applied.next);
            }
            return true;
          }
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

export interface BuildSelectFooterActionsParams<T, TTab extends string> {
  current: OpenDialogSelectOption<T> | undefined;
  tabs?: readonly OpenDialogTabItem<TTab>[];
  hasSelectTab: boolean;
  keybinds?: readonly OpenDialogSelectKeybind<T>[];
  spaceMode: 'always' | 'whenEmpty' | 'off';
  hasSpaceHandler: boolean;
  spaceLabel?: string | ((active: OpenDialogSelectOption<T> | undefined) => string | undefined);
  selectLabel?: string | ((active: OpenDialogSelectOption<T> | undefined) => string | undefined);
  queryLength: number;
  tr: (en: string, vi: string) => string;
  cycleTabs: (delta: 1 | -1) => boolean;
  triggerSpace: () => boolean;
  activate: (option: OpenDialogSelectOption<T> | undefined) => void;
}

export function buildSelectFooterActions<T, TTab extends string>(
  params: BuildSelectFooterActionsParams<T, TTab>,
): {secondary: OpenDialogFooterAction[]; primary: OpenDialogFooterAction[]} {
  const {current, tr} = params;
  const secondary: OpenDialogFooterAction[] = [];
  const primary: OpenDialogFooterAction[] = [];

  if (params.tabs && params.tabs.length > 1 && params.hasSelectTab) {
    secondary.push({
      id: 'tab-cycle',
      title: tr('view', 'đổi tab'),
      keybind: 'tab',
      onTrigger: () => {
        params.cycleTabs(1);
      },
    });
  }

  for (const kb of params.keybinds ?? []) {
    const hidden = typeof kb.hidden === 'function' ? kb.hidden(current) : Boolean(kb.hidden);
    if (hidden) continue;
    const disabled = typeof kb.disabled === 'function' ? kb.disabled(current) : Boolean(kb.disabled);
    const item: OpenDialogFooterAction = {
      id: kb.id,
      title: kb.title,
      keybind: kb.keybindLabel ?? kb.chord,
      tone: kb.tone,
      disabled,
      onTrigger: () => kb.onTrigger(current),
    };
    if (kb.placement === 'primary') primary.push(item);
    else secondary.push(item);
  }

  if (params.spaceMode !== 'off' && params.hasSpaceHandler) {
    const label =
      typeof params.spaceLabel === 'function'
        ? params.spaceLabel(current)
        : (params.spaceLabel ?? tr('toggle', 'bật/tắt'));
    if (label) {
      primary.push({
        id: 'space-toggle',
        title: label,
        keybind: params.spaceMode === 'whenEmpty' && params.queryLength > 0 ? 'ctrl+space' : 'space',
        disabled: !current || Boolean(current.disabled),
        onTrigger: () => {
          params.triggerSpace();
        },
      });
    }
  }

  const enterLabel =
    typeof params.selectLabel === 'function'
      ? params.selectLabel(current)
      : (params.selectLabel ?? tr('select', 'chọn'));
  if (enterLabel) {
    primary.push({
      id: 'enter-select',
      title: enterLabel,
      keybind: 'enter',
      tone: 'accent',
      disabled: !current || Boolean(current.disabled),
      onTrigger: () => params.activate(current),
    });
  }

  return {secondary, primary};
}
