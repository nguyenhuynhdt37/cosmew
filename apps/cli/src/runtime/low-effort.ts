import {CosmewError, type ModelInfo} from '@cosmew/contracts';

const LOW_EFFORT_PRIORITY = ['minimal', 'low', 'medium'] as const;

/** Chọn mức reasoning effort thấp nhất mà metadata model công bố tường minh cho các lời gọi phụ trợ. */
export function resolveLowReasoningEffort(info: ModelInfo | undefined): string | undefined {
  if (info?.capabilities.reasoning !== 'supported') return undefined;
  const efforts = info.reasoningEfforts ?? info.reasoningOptions?.efforts;
  if (!efforts?.length) return undefined;
  if (info.reasoningOptions?.toggle === true && efforts.includes('none')) return 'none';
  return LOW_EFFORT_PRIORITY.find(level => efforts.includes(level));
}

/** Tính trần maxOutputTokens an toàn cho các lời gọi phụ trợ (goal/hook evaluator, tiêu đề phiên). */
export function resolveAuxiliaryMaxOutputTokens(
  info: ModelInfo | undefined,
  budgets: {reasoning: number; nonReasoning: number},
): number {
  const desired = info?.capabilities.reasoning === 'supported' ? budgets.reasoning : budgets.nonReasoning;
  let maxOutputTokens = Math.min(desired, info?.outputLimit ?? desired);
  if (info?.contextLimit && maxOutputTokens >= info.contextLimit) {
    maxOutputTokens = Math.max(1, Math.min(maxOutputTokens, Math.floor(info.contextLimit / 4)));
  }
  return maxOutputTokens;
}

/** Kiểm tra lỗi từ chối cấu hình effort trước khi có output để tự động fallback bỏ reasoningEffort. */
export function isEffortFallbackError(error: unknown, signal?: AbortSignal): boolean {
  return (
    !signal?.aborted && error instanceof CosmewError && (error.code === 'UNSUPPORTED' || error.code === 'INVALID_INPUT')
  );
}

/** Nhận diện lỗi hủy chủ động từ người dùng/AbortSignal để không fallback sang model khác. */
export function isAuxiliaryAbortError(error: unknown, signal?: AbortSignal): boolean {
  return Boolean(
    signal?.aborted ||
    (error instanceof CosmewError && error.code === 'CANCELLED') ||
    (error instanceof Error && error.name === 'AbortError'),
  );
}
