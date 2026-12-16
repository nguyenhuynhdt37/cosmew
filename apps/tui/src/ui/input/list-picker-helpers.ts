import {onCleanup, type Accessor} from 'solid-js';
import {usePaste} from '@opentui/solid';
import {isPrintable} from '../../keymap/keystroke';
import type {Keystroke} from '../../keymap/keystroke';
import type {PickerItem} from './list-picker-types';
import {useKeybindings} from '../../contexts/keymap';
import {backspaceUnicode} from './use-filterable-list';
import {readClipboardText} from '../../platform/clipboard/main';

const pasteTextDecoder = new TextDecoder();

export interface ListPickerCopy {
  readonly search: string;
  readonly filter: string;
  readonly empty: string;
  readonly more: string;
  readonly unavailable: string;
  readonly compactHint: string;
  readonly hint: string;
  readonly closeCompact: string;
  readonly close: string;
  readonly clear: string;
}

export const LIST_PICKER_COPY_EN: ListPickerCopy = {
  search: 'Search…',
  filter: 'Press / to filter…',
  empty: 'No matches',
  more: 'more',
  unavailable: 'unavailable',
  compactHint: '↑/↓ move · Enter select',
  hint: '↑/↓ to navigate · Enter to select',
  closeCompact: 'close',
  close: 'to close',
  clear: 'clear',
};

export const LIST_PICKER_COPY_VI: ListPickerCopy = {
  search: 'Tìm…',
  filter: 'Nhấn / để lọc…',
  empty: 'Không có kết quả',
  more: 'mục nữa',
  unavailable: 'không khả dụng',
  compactHint: '↑/↓ di chuyển · Enter chọn',
  hint: '↑/↓ để di chuyển · Enter để chọn',
  closeCompact: 'đóng',
  close: 'để đóng',
  clear: 'xóa bộ lọc',
};

export function formatListPickerHint(params: {
  hint: string | false | undefined;
  filterable: boolean;
  query: string;
  compact: boolean;
  copy: ListPickerCopy;
}): string {
  const filtering = params.filterable && Boolean(params.query);
  const clear = `Esc ${params.copy.clear}`;
  const base = params.hint;
  if (!base) {
    const close = `Esc ${params.compact ? params.copy.closeCompact : params.copy.close}`;
    return `${params.compact ? params.copy.compactHint : params.copy.hint} · ${filtering ? clear : close}`;
  }
  if (!filtering) return base;
  const replaced = base.replace(/\bEsc(?:\s+to)?\s+(?:save and close|close|cancel|back)\b/gi, clear);
  return replaced !== base ? replaced : base.includes('Esc') ? base : `${base} · ${clear}`;
}

export interface ListPickerKeybindingsParams<T extends PickerItem> {
  isActive: Accessor<boolean>;
  enabled: Accessor<boolean>;
  filterable: Accessor<boolean>;
  settingsKeys: Accessor<boolean>;
  query: Accessor<string>;
  searching: Accessor<boolean>;
  index: Accessor<number>;
  rows: Accessor<number>;
  filteredLength: Accessor<number>;
  highlighted: Accessor<T | undefined>;
  onSelect: (item: T) => void;
  onStep: Accessor<((item: T, direction: -1 | 1) => void) | undefined>;
  onCancel: Accessor<(() => void) | undefined>;
  onTextKey: Accessor<((input: string, query: string, item: T | undefined) => boolean) | undefined>;
  setSearching: (value: boolean) => void;
  setQuery: (next: string | ((prev: string) => string)) => void;
  setCursor: (value: number) => void;
  move: (to: number) => void;
  appendQuery: (raw: string) => boolean;
  clearSearch: () => void;
}

export function useListPickerKeybindings<T extends PickerItem>(params: ListPickerKeybindingsParams<T>): void {
  const letter = (stroke: Keystroke) => params.filterable() && isPrintable(stroke);
  let pastingClipboard = false;
  let mounted = true;
  onCleanup(() => {
    mounted = false;
  });

  const pasteFromClipboard = () => {
    if (pastingClipboard) return;
    pastingClipboard = true;
    void Promise.resolve()
      .then(() => readClipboardText())
      .then(text => {
        if (mounted && params.enabled() && params.filterable() && text) params.appendQuery(text);
      })
      .catch(() => {
        /* Clipboard không khả dụng trên host này; bỏ qua âm thầm. */
      })
      .finally(() => {
        pastingClipboard = false;
      });
  };

  usePaste(event => {
    if (!params.enabled() || !params.filterable() || event.defaultPrevented || event.propagationStopped) return;
    event.preventDefault();
    event.stopPropagation();
    params.appendQuery(pasteTextDecoder.decode(event.bytes));
  });

  useKeybindings(
    {
      Settings: {
        'settings:search': () => {
          if (params.searching() || Boolean(params.query())) return false;
          params.setSearching(true);
        },
        'settings:toggle': stroke => {
          if (stroke.key === 'space' && params.searching()) return false;
          const item = params.highlighted();
          if (item && !item.disabled) params.onSelect(item);
        },
        'settings:previous': () => {
          const item = params.highlighted();
          if (item && !item.disabled) params.onStep()?.(item, -1);
        },
        'settings:next': () => {
          const item = params.highlighted();
          if (item && !item.disabled) params.onStep()?.(item, 1);
        },
        'settings:close': () => {
          if (!params.searching() && !params.query()) return false;
          params.clearSearch();
        },
      },
    },
    {isActive: () => params.isActive() && params.settingsKeys()},
  );

  useKeybindings(
    () => ({
      Select: {
        'select:previous': stroke => {
          if (letter(stroke)) return false;
          params.move(params.index() - 1);
        },
        'select:next': stroke => {
          if (letter(stroke)) return false;
          params.move(params.index() + 1);
        },
        'select:pageUp': () => {
          params.move(params.index() - params.rows());
        },
        'select:pageDown': () => {
          params.move(params.index() + params.rows());
        },
        'select:first': () => {
          params.move(0);
        },
        'select:last': () => {
          params.move(params.filteredLength() - 1);
        },
        'select:accept': () => {
          const item = params.highlighted();
          if (item && !item.disabled) params.onSelect(item);
        },
        'select:cancel': () => {
          if ((params.filterable() || params.settingsKeys()) && (Boolean(params.query()) || params.searching())) {
            params.clearSearch();
            return;
          }
          const onCancel = params.onCancel();
          if (!onCancel) return false;
          onCancel();
        },
      },
    }),
    {isActive: () => params.isActive()},
  );

  useKeybindings(
    {},
    {
      isActive: () => params.isActive(),
      onKey: (input, key) => {
        if (key.eventType === 'release') return;
        if (params.filterable() && (key.ctrl || key.super || key.meta) && input.toLowerCase() === 'v') {
          pasteFromClipboard();
          return true;
        }
        if (
          key.ctrl ||
          key.meta ||
          key.super ||
          key.escape ||
          key.return ||
          key.upArrow ||
          key.downArrow ||
          key.leftArrow ||
          key.rightArrow ||
          key.tab
        )
          return;
        if (params.onTextKey()?.(input, params.query(), params.highlighted())) return true;
        if (!params.filterable()) return;
        if (key.backspace || key.delete) {
          params.setQuery(value => backspaceUnicode(value));
          params.setCursor(0);
          return true;
        }
        if (input) {
          if (params.appendQuery(input)) return true;
        }
      },
    },
  );
}
