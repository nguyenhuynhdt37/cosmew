import {
  CosmewError,
  DEFAULT_VOICE_PREFERENCES,
  ProviderBillingError,
  type VoiceModelCandidate,
  type VoiceStatus,
  type VoiceTranscriptionRequest,
  type VoiceTranscriptionResult,
} from '@cosmew/contracts';
import {normalizeError} from '../transport/errors';
import {discoverVoiceCandidates, resolveVoiceCandidate} from './catalog';
import type {
  DedicatedVoiceEndpointInput,
  ResolvedVoiceCandidate,
  VoiceCatalogSnapshot,
  VoiceTranscriptionRouterOptions,
  VoiceWireOutput,
} from './types';
import {invokeDedicatedVoiceWire, invokeVoiceAccountWire} from './wire';

function formatCandidateLabel(candidate: VoiceModelCandidate): string {
  return `${candidate.accountAlias} (${candidate.providerId}/${candidate.modelId})`;
}

function formatTranscriptionFailure(
  error: CosmewError,
  candidate: VoiceModelCandidate,
  candidates: readonly VoiceModelCandidate[],
  attemptedCount: number,
): CosmewError {
  const label = formatCandidateLabel(candidate);
  const alternatives = candidates
    .filter(item => item.id !== candidate.id)
    .slice(0, 3)
    .map(formatCandidateLabel);
  const hint =
    alternatives.length > 0
      ? ` Other available voice models: ${alternatives.join(', ')}. Switch with /voice.`
      : ' Use /voice or /voice setup to configure a voice transcription provider.';
  const prefix =
    attemptedCount > 1
      ? `Voice transcription failed after trying ${attemptedCount} candidates; last failed on ${label}: `
      : `Voice transcription failed on ${label}: `;
  const wrapped =
    error instanceof ProviderBillingError
      ? new ProviderBillingError(error.providerHint)
      : new CosmewError(error.code, error.retryable, error.retryAfterMs);
  wrapped.message = `${prefix}${error.message}${hint}`;
  return wrapped;
}

function buildVoiceAttemptQueue(
  resolved: ResolvedVoiceCandidate,
  candidates: readonly VoiceModelCandidate[],
  fallbackEnabled: boolean,
): VoiceModelCandidate[] {
  if (!fallbackEnabled || resolved.source === 'explicit') return [resolved.candidate];
  return [resolved.candidate, ...candidates.filter(c => c.id !== resolved.candidate.id)];
}

/** Bộ định tuyến phiên âm giọng nói đa tài khoản, hỗ trợ Dedicated Voice API và Offline Whisper CLI (ADR 0203). */
export class VoiceTranscriptionRouter {
  constructor(private readonly options: VoiceTranscriptionRouterOptions) {}

  private snapshot(): {
    catalog: VoiceCatalogSnapshot;
    dedicated: DedicatedVoiceEndpointInput | null;
    fallbackEnabled: boolean;
  } {
    const settings = this.options.store.read();
    const routing = this.options.routing?.();
    const dedicated = this.options.readDedicated?.() ?? null;
    const pinnedFromPrefs = this.options.readPinned?.() ?? null;
    const pinned =
      pinnedFromPrefs ??
      (settings.voiceSelection ? {kind: 'account' as const, selection: settings.voiceSelection} : null);
    const localBackend = this.options.readLocalBackend?.() ?? null;
    return {
      catalog: {
        providers: settings.providers,
        accounts: settings.accounts,
        catalogs: settings.catalogs,
        activeAccountId: settings.activeAccountId,
        pinned,
        configuredModel: routing?.voiceModel ?? null,
        dedicated: dedicated?.status ?? null,
        localBackend,
      },
      dedicated,
      fallbackEnabled: routing?.voiceFallback ?? false,
    };
  }

  listCandidates(): readonly VoiceModelCandidate[] {
    return discoverVoiceCandidates(this.snapshot().catalog);
  }

