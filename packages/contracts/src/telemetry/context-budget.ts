import {z} from 'zod';
import type {Selection} from '../core/primitives';
import {usageSchema} from './usage';

export const contextMeasurementSchema = z.strictObject({
  usedTokens: z.number().int().nonnegative().nullable(),
  limitTokens: z.number().int().positive().nullable(),
  source: z.enum(['provider', 'runtime', 'estimate']),
  measuredAt: z.string().datetime(),
});
export type ContextMeasurement = z.infer<typeof contextMeasurementSchema>;

export const CONTEXT_COMPACTION_FRACTION = 0.8;
/** Mức sàn an toàn dưới cho giá trị ghi đè `COSMEW_AUTO_COMPACT_PCT` (10%). */
export const AUTO_COMPACT_MIN_FRACTION = 0.1;
/** Mức trần an toàn trên cho giá trị ghi đè `COSMEW_AUTO_COMPACT_PCT` (85%). */
export const AUTO_COMPACT_MAX_FRACTION = 0.85;

function parseAutoCompactFraction(env: Readonly<Record<string, string | undefined>>): number {
  const raw = env.COSMEW_AUTO_COMPACT_PCT?.trim();
  if (!raw) return CONTEXT_COMPACTION_FRACTION;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return CONTEXT_COMPACTION_FRACTION;
  const normalized = parsed > 1 ? parsed / 100 : parsed;
  return Math.min(AUTO_COMPACT_MAX_FRACTION, Math.max(AUTO_COMPACT_MIN_FRACTION, normalized));
}

function parseAutoCompactTokenLimit(env: Readonly<Record<string, string | undefined>>): number | undefined {
  const raw = env.COSMEW_AUTO_COMPACT_TOKEN_LIMIT?.trim();
  if (!raw) return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return Math.floor(parsed);
}

/**
 * Ngưỡng kích hoạt auto-compaction hiệu dụng theo token cho `window` ngữ cảnh khả dụng (nguồn chân lý
 * duy nhất dùng chung bởi Core, SDK và TUI; ADR 0183 & ADR 0193). Tuân theo `COSMEW_AUTO_COMPACT_PCT`
 * (kẹp trong `[10%, 85%]`) và `COSMEW_AUTO_COMPACT_TOKEN_LIMIT` (không bao giờ vượt ngưỡng theo tỷ lệ).
 */
export function effectiveAutoCompactThreshold(
  window: number,
  env: Readonly<Record<string, string | undefined>> = typeof process !== 'undefined' ? process.env : {},
): number {
  if (!Number.isFinite(window) || window <= 0) return 0;
  const fractionLimit = Math.floor(window * parseAutoCompactFraction(env));
  const tokenLimit = parseAutoCompactTokenLimit(env);
  return tokenLimit !== undefined ? Math.min(fractionLimit, tokenLimit) : fractionLimit;
}

/** Ước lượng cục bộ cho một request model đã chuẩn bị, kèm cửa sổ hiệu dụng của nó. */
export const requestContextSchema = z.strictObject({
  estimateTokens: z.number().int().nonnegative(),
  limitTokens: z.number().int().positive(),
  outputReserve: z.number().int().nonnegative(),
  messages: z.number().int().nonnegative(),
  autoCompactThresholdTokens: z.number().int().nonnegative().optional(),
});
export type RequestContext = z.infer<typeof requestContextSchema>;

/**
 * Lý do turn dừng (ADR 0030). `completed`: model kết thúc không gọi tool. `budget_*`: hết ngân sách
 * công việc do người dùng cấu hình và model trả lời cuối không dùng tool.
 * `context_window`: compaction an toàn không giảm đủ ngữ cảnh; tool bị rút lại hoặc báo giới hạn.
 * `safety_limit`: ngưỡng an toàn nội bộ (vd vòng lặp bridge bên ngoài mất kiểm soát) dừng turn.
 */
export const turnStopReasonSchema = z.enum([
  'completed',
  'cancelled',
  'failed',
  'budget_steps',
  'budget_tool_calls',
  'budget_tokens',
  'budget_time',
  'budget_cost',
  'context_window',
  'safety_limit',
  'stalled',
]);
export type TurnStopReason = z.infer<typeof turnStopReasonSchema>;

export const responseContextSchema = z.strictObject({
  usedTokens: z.number().int().nonnegative(),
  modelLimitTokens: z.number().int().positive().nullable(),
  /** Checkpoint bền vững đang hoạt động tại thời điểm lấy mẫu phản hồi. */
  checkpoint: z.strictObject({createdAt: z.string().datetime(), sourceHash: z.string().min(1)}).optional(),
});
export type ResponseContext = z.infer<typeof responseContextSchema>;

