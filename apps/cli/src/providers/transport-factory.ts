import {CosmewError, type Account, type ModelInfo} from '@cosmew/contracts';
import {
  GoogleAdcTokenProvider,
  ModelCatalog,
  ProviderRegistry,
  ProviderTransport,
  parseOpenRouterKeyLimits,
} from '@cosmew/models';
import {ConfiguredNetworkPolicy, fetchModelsDev, terminalText} from '@cosmew/security';
import {needsEffortMetadata, sharedModelMetadata} from './model-metadata';
import {OPENROUTER_API} from './onboarding-helpers';
import {providerAccessPolicy} from './provider-access';
import type {ProviderRuntimeDeps, ProviderTransportFactory} from './types';

export function createProviderTransportFactory(
  deps: Pick<ProviderRuntimeDeps, 'settings' | 'registry' | 'vault' | 'redactor' | 'tokens' | 'chatgpt' | 'fetch'>,
): ProviderTransportFactory {
  const policy = new ConfiguredNetworkPolicy();
  const googleAdc = new GoogleAdcTokenProvider();

  return (account: Account, observeRequest?: () => () => void, acceptProbeStream?: () => void) => {
    const provider = structuredClone(deps.registry.get(account.providerId));
    const owner = structuredClone(account);
    return new ProviderTransport(
      provider,
      owner,
      deps.vault,
      providerAccessPolicy(deps.settings, policy, provider, owner),
      deps.fetch,
      (currentProvider, currentAccount, signal) =>
        currentProvider.auth === 'oauth'
          ? deps.chatgpt.accessToken(currentAccount, deps.vault, signal)
          : deps.tokens.token(currentProvider, signal),
      text => terminalText(deps.redactor.text(text)),
      {
        onSecret: secret => deps.redactor.register(secret),
        googleAdc,
        observeRequest,
        acceptProbeStream,
        invalidateCredential: (currentProvider, currentAccount) => {
          if (currentProvider.auth === 'oauth') deps.chatgpt.invalidate(currentAccount);
          else if (currentProvider.auth === 'command') deps.tokens.invalidate(currentProvider.id);
          else if (currentProvider.auth === 'google-adc') googleAdc.invalidate();
        },
      },
    );
  };
}

export function createMetadataCatalogRuntime(
  deps: Pick<ProviderRuntimeDeps, 'settings' | 'registry' | 'offline' | 'modelsDevFetch'>,
  transport: ProviderTransportFactory,
) {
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
  /** Đọc lại mỗi lần sử dụng để model bị đánh dấu 'unsupported' hoặc đổi giới hạn có hiệu lực ngay. */
  const cachedModel = (account: Account, modelId: string): ModelInfo | undefined =>
    cachedModels(account).find(model => model.id === modelId);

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

  const discoverModels = (account: Account, signal?: AbortSignal) => catalog(account).discover(signal);
  const shutdownMetadata = async () => {
    metadataAbort.abort();
    await Promise.allSettled([...metadataRefreshes.values()].filter(Boolean));
  };

  return {catalog, cachedModels, cachedModel, refreshModelMetadata, discoverModels, shutdownMetadata};
}

export function fetchOpenRouterAccountLimits(
  registry: ProviderRegistry,
  transport: ProviderTransportFactory,
  account: Account,
  signal?: AbortSignal,
) {
  const provider = registry.get(account.providerId);
  if (provider.id !== 'openrouter' || provider.baseURL !== OPENROUTER_API) return null;
  return transport(account)
    .json('key', signal)
    .then(body => {
      const {items, freeTier} = parseOpenRouterKeyLimits(body);
      return {items, note: freeTier ? 'Free-tier key' : undefined};
    });
}
