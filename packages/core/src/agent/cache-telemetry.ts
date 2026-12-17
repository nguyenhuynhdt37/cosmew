import type {
  ModelRequest,
  PromptCacheEconomics,
  SampledPromptEvent,
  Selection,
  SAMPLED_PROMPT,
  Usage,
} from '@cosmew/contracts';
import type {PruneTrigger} from '../context/cache-pruning';
import {
  buildPrefixSnapshot,
  diffPrefixSnapshots,
  prefixTotalChars,
  type CacheInvalidationReason,
  type CacheProjection,
  type PrefixSnapshot,
} from './cache-prefix';

export type {CacheInvalidationReason, CacheProjection};
export type CacheObservationState = 'confirmed' | 'unknown' | 'absent';

export const CACHE_PROBE_MIN_TOKENS = 4_096;
export const CACHE_PROBE_MAX_ELAPSED_MS = 4 * 60_000;
export const CACHE_ABSENT_CONSECUTIVE_PROBES = 2;

type SampleMetadata = NonNullable<SampledPromptEvent[typeof SAMPLED_PROMPT]>;
type CacheReasonCounts = Readonly<
  Partial<Record<CacheInvalidationReason | 'cache_expired' | 'cache_key_changed', number>>
>;

interface BindingCacheState {
  readonly accountId: string;
  readonly modelId: string;
  confirmed: boolean;
  explicitEconomics?: PromptCacheEconomics;
  inferredEconomics?: PromptCacheEconomics;
  consecutiveZeroProbes: number;
  lastSample?: {
    cacheKey: string;
    sampledAt: number;
    inputTokens: number;
  };
}

function bindingKeyFor(replay: SampleMetadata['replay']): string {
  const binding = replay.binding;
  if (binding) return `${binding.accountId}\0${binding.modelId}\0${binding.endpointHash}`;
  return `${replay.accountId}\0${replay.modelId}`;
}

function inferCacheEconomics(
  writeTokens: number,
  protocol: NonNullable<SampleMetadata['replay']['binding']>['protocol'] | undefined,
  existing?: PromptCacheEconomics,
): PromptCacheEconomics {
  if (writeTokens > 0) return {readRate: 0.1, writeRate: 1.25, ttlMs: 5 * 60_000};
  if (existing) return existing;
  if (protocol === 'responses' || protocol === 'azure') return {readRate: 0.1, writeRate: 1};
  return {readRate: 0.1, writeRate: 1, ttlMs: 5 * 60_000};
}

export interface CacheRequestPrefix {
  readonly requestIndex: number;
  readonly round: number;
  readonly lcpChars: number;
  /** Kích thước tiền tố đối sánh trước đó, hoặc kích thước hiện tại cho request đầu tiên. */
  readonly totalChars: number;
  readonly lcpRatio: number;
  readonly prefixChanged: boolean;
  readonly invalidationReason: CacheInvalidationReason;
}

export interface CacheRequestTelemetry extends CacheRequestPrefix {
  readonly inputTokens: number | null;
  readonly cacheReadTokens: number | null;
  readonly cacheWriteTokens: number | null;
  readonly uncachedInputTokens: number | null;
  readonly outputTokens: number | null;
  readonly reasoningTokens: number | null;
  readonly estimatedCostUSD: number | null;
  readonly pruning?: {trigger: PruneTrigger; savedTokens: number};
  readonly providerCache?: {ttlMs?: number; keyRouting?: true; expired?: true; keyChanged?: true};
  readonly replayTokens?: number;
  /** Các bộ đếm trên cửa sổ giới hạn hiện tại, gắn kèm mục mở rộng mới nhất của nó. */
  readonly invalidationReasonCounts?: CacheReasonCounts;
}

const MAX_ENTRIES = 256;
const MAX_BINDINGS = 32;

/** Chẩn đoán trực tiếp. Chỉ giữ lại request chuẩn hóa gần nhất để so sánh. */
export class CacheTelemetry {
  private previous?: PrefixSnapshot;
  private requestIndex = 0;
  private compactionRevision = 0;
  private readonly completed: CacheRequestTelemetry[] = [];
  private latestSample?: SampleMetadata & {
    cacheKey: string;
    sampledAt: number;
    inputTokens: number;
    estimate: number;
  };
  /** Trạng thái quan sát KV-cache tích lũy theo binding trong suốt phiên. */
  private readonly bindingStates = new Map<string, BindingCacheState>();

  lastSample(selection: Selection, cacheKey: string) {
    const sample = this.latestSample;
    if (
      sample?.cacheKey === cacheKey &&
      sample.replay.accountId === selection.accountId &&
      sample.replay.modelId === selection.modelId
    )
      return sample;
  }

