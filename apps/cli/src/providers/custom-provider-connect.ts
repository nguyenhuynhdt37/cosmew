import {CosmewError, type Account, type CredentialVault, type ModelInfo, type Provider} from '@cosmew/contracts';
import {
  AccountManager,
  ModelCatalog,
  ModelRouter,
  ProviderRegistry,
  deriveProviderId,
  fetchCustomProviderModels,
  formatTokenCount,
  parseQuickProviderInput,
  probeCustomProvider,
  reservedProviderIds,
  type HostProviderEntry,
} from '@cosmew/models';
import type {FetchCustomModelsInput, QuickConnectProviderInput, QuickConnectProviderResult} from '@cosmew/sdk';
import {terminalText, validateEndpoint, type Redactor} from '@cosmew/security';

export interface QuickConnectDeps {
  registry: ProviderRegistry;
  accounts: AccountManager;
  router: ModelRouter;
  redactor: Redactor;
  addHostProvider: (entry: HostProviderEntry) => Provider;
  removeProvider: (id: string) => void;
  fetch?: typeof fetch;
  catalog: (account: Account) => ModelCatalog;
  notifyAuthSuccess: (account: Account, provider: Provider, validation: string) => void;
}

type ProbedCustomProvider = Awaited<ReturnType<typeof probeCustomProvider>>;

function parseQuickConnectInput(input: QuickConnectProviderInput, redactor: Redactor) {
  if (input.raw) {
    const rawKey = input.raw.split('|')[1]?.trim();
    if (rawKey) redactor.register(rawKey);
  }
  if (input.apiKey?.trim()) redactor.register(input.apiKey.trim());
  const parsed = input.raw
    ? parseQuickProviderInput(input.raw)
    : {
        baseURL: validateEndpoint((input.baseURL ?? '').trim()),
        ...(input.apiKey?.trim() ? {apiKey: input.apiKey.trim()} : {}),
        ...(input.modelId?.trim() ? {modelId: input.modelId.trim()} : {}),
      };
  const baseURL = validateEndpoint(parsed.baseURL);
  if (parsed.apiKey) redactor.register(parsed.apiKey);
  return {baseURL, apiKey: parsed.apiKey, modelId: parsed.modelId};
}

function resolveQuickConnectProvider(
  deps: Pick<QuickConnectDeps, 'registry' | 'addHostProvider'>,
  existingProviders: readonly Provider[],
  probed: ProbedCustomProvider,
): {provider: Provider; createdProviderId?: string; reusedProvider: boolean} {
  const matchingProvider = existingProviders.find(
    provider =>
      provider.baseURL.replace(/\/$/, '') === probed.provider.baseURL.replace(/\/$/, '') &&
      provider.protocol === probed.protocol &&
      provider.streamUsage === probed.provider.streamUsage &&
      provider.auth === probed.provider.auth &&
      provider.catalog === probed.catalog &&
      (provider.catalog !== 'manual' || provider.models?.includes(probed.selectedModel.id)) &&
      !provider.httpHeaders &&
      !provider.envHttpHeaders &&
      !provider.queryParams &&
      !provider.modelCatalogURL,
  );
  if (matchingProvider) return {provider: matchingProvider, reusedProvider: true};
  const freshIds = new Set(deps.registry.list().map(provider => provider.id));
  const finalId = freshIds.has(probed.provider.id)
    ? deriveProviderId(probed.provider.baseURL, freshIds, reservedProviderIds)
    : probed.provider.id;
  const provider = deps.addHostProvider({provider: {...probed.provider, id: finalId}});
  return {provider, createdProviderId: provider.id, reusedProvider: false};
}

function nextQuickConnectAlias(accounts: AccountManager, providerId: string, requested?: string): string {
  const explicit = requested?.trim();
  if (explicit) return explicit;
  let alias = providerId.slice(0, 90);
  let suffix = 2;
  const currentAccounts = accounts.list();
  while (currentAccounts.some(account => account.alias === alias)) alias = `${providerId.slice(0, 90)}-${suffix++}`;
  return alias;
}

