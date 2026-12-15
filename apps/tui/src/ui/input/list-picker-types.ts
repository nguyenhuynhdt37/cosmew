import type {UiThemeToken} from '../tokens/theme-types';
export interface PickerItem {
  id: string;
  label: string;
  labelTone?: UiThemeToken;
  description?: string;
  descriptionTone?: UiThemeToken;
  keywords?: string;
  group?: string;
  disabled?: boolean;
  /** Visually dimmed (e.g. not-connected provider models) while remaining selectable. */
  dim?: boolean;
  current?: boolean;
}
export interface ListPickerProps<T extends PickerItem = PickerItem> {
  items: readonly T[];
  onSelect(item: T): void;
  onCancel?: () => void;
  visibleRows?: number;
  isActive?: boolean;
  placeholder?: string;
  filterable?: boolean;
  onTextKey?: (input: string, query: string, item: T | undefined) => boolean;
  /** Draw the bordered search box even before typing (default: lists longer than eight rows). */
  showSearch?: boolean;
  initialQuery?: string;
  onQueryChange?: (query: string) => void;
  cursor?: number;
  initialCursor?: number;
  onCursorChange?: (index: number) => void;
  onHighlight?: (item: T) => void;
  numbered?: boolean;
  hint?: string | false;
  /** Group heading drawn under the search box (`demo2` in `/resume`). */
  heading?: string;
  /** Text shown instead of `No matches` when there are no items at all. */
  empty?: string;
  /** Settings: `/` starts a search; Space changes the highlighted value outside search. */
  settingsKeys?: boolean;
  /** Settings: ←/→ step the highlighted row's inline value directly without switching pages. */
  onStep?: (item: T, delta: 1 | -1) => void;
  /** Values are part of each row (e.g. ON/OFF in settings). Keep them visible at narrow widths. */
  keepDescriptions?: boolean;
  /** Draw group headings as sections: accent heading, blank line between groups, indented rows. */
  sectionGroups?: boolean;
}
