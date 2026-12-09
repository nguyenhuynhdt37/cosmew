import {z} from 'zod';
import type {Selection} from './primitives';
export const contextMeasurementSchema = z.strictObject({
  usedTokens: z.number().int().nonnegative().nullable(),
  limitTokens: z.number().int().positive().nullable(),
  source: z.enum(['provider', 'runtime', 'estimate']),
  measuredAt: z.string().datetime(),
});
export type ContextMeasurement = z.infer<typeof contextMeasurementSchema>;
export const CONTEXT_COMPACTION_FRACTION = 0.8;
/** Lower safety floor for `COSMEW_AUTO_COMPACT_PCT` overrides (10%). */
export const AUTO_COMPACT_MIN_FRACTION = 0.1;
/** Upper safety ceiling for `COSMEW_AUTO_COMPACT_PCT` overrides (85%). */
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
 * Effective auto-compaction trigger in tokens for a usable context `window` (single source of
 * truth shared by Core, SDK and TUI; ADR 0183 & ADR 0193). Honors `COSMEW_AUTO_COMPACT_PCT`
 * (clamped to `[10%, 85%]`) and `COSMEW_AUTO_COMPACT_TOKEN_LIMIT` (never exceeding the fraction limit).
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

/** Local estimate of a single prepared model request, with its effective window. */
export const requestContextSchema = z.strictObject({
  estimateTokens: z.number().int().nonnegative(),
  limitTokens: z.number().int().positive(),
  outputReserve: z.number().int().nonnegative(),
  messages: z.number().int().nonnegative(),
  autoCompactThresholdTokens: z.number().int().nonnegative().optional(),
});
export type RequestContext = z.infer<typeof requestContextSchema>;
/** A source-owned snapshot; rate limits are distinct from subscription allowance and credits. */
export const usageQuotaSchema = z.strictObject({
  name: z
    .string()
    .min(1)
    .max(80)
    .regex(/^[a-zA-Z0-9_ .:/-]+$/),
  usedPercent: z.number().nonnegative().finite().nullable(),
  resetAt: z.string().datetime().nullable(),
  observedAt: z.string().datetime(),
  unlimited: z.boolean().optional(),
  kind: z.enum(['rate-limit', 'subscription-quota', 'api-credits']).optional(),
  windowMinutes: z.number().int().positive().optional(),
});
export type UsageQuota = z.infer<typeof usageQuotaSchema>;
const usageCounters = {
  inputTokens: z.number().int().nonnegative().nullable(),
  outputTokens: z.number().int().nonnegative().nullable(),
  costUSD: z.number().nonnegative().finite().nullable(),
  costEstimated: z.boolean().optional(),
  cacheReadTokens: z.number().int().nonnegative().nullable().optional(),
  cacheWriteTokens: z.number().int().nonnegative().nullable().optional(),
  reasoningTokens: z.number().int().nonnegative().nullable().optional(),
  premiumRequests: z.number().nonnegative().finite().nullable().optional(),
  quota: z.array(usageQuotaSchema).max(20).optional(),
  pricingSource: z.string().max(2048).nullable().optional(),
  pricingAt: z.string().datetime().nullable().optional(),
};
export const usageSourceSchema = z.strictObject({
  accountId: z.string().uuid().optional(),
  providerId: z.string().min(1).max(100).optional(),
  modelId: z.string().min(1).max(300).optional(),
  agentId: z.string().uuid().optional(),
  sessionId: z.string().uuid().optional(),
});
export type UsageSource = z.infer<typeof usageSourceSchema>;
/** Flat, exclusive source buckets. Missing identity means unknown, never the current selection. */
export const usageBreakdownSchema = z.strictObject({...usageSourceSchema.shape, ...usageCounters});
export type UsageBreakdown = z.infer<typeof usageBreakdownSchema>;
export const MAX_USAGE_BREAKDOWN = 4096;
export const usageSchema = z.strictObject({
  ...usageCounters,
  breakdown: z.array(usageBreakdownSchema).max(MAX_USAGE_BREAKDOWN).optional(),
  /** Counters are complete, but overflow source buckets were coalesced into unknown provenance. */
  breakdownTruncated: z.boolean().optional(),
});
export type Usage = z.infer<typeof usageSchema>;
/**
 * Why a turn stopped (ADR 0030). `completed`: the model ended with no tool request. `budget_*`: a
 * user-configured work budget ran out and the model gave a final answer without tools.
 * `context_window`: safe compaction could not sufficiently reduce context; tools were withdrawn or the limit was reported.
 * `safety_limit`: an internal safety bound (e.g. a runaway external bridge loop) ended the turn.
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
  /** Durable checkpoint active when the response was sampled. */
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
  /** Null marks a context reset during this turn. Absent denotes no observed response. */
  responseContext: responseContextSchema.nullable().optional(),
  stopReason: turnStopReasonSchema.optional(),
  errorCode: z
    .string()
    .max(64)
    .regex(/^[A-Z_]+$/)
    .optional(),
});
/**
 * Optional user-configured work budget for one turn (ADR 0030). Absent fields mean no limit: Cosmew
 * has no hidden per-turn round or call ceiling. Internal safety bounds are separate and named.
 */