function formatQuickConnectSummary(
  provider: Provider,
  probed: ProbedCustomProvider,
  selectedModel: ModelInfo,
  modelsCount: number,
  redactor: Redactor,
): string {
  const limits: string[] = [];
  if (selectedModel.contextLimit) limits.push(`${formatTokenCount(selectedModel.contextLimit)} ctx`);
  if (selectedModel.outputLimit) limits.push(`${formatTokenCount(selectedModel.outputLimit)} out`);
  const caps = (['tools', 'vision', 'reasoning'] as const).filter(
    cap => selectedModel.capabilities[cap] === 'supported',
  );
  const raw =
    `Connected ${provider.name} · ${probed.protocol} · ${modelsCount} model${modelsCount === 1 ? '' : 's'}` +
    ` · ${selectedModel.id}${limits.length ? ` (${limits.join(' · ')})` : ''}${caps.length ? ` [${caps.join(', ')}]` : ''}`;
  return terminalText(redactor.text(raw));
}

async function rollbackQuickConnect(
  deps: Pick<QuickConnectDeps, 'accounts' | 'removeProvider'>,
  createdAccount: Account | undefined,
  createdProviderId: string | undefined,
): Promise<void> {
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
}

/**
 * Quick third-party provider connection (ADR 0113):
 * parse `<baseURL> | <apiKey> | <model?>`, register secret in redactor immediately,
 * auto-probe `/models` + wire protocol + generation, persist host provider and OS keyring credential.
 */
export async function quickConnectCustomProvider(
  deps: QuickConnectDeps,
  input: QuickConnectProviderInput,
  signal?: AbortSignal,
): Promise<QuickConnectProviderResult> {
  if (signal?.aborted) throw new CosmewError('CANCELLED');
  const parsed = parseQuickConnectInput(input, deps.redactor);
  const existingProviders = deps.registry.list();
  const probed = await probeCustomProvider({
    baseURL: parsed.baseURL,
    apiKey: parsed.apiKey,
    modelId: parsed.modelId,
    chooseModel: input.chooseModel,
    fetch: deps.fetch,
    signal,
    existingProviderIds: new Set(existingProviders.map(provider => provider.id)),
    reservedProviderIds,
  });
  if (signal?.aborted) throw new CosmewError('CANCELLED');

  const {provider, createdProviderId, reusedProvider} = resolveQuickConnectProvider(deps, existingProviders, probed);
  let createdAccount: Account | undefined;
  try {
    const alias = nextQuickConnectAlias(deps.accounts, provider.id, input.alias);
    const credential = parsed.apiKey ? {kind: 'keyring' as const, key: crypto.randomUUID()} : {kind: 'none' as const};
    createdAccount = await deps.accounts.add(provider.id, alias, credential, parsed.apiKey);
    if (signal?.aborted) throw new CosmewError('CANCELLED');

    const models = await deps.catalog(createdAccount).seedVerifiedCatalog(probed.models, probed.selectedModel, signal);
    if (signal?.aborted) throw new CosmewError('CANCELLED');

    const selectedModel = models.find(model => model.id === probed.selectedModel.id) ?? probed.selectedModel;
    deps.accounts.validation(createdAccount.id, true, createdAccount);
    deps.accounts.use(createdAccount.id);
    deps.router.select(createdAccount, selectedModel, input.project);

    const finalAccount = deps.accounts.get(createdAccount.id);
    const summary = formatQuickConnectSummary(provider, probed, selectedModel, models.length, deps.redactor);
    deps.notifyAuthSuccess(finalAccount, provider, 'quick-connect');
    return {
      provider,
      account: finalAccount,
      model: selectedModel,
      modelsCount: models.length,
      protocol: probed.protocol,
      catalog: probed.catalog,
      reusedProvider,
      summary,
    };
  } catch (error) {
    await rollbackQuickConnect(deps, createdAccount, createdProviderId);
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
