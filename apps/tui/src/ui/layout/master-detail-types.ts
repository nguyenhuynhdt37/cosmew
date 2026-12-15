import type {Accessor} from 'solid-js';
import type {JSX} from '@opentui/solid';
import type {UiThemeToken} from '../tokens/ui-theme';

export interface InspectorActionItem {
  id: string;
  label: string;
  hint?: string;
  tone?: UiThemeToken;
  disabled?: boolean;
  onTrigger: () => void;
}

export interface MasterDetailFocusController {
  detailFocused: Accessor<boolean>;
  actionCursor: Accessor<number>;
  setDetailFocused: (focused: boolean) => void;
  setActionCursor: (index: number) => void;
  focusDetail: (initialCursor?: number) => void;
  focusMaster: () => void;
  invokeAction: (index: number) => void;
}

export interface MasterDetailPaneProps {
  width: number;
  rows?: number;
  fillHeight?: boolean;
  minSplitWidth?: number;
  minSplitRows?: number;
  masterRatio?: number;
  masterMin?: number;
  masterMax?: number;
  detailFocused?: boolean;
  arrowFocus?: boolean;
  focus?: MasterDetailFocusController;
  actions?: readonly InspectorActionItem[];
  onFocusMaster?: () => void;
  onFocusDetail?: () => void;
  master: (masterWidth: number, split: boolean) => JSX.Element;
  detail: (detailWidth: number) => JSX.Element;
  compactDetail?: (fullWidth: number) => JSX.Element;
}
