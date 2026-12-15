import type {DialogProps} from '../../ui/dialog/picker-dialog';

export interface ThemesDialogProps extends DialogProps {
  scope?: 'global' | 'project';
  onboardingStep?: string;
  onboardingNotice?: string;
  onOnboardingSelect?: () => void;
  onOnboardingBack?: () => void;
}

export const SYNTAX_OPTION = 'syntax-highlighting';

export const THEME_APPEARANCE_KEYS = [
  'theme',
  'mode',
  'syncWithSystem',
  'lightTheme',
  'darkTheme',
  'syntaxHighlighting',
] as const;
