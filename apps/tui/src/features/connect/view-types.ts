import type {Account, Integration, ProviderAuthChallenge} from '@cosmew/contracts';
import type {CosmewClient} from '@cosmew/sdk';
import type {PickerItem} from '../../ui/input/list-picker';
import type {DialogProps} from '../../ui/dialog/picker-dialog';
import type {ConnectProviderState, ConnectStep} from './types';

export interface ConnectDialogProps extends DialogProps {
  initialStep?: 'provider' | 'accounts' | 'method';
  initialProviderId?: string;
  pendingModelId?: string;
  accountId?: string;
  action?: 'logout';
  initialQuery?: string;
  onChanged?: () => void;
  onOpenModels?: (accountId?: string) => void;
  onConnected?: (accountId: string, modelId?: string) => void;
  onCancel?: () => void;
  onOnboardingDone?: () => void;
  onboardingStep?: string;
  isStreaming?: boolean;
  readClipboard?: () => Promise<string | undefined>;
  writeClipboard?: (text: string) => Promise<boolean> | boolean | void;
}

export type ConnectStudioTab = 'provider' | 'accounts' | 'custom';

export interface AuthFlowContext {
  client: CosmewClient;
  challengeRef: {current: ProviderAuthChallenge | null};
  live: {current: boolean};
  getState: () => ConnectProviderState;
  setState: (next: ConnectProviderState) => void;
  getHistory: () => ConnectStep[];
  replaceStepOnly: (step: ConnectStep) => void;
  pushStep: (step: ConnectStep, patch?: Partial<ConnectProviderState>) => void;
  replaceStep: (step: ConnectStep, patch?: Partial<ConnectProviderState>) => void;
  setTaskMessage: (message: string) => void;
  integrationFor: (id?: string) => Integration | undefined;
  aliasFor: (providerId: string) => string;
  onChanged?: () => void;
  onOnboardingDone?: () => void;
  onConnected?: (accountId: string, modelId?: string) => void;
  pendingModelId?: string;
  hasOnOpenModels: boolean;
  openModels: (id?: string) => void;
  closeDialog: () => void;
  goBack: () => void;
}

export interface CustomWizardContext {
  client: CosmewClient;
  customKeyRef: {current: string};
  live: {current: boolean};
  getState: () => ConnectProviderState;
  pushStep: (step: ConnectStep, patch?: Partial<ConnectProviderState>) => void;
  replaceStep: (step: ConnectStep, patch?: Partial<ConnectProviderState>) => void;
  popBusyStep: (fallbackStep: ConnectStep, patch?: Partial<ConnectProviderState>) => void;
  setTaskMessage: (message: string) => void;
  aliasFor: (providerId: string) => string;
  onChanged?: () => void;
  onOnboardingDone?: () => void;
  onConnected?: (accountId: string, modelId?: string) => void;
  pendingModelId?: string;
}

export interface ConnectDialogViewProps {
  state: ConnectProviderState;
  dialogProps: DialogProps & {onCancel?: () => void};
  onboardingStep?: string;
  onOnboardingDone?: () => void;
  integrations: readonly Integration[];
  accounts?: readonly Account[];
  integrationFor: (id?: string) => Integration | undefined;
  choices: readonly PickerItem[];
  message: string | undefined;
  hintFor: (step: ConnectStep) => string | false | undefined;
  readClipboard?: () => Promise<string | undefined>;
  validateInput?: (value: string) => string | undefined;
  busy: boolean;
  connectedCount?: number;
  brokenAccountCount?: number;
  hasCustomApiKey?: boolean;
  onCopyUrl?: (url: string) => void;
  onSwitchView?: (step: 'provider' | 'accounts') => void;
  onCancel: () => void;
  onActivate: (id: string) => void;
  onSubmit: (value: string) => void;
}