  status(notice?: string): VoiceStatus {
    const {catalog, dedicated, fallbackEnabled} = this.snapshot();
    const candidates = discoverVoiceCandidates(catalog);
    const preferences = this.options.readPreferences?.() ?? {...DEFAULT_VOICE_PREFERENCES};
    const localAvailable = Boolean(catalog.localBackend?.available);
    const missingLocalNotice =
      dedicated?.status.enabled && dedicated.status.wire === 'local-cli' && !localAvailable
        ? 'Local Offline Whisper CLI is enabled, but whisper-cli / mlx_whisper is not installed (run `brew install whisper-cpp`); routing to available signed-in voice models instead.'
        : undefined;
    const combinedNotice = [notice, missingLocalNotice].filter(Boolean).join(' ') || undefined;
    return {
      preferences,
      dedicated: dedicated?.status ?? null,
      pinned: catalog.pinned,
      configuredModel: catalog.configuredModel ?? null,
      fallbackEnabled,
      resolved: resolveVoiceCandidate(catalog, undefined, candidates),
      candidates,
      localAvailable,
      ...(combinedNotice ? {notice: combinedNotice} : {}),
    };
  }

  private async invokeSingle(
    candidate: VoiceModelCandidate,
    catalog: VoiceCatalogSnapshot,
    dedicated: DedicatedVoiceEndpointInput | null,
    request: VoiceTranscriptionRequest,
    signal?: AbortSignal,
  ): Promise<VoiceWireOutput> {
    if (candidate.kind === 'dedicated') {
      if (!dedicated) throw new CosmewError('NOT_FOUND');
      if (candidate.wire === 'local-cli') {
        if (!this.options.invokeLocalWire) throw new CosmewError('UNSUPPORTED');
        return this.options.invokeLocalWire({candidate, request, signal});
      }
      const invoker = this.options.invokeDedicatedWire ?? invokeDedicatedVoiceWire;
      return invoker({
        dedicated,
        candidate,
        request,
        fetchImpl: this.options.fetchImpl,
        sanitizeErrorText: this.options.sanitizeErrorText,
        signal,
      });
    }
    if (candidate.kind === 'local') {
      if (!this.options.invokeLocalWire) throw new CosmewError('UNSUPPORTED');
      return this.options.invokeLocalWire({candidate, request, signal});
    }
    const account = catalog.accounts.find(a => a.id === candidate.accountId);
    if (!account || account.status === 'logged-out' || account.status === 'invalid') {
      throw new CosmewError('POLICY');
    }
    const invoker = this.options.invokeAccountWire ?? invokeVoiceAccountWire;
    return invoker({
      transport: this.options.transport(account),
      candidate,
      request,
      signal,
    });
  }

  async transcribe(request: VoiceTranscriptionRequest, signal?: AbortSignal): Promise<VoiceTranscriptionResult> {
    if (signal?.aborted) throw new CosmewError('CANCELLED');
    const {catalog, dedicated, fallbackEnabled} = this.snapshot();
    const candidates = discoverVoiceCandidates(catalog);
    const resolved = resolveVoiceCandidate(catalog, request, candidates);
    if (!resolved) {
      const err = new CosmewError('NOT_FOUND');
      err.message =
        'No voice transcription model is available. Configure a dedicated Voice API via /voice setup, sign in to OpenAI or Google Gemini, or install whisper-cli locally.';
      throw err;
    }

    const preferences = this.options.readPreferences?.() ?? DEFAULT_VOICE_PREFERENCES;
    const effectiveRequest: VoiceTranscriptionRequest = {
      ...request,
      language: request.language ?? preferences.language,
    };

    const queue = buildVoiceAttemptQueue(resolved, candidates, fallbackEnabled);
    let lastError: CosmewError | undefined;
    let lastCandidate = resolved.candidate;
    let attempted = 0;

    for (const candidate of queue) {
      if (signal?.aborted) throw new CosmewError('CANCELLED');
      attempted++;
      lastCandidate = candidate;
      const startedAt = performance.now();
      try {
        const output = await this.invokeSingle(candidate, catalog, dedicated, effectiveRequest, signal);
        const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
        const source =
          candidate.id === resolved.candidate.id
            ? resolved.source
            : candidate.kind === 'local'
              ? 'local-offline'
              : 'priority-ranked';
        return {
          text: output.text,
          ...(output.language ? {language: output.language} : {}),
          ...(output.durationMs !== undefined ? {durationMs: output.durationMs} : {}),
          latencyMs,
          candidate,
          source,
        };
      } catch (error) {
        if (signal?.aborted) throw new CosmewError('CANCELLED');
        lastError =
          error instanceof CosmewError ? error : normalizeError(error, signal, this.options.sanitizeErrorText);
        if (lastError.code === 'CANCELLED') throw lastError;
      }
    }

    throw formatTranscriptionFailure(
      lastError ?? new CosmewError('TRANSPORT', true),
      lastCandidate,
      candidates,
      attempted,
    );
  }
}
