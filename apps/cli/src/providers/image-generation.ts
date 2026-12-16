import {
  FutrynError,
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
  resolveImageCandidate,
  type ImageCatalogSnapshot,
  type ProviderTransport,
} from '@cosmew/models';
import type {HostConfigStore} from '../config/host-config-store';

const UNSUPPORTED_IMAGE_PROTOCOLS = new Set(['anthropic', 'bedrock', 'vertex-anthropic']);

export interface ImageGenerationServiceDeps {
  settings: SettingsStore;
  hostConfig: HostConfigStore;
  getFallbackRouting: () => ReturnType<HostConfigStore['load']>['modelRouting'];
  transport: (account: Account) => ProviderTransport;
}

export interface ScopedImageGenerationPort extends ImageGenerationPort {
  status(): ImageModelStatus;
  select(selection: Selection | null): ImageModelStatus;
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
      const eligible = state.accounts.some(a => a.id === sessionAccountId && a.status !== 'logged-out');
      return eligible ? {...state, activeAccountId: sessionAccountId} : state;
    },
    update: change => settings.update(change),
  };
}

function invalidError(code: FutrynError['code'], message: string): FutrynError {
  const err = new FutrynError(code);
  err.message = message;
  return err;
}

/** Multi-account image generation service backed by live settings, host `[model_routing]`, and provider transports. */
export function createImageGenerationService(deps: ImageGenerationServiceDeps): ImageGenerationService {
  const readRouting = () => {
    const fresh = deps.hostConfig.load();
    const routing = fresh.usable ? fresh.modelRouting : deps.getFallbackRouting();
    return {imageModel: routing.imageModel, imageFallback: routing.imageFallback};
  };

  const buildScopedPort = (getActiveAccountId?: () => string | null): ScopedImageGenerationPort => {
    const store = createScopedSettings(deps.settings, getActiveAccountId);
    const router = new ImageGenerationRouter({
      store,
      transport: deps.transport,
      routing: readRouting,
    });

    const select = (selection: Selection | null): ImageModelStatus => {
      if (selection === null) {
        deps.settings.update(state => {
          state.imageSelection = null;
        });
        return router.status();
      }

      const parsed = selectionSchema.safeParse(selection);
      if (!parsed.success) {
        throw invalidError('INVALID_INPUT', 'Image model selection requires a valid accountId (UUID) and modelId.');
      }

      const state = deps.settings.read();
      const account = state.accounts.find(item => item.id === parsed.data.accountId);
      if (!account) {
        throw invalidError('NOT_FOUND', `Image account "${parsed.data.accountId}" was not found.`);
      }
      if (account.status === 'logged-out' || account.status === 'invalid') {
        throw invalidError(
          'AUTH',
          `Account "${account.alias}" is ${account.status} and cannot be selected for image generation.`,
        );
      }

      const provider = state.providers.find(item => item.id === account.providerId);
      if (!provider) {
        throw invalidError(
          'NOT_FOUND',
          `Provider "${account.providerId}" for account "${account.alias}" was not found.`,
        );
      }
      if (UNSUPPORTED_IMAGE_PROTOCOLS.has(provider.protocol)) {
        throw invalidError(
          'UNSUPPORTED',
          `Provider "${provider.name}" (${provider.protocol}) does not support image generation.`,
        );
      }

      deps.settings.update(next => {
        next.imageSelection = {accountId: account.id, modelId: parsed.data.modelId};
      });
      return router.status();
    };

    const selectByRef = (modelRef: string, accountRef?: string): ImageModelStatus => {
      const trimmedModel = modelRef.trim();
      if (!trimmedModel) {
        throw invalidError('INVALID_INPUT', 'Image model reference must not be empty.');
      }
      const trimmedAccount = accountRef?.trim() || undefined;
      const state = store.read();
      const routing = readRouting();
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
      return select({accountId: resolved.candidate.accountId, modelId: resolved.candidate.modelId});
    };

    return {
      preview: (request?: Pick<ImageGenerationRequest, 'model' | 'account'>) => router.preview(request),
      listCandidates: (): readonly ImageModelCandidate[] => router.listCandidates(),
      generate: (request: ImageGenerationRequest, signal?: AbortSignal): Promise<ImageGenerationResult> =>
        router.generate(request, signal),
      status: (): ImageModelStatus => router.status(),
      select,
      selectByRef,
    };
  };

  const root = buildScopedPort();
  return {
    ...root,
    forSession: (getActiveAccountId: () => string | null) => buildScopedPort(getActiveAccountId),
  };
}
