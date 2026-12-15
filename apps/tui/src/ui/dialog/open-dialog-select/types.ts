import type {JSX} from '@opentui/solid';
import type {createKeybindings} from '../../../contexts/keymap';
import type {OpenDialogStatusNotice, OpenDialogTabItem} from '../open-dialog';
import type {UiThemeToken} from '../../tokens/ui-theme';

export interface OpenDialogSelectOption<T = string> {
  value: T;
  /** Optional stable identity string when `value` is an object. */
  id?: string;
  title: string;
  description?: string;
  category?: string;
  footer?: string;
  footerTone?: UiThemeToken;
  disabled?: boolean;
  current?: boolean;
  searchText?: string;
  detail?: string | readonly string[];
  onSelect?: (option: OpenDialogSelectOption<T>) => void;
}

export interface OpenDialogSelectKeybind<T = string> {
  id: string;
  /** Shortcut chord such as `ctrl+a`, `ctrl+b`, `ctrl+g`, `ctrl+i`, `ctrl+r`, `alt+x`. */
  chord: string;
  title: string;
  keybindLabel?: string;
  tone?: UiThemeToken;
  placement?: 'secondary' | 'primary';
  disabled?: boolean | ((active: OpenDialogSelectOption<T> | undefined) => boolean);
  hidden?: boolean | ((active: OpenDialogSelectOption<T> | undefined) => boolean);
  onTrigger: (active: OpenDialogSelectOption<T> | undefined) => void;
}

export interface OpenDialogSelectProps<T = string, TTab extends string = string> {
  title: string;
  subtitle?: string;
  /** Embed live search directly in the single-line header like OpenCode's DialogMcp / DialogAgent. Defaults to true when filterable. */
  searchInTitle?: boolean;
  placeholder?: string;
  filterable?: boolean;
  skipFilter?: boolean;
  options: readonly OpenDialogSelectOption<T>[];
  current?: T;
  query?: string;
  initialQuery?: string;
  onQueryChange?: (query: string) => void;
  /** Intercept raw pasted text (e.g. JSON config pasted directly into /mcp). Return true when consumed. */
  onRawPaste?: (text: string) => boolean;
  tabs?: readonly OpenDialogTabItem<TTab>[];
  selectedTab?: TTab;
  onSelectTab?: (tab: TTab) => void;
  subheader?: JSX.Element;
  emptyText?: string;
  noMatchText?: string;
  loading?: boolean;
  loadingText?: string;
  notice?: OpenDialogStatusNotice;
  detailLines?: (active: OpenDialogSelectOption<T> | undefined) => readonly string[];
  selectLabel?: string | ((active: OpenDialogSelectOption<T> | undefined) => string | undefined);
  spaceMode?: 'always' | 'whenEmpty' | 'off';
  spaceLabel?: string | ((active: OpenDialogSelectOption<T> | undefined) => string | undefined);
  onSpace?: (option: OpenDialogSelectOption<T>) => void;
  onSelect?: (option: OpenDialogSelectOption<T>) => void;
  onHighlight?: (option: OpenDialogSelectOption<T> | undefined) => void;
  onClose?: () => void;
  closeLabel?: string;
  keybinds?: readonly OpenDialogSelectKeybind<T>[];
  width: number;
  embedded?: boolean;
  isActive?: boolean;
  readClipboard?: () => Promise<string | undefined>;
}

export type DisplayRow<T> =
  | {kind: 'category'; label: string; key: string}
  | {kind: 'option'; option: OpenDialogSelectOption<T>; flatIndex: number; key: string};

export interface SelectMouseState {
  origin?: {x: number; y: number};
  pressedIndex?: number;
}

export type SelectKeyEvent = Parameters<NonNullable<Parameters<typeof createKeybindings>[1]>['onKey'] & Function>[1];
