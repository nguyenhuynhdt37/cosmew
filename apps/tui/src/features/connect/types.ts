import type {AuthMethod, ModelInfo, ProviderAuthChallenge} from '@cosmew/contracts';

export type CustomProtocol = 'chat' | 'responses' | 'anthropic';
export type CustomAuthChoice = 'api-key' | 'env' | 'none';

export interface CustomProviderDraft {
  editingId?: string;
  name: string;
  id: string;
  baseURL: string;
  protocol: CustomProtocol;
  authChoice: CustomAuthChoice;
  envKey: string;
  models: string[];
  fetchedModels: readonly ModelInfo[];
}

export type ConnectStep =
  | 'provider'
  | 'method'
  | 'secret'
  | 'env'
  | 'oauth'
  | 'done'
  | 'custom-name'
  | 'custom-id'
  | 'custom-url'
  | 'custom-protocol'
  | 'custom-auth'
  | 'custom-api-key'
  | 'custom-env'
  | 'custom-models-mode'
  | 'custom-models-pick'
  | 'custom-models-manual'
  | 'confirm-remove-provider'
  | 'accounts'
  | 'actions'
  | 'rename'
  | 'confirm'
  | 'busy';

export interface ConnectProviderState {
  query: string;
  step: ConnectStep;
  history: ConnectStep[];
  aliasDraft: string;
  draft: string;
  providerId?: string;
  providerLabel?: string;
  accountId?: string;
  connectedAccountId?: string;
  method?: AuthMethod['id'];
  custom: CustomProviderDraft;
  authChallenge?: ProviderAuthChallenge;
  pendingAction?: 'logout' | 'remove';
  logoutOnly?: boolean;
  statusMessage?: string;
  verificationSummary?: string;
}

export function createEmptyCustomDraft(): CustomProviderDraft {
  return {
    name: '',
    id: '',
    baseURL: '',
    protocol: 'chat',
    authChoice: 'api-key',
    envKey: '',
    models: [],
    fetchedModels: [],
  };
}

export function createInitialConnectProviderState(): ConnectProviderState {
  return {
    query: '',
    step: 'provider',
    history: [],
    aliasDraft: '',
    draft: '',
    custom: createEmptyCustomDraft(),
  };
}
