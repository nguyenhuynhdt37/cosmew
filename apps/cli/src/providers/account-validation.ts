import {
  CosmewError,
  isCodingModel,
  type Account,
  type AccountVerificationKey,
  type ModelInfo,
  type ModelRequest,
  type Provider,
} from '@cosmew/contracts';
import {
  AccountManager,
  ModelCatalog,
  ProviderAdapter,
  ProviderRegistry,
  normalizeError,
  providerPresets,
} from '@cosmew/models';
import type {SqliteAccountVerifications} from '@cosmew/persistence';
import {accountVerificationFailure, type AccountVerificationFailure} from '@cosmew/sdk';
import {OPENROUTER_API} from './onboarding-helpers';
import type {ProviderTransportFactory} from './types';

interface ProbeDeps {
  registry: ProviderRegistry;
  transport: ProviderTransportFactory;
  cachedModel: (account: Account, modelId: string) => ModelInfo | undefined;
}

export interface ValidateProviderAccountDeps extends ProbeDeps {
  accounts: AccountManager;
  accountVerifications: SqliteAccountVerifications;
  catalog: (account: Account) => ModelCatalog;
  discoverModels: (account: Account, signal?: AbortSignal) => ReturnType<ModelCatalog['discover']>;
  verificationKey: (account: Account, modelId: string) => AccountVerificationKey;
  invalidateVerification: (account: Account, modelId: string, failure: AccountVerificationFailure) => void;
  notifyAuthSuccess: (account: Account, provider: Provider, validation: string) => void;
}

function isFirstPartyProvider(provider: Provider): boolean {
  return (
    provider.source !== 'config' &&
    providerPresets.some(
      preset =>
        preset.protocol === provider.protocol &&
        preset.baseURL === provider.baseURL &&
        new URL(preset.baseURL).protocol === 'https:',
    )
  );
}

async function runProbeStream(
  adapter: ProviderAdapter,
  probe: ModelRequest,
  probeSignal: AbortSignal,
  isAccepted: () => boolean,
  signal?: AbortSignal,
): Promise<void> {
  let completed = false;
  try {
    for await (const event of adapter.stream(probe, probeSignal)) {
      if (event.type === 'completed') completed = true;
    }
  } catch (error) {
    if (!isAccepted() || signal?.aborted) throw error;
  }
  if (!completed && !(isAccepted() && !signal?.aborted)) throw new CosmewError('PROTOCOL');
}

async function runProbeGenerate(
  adapter: ProviderAdapter,
  probe: ModelRequest,
  probeSignal: AbortSignal,
  firstParty: boolean,
  isAccepted: () => boolean,
  signal?: AbortSignal,
): Promise<void> {
  if (firstParty) return runProbeStream(adapter, probe, probeSignal, isAccepted, signal);
  try {
    await adapter.generate(probe, probeSignal);
  } catch (error) {
    // Các gateway như 9Router có thể luôn phản hồi bằng SSE ngay cả với yêu cầu không streaming.
    const recoverable =
      error instanceof CosmewError &&
      (error.code === 'PROTOCOL' ||
        error.code === 'UNSUPPORTED' ||
        (error.code === 'INVALID_INPUT' && !probe.reasoningEffort));
    if (!recoverable || signal?.aborted) throw error;
    await runProbeStream(adapter, probe, probeSignal, isAccepted, signal);
  }
}

/** Lượt sinh tối giản (có thể tính phí) nhằm chứng minh tài khoản có thể sử dụng model. */
export async function generateProviderProbe(
  deps: ProbeDeps,
  account: Account,
  modelId: string,
  signal?: AbortSignal,
): Promise<void> {
  const maxOutputTokens = 16;
  const firstParty = isFirstPartyProvider(deps.registry.get(account.providerId));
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
  const isAccepted = () => accepted;
  try {
    await runProbeGenerate(
      adapter,
      effort ? {...request, reasoningEffort: effort} : request,
      probeSignal,
      firstParty,
      isAccepted,
      signal,
    );
  } catch (error) {
    if (!effort || !(error instanceof CosmewError && error.code === 'INVALID_INPUT') || signal?.aborted) throw error;
    await runProbeGenerate(adapter, request, probeSignal, firstParty, isAccepted, signal);
  }
}

async function refreshAccountCatalog(
  deps: Pick<ValidateProviderAccountDeps, 'catalog' | 'discoverModels'>,
  account: Account,
  generate: boolean,
  requestSignal?: AbortSignal,
) {
  const cached = generate ? await deps.catalog(account).refreshMetadata(requestSignal) : [];
  if (requestSignal?.aborted) throw new CosmewError('CANCELLED');
  const result = cached.length ? {models: cached, stale: false} : await deps.discoverModels(account, requestSignal);
  if (result.stale) throw new CosmewError('TRANSPORT');
  return result;
}

async function discoverAndProbeAccount(
  deps: ValidateProviderAccountDeps,
  account: Account,
  initialModelId: string | undefined,
  generate: boolean,
  generates: boolean,
  signal?: AbortSignal,
): Promise<{models: ModelInfo[]; modelId?: string}> {
  if (generates && initialModelId) {
    const sibling = new AbortController();
    const requestSignal = signal ? AbortSignal.any([signal, sibling.signal]) : sibling.signal;
    let refreshFailed = false;
    const refresh = refreshAccountCatalog(deps, account, generate, requestSignal).catch(error => {
      refreshFailed = !requestSignal.aborted;
      sibling.abort();
      throw error;
    });
    const probe = generateProviderProbe(deps, account, initialModelId, requestSignal).catch(error => {
      sibling.abort();
      throw error;
    });
    const [catalogResult, probeResult] = await Promise.allSettled([refresh, probe]);
    if (signal?.aborted) throw normalizeError(null, signal);
    if (
      probeResult.status === 'rejected' &&
      !(refreshFailed && probeResult.reason instanceof CosmewError && probeResult.reason.code === 'CANCELLED')
    ) {
      throw probeResult.reason;
    }
    if (catalogResult.status === 'rejected') throw catalogResult.reason;
    return {models: catalogResult.value.models, modelId: initialModelId};
  }
  const discovered = await refreshAccountCatalog(deps, account, generate, signal);
  const modelId = initialModelId ?? discovered.models.find(model => isCodingModel(model))?.id;
  if (generates && !modelId) throw new CosmewError('NOT_FOUND');
  if (generates && modelId) await generateProviderProbe(deps, account, modelId, signal);
  return {models: discovered.models, modelId};
}

function recordValidationFailure(
  deps: Pick<ValidateProviderAccountDeps, 'accounts' | 'invalidateVerification'>,
  account: Account,
  modelId: string | undefined,
  generates: boolean,
  error: unknown,
): void {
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
  if (failure?.reason === 'auth') deps.accounts.validation(account.id, false, account);
}

export async function validateProviderAccount(
  deps: ValidateProviderAccountDeps,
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
    const discovered = await discoverAndProbeAccount(deps, account, modelId, generate, generates, signal);
    modelId = discovered.modelId;
    if (signal?.aborted) throw new CosmewError('CANCELLED');

    deps.accounts.validation(account.id, true, account);
    if (generates && modelId) {
      try {
        deps.accountVerifications.record(deps.verificationKey(account, modelId));
      } catch {
        // Bước thăm dò đã thành công. Việc ghi cache là tùy chọn và lần chạy sau có thể thăm dò lại.
      }
    }
    const validation = generates
      ? 'generation'
      : checksKey
        ? 'authenticated-key-and-model-discovery'
        : 'model-discovery';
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
    recordValidationFailure(deps, account, modelId, generates, error);
    throw error;
  }
}
