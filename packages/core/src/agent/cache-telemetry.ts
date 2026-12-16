import type {ModelRequest, SampledPromptEvent, Selection, SAMPLED_PROMPT, Usage} from '@cosmew/contracts';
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

type SampleMetadata = NonNullable<SampledPromptEvent[typeof SAMPLED_PROMPT]>;
type CacheReasonCounts = Readonly<
  Partial<Record<CacheInvalidationReason | 'cache_expired' | 'cache_key_changed', number>>
>;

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

/** Chẩn đoán trực tiếp. Chỉ giữ lại request chuẩn hóa gần nhất để so sánh. */
export class CacheTelemetry {
  private previous?: PrefixSnapshot;
  private requestIndex = 0;
  private compactionRevision = 0;
  private readonly completed: CacheRequestTelemetry[] = [];
  private latestSample?: SampleMetadata & {cacheKey: string; sampledAt: number; inputTokens: number};

  lastSample(selection: Selection, cacheKey: string) {
    const sample = this.latestSample;
    if (
      sample?.cacheKey === cacheKey &&
      sample.replay.accountId === selection.accountId &&
      sample.replay.modelId === selection.modelId
    )
      return sample;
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
    this.latestSample =
      metadata && cacheKey && estimate !== undefined
        ? {...metadata, cacheKey, sampledAt, inputTokens: usage.inputTokens ?? estimate}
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
