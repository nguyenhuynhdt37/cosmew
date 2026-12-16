import {z} from 'zod';

/** Snapshot thuộc quyền nguồn cấp; giới hạn tốc độ tách biệt khỏi hạn mức gói đăng ký và credit. */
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

/** Các nhóm nguồn phẳng, tách biệt. Thiếu định danh nghĩa là chưa rõ, không bao giờ gán cho lựa chọn hiện tại. */
export const usageBreakdownSchema = z.strictObject({...usageSourceSchema.shape, ...usageCounters});
export type UsageBreakdown = z.infer<typeof usageBreakdownSchema>;

export const MAX_USAGE_BREAKDOWN = 4096;

export const usageSchema = z.strictObject({
  ...usageCounters,
  breakdown: z.array(usageBreakdownSchema).max(MAX_USAGE_BREAKDOWN).optional(),
  /** Các bộ đếm đầy đủ, nhưng các nhóm nguồn vượt tràn đã được gom về nguồn gốc chưa rõ. */
  breakdownTruncated: z.boolean().optional(),
});
export type Usage = z.infer<typeof usageSchema>;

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
  // Bộ đếm token bị bỏ qua chỉ có nghĩa là 0 khi request đó có báo mức dùng token chính;
  // khi mức dùng token chính chưa rõ (null), các bộ đếm tùy chọn bị bỏ qua vẫn giữ chưa rõ (null).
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

/** Chỉ gắn kết tại ranh giới thực thi đã biết. Định danh nguồn hiện có của các nhánh con được giữ nguyên. */
export function attributeUsage(value: UsageValue, source: UsageSource): UsageValue {
  const buckets = value.breakdown ?? [countersOnly(value)];
  return {...value, breakdown: buckets.map(bucket => ({...source, ...bucket}))};
}

/** Bộ đếm request cộng dồn; các snapshot usage/completed của cùng một phản hồi phải thay thế, không cộng. */
export function combineUsage(previous: UsageValue | null, next: UsageValue): UsageValue {
  if (!previous) return next;
  const total: UsageValue = sumCounters(previous, next);
  // Giữ nguyên các bản ghi cũ là chưa rõ tường minh khi gặp dữ liệu mức dùng đã gắn nguồn.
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
  // Hạn mức/đơn giá trên tổng hợp đa nguồn sẽ gắn nhầm snapshot của nhánh con thành của cha.
  if (buckets.size > 1) {
    delete total.quota;
    delete total.pricingAt;
    delete total.pricingSource;
  }
  return {...total, breakdown, ...(truncated ? {breakdownTruncated: true} : {})};
}

/** Chi phí đã biết là cận dưới khi các request chưa có đơn giá khiến tổng hợp vẫn ở trạng thái chưa rõ. */
export function knownCostUSD(usage: UsageValue | null | undefined): number {
  return usage?.costUSD ?? usage?.breakdown?.reduce((sum, source) => sum + (source.costUSD ?? 0), 0) ?? 0;
}