export const turnBudgetSchema = z.strictObject({
  maxSteps: z.number().int().min(1).max(100000).optional(),
  maxToolCalls: z.number().int().min(1).max(100000).optional(),
  maxTokens: z.number().int().min(1).max(1_000_000_000).optional(),
  maxDurationMs: z.number().int().min(1000).max(86_400_000).optional(),
  maxCostUSD: z.number().positive().max(1000).optional(),
});
export type TurnBudget = z.infer<typeof turnBudgetSchema>;
export type TurnReceipt = z.infer<typeof turnReceiptSchema>;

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

const addCounter = (a: number | null | undefined, b: number | null | undefined) =>
  a == null || b == null ? null : a + b;
const hasReportedTokenCounters = (value: Pick<UsageBreakdown, 'inputTokens' | 'outputTokens'>) =>
  value.inputTokens != null && value.outputTokens != null;
const addOptionalCounter = (
  a: number | null | undefined,
  b: number | null | undefined,
  aReported = true,
  bReported = true,
): number | null | undefined => {
  if (a === undefined && b === undefined) return undefined;
  if (a === null || b === null) return null;
  // An omitted token counter means 0 only when that request reported primary token usage;
  // when primary token usage is unknown (null), omitted optional counters remain unknown (null).
  if (a === undefined) return aReported ? b : null;
  if (b === undefined) return bReported ? a : null;
  return a + b;
};
const optionalCounterEntry = <K extends string>(
  key: K,
  a: number | null | undefined,
  b: number | null | undefined,
  aReported = true,
  bReported = true,
) => {
  const sum = addOptionalCounter(a, b, aReported, bReported);
  return sum === undefined ? {} : ({[key]: sum} as Record<K, number | null>);
};
type UsageValue = z.infer<typeof usageSchema>;
const countersOnly = (value: UsageValue): UsageBreakdown => {
  const {breakdown: _breakdown, breakdownTruncated: _truncated, ...counters} = value;
  return counters;
};
const latestQuota = (previous: UsageQuota[] | undefined, next: UsageQuota[] | undefined) => {
  if (!previous) return next;
  if (!next) return previous;
  const snapshots = new Map<string, UsageQuota>();
  for (const snapshot of [...previous, ...next]) {
    const key = JSON.stringify([snapshot.name, snapshot.kind, snapshot.windowMinutes]);
    const existing = snapshots.get(key);
    if (!existing || Date.parse(snapshot.observedAt) >= Date.parse(existing.observedAt)) snapshots.set(key, snapshot);
  }
  return [...snapshots.values()].sort((a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt)).slice(0, 20);
};
const sumCounters = (previous: UsageBreakdown, next: UsageBreakdown): UsageBreakdown => {
  const {cacheReadTokens: _cr, cacheWriteTokens: _cw, reasoningTokens: _rt, premiumRequests: _pr, ...restNext} = next;
  const previousTokenReported = hasReportedTokenCounters(previous);
  const nextTokenReported = hasReportedTokenCounters(next);
  return {
    ...restNext,
    ...(previous.quota || next.quota ? {quota: latestQuota(previous.quota, next.quota)} : {}),
    ...(next.pricingSource === undefined && previous.pricingSource !== undefined
      ? {pricingSource: previous.pricingSource}
      : {}),
    ...(next.pricingAt === undefined && previous.pricingAt !== undefined ? {pricingAt: previous.pricingAt} : {}),
    inputTokens: addCounter(previous.inputTokens, next.inputTokens),
    outputTokens: addCounter(previous.outputTokens, next.outputTokens),
    costUSD: addCounter(previous.costUSD, next.costUSD),
    costEstimated: Boolean(previous.costEstimated || next.costEstimated),
    ...optionalCounterEntry(
      'cacheReadTokens',
      previous.cacheReadTokens,
      next.cacheReadTokens,
      previousTokenReported,
      nextTokenReported,
    ),
    ...optionalCounterEntry(
      'cacheWriteTokens',
      previous.cacheWriteTokens,
      next.cacheWriteTokens,
      previousTokenReported,
      nextTokenReported,
    ),
    ...optionalCounterEntry(
      'reasoningTokens',
      previous.reasoningTokens,
      next.reasoningTokens,
      previousTokenReported,
      nextTokenReported,
    ),
    ...optionalCounterEntry('premiumRequests', previous.premiumRequests, next.premiumRequests),
  };
};
const sourceKey = (source: UsageBreakdown) =>
  JSON.stringify([
    source.accountId,
    source.providerId,
    source.modelId,
    source.agentId,
    source.sessionId,
    source.costUSD == null ? 'unknown' : source.costEstimated ? 'estimated' : 'reported',
  ]);

