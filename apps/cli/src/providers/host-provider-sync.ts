import {CosmewError, type Account, type CredentialVault, type Provider} from '@cosmew/contracts';
import {
  AccountManager,
  ModelCatalog,
  ModelRouter,
  ProviderRegistry,
  deriveProviderId,
  fetchCustomProviderModels,
  formatTokenCount,
  loadHostConfig,
  parseQuickProviderInput,
  probeCustomProvider,
  renderProviderToml,
  reservedProviderIds,
  type HostProviderEntry,
} from '@cosmew/models';
import type {SqliteSettings} from '@cosmew/persistence';
import type {FetchCustomModelsInput, QuickConnectProviderInput, QuickConnectProviderResult} from '@cosmew/sdk';
import {terminalText, validateEndpoint, type Redactor} from '@cosmew/security';
import type {HostConfigStore, TokenCommandRunner} from '../config/host-config-store';

export function createHostProviderSync(deps: {
  settings: SqliteSettings;
  registry: ProviderRegistry;
  hostConfig: HostConfigStore;
  hostEntries: Map<string, HostProviderEntry>;
  tokens: TokenCommandRunner;
  redactor: Redactor;
}) {
  const registerHostSecrets = (provider: Provider) => {
    for (const variable of Object.values(provider.envHttpHeaders ?? {}))
      if (process.env[variable]) deps.redactor.register(process.env[variable]!);
  };

  /** Make the settings match the config file: its providers replace same-id entries; removed ones go unless accounts use them. */
  const syncHostProviders = () => {
    const loaded = deps.hostConfig.load();
    if (loaded.usable) {
      for (const id of deps.hostEntries.keys()) deps.tokens.invalidate(id);
      deps.hostEntries.clear();
      for (const entry of loaded.providers) {
        deps.hostEntries.set(entry.provider.id, entry);
        registerHostSecrets(entry.provider);
      }
      const state = deps.settings.read();
      const wanted = new Set(loaded.providers.map(e => e.provider.id));
      const next = state.providers.filter(
        p => !(p.source === 'config' && !wanted.has(p.id) && !state.accounts.some(a => a.providerId === p.id)),
      );
      for (const {provider} of loaded.providers) {
        const index = next.findIndex(p => p.id === provider.id);
        if (index >= 0) next[index] = provider;
        else next.push(provider);
      }
      if (JSON.stringify(next) !== JSON.stringify(state.providers))
        deps.settings.update(fresh => {
          fresh.providers = next;
        });
    }
    return loaded;
  };

  let hostLoaded = syncHostProviders();

  /** The host config rules applied to a provider built elsewhere: render it, parse it back, report why not. */
  const validateHostProvider = (provider: Provider): string | null => {
    try {
      const loaded = loadHostConfig(Bun.TOML.parse(renderProviderToml({provider})), reservedProviderIds);
      return loaded.providers.length ? null : (loaded.diagnostics[0]?.message ?? 'invalid provider');
    } catch {
      return 'invalid provider';
    }
  };

  const addHostProvider = (entry: HostProviderEntry): Provider => {
    if (deps.registry.list().some(x => x.id === entry.provider.id)) throw new CosmewError('INVALID_INPUT');
    if (validateHostProvider(entry.provider)) throw new CosmewError('INVALID_INPUT');
    deps.hostConfig.add(entry);
    hostLoaded = syncHostProviders();
    if (!deps.registry.list().some(x => x.id === entry.provider.id)) throw new CosmewError('INVALID_INPUT');
    return deps.registry.get(entry.provider.id);
  };

  const updateHostProvider = (previousId: string, entry: HostProviderEntry): Provider => {
    const existing = deps.registry.get(previousId);
    if (existing.source !== 'config') throw new CosmewError('POLICY');
    const tokenCommand = deps.hostEntries.get(previousId)?.tokenCommand;
    if (
      validateEndpoint(existing.baseURL) !== entry.provider.baseURL &&
      (tokenCommand ||
        Object.keys(existing.envHttpHeaders ?? {}).length ||
        deps.settings
          .read()
          .accounts.some(a => a.providerId === previousId && a.status !== 'logged-out' && a.credential.kind !== 'none'))
    )
      throw new CosmewError('POLICY');
    if (
      entry.provider.id !== previousId &&
      (reservedProviderIds.has(entry.provider.id) || deps.registry.list().some(x => x.id === entry.provider.id))
    ) {
      throw new CosmewError('INVALID_INPUT');
    }
    if (validateHostProvider(entry.provider)) throw new CosmewError('INVALID_INPUT');
    deps.hostConfig.update(previousId, {...entry, tokenCommand});
    deps.registry.update(previousId, entry.provider);
    hostLoaded = syncHostProviders();
    deps.tokens.invalidate(previousId);
    deps.tokens.invalidate(entry.provider.id);
    return deps.registry.get(entry.provider.id);
  };

  const removeProvider = (id: string) => {
    const provider = deps.registry.get(id);
    if (provider.source === 'config') {
      if (deps.settings.read().accounts.some(a => a.providerId === id)) throw new CosmewError('POLICY');
      deps.hostConfig.remove(id);
    }
    deps.registry.remove(id);
    deps.hostEntries.delete(id);
    deps.tokens.invalidate(id);
  };

  return {
    getHostLoaded: () => hostLoaded,
    validateHostProvider,
    addHostProvider,
    updateHostProvider,
    removeProvider,
  };
}

