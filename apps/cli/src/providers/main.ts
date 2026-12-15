import {
  CosmewError,
  type Account,
  type AccountVerificationKey,
  type CredentialVault,
  type ForkedPromptPrefix,
  type ModelInfo,
  type ModelPort,
  type Provider,
  type Selection,
  type ToolPort,
} from '@cosmew/contracts';
import {
  AccountManager,
  GoogleAdcTokenProvider,
  ModelCatalog,
  ModelRouter,
  ProviderAdapter,
  ProviderRegistry,
  ProviderTransport,
  parseOpenRouterKeyLimits,
  type HostProviderEntry,
} from '@cosmew/models';
import type {SqliteAccountVerifications, SqliteSettings} from '@cosmew/persistence';
import {
  accountVerificationFailure,
  type AccountVerificationFailure,
  type FetchCustomModelsInput,
  type QuickConnectProviderInput,
} from '@cosmew/sdk';
import {ConfiguredNetworkPolicy, fetchModelsDev, terminalText, type Redactor} from '@cosmew/security';
import type {TokenCommandRunner} from '../config/host-config-store';
import type {ExecTimings} from '../shared/exec-timings';
import type {ChatGPTOAuth} from './chatgpt-oauth-flow';
import {fetchCustomModelsForProvider, quickConnectCustomProvider} from './host-provider-sync';
import {needsEffortMetadata, sharedModelMetadata} from './model-metadata';
import {
  OPENROUTER_API,
  offersApplyPatch,
  resolveSubagentModelSelection,
  validateProviderAccount,
} from './onboarding-helpers';
import {providerAccessPolicy} from './provider-access';

