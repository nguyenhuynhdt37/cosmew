import type {
  Account,
  ImageModelStatus,
  Integration,
  ModelInfo,
  Provider,
  ProviderAuthChallenge,
  ProviderAuthProgress,
  Selection,
} from '@cosmew/contracts';
import type {
  AccountVerification,
  ConnectAccountInput,
  FetchCustomModelsInput,
  QuickConnectProviderInput,
  QuickConnectProviderResult,
  VerifyAccountOptions,
} from '../types/client-types';
import {
  connectAccount,
  listAccounts,
  logoutAccount,
  renameAccount,
  switchAccount,
  useAccount,
  verifyAccount,
} from './accounts-ops';
import {
  addManualModel,
  adoptPendingEffort,
  adoptPendingFastMode,
  cachedModels,
  discoverModels,
  effort,
  fastModeFor,
  recentModels,
  refreshModelMetadata,
  selectModel,
  setFastMode,
  setReasoningEffort,
} from './models-ops';
import {
  addProvider,
  beginProviderAuth,
  cancelProviderAuth,
  diagnoseConnection,
  fetchCustomModels,
  listIntegrations,
  listProviderPresets,
  listProviders,
  providerAuthProgress,
  quickConnectProvider,
  removeCustomProvider,
  removeProvider,
  updateProvider,
  validateCustomProvider,
} from './providers-ops';
import type {AccountsAndModelsHost, AccountsModelState, AccountsStatusSnapshot} from './types';

export type {AccountsAndModelsHost, AccountsStatusSnapshot};

function emptyImageModelStatus(): ImageModelStatus {
  return {
    pinned: null,
    configuredModel: null,
    fallbackEnabled: false,
    resolved: null,
    candidates: [],
  };
}

/**
 * Owns provider CRUD, OAuth/onboarding flows, quick-connect, account lifecycle,
 * model catalog discovery/metadata refresh, model selection, reasoning effort,
 * fast mode, and account switching.
 */
export class AccountsAndModelsController {
  private readonly state: AccountsModelState = {
    accountVerifications: new Map(),
    metadataRefreshes: new Map(),
    sessionEfforts: new Map(),
    sessionFastMode: new Map(),
  };

  constructor(private readonly host: AccountsAndModelsHost) {}

  beginProviderAuth(providerId: string, methodId?: string, signal?: AbortSignal): Promise<ProviderAuthChallenge> {
    return beginProviderAuth(this.host, providerId, methodId, signal);
  }

  cancelProviderAuth(challengeId: string): Promise<void> {
    return cancelProviderAuth(this.host, challengeId);
  }

  providerAuthProgress(challengeId: string): ProviderAuthProgress {
    return providerAuthProgress(this.host, challengeId);
  }

  listIntegrations(): Integration[] {
    return listIntegrations(this.host);
  }

  listProviders(): Provider[] {
    return listProviders(this.host);
  }

  listProviderPresets(): Provider[] {
    return listProviderPresets(this.host);
  }

  addProvider(provider: Provider): Provider {
    return addProvider(this.host, provider);
  }

  updateProvider(previousId: string, provider: Provider): Provider {
    return updateProvider(this.host, previousId, provider);
  }

  validateCustomProvider(provider: Provider): string | null {
    return validateCustomProvider(this.host, provider);
  }

  removeProvider(id: string): void {
    removeProvider(this.host, id);
  }

  removeCustomProvider(id: string): Promise<void> {
    return removeCustomProvider(this.host, this.state, id);
  }

  fetchCustomModels(input: FetchCustomModelsInput, signal?: AbortSignal): Promise<ModelInfo[]> {
    return fetchCustomModels(this.host, input, signal);
  }

  recentModels(): Selection[] {
    return recentModels(this.host);
  }

  quickConnectProvider(input: QuickConnectProviderInput, signal?: AbortSignal): Promise<QuickConnectProviderResult> {
    return quickConnectProvider(this.host, this.state, input, signal);
  }

  listAccounts(): Account[] {
    return listAccounts(this.host);
  }

  connectAccount(input: ConnectAccountInput, signal?: AbortSignal): Promise<Account> {
    return connectAccount(this.host, this.state, input, signal);
  }

  verifyAccount(signal?: AbortSignal, options?: VerifyAccountOptions): Promise<AccountVerification> {
    return verifyAccount(this.host, this.state, signal, options);
  }

  diagnose(signal?: AbortSignal, generate = false): Promise<string> {
    return diagnoseConnection(this.host, signal, generate);
  }

  useAccount(idOrAlias: string): Account {
    return useAccount(this.host, this.state, idOrAlias);
  }

  renameAccount(idOrAlias: string, newAlias: string): Account {
    return renameAccount(this.host, idOrAlias, newAlias);
  }

  logoutAccount(idOrAlias: string, remove = true): Promise<void> {
    return logoutAccount(this.host, this.state, idOrAlias, remove);
  }

  discoverModels(options?: {
    accountId?: string;
    offline?: boolean;
    all?: boolean;
    query?: string;
    capability?: keyof ModelInfo['capabilities'];
    signal?: AbortSignal;
  }) {
    return discoverModels(this.host, options);
  }

  refreshModelMetadata(
    options: {accountId?: string; modelId?: string; effortOnly?: boolean; offline?: boolean} = {},
  ): Promise<void> | undefined {
    return refreshModelMetadata(this.host, this.state, options);
  }

  cachedModels(accountId?: string): ModelInfo[] {
    return cachedModels(this.host, accountId);
  }

  addManualModel(modelId: string, accountId?: string): ModelInfo {
    return addManualModel(this.host, modelId, accountId);
  }

  selectModel(
    modelId: string,
    options?: {accountId?: string; projectScoped?: boolean; scope?: 'session'; freshContext?: boolean},
  ): Selection {
    return selectModel(this.host, this.state, modelId, options);
  }

  imageModelStatus(): ImageModelStatus {
    return this.host.ports.imageModels?.status() ?? emptyImageModelStatus();
  }

  selectImageModel(selection: Selection | null): ImageModelStatus {
    if (!this.host.ports.imageModels) return emptyImageModelStatus();
    const next = this.host.ports.imageModels.select(selection);
    this.host.notifyStateChange();
    return next;
  }

  effort(accountId: string, model: ModelInfo): string | null {
    return effort(this.host, this.state, accountId, model);
  }

  fastModeFor(sessionId: string | undefined, provider: Provider | null, modelId: string | null): boolean {
    return fastModeFor(this.state, sessionId, provider, modelId);
  }

  adoptPendingEffort(session: {id: string; selection: Selection}): void {
    adoptPendingEffort(this.state, session);
  }

  adoptPendingFastMode(session: {id: string; selection: Selection}): void {
    adoptPendingFastMode(this.host, this.state, session);
  }

  clearPendingFastMode(): void {
    this.state.sessionFastMode.delete('pending');
  }

  deleteSessionFastMode(sessionId: string): void {
    this.state.sessionFastMode.delete(sessionId);
  }

  clearAllSessionModelState(): void {
    this.state.sessionEfforts.clear();
    this.state.sessionFastMode.clear();
  }

  setFastMode(enabled: boolean): void {
    setFastMode(this.host, this.state, enabled);
  }

  setReasoningEffort(value: string, options?: {scope: 'session'}): void {
    setReasoningEffort(this.host, this.state, value, options);
  }

  switchAccount(reference: string, continueHistory = false, modelId?: string, signal?: AbortSignal): Promise<Account> {
    return switchAccount(this.host, this.state, reference, continueHistory, modelId, signal);
  }
}