/**
 * Quick third-party provider connection (ADR 0113):
 * parse `<baseURL> | <apiKey> | <model?>`, register secret in redactor immediately,
 * auto-probe `/models` + wire protocol + generation, persist host provider and OS keyring credential.
 */
export async function quickConnectCustomProvider(
  deps: {
    registry: ProviderRegistry;
    accounts: AccountManager;
    router: ModelRouter;
    redactor: Redactor;
    addHostProvider: (entry: HostProviderEntry) => Provider;
    removeProvider: (id: string) => void;
    fetch?: typeof fetch;
    catalog: (account: Account) => ModelCatalog;
    notifyAuthSuccess: (account: Account, provider: Provider, validation: string) => void;
  },
  input: QuickConnectProviderInput,
  signal?: AbortSignal,
): Promise<QuickConnectProviderResult> {
  if (signal?.aborted) throw new CosmewError('CANCELLED');
  if (input.raw) {
    const rawKey = input.raw.split('|')[1]?.trim();
    if (rawKey) deps.redactor.register(rawKey);
  }
  if (input.apiKey?.trim()) deps.redactor.register(input.apiKey.trim());

  const parsed = input.raw
    ? parseQuickProviderInput(input.raw)
    : (() => {
        const baseURL = validateEndpoint((input.baseURL ?? '').trim());
        const apiKey = input.apiKey?.trim() || undefined;
        const modelId = input.modelId?.trim() || undefined;
        return {baseURL, ...(apiKey ? {apiKey} : {}), ...(modelId ? {modelId} : {})};
      })();
  const baseURL = validateEndpoint(parsed.baseURL);
  if (parsed.apiKey) deps.redactor.register(parsed.apiKey);

  const existingProviders = deps.registry.list();
  const existingIds = new Set(existingProviders.map(p => p.id));
  const probed = await probeCustomProvider({
    baseURL,
    apiKey: parsed.apiKey,
    modelId: parsed.modelId,
    chooseModel: input.chooseModel,
    fetch: deps.fetch,
    signal,
    existingProviderIds: existingIds,
    reservedProviderIds,
  });
  if (signal?.aborted) throw new CosmewError('CANCELLED');

  const matchingProvider = existingProviders.find(
    p =>
      p.baseURL.replace(/\/$/, '') === probed.provider.baseURL.replace(/\/$/, '') &&
      p.protocol === probed.protocol &&
      p.streamUsage === probed.provider.streamUsage &&
      p.auth === probed.provider.auth &&
      p.catalog === probed.catalog &&
      (p.catalog !== 'manual' || p.models?.includes(probed.selectedModel.id)) &&
      !p.httpHeaders &&
      !p.envHttpHeaders &&
      !p.queryParams &&
      !p.modelCatalogURL,
  );

  let provider: Provider;
  let createdProviderId: string | undefined;
  let reusedProvider = false;
  if (matchingProvider) {
    provider = matchingProvider;
    reusedProvider = true;
  } else {
    const freshIds = new Set(deps.registry.list().map(p => p.id));
    const finalId = freshIds.has(probed.provider.id)
      ? deriveProviderId(probed.provider.baseURL, freshIds, reservedProviderIds)
      : probed.provider.id;
    provider = deps.addHostProvider({provider: {...probed.provider, id: finalId}});
    createdProviderId = provider.id;
  }

  let createdAccount: Account | undefined;
  try {
    let alias = input.alias?.trim() || provider.id.slice(0, 90);
    if (!input.alias?.trim()) {
      let suffix = 2;
      const currentAccounts = deps.accounts.list();
      while (currentAccounts.some(a => a.alias === alias)) alias = `${provider.id.slice(0, 90)}-${suffix++}`;
    }
    const credential = parsed.apiKey ? {kind: 'keyring' as const, key: crypto.randomUUID()} : {kind: 'none' as const};
    createdAccount = await deps.accounts.add(provider.id, alias, credential, parsed.apiKey);
    if (signal?.aborted) throw new CosmewError('CANCELLED');

    const models = await deps.catalog(createdAccount).seedVerifiedCatalog(probed.models, probed.selectedModel, signal);
    if (signal?.aborted) throw new CosmewError('CANCELLED');

    const modelsCount = models.length;
    const selectedModel = models.find(m => m.id === probed.selectedModel.id) ?? probed.selectedModel;
    deps.accounts.validation(createdAccount.id, true, createdAccount);
    deps.accounts.use(createdAccount.id);
    deps.router.select(createdAccount, selectedModel, input.project);

    const finalAccount = deps.accounts.get(createdAccount.id);
    const limits: string[] = [];
    if (selectedModel.contextLimit) limits.push(`${formatTokenCount(selectedModel.contextLimit)} ctx`);
    if (selectedModel.outputLimit) limits.push(`${formatTokenCount(selectedModel.outputLimit)} out`);
    const caps = (['tools', 'vision', 'reasoning'] as const).filter(
      cap => selectedModel.capabilities[cap] === 'supported',
    );
    const summary = terminalText(
      deps.redactor.text(
        `Connected ${provider.name} · ${probed.protocol} · ${modelsCount} model${modelsCount === 1 ? '' : 's'} · ${selectedModel.id}${limits.length ? ` (${limits.join(' · ')})` : ''}${caps.length ? ` [${caps.join(', ')}]` : ''}`,
      ),
    );
    deps.notifyAuthSuccess(finalAccount, provider, 'quick-connect');
    return {
      provider,
      account: finalAccount,
      model: selectedModel,
      modelsCount,
      protocol: probed.protocol,
      catalog: probed.catalog,
      reusedProvider,
      summary,
    };
  } catch (error) {
    if (createdAccount) {
      try {
        await deps.accounts.logout(createdAccount.id, true);
      } catch {
        /* preserve original error */
      }
    }
    if (createdProviderId) {
      try {
        deps.removeProvider(createdProviderId);
      } catch {
        /* preserve original error */
      }
    }
    throw error;
  }
}