export function createProviderRuntime(deps: {
  settings: SqliteSettings;
  registry: ProviderRegistry;
  accounts: AccountManager;
  router: ModelRouter;
  vault: CredentialVault;
  redactor: Redactor;
  tokens: TokenCommandRunner;
  chatgpt: ChatGPTOAuth;
  accountVerifications: SqliteAccountVerifications;
  addHostProvider: (entry: HostProviderEntry) => Provider;
  removeProvider: (id: string) => void;
  offline?: boolean;
  modelsDevFetch?: typeof fetch;
  fetch?: typeof fetch;
  execTimings?: ExecTimings;
  onAuthSuccess?: (event: {
    accountId: string;
    authGeneration: number;
    providerId: string;
    providerName: string;
    alias: string;
    validation: string;
  }) => void;
}) {
  const policy = new ConfiguredNetworkPolicy();
  const googleAdc = new GoogleAdcTokenProvider();

  const notifyAuthSuccess = (account: Account, provider: Provider, validation: string) => {
    try {
      deps.onAuthSuccess?.({
        accountId: account.id,
        authGeneration: account.authGeneration ?? 1,
        providerId: provider.id,
        providerName: terminalText(deps.redactor.text(provider.name)),
        alias: terminalText(deps.redactor.text(account.alias)),
        validation,
      });
    } catch {
      /* auth-success hook observers must never disrupt authentication */
    }
  };

  const verificationKey = (account: Account, modelId: string): AccountVerificationKey => ({
    accountId: account.id,
    authGeneration: account.authGeneration ?? 1,
    providerId: account.providerId,
    modelId,
  });

  const invalidateVerification = (account: Account, modelId: string, failure: AccountVerificationFailure) => {
    try {
      deps.accountVerifications.invalidate(
        verificationKey(account, modelId),
        failure.reason === 'model' ? 'model' : 'account',
      );
    } catch {
      // Preserve the provider's error if storage has become unavailable.
    }
  };

  const transport = (account: Account, observeRequest?: () => () => void, acceptProbeStream?: () => void) => {
    const provider = structuredClone(deps.registry.get(account.providerId));
    const owner = structuredClone(account);
    return new ProviderTransport(
      provider,
      owner,
      deps.vault,
      providerAccessPolicy(deps.settings, policy, provider, owner),
      deps.fetch,
      (provider, account, signal) =>
        provider.auth === 'oauth'
          ? deps.chatgpt.accessToken(account, deps.vault, signal)
          : deps.tokens.token(provider, signal),
      text => terminalText(deps.redactor.text(text)),
      {
        onSecret: secret => deps.redactor.register(secret),
        googleAdc,
        observeRequest,
        acceptProbeStream,
        invalidateCredential: (provider, account) => {
          if (provider.auth === 'oauth') deps.chatgpt.invalidate(account);
          else if (provider.auth === 'command') deps.tokens.invalidate(provider.id);
          else if (provider.auth === 'google-adc') googleAdc.invalidate();
        },
      },
    );
  };

  const metadataAbort = new AbortController();
  const metadataEnabled = !deps.offline && (process.env.NODE_ENV !== 'test' || !!deps.modelsDevFetch);
  const loadMetadata = sharedModelMetadata(
    signal =>
      metadataEnabled ? fetchModelsDev(signal, deps.modelsDevFetch) : Promise.reject(new CosmewError('POLICY')),
    metadataAbort.signal,
  );
  const metadataRefreshes = new Map<string, Promise<void> | null>();
  const catalog = (account: Account) => new ModelCatalog(deps.settings, transport(account), loadMetadata);
  const cachedModels = (account: Account) =>
    catalog(account).cached(deps.registry.get(account.providerId).source === 'config');
  const refreshModelMetadata = (account: Account, modelId: string): Promise<void> | undefined => {
    if (!metadataEnabled) return;
    const key = account.id + ':' + JSON.stringify(deps.registry.get(account.providerId));
    if (metadataRefreshes.has(key)) return metadataRefreshes.get(key) ?? undefined;
    const target = catalog(account)
      .cached()
      .find(model => model.id === modelId);
    if (!target || !needsEffortMetadata(target)) return;
    const pending = catalog(account)
      .refreshMetadata(metadataAbort.signal)
      .then(() => {})
      .catch(() => {})
      .finally(() => {
        metadataRefreshes.set(key, null);
      });
    metadataRefreshes.set(key, pending);
    return pending;
  };

  /** Re-read on every use, so a model marked 'unsupported' or with new limits takes effect at once. */
  const cachedModel = (account: Account, modelId: string): ModelInfo | undefined =>
    cachedModels(account).find(m => m.id === modelId);

  const resolveAccount = (id?: string) => {
    const selected = id ?? deps.settings.read().activeAccountId;
    if (!selected) throw new CosmewError('AUTH');
    return deps.accounts.get(selected);
  };

  const modelTools = (account: Account, modelId: string, tools: ToolPort | undefined): ToolPort | undefined => {
    const timings = deps.execTimings;
    if (!tools) return undefined;
    const withPatch = offersApplyPatch(modelId);
    return {
      descriptors: () => {
        if (cachedModel(account, modelId)?.capabilities.tools === 'unsupported') return [];
        return tools.descriptors().filter(tool => withPatch || tool.name !== 'apply_patch');
      },
      hiddenToolNames: () =>
        cachedModel(account, modelId)?.capabilities.tools === 'unsupported'
          ? []
          : (tools.hiddenToolNames?.() ?? []).filter(name => withPatch || name !== 'apply_patch'),
      invoke: (call, signal, onOutput, onEvent) =>
        timings?.inTurn
          ? timings.tool(() => tools.invoke(call, signal, onOutput, onEvent))
          : tools.invoke(call, signal, onOutput, onEvent),
      outputArchiveAvailable: outputId => tools.outputArchiveAvailable?.(outputId) === true,
    };
  };

  const modelPort = (
    account: Account,
    selection: Selection,
    info: ModelInfo,
    forkedPrompt?: Pick<ForkedPromptPrefix, 'cacheKey' | 'usesReasoningEffort'>,
    observeModelStream?: () => ((failure: AccountVerificationFailure) => void) | undefined,
  ): ModelPort => {
    const timings = deps.execTimings;
    const adapter = (observeRequest?: () => () => void) =>
      new ProviderAdapter(
        transport(account, observeRequest),
        selection.modelId,
        cachedModel(account, selection.modelId) ?? info,
        forkedPrompt,
      );
    return {
      async *stream(request, signal) {
        const reportFailure = observeModelStream?.();
        try {
          yield* timings?.inTurn
            ? timings.stream(observeRequest => adapter(observeRequest).stream(request, signal))
            : adapter().stream(request, signal);
        } catch (error) {
          const failure = accountVerificationFailure(error);
          if (failure) {
            invalidateVerification(account, selection.modelId, failure);
            reportFailure?.(failure);
          }
          throw error;
        }
      },
      async generate(request, signal) {
        try {
          return await adapter().generate(request, signal);
        } catch (error) {
          const failure = accountVerificationFailure(error);
          if (failure) invalidateVerification(account, selection.modelId, failure);
          throw error;
        }
      },
    };
  };

  const requireSessionSelection = (selection: Selection) => {
    const account = deps.accounts.get(selection.accountId);
    if (account.status === 'logged-out') throw new CosmewError('AUTH');
    const info = cachedModel(account, selection.modelId);
    if (!info) throw new CosmewError('NOT_FOUND');
    return {account, info};
  };

  const resolveSubagentModel = (modelRef: string, defaultAccountId: string) =>
    resolveSubagentModelSelection(
      {settings: deps.settings, registry: deps.registry, accounts: deps.accounts, catalog},
      modelRef,
      defaultAccountId,
    );

  const discoverModels = (account: Account, signal?: AbortSignal) => catalog(account).discover(signal);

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
    quickConnectCustomProvider(
      {
        registry: deps.registry,
        accounts: deps.accounts,
        router: deps.router,
        redactor: deps.redactor,
        addHostProvider: deps.addHostProvider,
        removeProvider: deps.removeProvider,
        fetch: deps.fetch,
        catalog,
        notifyAuthSuccess,
      },
      input,
      signal,
    );

  const fetchCustomModels = (input: FetchCustomModelsInput, signal?: AbortSignal) =>
    fetchCustomModelsForProvider(
      {
        accounts: deps.accounts,
        registry: deps.registry,
        vault: deps.vault,
        redactor: deps.redactor,
        fetch: deps.fetch,
      },
      input,
      signal,
    );

  const fetchAccountLimits = (account: Account, signal?: AbortSignal) => {
    const provider = deps.registry.get(account.providerId);
    if (provider.id !== 'openrouter' || provider.baseURL !== OPENROUTER_API) return null;
    return transport(account)
      .json('key', signal)
      .then(body => {
        const {items, freeTier} = parseOpenRouterKeyLimits(body);
        return {items, note: freeTier ? 'Free-tier key' : undefined};
      });
  };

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
    shutdownMetadata: async () => {
      metadataAbort.abort();
      await Promise.allSettled([...metadataRefreshes.values()].filter(Boolean));
    },
  };
}