export const turnReceiptSchema = z.strictObject({
  kind: z.enum(['agent', 'user-shell']).optional(),
  requestId: z.string().uuid(),
  accountId: z.string().uuid(),
  modelId: z.string().min(1).max(300),
  startedAt: z.string().datetime(),
  finishedAt: z.string().datetime().nullable(),
  outcome: z.enum(['pending', 'completed', 'cancelled', 'failed', 'interrupted']),
  usage: usageSchema.nullable(),
  context: contextMeasurementSchema.nullable(),
  /** Null đánh dấu ngữ cảnh được đặt lại trong turn này. Vắng mặt nghĩa là chưa quan sát thấy phản hồi nào. */
  responseContext: responseContextSchema.nullable().optional(),
  stopReason: turnStopReasonSchema.optional(),
  errorCode: z
    .string()
    .max(64)
    .regex(/^[A-Z_]+$/)
    .optional(),
});
export type TurnReceipt = z.infer<typeof turnReceiptSchema>;

/**
 * Ngân sách công việc tùy chọn do người dùng cấu hình cho một turn (ADR 0030). Trường bỏ trống là không giới hạn:
 * Cosmew không có trần vòng hay trần lời gọi ngầm. Các ngưỡng an toàn nội bộ tách biệt và có tên riêng.
 */
export const turnBudgetSchema = z.strictObject({
  maxSteps: z.number().int().min(1).max(100000).optional(),
  maxToolCalls: z.number().int().min(1).max(100000).optional(),
  maxTokens: z.number().int().min(1).max(1_000_000_000).optional(),
  maxDurationMs: z.number().int().min(1000).max(86_400_000).optional(),
  maxCostUSD: z.number().positive().max(1000).optional(),
});
export type TurnBudget = z.infer<typeof turnBudgetSchema>;

export const tokenOptimizationVerdictSchema = z.enum(['idle', 'healthy', 'watch', 'over-optimized']);
export type TokenOptimizationVerdict = z.infer<typeof tokenOptimizationVerdictSchema>;

export const tokenOptimizationAuditSchema = z.strictObject({
  verdict: tokenOptimizationVerdictSchema,
  grossSavedTokens: z.number().int().nonnegative(),
  grossSavedBytes: z.number().int().nonnegative(),
  historyCompactionSavedTokens: z.number().int().nonnegative(),
  readElisionSavedTokens: z.number().int().nonnegative(),
  outputFoldingSavedTokens: z.number().int().nonnegative(),
  prunedSavedTokens: z.number().int().nonnegative(),
  truncationSavedTokens: z.number().int().nonnegative(),
  compactedMessages: z.number().int().nonnegative(),
  foldedOutputs: z.number().int().nonnegative(),
  elidedReads: z.number().int().nonnegative(),
  prunedOutputs: z.number().int().nonnegative(),
  archiveRetrievals: z.number().int().nonnegative(),
  archiveRetrievedTokens: z.number().int().nonnegative(),
  rereadsAfterCompaction: z.number().int().nonnegative(),
  rereadTokens: z.number().int().nonnegative(),
  refetchTokens: z.number().int().nonnegative(),
  netSavedTokens: z.number().int(),
  reasons: z.array(z.string().max(300)).max(8),
});
export type TokenOptimizationAudit = z.infer<typeof tokenOptimizationAuditSchema>;

export const EMPTY_TOKEN_OPTIMIZATION_AUDIT: TokenOptimizationAudit = Object.freeze({
  verdict: 'idle',
  grossSavedTokens: 0,
  grossSavedBytes: 0,
  historyCompactionSavedTokens: 0,
  readElisionSavedTokens: 0,
  outputFoldingSavedTokens: 0,
  prunedSavedTokens: 0,
  truncationSavedTokens: 0,
  compactedMessages: 0,
  foldedOutputs: 0,
  elidedReads: 0,
  prunedOutputs: 0,
  archiveRetrievals: 0,
  archiveRetrievedTokens: 0,
  rereadsAfterCompaction: 0,
  rereadTokens: 0,
  refetchTokens: 0,
  netSavedTokens: 0,
  reasons: [],
});

export interface SessionUsage {
  selection: Selection;
  turns: TurnReceipt[];
  historicalTurns: number;
}

export interface SessionInterventionStats {
  rejected: number;
  cancelled: number;
  reverted: number;
}