export async function fetchCustomModelsForProvider(
  deps: {
    accounts: AccountManager;
    registry: ProviderRegistry;
    vault: CredentialVault;
    redactor: Redactor;
    fetch?: typeof fetch;
  },
  input: FetchCustomModelsInput,
  signal?: AbortSignal,
) {
  const baseURL = validateEndpoint(input.baseURL);
  let apiKey = input.apiKey?.trim() || undefined;
  if (!apiKey && input.envKey) {
    if (!/^[A-Z_][A-Z0-9_]{0,99}$/.test(input.envKey)) throw new CosmewError('INVALID_INPUT');
    apiKey = process.env[input.envKey]?.trim() || undefined;
    if (!apiKey) throw new CosmewError('AUTH');
  }
  if (!apiKey && input.accountId) {
    const existing = deps.accounts.get(input.accountId);
    const owner = deps.registry.get(existing.providerId);
    if (existing.status === 'logged-out' || owner.source !== 'config' || validateEndpoint(owner.baseURL) !== baseURL) {
      throw new CosmewError('POLICY');
    }
    apiKey = (await deps.vault.get(existing.credential))?.trim() || undefined;
    if (!apiKey && existing.credential.kind !== 'none') throw new CosmewError('AUTH');
  }
  if (apiKey) deps.redactor.register(apiKey);
  return fetchCustomProviderModels({
    baseURL,
    protocol: input.protocol,
    apiKey,
    fetch: deps.fetch,
    signal,
  });
}
