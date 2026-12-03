import type {Message, PromptCacheEconomics} from '@cosmew/contracts';
import {pruneOldToolOutputs, type PruneToolOutputsResult} from './builder';

const PRUNE_PRESSURE = 0.73;
const MINIMUM_ECONOMICS_SAVINGS = 512;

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
): (PruneToolOutputsResult & {trigger: PruneTrigger}) | undefined {
  const candidate = policy
    ? pruneOldToolOutputs(messages, {protectTokens: 0, minimumSavingsTokens: 1, archiveId: policy.archiveId, isPinned})
    : pruneOldToolOutputs(messages, {isPinned});
  if (!candidate.pruned.size) return;
  if (!policy) return {...candidate, trigger: 'legacy'};
  if (policy.inputTokens >= policy.usableWindow * PRUNE_PRESSURE) return {...candidate, trigger: 'window_pressure'};
  const {readRate, writeRate, ttlMs} = policy.economics;
  if (ttlMs !== undefined && policy.elapsedMs >= ttlMs) return {...candidate, trigger: 'cache_expired'};
  // Treat the previously sampled suffix as warm. Omitting saved tokens from the penalty would
  // assume they all came from that sampled suffix, which need not hold across turns.
  const firstChanged = [...candidate.pruned.keys()].at(-1)!;
  const affectedTokens = Math.max(0, policy.previousInputTokens - policy.unchangedPrefixTokens(firstChanged));
  const penalty = affectedTokens * (writeRate - readRate);
  const savings = candidate.savedTokens * readRate * policy.remainingRounds;
  if (candidate.savedTokens >= MINIMUM_ECONOMICS_SAVINGS && savings > penalty)
    return {...candidate, trigger: 'cache_savings'};
}