  private sampleFor(selection: Selection, cacheKey?: string) {
    if (cacheKey !== undefined) return this.lastSample(selection, cacheKey);
    const sample = this.latestSample;
    if (sample && sample.replay.accountId === selection.accountId && sample.replay.modelId === selection.modelId) {
      return sample;
    }
  }

  private findBindingStates(selection: Selection): BindingCacheState[] {
    const latest = this.latestSample;
    if (latest && latest.replay.accountId === selection.accountId && latest.replay.modelId === selection.modelId) {
      const current = this.bindingStates.get(bindingKeyFor(latest.replay));
      if (current) return [current];
    }
    const matches: BindingCacheState[] = [];
    for (const state of this.bindingStates.values()) {
      if (state.accountId === selection.accountId && state.modelId === selection.modelId) matches.push(state);
    }
    return matches;
  }

  cacheState(selection: Selection, cacheKey?: string): CacheObservationState {
    if (this.sampleFor(selection, cacheKey)?.cache) return 'confirmed';
    const states = this.findBindingStates(selection);
    if (!states.length) return 'unknown';
    if (states.some(state => state.confirmed)) return 'confirmed';
    if (states.every(state => state.consecutiveZeroProbes >= CACHE_ABSENT_CONSECUTIVE_PROBES)) return 'absent';
    return 'unknown';
  }

  effectiveEconomics(selection: Selection, cacheKey?: string): PromptCacheEconomics | undefined {
    const explicit = this.sampleFor(selection, cacheKey)?.cache;
    if (explicit) return explicit;
    for (const state of this.findBindingStates(selection)) {
      if (state.confirmed) return state.explicitEconomics ?? state.inferredEconomics;
    }
    return undefined;
  }

  noteAttempt(selection: Selection, cacheKey: string, requestedAt: number): number | undefined {
    const sample = this.lastSample(selection, cacheKey);
    if (!sample) return;
    const previous = sample.sampledAt;
    // Một lần thử bị ngắt vẫn có thể đã làm ấm cache ở phía provider.
    sample.sampledAt = requestedAt;
    return previous;
  }

  markCompacted(): void {
    this.compactionRevision++;
  }

  begin(
    request: Pick<ModelRequest, 'tools' | 'instructions' | 'messages'>,
    round: number,
    projectCount: number,
    projection: CacheProjection = {},
  ): CacheRequestPrefix | undefined {
    const requestIndex = this.requestIndex++;
    try {
      const previous = this.previous;
      const current = buildPrefixSnapshot(request, projectCount, this.compactionRevision, projection, previous);
      this.previous = current;
      if (previous) return {requestIndex, round, ...diffPrefixSnapshots(previous, current)};
      return {
        requestIndex,
        round,
        lcpChars: 0,
        totalChars: prefixTotalChars(current),
        lcpRatio: 0,
        prefixChanged: false,
        invalidationReason: 'initial',
      };
    } catch {
      // Chẩn đoán có thể không khả dụng với request không tuần tự hóa được. Model vẫn xử lý nó bình thường.
      this.previous = undefined;
      return undefined;
    }
  }

  private updateBindingState(
    old: CacheTelemetry['latestSample'],
    prefix: CacheRequestPrefix | undefined,
    usage: Usage,
    metadata: SampleMetadata | undefined,
    cacheKey: string | undefined,
    estimate: number | undefined,
    requestedAt: number | undefined,
    previousSampleAt: number | undefined,
    sampledAt: number,
  ): void {
    const replay = metadata?.replay;
    if (!replay) return;
    const key = bindingKeyFor(replay);
    let state = this.bindingStates.get(key);
    if (!state) {
      state = {
        accountId: replay.accountId,
        modelId: replay.modelId,
        confirmed: false,
        consecutiveZeroProbes: 0,
      };
    }

    const readTokens = usage.cacheReadTokens ?? 0;
    const writeTokens = usage.cacheWriteTokens ?? 0;
    if (metadata.cache !== undefined) {
      state.confirmed = true;
      state.explicitEconomics = metadata.cache;
      state.consecutiveZeroProbes = 0;
    } else if (readTokens > 0 || writeTokens > 0) {
      state.confirmed = true;
      state.consecutiveZeroProbes = 0;
      state.inferredEconomics = inferCacheEconomics(writeTokens, replay.binding?.protocol, state.inferredEconomics);
    } else if (!state.confirmed) {
      const prev = state.lastSample;
      const prevBindingMatches = old !== undefined && bindingKeyFor(old.replay) === key;
      const baseSampledAt = prevBindingMatches && previousSampleAt !== undefined ? previousSampleAt : prev?.sampledAt;
      const elapsedMs = baseSampledAt !== undefined ? (requestedAt ?? sampledAt) - baseSampledAt : undefined;
      const probeEligible =
        prev !== undefined &&
        elapsedMs !== undefined &&
        elapsedMs >= 0 &&
        elapsedMs < CACHE_PROBE_MAX_ELAPSED_MS &&
        cacheKey !== undefined &&
        prev.cacheKey === cacheKey &&
        prefix?.invalidationReason === 'stable_append' &&
        prev.inputTokens >= CACHE_PROBE_MIN_TOKENS;
      if (probeEligible) state.consecutiveZeroProbes++;
    }

    const inputTokens = usage.inputTokens ?? estimate;
    if (cacheKey && inputTokens !== undefined) {
      state.lastSample = {cacheKey, sampledAt: requestedAt ?? sampledAt, inputTokens};
    }
    // Duy trì thứ tự gần nhất và giới hạn kích thước bảng binding trong phiên.
    this.bindingStates.delete(key);
    this.bindingStates.set(key, state);
    if (this.bindingStates.size > MAX_BINDINGS) {
      const oldest = this.bindingStates.keys().next().value;
      if (oldest !== undefined) this.bindingStates.delete(oldest);
    }
  }

