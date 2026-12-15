import {
  CosmewError,
  isCodingModel,
  type Account,
  type AccountVerificationKey,
  type ModelInfo,
  type ModelRequest,
  type Provider,
  type Selection,
} from '@cosmew/contracts';
import {
  AccountManager,
  ModelCatalog,
  ProviderAdapter,
  ProviderRegistry,
  ProviderTransport,
  normalizeError,
  providerPresets,
} from '@cosmew/models';
import type {SqliteAccountVerifications, SqliteSettings} from '@cosmew/persistence';
import {accountVerificationFailure, type AccountVerificationFailure} from '@cosmew/sdk';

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

export function resolveSubagentModelSelection(
  deps: {
    settings: SqliteSettings;
    registry: ProviderRegistry;
    accounts: AccountManager;
    catalog: (account: Account) => ModelCatalog;
  },
  modelRef: string,
  defaultAccountId: string,
): {selection: Selection; model: ModelInfo} | undefined {
  const ref = modelRef.trim();
  if (!ref) return undefined;
  const signedInAccounts = deps.settings.read().accounts.filter(a => a.status !== 'logged-out');
  const cachedForAccount = (account: Account): ModelInfo[] => {
    try {
      const includeConfigured = deps.registry.get(account.providerId)?.source === 'config';
      return deps.catalog(account).cached(includeConfigured);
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
}

/** A minimal, possibly billable generation that proves the account can use the model. */
export async function generateProviderProbe(
  deps: {
    registry: ProviderRegistry;
    transport: (
      account: Account,
      observeRequest?: () => () => void,
      acceptProbeStream?: () => void,
    ) => ProviderTransport;
    cachedModel: (account: Account, modelId: string) => ModelInfo | undefined;
  },
  account: Account,
  modelId: string,
  signal?: AbortSignal,
): Promise<void> {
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
    deps.transport(account, undefined, accept),
    modelId,
    deps.cachedModel(account, modelId),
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
}

export async function validateProviderAccount(
  deps: {
    registry: ProviderRegistry;
    accounts: AccountManager;
    accountVerifications: SqliteAccountVerifications;
    transport: (
      account: Account,
      observeRequest?: () => () => void,
      acceptProbeStream?: () => void,
    ) => ProviderTransport;
    catalog: (account: Account) => ModelCatalog;
    cachedModel: (account: Account, modelId: string) => ModelInfo | undefined;
    discoverModels: (account: Account, signal?: AbortSignal) => ReturnType<ModelCatalog['discover']>;
    verificationKey: (account: Account, modelId: string) => AccountVerificationKey;
    invalidateVerification: (account: Account, modelId: string, failure: AccountVerificationFailure) => void;
    notifyAuthSuccess: (account: Account, provider: Provider, validation: string) => void;
  },
  account: Account,
  signal?: AbortSignal,
  generate = false,
  nonBillable = false,
) {
  const provider = deps.registry.get(account.providerId);
  const checksKey = provider.id === 'openrouter' && provider.baseURL === OPENROUTER_API;
  const generates = !nonBillable && (generate || (provider.catalog === 'manual' && provider.auth !== 'oauth'));
  let modelId = account.defaultModel;
  try {
    if (checksKey) {
      const info = await deps.transport(account).json('key', signal);
      const valid = info && typeof info === 'object' && 'data' in info && info.data && typeof info.data === 'object';
      if (!valid) throw new CosmewError('PROTOCOL');
    }
    const refreshCatalog = async (requestSignal?: AbortSignal) => {
      const cached = generate ? await deps.catalog(account).refreshMetadata(requestSignal) : [];
      if (requestSignal?.aborted) throw new CosmewError('CANCELLED');
      const result = cached.length ? {models: cached, stale: false} : await deps.discoverModels(account, requestSignal);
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
      const probe = generateProviderProbe(deps, account, modelId, requestSignal).catch(error => {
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
      if (generates && modelId) await generateProviderProbe(deps, account, modelId, signal);
    }
    if (signal?.aborted) throw new CosmewError('CANCELLED');

    deps.accounts.validation(account.id, true, account);
    if (generates && modelId) {
      try {
        deps.accountVerifications.record(deps.verificationKey(account, modelId));
      } catch {
        // The probe succeeded. A cache write is optional and a future exec can probe again.
      }
    }
    let validation = 'model-discovery';
    if (generates) validation = 'generation';
    else if (checksKey) validation = 'authenticated-key-and-model-discovery';
    deps.notifyAuthSuccess(account, provider, validation);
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
      deps.invalidateVerification(account, modelId ?? '', failure);
    } else if (
      generates &&
      modelId &&
      error instanceof CosmewError &&
      (error.code === 'INVALID_INPUT' || error.code === 'UNSUPPORTED')
    ) {
      deps.invalidateVerification(account, modelId, {ok: false, reason: 'model'});
    }
    if (failure?.reason === 'auth') {
      deps.accounts.validation(account.id, false, account);
    }
    throw error;
  }
}
