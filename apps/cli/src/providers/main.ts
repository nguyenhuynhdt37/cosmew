import {CosmewError, type Account, type ModelInfo, type Selection} from '@cosmew/contracts';
import type {AccountManager} from '@cosmew/models';
import type {SqliteSettings} from '@cosmew/persistence';
import type {FetchCustomModelsInput, QuickConnectProviderInput} from '@cosmew/sdk';
import {validateProviderAccount} from './account-validation';
import {fetchCustomModelsForProvider, quickConnectCustomProvider} from './custom-provider-connect';
import {
  createAuthSuccessNotifier,
  createModelPortFactory,
  createModelToolsAdapter,
  createVerificationInvalidator,
  verificationKey,
} from './model-port';
import {resolveSubagentModelSelection} from './onboarding-helpers';
import {
  createMetadataCatalogRuntime,
  createProviderTransportFactory,
  fetchOpenRouterAccountLimits,
} from './transport-factory';
import type {ProviderRuntimeDeps} from './types';

function resolveAccountById(settings: SqliteSettings, accounts: AccountManager, id?: string): Account {
  const selected = id ?? settings.read().activeAccountId;
  if (!selected) throw new CosmewError('AUTH');
  return accounts.get(selected);
}

function requireActiveSessionSelection(
  accounts: AccountManager,
  cachedModel: (account: Account, modelId: string) => ModelInfo | undefined,
  selection: Selection,
) {
  const account = accounts.get(selection.accountId);
  if (account.status === 'logged-out') throw new CosmewError('AUTH');
  const info = cachedModel(account, selection.modelId);
  if (!info) throw new CosmewError('NOT_FOUND');
  return {account, info};
}

export function createProviderRuntime(deps: ProviderRuntimeDeps) {
  const notifyAuthSuccess = createAuthSuccessNotifier(deps.redactor, deps.onAuthSuccess);
  const invalidateVerification = createVerificationInvalidator(deps.accountVerifications);
  const transport = createProviderTransportFactory(deps);
  const {catalog, cachedModels, cachedModel, refreshModelMetadata, discoverModels, shutdownMetadata} =
    createMetadataCatalogRuntime(deps, transport);
  const modelTools = createModelToolsAdapter({cachedModel, execTimings: deps.execTimings});
  const modelPort = createModelPortFactory({
    transport,
    cachedModel,
    execTimings: deps.execTimings,
    invalidateVerification,
  });

  const resolveAccount = (id?: string) => resolveAccountById(deps.settings, deps.accounts, id);
  const requireSessionSelection = (selection: Selection) =>
    requireActiveSessionSelection(deps.accounts, cachedModel, selection);
  const resolveSubagentModel = (modelRef: string, defaultAccountId: string) =>
    resolveSubagentModelSelection(
      {settings: deps.settings, registry: deps.registry, accounts: deps.accounts, catalog},
      modelRef,
      defaultAccountId,
    );
  const validateAccount = (account: Account, signal?: AbortSignal, generate = false, nonBillable = false) =>
    validateProviderAccount(
      {
        registry: deps.registry,
        accounts: deps.accounts,
        accountVerifications: deps.accountVerifications,
        transport,
        catalog,
        cachedModel,
        discoverModels,
        verificationKey,
        invalidateVerification,
        notifyAuthSuccess,
      },
      account,
      signal,
      generate,
      nonBillable,
    );
  const quickConnectProvider = (input: QuickConnectProviderInput, signal?: AbortSignal) =>
    quickConnectCustomProvider({...deps, catalog, notifyAuthSuccess}, input, signal);
  const fetchCustomModels = (input: FetchCustomModelsInput, signal?: AbortSignal) =>
    fetchCustomModelsForProvider(deps, input, signal);
  const fetchAccountLimits = (account: Account, signal?: AbortSignal) =>
    fetchOpenRouterAccountLimits(deps.registry, transport, account, signal);

  return {
    transport,
    catalog,
    cachedModels,
    cachedModel,
    refreshModelMetadata,
    resolveAccount,
    modelTools,
    modelPort,
    requireSessionSelection,
    resolveSubagentModel,
    discoverModels,
    validateAccount,
    quickConnectProvider,
    fetchCustomModels,
    fetchAccountLimits,
    shutdownMetadata,
  };
}
