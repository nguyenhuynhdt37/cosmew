import type {ModelInfo, Usage} from '@cosmew/contracts';

type UsageCounts = Partial<
  Pick<Usage, 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens' | 'reasoningTokens'>
>;

/** Input includes cache buckets. Output already includes reasoning. */
export function estimateUsageCost(usage: UsageCounts, pricing: ModelInfo['pricing']): number | null {
  const {inputTokens, outputTokens, cacheReadTokens = 0, cacheWriteTokens = 0} = usage;
  if (!pricing || inputTokens == null || outputTokens == null || cacheReadTokens == null || cacheWriteTokens == null)
    return null;
  const {inputPerMillion, outputPerMillion, cacheReadPerMillion, cacheWritePerMillion} = pricing;
  const uncached = inputTokens - cacheReadTokens - cacheWriteTokens;
  if (
    uncached < 0 ||
    (cacheReadTokens > 0 && cacheReadPerMillion == null) ||
    (cacheWriteTokens > 0 && cacheWritePerMillion == null)
  )
    return null;
  const cost =
    (uncached * inputPerMillion +
      cacheReadTokens * (cacheReadPerMillion ?? 0) +
      cacheWriteTokens * (cacheWritePerMillion ?? 0) +
      outputTokens * outputPerMillion) /
    1_000_000;
  return Number.isFinite(cost) ? cost : null;
}
