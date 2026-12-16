import {
  CosmewError,
  ProviderBillingError,
  type ImageGenerationPort,
  type ImageGenerationRequest,
  type ImageGenerationResult,
  type ImageModelCandidate,
  type ImageModelStatus,
} from '@cosmew/contracts';
import {normalizeError} from '../transport/errors';
import {discoverImageCandidates, resolveImageCandidate} from './catalog';
import type {ImageCatalogSnapshot, ImageGenerationRouterOptions, ResolvedImageCandidate} from './types';
import {invokeImageWire} from './wire';

function formatCandidateLabel(candidate: ImageModelCandidate): string {
  return `${candidate.accountAlias} (${candidate.providerId}/${candidate.modelId})`;
}

function formatGenerationFailure(
  error: CosmewError,
  candidate: ImageModelCandidate,
  candidates: readonly ImageModelCandidate[],
  attemptedCount: number,
): CosmewError {
  const label = formatCandidateLabel(candidate);
  const alternatives = candidates
    .filter(item => !(item.accountId === candidate.accountId && item.modelId === candidate.modelId))
    .slice(0, 3)
    .map(formatCandidateLabel);
  const hint =
    alternatives.length > 0
      ? ` Other available image models: ${alternatives.join(', ')}. Switch with /image-model.`
      : ' Use /image-model to inspect or configure another image model.';
  const prefix =
    attemptedCount > 1
      ? `Image generation failed after trying ${attemptedCount} candidates; last failed on ${label}: `
      : `Image generation failed on ${label}: `;
  const wrapped =
    error instanceof ProviderBillingError
      ? new ProviderBillingError(error.providerHint)
      : new CosmewError(error.code, error.retryable, error.retryAfterMs);
  wrapped.message = `${prefix}${error.message}${hint}`;
  return wrapped;
}

function buildAttemptQueue(
  resolved: ResolvedImageCandidate,
  candidates: readonly ImageModelCandidate[],
  fallbackEnabled: boolean,
): ImageModelCandidate[] {
  if (!fallbackEnabled || resolved.source === 'explicit') return [resolved.candidate];
  return [
    resolved.candidate,
    ...candidates.filter(
      c => !(c.accountId === resolved.candidate.accountId && c.modelId === resolved.candidate.modelId),
    ),
  ];
}

/** Bộ định tuyến tạo ảnh đa tài khoản triển khai cơ chế phân giải ưu tiên 4 tầng theo ADR 0200. */
export class ImageGenerationRouter implements ImageGenerationPort {
  constructor(private readonly options: ImageGenerationRouterOptions) {}

  private snapshot(): {catalog: ImageCatalogSnapshot; fallbackEnabled: boolean} {
    const settings = this.options.store.read();
    const routing = this.options.routing?.();
    const configuredModel = routing?.imageModel ?? this.options.configuredModel ?? null;
    const fallbackEnabled = routing?.imageFallback ?? this.options.fallbackEnabled ?? false;
    return {
      catalog: {
        providers: settings.providers,
        accounts: settings.accounts,
        catalogs: settings.catalogs,
        activeAccountId: settings.activeAccountId,
        pinned: settings.imageSelection ?? null,
        configuredModel,
      },
      fallbackEnabled,
    };
  }

  listCandidates(): readonly ImageModelCandidate[] {
    return discoverImageCandidates(this.snapshot().catalog);
  }

  preview(request?: Pick<ImageGenerationRequest, 'model' | 'account'>): ResolvedImageCandidate | null {
    const {catalog} = this.snapshot();
    try {
      return resolveImageCandidate(catalog, request);
    } catch {
      return null;
    }
  }

  status(): ImageModelStatus {
    const {catalog, fallbackEnabled} = this.snapshot();
    const candidates = discoverImageCandidates(catalog);
    return {
      pinned: catalog.pinned,
      configuredModel: catalog.configuredModel ?? null,
      fallbackEnabled,
      resolved: resolveImageCandidate(catalog, undefined, candidates),
      candidates,
    };
  }

  async generate(request: ImageGenerationRequest, signal?: AbortSignal): Promise<ImageGenerationResult> {
    if (!request.prompt?.trim()) {
      const err = new CosmewError('INVALID_INPUT');
      err.message = 'Image generation prompt must not be empty.';
      throw err;
    }
    if (signal?.aborted) throw new CosmewError('CANCELLED');

    const {catalog, fallbackEnabled} = this.snapshot();
    const candidates = discoverImageCandidates(catalog);
    const resolved = resolveImageCandidate(catalog, request, candidates);
    if (!resolved) {
      const err = new CosmewError('NOT_FOUND');
      err.message =
        'No signed-in account with image generation support is available. Sign in to Google Gemini, OpenAI, OpenRouter, xAI, or configure a gateway image model, then run /image-model.';
      throw err;
    }

    const queue = buildAttemptQueue(resolved, candidates, fallbackEnabled);
    const invoker = this.options.invokeWire ?? invokeImageWire;
    const accountsById = new Map(catalog.accounts.map(account => [account.id, account]));
    let lastError: CosmewError | undefined;
    let lastCandidate = resolved.candidate;
    let attempted = 0;

    for (const candidate of queue) {
      if (signal?.aborted) throw new CosmewError('CANCELLED');
      attempted++;
      lastCandidate = candidate;
      const account = accountsById.get(candidate.accountId);
      if (!account || account.status === 'logged-out' || account.status === 'invalid') {
        lastError = new CosmewError('POLICY');
        continue;
      }
      try {
        const transport = this.options.transport(account);
        const output = await invoker({transport, candidate, request, signal});
        return {
          bytes: output.bytes,
          mimeType: output.mimeType,
          candidate,
          source: attempted === 1 ? resolved.source : 'priority-ranked',
          ...(output.revisedPrompt ? {revisedPrompt: output.revisedPrompt} : {}),
        };
      } catch (error) {
        const normalized = error instanceof CosmewError ? error : normalizeError(error, signal);
        if (normalized.code === 'CANCELLED' || signal?.aborted) throw normalized;
        lastError = normalized;
      }
    }

    throw formatGenerationFailure(lastError ?? new CosmewError('PROTOCOL'), lastCandidate, candidates, attempted);
  }
}
