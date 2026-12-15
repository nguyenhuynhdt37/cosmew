import {FutrynError, type Usage} from '@cosmew/contracts';
import {assembleHandoff, modelSnapshot, modelSnapshotMessages, retainRecentUserMessages} from './compaction/handoff';
import {
  resolveDistinctCompactionTarget,
  summarizeWithModel,
  type CompactionModelTarget,
  type SummarizeWithModelInput,
  type SummaryResult,
} from './compaction/model-summarizer';
import {
  AUTO_COMPACT_FRACTION,
  AUTO_COMPACT_MAX_FRACTION,
  AUTO_COMPACT_MIN_FRACTION,
  COMPACTION_PROMPT,
  COMPACT_RECENT_ROUND_MAX_TOKENS,
  COMPACT_USER_MESSAGE_MAX_TOKENS,
  SUMMARY_PREFIX,
  autoCompactThreshold,
  isCompactionCancelled,
  isTransientCompactionError,
  retainedUserBudget,
} from './compaction/thresholds';

export {
  AUTO_COMPACT_FRACTION,
  AUTO_COMPACT_MAX_FRACTION,
  AUTO_COMPACT_MIN_FRACTION,
  COMPACTION_PROMPT,
  COMPACT_RECENT_ROUND_MAX_TOKENS,
  COMPACT_USER_MESSAGE_MAX_TOKENS,
  SUMMARY_PREFIX,
  assembleHandoff,
  autoCompactThreshold,
  isTransientCompactionError,
  modelSnapshot,
  modelSnapshotMessages,
  resolveDistinctCompactionTarget,
  retainRecentUserMessages,
  retainedUserBudget,
  summarizeWithModel,
  type CompactionModelTarget,
  type SummarizeWithModelInput,
  type SummaryResult,
};

/**
 * Run compaction summarization via an optional distinct routed model (ADR 0188), without sharing
 * the primary model's KV-cache prefix or reasoning effort. Any non-cancellation failure on the
 * routed model falls back immediately to the session's primary model.
 */
export async function summarizeWithCompactionRouting(
  input: Omit<SummarizeWithModelInput, 'onUsage'> & {
    providerId?: string;
    routedTarget?: CompactionModelTarget;
    runAttempt?: (input: SummarizeWithModelInput, providerId?: string) => Promise<SummaryResult>;
    onTargetUsage?: (usage: Usage, target: Pick<CompactionModelTarget, 'selection' | 'providerId'>) => void;
  },
): Promise<SummaryResult> {
  const {providerId, routedTarget, runAttempt = summarizeWithModel, onTargetUsage, ...primary} = input;
  const attempt = (request: SummarizeWithModelInput, provider?: string) =>
    runAttempt(
      {
        ...request,
        onUsage: usage => onTargetUsage?.(usage, {selection: request.selection, providerId: provider}),
      },
      provider,
    );
  if (
    routedTarget &&
    (routedTarget.selection.accountId !== primary.selection.accountId ||
      routedTarget.selection.modelId !== primary.selection.modelId)
  ) {
    const routedWindow =
      routedTarget.info?.contextLimit && routedTarget.info.contextLimit > 0
        ? routedTarget.info.contextLimit
        : primary.window;
    const routedOutputLimit =
      routedTarget.info?.outputLimit && routedTarget.info.outputLimit > 0 ? routedTarget.info.outputLimit : undefined;
    try {
      return await attempt(
        {
          model: routedTarget.model,
          selection: routedTarget.selection,
          visible: primary.visible,
          instructions: primary.instructions,
          additionalInstructions: primary.additionalInstructions,
          preserveEvidence: primary.preserveEvidence,
          disallowHistoryOmission: routedWindow < primary.window,
          window: routedWindow,
          outputLimit: routedOutputLimit,
          maxEstimatedCostUSD: primary.maxEstimatedCostUSD,
          signal: primary.signal,
          sleep: primary.sleep,
          maxTransientRetries: 0,
        },
        routedTarget.providerId,
      );
    } catch (error) {
      if (isCompactionCancelled(error, primary.signal) || (error instanceof FutrynError && error.code === 'STORAGE'))
        throw error;
      // Routed compaction model failed or lacked window capacity; fall back cleanly to the primary model.
    }
  }
  return await attempt(primary, providerId);
}
