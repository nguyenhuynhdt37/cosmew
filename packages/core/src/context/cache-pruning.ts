import type {Message, PromptCacheEconomics} from '@cosmew/contracts';
import {pruneOldToolOutputs, type PruneToolOutputsResult} from './builder';

const PRUNE_PRESSURE = 0.78;
const CACHE_EXPIRED_MIN_PRESSURE = 0.5;
const CACHE_EXPIRED_PROTECT_TOKENS = 32_000;
const ECONOMICS_MIN_PRESSURE = 0.5;
const ECONOMICS_PROTECT_TOKENS = 20_000;
const MINIMUM_ECONOMICS_SAVINGS = 4_096;

export type PruneTrigger = 'legacy' | 'window_pressure' | 'cache_expired' | 'cache_savings';

export interface CachePrunePolicy {
  economics: PromptCacheEconomics;
  usableWindow: number;
  inputTokens: number;
  previousInputTokens: number;
  elapsedMs: number;
  remainingRounds: number;
  unchangedPrefixTokens: (firstChangedIndex: number) => number;
  archiveId: (message: Message) => string | undefined;
}

/** Plan the mutation first. The caller only installs projections when this policy approves them. */
export function planCachePrune(
  messages: readonly Message[],
  policy?: CachePrunePolicy,
  isPinned?: (message: Message) => boolean,
  archiveId?: CachePrunePolicy['archiveId'],
): (PruneToolOutputsResult & {trigger: PruneTrigger}) | undefined {
  if (!policy) {
    const candidate = pruneOldToolOutputs(messages, {isPinned, archiveId});
    if (!candidate.pruned.size) return;
    return {...candidate, trigger: 'legacy'};
  }
  const windowPressure = policy.inputTokens >= policy.usableWindow * PRUNE_PRESSURE;
  const {readRate, writeRate, ttlMs} = policy.economics;
  const cacheExpired = ttlMs !== undefined && policy.elapsedMs >= ttlMs;
  if (windowPressure) {
    const candidate = pruneOldToolOutputs(messages, {
      protectTokens: 0,
      minimumSavingsTokens: 1,
      archiveId: policy.archiveId,
      isPinned,
    });
    if (!candidate.pruned.size) return;
    return {...candidate, trigger: 'window_pressure'};
  }
  if (cacheExpired) {
    if (policy.inputTokens < policy.usableWindow * CACHE_EXPIRED_MIN_PRESSURE) return;
    const candidate = pruneOldToolOutputs(messages, {
      protectTokens: CACHE_EXPIRED_PROTECT_TOKENS,
      minimumSavingsTokens: MINIMUM_ECONOMICS_SAVINGS,
      archiveId: policy.archiveId,
      isPinned,
    });
    if (!candidate.pruned.size) return;
    return {...candidate, trigger: 'cache_expired'};
  }
  if (policy.inputTokens < policy.usableWindow * ECONOMICS_MIN_PRESSURE) return;
  const candidate = pruneOldToolOutputs(messages, {
    protectTokens: ECONOMICS_PROTECT_TOKENS,
    minimumSavingsTokens: MINIMUM_ECONOMICS_SAVINGS,
    archiveId: policy.archiveId,
    isPinned,
  });
  if (!candidate.pruned.size) return;
  // Treat the previously sampled suffix as warm. Omitting saved tokens from the penalty would
  // assume they all came from that sampled suffix, which need not hold across turns.
  const firstChanged = [...candidate.pruned.keys()].at(-1)!;
  const affectedTokens = Math.max(0, policy.previousInputTokens - policy.unchangedPrefixTokens(firstChanged));
  const penalty = affectedTokens * (writeRate - readRate);
  const savings = candidate.savedTokens * readRate * policy.remainingRounds;
  if (candidate.savedTokens >= MINIMUM_ECONOMICS_SAVINGS && savings > penalty)
    return {...candidate, trigger: 'cache_savings'};
}