/** Bind only at a known execution boundary. Existing descendant source identities are retained. */
export function attributeUsage(value: UsageValue, source: UsageSource): UsageValue {
  const buckets = value.breakdown ?? [countersOnly(value)];
  return {...value, breakdown: buckets.map(bucket => ({...source, ...bucket}))};
}

/** Request counters add; usage/completed snapshots of the same response must replace, not add. */
export function combineUsage(previous: UsageValue | null, next: UsageValue): UsageValue {
  if (!previous) return next;
  const total: UsageValue = sumCounters(previous, next);
  // Preserve legacy records as explicitly unknown when they meet attributed usage.
  if (!previous.breakdown && !next.breakdown) return total;
  const buckets = new Map<string, UsageBreakdown>();
  for (const bucket of [
    ...(previous.breakdown ?? [countersOnly(previous)]),
    ...(next.breakdown ?? [countersOnly(next)]),
  ]) {
    const key = sourceKey(bucket);
    const existing = buckets.get(key);
    buckets.set(key, existing ? sumCounters(existing, bucket) : bucket);
  }
  let breakdown = [...buckets.values()];
  let truncated = previous.breakdownTruncated || next.breakdownTruncated;
  if (breakdown.length > MAX_USAGE_BREAKDOWN) {
    const overflow = breakdown.slice(MAX_USAGE_BREAKDOWN - 1);
    const unknown = overflow.reduce((sum, bucket) => sumCounters(sum, bucket));
    const {
      accountId: _account,
      providerId: _provider,
      modelId: _model,
      agentId: _agent,
      sessionId: _session,
      quota: _quota,
      pricingAt: _at,
      pricingSource: _pricing,
      ...counters
    } = unknown;
    breakdown = [...breakdown.slice(0, MAX_USAGE_BREAKDOWN - 1), counters];
    truncated = true;
  }
  // Quota/pricing on a multi-source aggregate would mislabel a child's snapshot as its parent's.
  if (buckets.size > 1) {
    delete total.quota;
    delete total.pricingAt;
    delete total.pricingSource;
  }
  return {...total, breakdown, ...(truncated ? {breakdownTruncated: true} : {})};
}

/** Known cost is a lower bound when unpriced requests keep the aggregate unknown. */
export function knownCostUSD(usage: UsageValue | null | undefined): number {
  return usage?.costUSD ?? usage?.breakdown?.reduce((sum, source) => sum + (source.costUSD ?? 0), 0) ?? 0;
}
