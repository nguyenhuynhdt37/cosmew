import {
  CosmewError,
  isCodingModel,
  type Account,
  type AccountVerificationKey,
  type CredentialVault,
  type ForkedPromptPrefix,
  type ModelInfo,
  type ModelPort,
  type ModelRequest,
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
  deriveProviderId,
  fetchCustomProviderModels,
  formatTokenCount,
  loadHostConfig,
  normalizeError,
  parseOpenRouterKeyLimits,
  parseQuickProviderInput,
  probeCustomProvider,
  providerPresets,
  renderProviderToml,
  reservedProviderIds,
  type HostProviderEntry,
} from '@cosmew/models';
import type {SqliteAccountVerifications, SqliteSettings} from '@cosmew/persistence';
import {
  accountVerificationFailure,
  type AccountVerificationFailure,
  type FetchCustomModelsInput,
  type QuickConnectProviderInput,
  type QuickConnectProviderResult,
} from '@cosmew/sdk';
import {ConfiguredNetworkPolicy, fetchModelsDev, terminalText, validateEndpoint, type Redactor} from '@cosmew/security';
import type {ChatGPTOAuth} from '../subscriptions/chatgpt-oauth';
import type {ExecTimings} from '../exec-timings';
import type {HostConfigStore, TokenCommandRunner} from './host-config';
import {needsEffortMetadata, sharedModelMetadata} from './model-metadata';
import {providerAccessPolicy} from './provider-access';

export const OPENROUTER_API = 'https://openrouter.ai/api/v1';

