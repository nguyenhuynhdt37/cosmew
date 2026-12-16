import type {WebSearchProviderId, WebSearchProviderPreference} from '@cosmew/contracts';

export type WebSearchChoice = WebSearchProviderPreference;

export interface WebSearchDialogProps {
  width?: number;
  initialQuery?: string;
  onChanged?: () => void;
  onClose?: () => void;
}

export interface WebSearchPromptTarget {
  readonly provider: WebSearchProviderId;
  readonly label: string;
  readonly envVar: string;
  readonly endpoint: string;
  readonly activateAfterSave: boolean;
}
