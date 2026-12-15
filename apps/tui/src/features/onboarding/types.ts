import type {OnboardingStep} from './logic';

export interface OnboardingProps {
  step: OnboardingStep;
  progress?: string;
  languageNotice?: string;
  finish(): void;
  back?: () => void;
  onExit?: () => void;
  width?: number;
}

export interface SecurityNotesProps {
  width?: number;
  progress?: string;
  onContinue(): void;
  onBack?: () => void;
  onExit?: () => void;
}