/** A compatible wire protocol does not identify the upstream model. Unknown aliases keep apply_patch. */
export function offersApplyPatch(modelId: string): boolean {
  const name = modelId
    .slice(modelId.lastIndexOf('/') + 1)
    .replace(/^(?:(?:us|eu|apac|global)\.)?(?:anthropic|amazon|meta|mistral|deepseek|cohere)\./i, '');
  return !/^(?:claude|gemini|gemma\d*|deepseek|qwen\d*|qwq|llama\d*|grok|mistral|mixtral|ministral|codestral|devstral|glm|kimi|moonshot|abab|minimax|nova|command-[ra]|nemotron|phi\d*)(?:[-.:]|$)/i.test(
    name,
  );
}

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

  const resolveSubagentModel = (
    modelRef: string,
    defaultAccountId: string,
  ): {selection: Selection; model: ModelInfo} | undefined => {
    const ref = modelRef.trim();
    if (!ref) return undefined;
    const signedInAccounts = deps.settings.read().accounts.filter(a => a.status !== 'logged-out');
    const cachedForAccount = (account: Account): ModelInfo[] => {
      try {
        const includeConfigured = deps.registry.get(account.providerId)?.source === 'config';
        return catalog(account).cached(includeConfigured);
      } catch {
        return [];
      }
    };
    const colonIdx = ref.indexOf(':');
    if (colonIdx > 0) {
      const prefix = ref.slice(0, colonIdx).trim();
      const targetModelId = ref.slice(colonIdx + 1).trim();
      if (prefix && targetModelId) {
        const matchedAccounts = signedInAccounts.filter(
          a => a.id === prefix || a.alias === prefix || a.providerId === prefix,
        );
        for (const matchedAccount of matchedAccounts) {
          const model = cachedForAccount(matchedAccount).find(m => m.id === targetModelId);
          if (model) return {selection: {accountId: matchedAccount.id, modelId: model.id}, model};
        }
      }
    }
    try {
      const defaultAccount = deps.accounts.get(defaultAccountId);
      if (defaultAccount.status !== 'logged-out') {
        const onDefault = cachedForAccount(defaultAccount).find(m => m.id === ref);
        if (onDefault) return {selection: {accountId: defaultAccount.id, modelId: onDefault.id}, model: onDefault};
      }
    } catch {
      /* fallback to other signed-in accounts */
    }
    for (const acc of signedInAccounts) {
      if (acc.id === defaultAccountId) continue;
      const found = cachedForAccount(acc).find(m => m.id === ref);
      if (found) return {selection: {accountId: acc.id, modelId: found.id}, model: found};
    }
    return undefined;
  };

  const discoverModels = (account: Account, signal?: AbortSignal) => catalog(account).discover(signal);

  /** A minimal, possibly billable generation that proves the account can use the model. */
  const generateProbe = async (account: Account, modelId: string, signal?: AbortSignal) => {
    const maxOutputTokens = 16;
    const provider = deps.registry.get(account.providerId);
    const firstParty =
      provider.source !== 'config' &&
      providerPresets.some(
        preset =>
          preset.protocol === provider.protocol &&
          preset.baseURL === provider.baseURL &&
          new URL(preset.baseURL).protocol === 'https:',
      );
    const early = new AbortController();
    let accepted = false;
    const probeSignal = signal ? AbortSignal.any([signal, early.signal]) : early.signal;
    const accept = firstParty
      ? () => {
          accepted = true;
          early.abort();
        }
      : undefined;
    const {adapter, effort} = ProviderAdapter.forProbe(
      transport(account, undefined, accept),
      modelId,
      cachedModel(account, modelId),
      maxOutputTokens,
    );
    const request: ModelRequest = {
      requestId: crypto.randomUUID(),
      modelId,
      messages: [{role: 'user', content: 'Reply with OK.'}],
      maxOutputTokens,
      tools: [],
    };
    const stream = async (probe: ModelRequest) => {
      let completed = false;
      try {
        for await (const event of adapter.stream(probe, probeSignal)) {
          if (event.type === 'completed') completed = true;
        }
      } catch (error) {
        if (!accepted || signal?.aborted) throw error;
      }
      if (!completed && !(accepted && !signal?.aborted)) throw new CosmewError('PROTOCOL');
    };
    const generate = async (probe: ModelRequest) => {
      if (firstParty) return stream(probe);
      try {
        await adapter.generate(probe, probeSignal);
      } catch (error) {
        // Gateways such as 9Router may always respond with SSE even for non-streaming requests.
        if (
          !(error instanceof CosmewError) ||
          !(
            error.code === 'PROTOCOL' ||
            error.code === 'UNSUPPORTED' ||
            (error.code === 'INVALID_INPUT' && !probe.reasoningEffort)
          ) ||
          signal?.aborted
        )
          throw error;
        await stream(probe);
      }
    };
    try {
      await generate(effort ? {...request, reasoningEffort: effort} : request);
    } catch (error) {
      if (!effort || !(error instanceof CosmewError && error.code === 'INVALID_INPUT') || signal?.aborted) throw error;
      await generate(request);
    }
  };

  const validateAccount = async (account: Account, signal?: AbortSignal, generate = false, nonBillable = false) => {
    const provider = deps.registry.get(account.providerId);
    const checksKey = provider.id === 'openrouter' && provider.baseURL === OPENROUTER_API;
    const generates = !nonBillable && (generate || (provider.catalog === 'manual' && provider.auth !== 'oauth'));
    let modelId = account.defaultModel;
    try {
      if (checksKey) {
        const info = await transport(account).json('key', signal);
        const valid = info && typeof info === 'object' && 'data' in info && info.data && typeof info.data === 'object';
        if (!valid) throw new CosmewError('PROTOCOL');
      }
      const refreshCatalog = async (requestSignal?: AbortSignal) => {
        const cached = generate ? await catalog(account).refreshMetadata(requestSignal) : [];
        if (requestSignal?.aborted) throw new CosmewError('CANCELLED');
        const result = cached.length ? {models: cached, stale: false} : await discoverModels(account, requestSignal);
        if (result.stale) throw new CosmewError('TRANSPORT');
        return result;
      };

      let discovered: Awaited<ReturnType<typeof refreshCatalog>>;
      if (generates && modelId) {
        const sibling = new AbortController();
        const requestSignal = signal ? AbortSignal.any([signal, sibling.signal]) : sibling.signal;
        let refreshFailed = false;
        const refresh = refreshCatalog(requestSignal).catch(error => {
          refreshFailed = !requestSignal.aborted;
          sibling.abort();
          throw error;
        });
        const probe = generateProbe(account, modelId, requestSignal).catch(error => {
          sibling.abort();
          throw error;
        });
        const [catalogResult, probeResult] = await Promise.allSettled([refresh, probe]);
        if (signal?.aborted) throw normalizeError(null, signal);
        if (
          probeResult.status === 'rejected' &&
          !(refreshFailed && probeResult.reason instanceof CosmewError && probeResult.reason.code === 'CANCELLED')
        )
          throw probeResult.reason;
        if (catalogResult.status === 'rejected') throw catalogResult.reason;
        discovered = catalogResult.value;
      } else {
        discovered = await refreshCatalog(signal);
        modelId ??= discovered.models.find(m => isCodingModel(m))?.id;
        if (generates && !modelId) throw new CosmewError('NOT_FOUND');
        if (generates && modelId) await generateProbe(account, modelId, signal);
      }
      if (signal?.aborted) throw new CosmewError('CANCELLED');

      deps.accounts.validation(account.id, true, account);
      if (generates && modelId) {
        try {
          deps.accountVerifications.record(verificationKey(account, modelId));
        } catch {
          // The probe succeeded. A cache write is optional and a future exec can probe again.
        }
      }
      let validation = 'model-discovery';
      if (generates) validation = 'generation';
      else if (checksKey) validation = 'authenticated-key-and-model-discovery';
      notifyAuthSuccess(account, provider, validation);
      return {
        accountId: account.id,
        providerId: provider.id,
        connection: 'validated',
        models: discovered.models.length,
        validation,
        checkedAt: new Date().toISOString(),
      };
    } catch (error) {
      const failure = accountVerificationFailure(error);
      if (failure) {
        invalidateVerification(account, modelId ?? '', failure);
      } else if (
        generates &&
        modelId &&
        error instanceof CosmewError &&
        (error.code === 'INVALID_INPUT' || error.code === 'UNSUPPORTED')
      ) {
        invalidateVerification(account, modelId, {ok: false, reason: 'model'});
      }
      if (failure?.reason === 'auth') {
        deps.accounts.validation(account.id, false, account);
      }
      throw error;
    }
  };

  /**
   * Quick third-party provider connection (ADR 0113):
   * parse `<baseURL> | <apiKey> | <model?>`, register secret in redactor immediately,
   * auto-probe `/models` + wire protocol + generation, persist host provider and OS keyring credential.
   */
  const quickConnectProvider = async (
    input: QuickConnectProviderInput,
    signal?: AbortSignal,
  ): Promise<QuickConnectProviderResult> => {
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

      const models = await catalog(createdAccount).seedVerifiedCatalog(probed.models, probed.selectedModel, signal);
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
      notifyAuthSuccess(finalAccount, provider, 'quick-connect');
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
  };

  const fetchCustomModels = async (input: FetchCustomModelsInput, signal?: AbortSignal) => {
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
      if (
        existing.status === 'logged-out' ||
        owner.source !== 'config' ||
        validateEndpoint(owner.baseURL) !== baseURL
      ) {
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
  };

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
