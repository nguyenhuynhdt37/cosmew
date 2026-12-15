import type {JSX} from '@opentui/solid';
import type {UiThemeToken} from '../tokens/ui-theme';

export interface BreadcrumbBarProps {
  backLabel: string;
  onBack: () => void;
  current?: string;
  extra?: JSX.Element;
  isActive?: boolean;
  compact?: boolean;
}

export interface ActionPill {
  id: string;
  label: string;
  active?: boolean;
  disabled?: boolean;
  tone?: UiThemeToken;
  hint?: string;
  onTrigger: () => void;
}

export interface PillBarProps {
  items: readonly ActionPill[];
  isActive?: boolean;
  compact?: boolean;
  gap?: number;
  wrap?: boolean;
}

export interface FooterActionItem {
  id: string;
  keys?: string;
  label: string;
  disabled?: boolean;
  tone?: UiThemeToken;
  onTrigger?: () => void;
}

export interface ClickableFooterBarProps {
  items: readonly FooterActionItem[];
  isActive?: boolean;
  separator?: string;
  wrap?: boolean;
}
