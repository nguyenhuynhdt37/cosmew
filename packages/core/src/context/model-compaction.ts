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
 * Chạy tóm tắt compaction qua một model định tuyến riêng tuỳ chọn (ADR 0188), không dùng chung
 * tiền tố KV-cache hay mức reasoning effort của model chính. Mọi lỗi không phải huỷ trên model
 * định tuyến sẽ fallback ngay về model chính của session.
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
      // Model compaction định tuyến bị lỗi hoặc thiếu cửa sổ ngữ cảnh; fallback sạch về model chính.
    }
  }
  return await attempt(primary, providerId);
}
