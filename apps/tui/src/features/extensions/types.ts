import type {SkillVisibility} from '@cosmew/contracts';
import type {OpenDialogTabItem} from '../../ui/dialog/open-dialog';
import type {DialogProps} from '../../ui/dialog/picker-dialog';

export const EXTENSION_TABS = ['MCP', 'Plugins', 'Hooks', 'Skills', 'Agents'] as const;
export type ExtensionTab = (typeof EXTENSION_TABS)[number];

export const HUB_TABS: readonly OpenDialogTabItem<ExtensionTab>[] = [
  {id: 'MCP', label: 'MCP', compactLabel: 'MCP'},
  {id: 'Plugins', label: 'Plugins', compactLabel: 'Plug'},
  {id: 'Hooks', label: 'Hooks', compactLabel: 'Hook'},
  {id: 'Skills', label: 'Skills', compactLabel: 'Skill'},
  {id: 'Agents', label: 'Agents', compactLabel: 'Agent'},
];

export const HUB_TABS_VI: readonly OpenDialogTabItem<ExtensionTab>[] = [
  {id: 'MCP', label: 'MCP', compactLabel: 'MCP'},
  {id: 'Plugins', label: 'Plugin', compactLabel: 'Plug'},
  {id: 'Hooks', label: 'Hook', compactLabel: 'Hook'},
  {id: 'Skills', label: 'Kỹ năng', compactLabel: 'Kỹ năng'},
  {id: 'Agents', label: 'Tác nhân', compactLabel: 'Tác nhân'},
];

export interface ExtensionsDialogProps extends DialogProps {
  initialTab?: ExtensionTab;
  initialMcpAdd?: boolean;
  onClose?: () => void;
  onSkillChange?: (changes: Record<string, SkillVisibility>) => void;
  onFlushSkills?: () => Promise<boolean>;
  onOpenPermissions?: () => void;
}

export interface ExtensionsHeaderProps {
  title: string;
  width: number;
  inset: number;
  innerWidth: number;
  inlineTabs: boolean;
  tabs: readonly OpenDialogTabItem<ExtensionTab>[];
  selected: ExtensionTab;
  isActive: boolean;
  backgroundColor?: string;
  borderColor?: string;
  onClose: () => void;
  onSelect: (next: ExtensionTab) => void;
  onHeightChange: (height: number) => void;
}