  finish(
    prefix: CacheRequestPrefix | undefined,
    usage: Usage,
    observation?: {
      metadata: SampleMetadata | undefined;
      cacheKey: string;
      estimate: number;
      requestedAt: number;
      previousSampleAt?: number;
      projection: CacheProjection;
      providerCache: boolean;
    },
  ): void {
    const old = this.latestSample;
    const {metadata, cacheKey, estimate, requestedAt, previousSampleAt, providerCache, projection} = observation ?? {};
    const sampledAt = Date.now();
    this.updateBindingState(old, prefix, usage, metadata, cacheKey, estimate, requestedAt, previousSampleAt, sampledAt);
    this.latestSample =
      metadata && cacheKey && estimate !== undefined
        ? {...metadata, cacheKey, sampledAt, inputTokens: usage.inputTokens ?? estimate, estimate}
        : undefined;
    if (!prefix) return;
    const {inputTokens, outputTokens, costUSD} = usage;
    const cacheReadTokens = usage.cacheReadTokens ?? null;
    const cacheWriteTokens = usage.cacheWriteTokens ?? null;
    const ttl = metadata?.cache?.ttlMs;
    const sameBinding =
      old?.replay.binding?.endpointHash === metadata?.replay.binding?.endpointHash &&
      old?.replay.accountId === metadata?.replay.accountId &&
      old?.replay.modelId === metadata?.replay.modelId;
    const expired =
      sameBinding &&
      old?.cacheKey === cacheKey &&
      old?.cache?.ttlMs !== undefined &&
      previousSampleAt !== undefined &&
      (requestedAt ?? sampledAt) - previousSampleAt >= old.cache.ttlMs;
    const keyChanged = sameBinding && old?.keyRouting && old.cacheKey !== cacheKey;
    const diagnostic =
      providerCache && (ttl !== undefined || metadata?.keyRouting)
        ? {
            ...(ttl !== undefined ? {ttlMs: ttl} : {}),
            ...(metadata?.keyRouting ? {keyRouting: true as const} : {}),
            ...(expired ? {expired: true as const} : {}),
            ...(keyChanged ? {keyChanged: true as const} : {}),
          }
        : undefined;
    this.completed.push(
      Object.freeze({
        ...prefix,
        inputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        uncachedInputTokens:
          inputTokens === null ? null : Math.max(0, inputTokens - (cacheReadTokens ?? 0) - (cacheWriteTokens ?? 0)),
        outputTokens,
        reasoningTokens: usage.reasoningTokens ?? null,
        estimatedCostUSD: usage.costEstimated === false ? null : costUSD,
        ...(projection?.pruning ? {pruning: projection.pruning} : {}),
        ...(projection?.replayTokens ? {replayTokens: projection.replayTokens} : {}),
        ...(diagnostic ? {providerCache: diagnostic} : {}),
      }),
    );
    if (this.completed.length > MAX_ENTRIES) this.completed.shift();
  }

  entries(): readonly CacheRequestTelemetry[] {
    const entries = this.completed.slice();
    const latest = entries.at(-1);
    if (latest && (latest.providerCache || latest.pruning || latest.replayTokens))
      entries[entries.length - 1] = Object.freeze({
        ...latest,
        invalidationReasonCounts: this.invalidationReasonCounts(),
      });
    return entries;
  }

  invalidationReasonCounts(): CacheReasonCounts {
    const counts: Partial<Record<keyof CacheReasonCounts, number>> = {};
    for (const {invalidationReason: reason, providerCache} of this.completed) {
      counts[reason] = (counts[reason] ?? 0) + 1;
      if (providerCache?.expired) counts.cache_expired = (counts.cache_expired ?? 0) + 1;
      if (providerCache?.keyChanged) counts.cache_key_changed = (counts.cache_key_changed ?? 0) + 1;
    }
    return Object.freeze(counts);
  }
}
