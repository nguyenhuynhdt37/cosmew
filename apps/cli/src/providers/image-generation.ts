import {
  CosmewError,
  selectionSchema,
  type Account,
  type ImageGenerationPort,
  type ImageGenerationRequest,
  type ImageGenerationResult,
  type ImageModelCandidate,
  type ImageModelStatus,
  type Selection,
  type SettingsStore,
} from '@cosmew/contracts';
import {
  ImageGenerationRouter,
  isImageSupportedProvider,
  resolveImageCandidate,
  type ImageCatalogSnapshot,
  type ProviderTransport,
} from '@cosmew/models';
import type {HostConfigStore} from '../config/host-config-store';

export interface ImageGenerationServiceDeps {
  settings: SettingsStore;
  hostConfig: HostConfigStore;
  getFallbackRouting: () => ReturnType<HostConfigStore['load']>['modelRouting'];
  transport: (account: Account) => ProviderTransport;
}

export interface ScopedImageGenerationPort extends ImageGenerationPort {
  status(): ImageModelStatus;
  select(selection: Selection | null): ImageModelStatus;
  resolveRef(modelRef: string, accountRef?: string): Selection;
  selectByRef(modelRef: string, accountRef?: string): ImageModelStatus;
}

export interface ImageGenerationService extends ScopedImageGenerationPort {
  forSession(getActiveAccountId: () => string | null): ScopedImageGenerationPort;
}

function createScopedSettings(settings: SettingsStore, getActiveAccountId?: () => string | null): SettingsStore {
  if (!getActiveAccountId) return settings;
  return {
    read: () => {
      const state = settings.read();
      let sessionAccountId: string | null = null;
      try {
        sessionAccountId = getActiveAccountId();
      } catch {
        sessionAccountId = null;
      }
      if (!sessionAccountId || sessionAccountId === state.activeAccountId) return state;
      const eligible = state.accounts.some(
        a => a.id === sessionAccountId && a.status !== 'logged-out' && a.status !== 'invalid',
      );
      return eligible ? {...state, activeAccountId: sessionAccountId} : state;
    },
    update: change => settings.update(change),
  };
}

function invalidError(code: CosmewError['code'], message: string): CosmewError {
  const err = new CosmewError(code);
  err.message = message;
  return err;
}

function readRouting(deps: ImageGenerationServiceDeps) {
  const fresh = deps.hostConfig.load();
  const routing = fresh.usable ? fresh.modelRouting : deps.getFallbackRouting();
  return {imageModel: routing.imageModel, imageFallback: routing.imageFallback};
}

function applyImageSelection(
  settings: SettingsStore,
  router: ImageGenerationRouter,
  selection: Selection | null,
): ImageModelStatus {
  if (selection === null) {
    settings.update(state => {
      state.imageSelection = null;
    });
    return router.status();
  }

  const parsed = selectionSchema.safeParse(selection);
  if (!parsed.success) {
    throw invalidError('INVALID_INPUT', 'Image model selection requires a valid accountId (UUID) and modelId.');
  }

  // Kiểm tra và lưu trữ trong cùng một giao dịch settings.update() để tránh race condition TOCTOU.
  settings.update(next => {
    const account = next.accounts.find(item => item.id === parsed.data.accountId);
    if (!account) {
      throw invalidError('NOT_FOUND', `Image account "${parsed.data.accountId}" was not found.`);
    }
    if (account.status === 'logged-out' || account.status === 'invalid') {
      throw invalidError(
        'AUTH',
        `Account "${account.alias}" is ${account.status} and cannot be selected for image generation.`,
      );
    }
    const provider = next.providers.find(item => item.id === account.providerId);
    if (!provider) {
      throw invalidError('NOT_FOUND', `Provider "${account.providerId}" for account "${account.alias}" was not found.`);
    }
    if (!isImageSupportedProvider(provider)) {
      throw invalidError(
        'UNSUPPORTED',
        `Provider "${provider.name}" (${provider.protocol}) does not support image generation.`,
      );
    }
    next.imageSelection = {accountId: account.id, modelId: parsed.data.modelId};
  });
  return router.status();
}

function resolveImageRef(
  deps: ImageGenerationServiceDeps,
  store: SettingsStore,
  modelRef: string,
  accountRef?: string,
): Selection {
  const trimmedModel = modelRef.trim();
  if (!trimmedModel) {
    throw invalidError('INVALID_INPUT', 'Image model reference must not be empty.');
  }
  const trimmedAccount = accountRef?.trim() || undefined;
  const state = store.read();
  const routing = readRouting(deps);
  const snapshot: ImageCatalogSnapshot = {
    providers: state.providers,
    accounts: state.accounts,
    catalogs: state.catalogs,
    activeAccountId: state.activeAccountId,
    pinned: state.imageSelection ?? null,
    configuredModel: routing.imageModel ?? null,
  };
  const resolved = resolveImageCandidate(snapshot, {model: trimmedModel, account: trimmedAccount});
  if (!resolved) {
    throw invalidError('NOT_FOUND', `Image model "${trimmedModel}" was not found on any signed-in account.`);
  }
  return {accountId: resolved.candidate.accountId, modelId: resolved.candidate.modelId};
}

function buildScopedPort(
  deps: ImageGenerationServiceDeps,
  getActiveAccountId?: () => string | null,
): ScopedImageGenerationPort {
  const store = createScopedSettings(deps.settings, getActiveAccountId);
  const router = new ImageGenerationRouter({
    store,
    transport: deps.transport,
    routing: () => readRouting(deps),
  });
  const select = (selection: Selection | null): ImageModelStatus =>
    applyImageSelection(deps.settings, router, selection);
  const resolveRef = (modelRef: string, accountRef?: string): Selection =>
    resolveImageRef(deps, store, modelRef, accountRef);
  return {
    preview: (request?: Pick<ImageGenerationRequest, 'model' | 'account'>) => router.preview(request),
    listCandidates: (): readonly ImageModelCandidate[] => router.listCandidates(),
    generate: (request: ImageGenerationRequest, signal?: AbortSignal): Promise<ImageGenerationResult> =>
      router.generate(request, signal),
    status: (): ImageModelStatus => router.status(),
    select,
    resolveRef,
    selectByRef: (modelRef: string, accountRef?: string): ImageModelStatus => select(resolveRef(modelRef, accountRef)),
  };
}

/** Dịch vụ tạo ảnh đa tài khoản vận hành trên settings trực tiếp, `[model_routing]` của host và transport của provider. */
export function createImageGenerationService(deps: ImageGenerationServiceDeps): ImageGenerationService {
  const root = buildScopedPort(deps);
  return {
    ...root,
    forSession: (getActiveAccountId: () => string | null) => buildScopedPort(deps, getActiveAccountId),
  };
}
