import type {JSX} from '@opentui/solid';
import type {UiThemeToken} from '../tokens/ui-theme';

export interface OpenDialogTabItem<T extends string = string> {
  id: T;
  label: string;
  compactLabel?: string;
  count?: number;
  disabled?: boolean;
}

export interface OpenDialogHeaderProps {
  title?: string;
  subtitle?: string;
  left?: JSX.Element;
  closeLabel?: string;
  showClose?: boolean;
  onClose?: () => void;
  width: number;
  isActive?: boolean;
}

export interface OpenDialogTabsProps<T extends string> {
  tabs: readonly OpenDialogTabItem<T>[];
  selected: T;
  onSelect: (tab: T) => void;
  width: number;
  isActive?: boolean;
}

export interface OpenDialogStatusNotice {
  text: string;
  tone?: 'info' | 'success' | 'warning' | 'error';
  busy?: boolean;
}

export interface OpenDialogDetailStripProps {
  lines?: readonly string[];
  notice?: OpenDialogStatusNotice;
  width: number;
  inset: number;
}

export interface OpenDialogFooterAction {
  id: string;
  title: string;
  keybind?: string;
  disabled?: boolean;
  tone?: UiThemeToken;
  onTrigger?: () => void;
}

export interface OpenDialogFooterProps {
  secondary?: readonly OpenDialogFooterAction[];
  primary?: readonly OpenDialogFooterAction[];
  width: number;
  inset?: number;
  isActive?: boolean;
}

export interface OpenDialogLayoutProps {
  width: number;
  header: JSX.Element;
  tabs?: JSX.Element;
  subheader?: JSX.Element;
  detail?: JSX.Element;
  footer?: JSX.Element;
  children: JSX.Element;
  /** When embedded inside another full-viewport host (like Extensions Hub), skip outer top padding. */
  embedded?: boolean;
}
