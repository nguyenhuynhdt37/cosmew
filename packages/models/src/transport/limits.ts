import {FutrynError, type Usage} from '@cosmew/contracts';

/** Một hạn mức chi tiêu hoặc quota do API provider báo cáo (không bao giờ ước lượng cục bộ). */
export interface ProviderLimitItem {
  label: string;
  kind: 'api-credits';
  /** Mức đã tiêu thụ, theo đơn vị `unit`. */
  used: number | null;
  /** Trần giới hạn theo `unit`; null khi provider báo không giới hạn. */
  limit: number | null;
  remaining: number | null;
  unit: 'USD';
  unlimited: boolean;
}

const num = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

/**
 * OpenRouter `GET /api/v1/key`: `{ data: { usage, limit, limit_remaining, is_free_tier } }`.
 * `usage` và `limit` là tín dụng tính bằng USD; `limit: null` nghĩa là khóa không có trần chi tiêu.
 * Ý nghĩa trường tuân theo tài liệu API công khai của OpenRouter (hành vi live: Needs verification).
 */
export function parseOpenRouterKeyLimits(body: unknown): {items: ProviderLimitItem[]; freeTier: boolean} {
  const data = body && typeof body === 'object' && 'data' in body ? (body as {data: unknown}).data : null;
  if (!data || typeof data !== 'object') throw new FutrynError('PROTOCOL');
  const raw = data as Record<string, unknown>;
  const used = num(raw.usage);
  const limit = num(raw.limit);
  if (used === null) throw new FutrynError('PROTOCOL');
  if (raw.limit !== null && limit === null) throw new FutrynError('PROTOCOL');
  if (raw.limit_remaining !== undefined && raw.limit_remaining !== null && num(raw.limit_remaining) === null)
    throw new FutrynError('PROTOCOL');
  const remaining = num(raw.limit_remaining) ?? (limit !== null && used !== null ? Math.max(0, limit - used) : null);
  return {
    items: [
      {
        label: 'Key credit',
        kind: 'api-credits',
        used,
        limit,
        remaining: limit === null ? null : remaining,
        unit: 'USD',
        unlimited: limit === null,
      },
    ],
    freeTier: raw.is_free_tier === true,
  };
}

type Quota = NonNullable<Usage['quota']>;

/** Giá trị reset của OpenAI là khoảng thời gian kiểu Go như `20ms`, `1s`, `6m0s`, `1h2m3.5s`. */
export function parseDurationMs(value: string): number | null {
  const parts = [...value.trim().matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)];
  if (!parts.length || parts.map(p => p[0]).join('') !== value.trim()) return null;
  const unit: Record<string, number> = {ms: 1, s: 1000, m: 60000, h: 3600000};
  const duration = parts.reduce((total, p) => total + Number(p[1]) * unit[p[2]!]!, 0);
  return Number.isFinite(duration) ? duration : null;
}

/**
 * Các header giới hạn tốc độ kiểu OpenAI (`x-ratelimit-{limit,remaining,reset}-{requests,tokens}`) và
 * Anthropic (`anthropic-ratelimit-{requests,tokens,input-tokens,output-tokens}-{limit,remaining,reset}`)
 * gắn trên phản hồi dưới dạng mục quota. Header thiếu hoặc không nhất quán sẽ bị bỏ qua, không suy đoán.
 */
export function parseRateLimitHeaders(headers: Headers, now = new Date()): Quota {
  const quota: Quota = [];
  const observedAt = now.toISOString();
  const add = (name: string, limitRaw: string | null, remainingRaw: string | null, reset: string | null) => {
    const limit = Number(limitRaw);
    const remaining = Number(remainingRaw);
    if (
      !limitRaw?.trim() ||
      !remainingRaw?.trim() ||
      !Number.isFinite(limit) ||
      !Number.isFinite(remaining) ||
      limit <= 0 ||
      remaining < 0 ||
      remaining > limit
    )
      return;
    quota.push({
      kind: 'rate-limit',
      name,
      usedPercent: Math.round(((limit - remaining) / limit) * 1000) / 10,
      resetAt: reset,
      observedAt,
    });
  };
  for (const kind of ['requests', 'tokens']) {
    const reset = headers.get(`x-ratelimit-reset-${kind}`);
    const ms = reset === null ? null : parseDurationMs(reset);
    add(
      kind,
      headers.get(`x-ratelimit-limit-${kind}`),
      headers.get(`x-ratelimit-remaining-${kind}`),
      ms === null || !Number.isFinite(new Date(now.getTime() + ms).getTime())
        ? null
        : new Date(now.getTime() + ms).toISOString(),
    );
  }
  for (const kind of ['requests', 'tokens', 'input-tokens', 'output-tokens']) {
    const reset = headers.get(`anthropic-ratelimit-${kind}-reset`);
    const at = reset === null ? null : new Date(reset);
    add(
      kind,
      headers.get(`anthropic-ratelimit-${kind}-limit`),
      headers.get(`anthropic-ratelimit-${kind}-remaining`),
      at && !Number.isNaN(at.getTime()) ? at.toISOString() : null,
    );
  }
  // Quan sát upstream 2026-11-22: openai/codex@586bd4b891fab95ad3abf9ff57e38746c63d7499,
  // codex-rs/codex-api/src/rate_limits.rs. Reset là giây Unix; khung cửa sổ do provider báo cáo.
  // Chỉ phân tích header phản hồi; không mặc định tài khoản OAuth luôn có snapshot gói đăng ký.
  for (const window of ['primary', 'secondary']) {
    const prefix = `x-codex-${window}`;
    const usedRaw = headers.get(`${prefix}-used-percent`);
    const usedPercent = usedRaw?.trim() ? Number(usedRaw) : NaN;
    if (!Number.isFinite(usedPercent) || usedPercent < 0) continue;
    const minutesRaw = headers.get(`${prefix}-window-minutes`);
    const minutes = minutesRaw?.trim() ? Number(minutesRaw) : NaN;
    const windowMinutes = Number.isSafeInteger(minutes) && minutes > 0 ? minutes : undefined;
    const resetRaw = headers.get(`${prefix}-reset-at`);
    const seconds = resetRaw?.trim() ? Number(resetRaw) : NaN;
    const reset = Number.isSafeInteger(seconds) && seconds >= 0 ? new Date(seconds * 1000) : null;
    const resetAt = reset && Number.isFinite(reset.getTime()) ? reset.toISOString() : null;
    // Upstream coi số 0 đứng lẻ không kèm window/reset là không có snapshot.
    if (usedPercent === 0 && windowMinutes === undefined && resetAt === null) continue;
    quota.push({
      kind: 'subscription-quota',
      name: `Codex ${window}`,
      usedPercent,
      resetAt,
      observedAt,
      ...(windowMinutes === undefined ? {} : {windowMinutes}),
    });
  }
  return quota;
}
