import type {ConfigurationAction, ConfigurationRow, SettingsSection, SettingsTab} from './logic';
import type {DialogProps} from '../../ui/dialog/picker-dialog';

export interface SettingsDialogProps extends DialogProps {
  onNavigate?: (action: ConfigurationAction) => void;
  isStreaming?: boolean;
  /** Giữ lại cho host: mọi mục hiện đã gom thành một danh sách có tìm kiếm (spec 7). */
  initialSection?: SettingsSection;
  onSectionChange?: (section: SettingsSection) => void;
  /** Tab hiển thị đầu tiên: `/config` Config, `/status` Status, `/usage` Usage, `/cost` Stats. */
  initialTab?: SettingsTab;
}

export type SectionedConfigRow = ConfigurationRow & {section: SettingsSection};

export type SettingsScope = 'global' | 'project';

export interface SettingsInlineMessage {
  text: string;
  tone: 'error' | 'warning';
}

export interface SettingsSubdialogs {
  openLanguage: (width: number) => void;
  openSandbox: (width: number) => void;
  openThemes: (scope: SettingsScope) => void;
  openWebSearch: (width: number) => void;
  openVoice: (width: number) => void;
}
