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

export interface CachePressureOnlyPolicy {
  readonly pressureOnly: true;
  usableWindow: number;
  inputTokens: number;
  archiveId: CachePrunePolicy['archiveId'];
}

function pruneForWindowPressure(
  messages: readonly Message[],
  archiveId: CachePrunePolicy['archiveId'],
  isPinned?: (message: Message) => boolean,
): (PruneToolOutputsResult & {trigger: PruneTrigger}) | undefined {
  const candidate = pruneOldToolOutputs(messages, {
    protectTokens: 0,
    minimumSavingsTokens: 1,
    archiveId,
    isPinned,
  });
  if (!candidate.pruned.size) return;
  return {...candidate, trigger: 'window_pressure'};
}

/** Lập kế hoạch biến đổi trước; caller chỉ gắn bản chiếu khi policy này chấp thuận. */
export function planCachePrune(
  messages: readonly Message[],
  policy?: CachePrunePolicy | CachePressureOnlyPolicy,
  isPinned?: (message: Message) => boolean,
  archiveId?: CachePrunePolicy['archiveId'],
): (PruneToolOutputsResult & {trigger: PruneTrigger}) | undefined {
  if (!policy) {
    const candidate = pruneOldToolOutputs(messages, {isPinned, archiveId});
    if (!candidate.pruned.size) return;
    return {...candidate, trigger: 'legacy'};
  }
  const windowPressure = policy.inputTokens >= policy.usableWindow * PRUNE_PRESSURE;
  if ('pressureOnly' in policy) {
    return windowPressure ? pruneForWindowPressure(messages, policy.archiveId, isPinned) : undefined;
  }
  const {readRate, writeRate, ttlMs} = policy.economics;
  const cacheExpired = ttlMs !== undefined && policy.elapsedMs >= ttlMs;
  if (windowPressure) return pruneForWindowPressure(messages, policy.archiveId, isPinned);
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
  // Coi hậu tố vừa lấy mẫu trước đó là đang nóng. Bỏ token tiết kiệm khỏi phần phạt đồng nghĩa
  // giả định toàn bộ chúng nằm trong hậu tố đó, điều không chắc đúng qua nhiều turn.
  let firstChanged = Infinity;
  for (const index of candidate.pruned.keys()) {
    if (index < firstChanged) firstChanged = index;
  }
  const affectedTokens = Math.max(0, policy.previousInputTokens - policy.unchangedPrefixTokens(firstChanged));
  const penalty = affectedTokens * (writeRate - readRate);
  const savings = candidate.savedTokens * readRate * policy.remainingRounds;
  if (candidate.savedTokens >= MINIMUM_ECONOMICS_SAVINGS && savings > penalty)
    return {...candidate, trigger: 'cache_savings'};
}
