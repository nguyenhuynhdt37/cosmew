import type {DialogProps} from '../../ui/dialog/picker-dialog';
import type {HelpCommandRow} from './logic';

export interface HelpDialogProps extends DialogProps {
  onCommand?: (command: string) => void;
  onSelectDraft?: (draft: string) => void;
}

export const HELP_TABS = ['General', 'Commands', 'Custom commands'] as const;
export type HelpTab = (typeof HELP_TABS)[number];

export type HelpDisplayCommandRow = HelpCommandRow & {
  labelTone: 'command' | 'thinking';
  keywords?: string;
};
