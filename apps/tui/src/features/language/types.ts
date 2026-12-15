import type {UiLanguage} from '@cosmew/sdk';

export const LANGUAGE_NAMES: Record<UiLanguage, string> = {en: 'English', vi: 'Tiếng Việt'};

export const LANGUAGE_OPTIONS = [
  {id: 'en', label: LANGUAGE_NAMES.en},
  {id: 'vi', label: LANGUAGE_NAMES.vi},
] as const;

export interface LanguageDialogProps {
  width: number;
  onClose?: () => void;
  onSelect?: (language: UiLanguage) => void | Promise<void>;
  onboarding?: boolean;
  onboardingStep?: string;
}
