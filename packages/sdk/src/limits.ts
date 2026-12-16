import type {Usage} from '@cosmew/contracts';

/** Một hạn mức hiển thị cho người dùng: theo phần trăm (gói đăng ký) hoặc theo số tiền (credit API). */
export interface LimitItem {
  label: string;
  /** Snapshot cũ không có nguồn gốc giữ trạng thái chưa rõ; xác thực không phải bằng chứng hạn mức. */
  kind?: 'rate-limit' | 'subscription-quota' | 'api-credits' | 'unknown';
  windowMinutes?: number;
  observedAt?: string;
  source?: 'live' | 'last-turn';
  /** Phạm vi model yêu cầu cho các header rate-limit trong phản hồi, khi xác định được. */
  modelId?: string;
  usedPercent?: number | null;
  used?: number | null;
  limit?: number | null;
  remaining?: number | null;
  unit?: 'USD' | '%';
  resetAt?: string | null;
  unlimited?: boolean;
}

/**
 * Hạn mức cho một tài khoản đã kết nối.
 *  - live:        vừa lấy trực tiếp từ API của provider
 *  - last-turn:   snapshot gói do runtime đăng ký báo về trong phản hồi gần nhất
 *  - unavailable: provider này không cung cấp API số dư hay hạn mức cho Cosmew
 */
export interface AccountLimits {
  accountId: string;
  alias: string;
  providerId: string;
  providerName: string;
  source: 'live' | 'last-turn' | 'mixed' | 'unavailable';
  status?: 'available' | 'unsupported' | 'unavailable' | 'error';
  /** Snapshot cũ hơn mốc reset đã báo hoặc làm mới thất bại; không bao giờ đồng nghĩa mức dùng bằng 0. */
  stale?: boolean;
  observedAt: string | null;
  items: LimitItem[];
  note?: string;
  /** Mã lỗi đã redact khi truy vấn hạn mức trực tiếp thất bại. */
  error?: string;
  /** Đang có truy vấn hạn mức trực tiếp cho tài khoản này. */
  checking?: boolean;
}

/**
 * Hạn mức trực tiếp mà composition root có thể truy vấn. Trả về null đồng bộ khi provider không có
 * API này, để UI báo ngay thay vì hiển thị trạng thái chờ kiểm tra.
 */
export type FetchAccountLimits = (
  account: import('@cosmew/contracts').Account,
  signal?: AbortSignal,
) => Promise<{items: LimitItem[]; note?: string}> | null;

/** Chuyển đổi snapshot hạn mức runtime (gói đăng ký) thành các mục hiển thị. */
export function quotaItems(quota: NonNullable<Usage['quota']>): LimitItem[] {
  return quota.map(q => ({
    label: q.name,
    kind: q.kind ?? 'unknown',
    source: 'last-turn' as const,
    observedAt: q.observedAt,
    ...(q.windowMinutes === undefined ? {} : {windowMinutes: q.windowMinutes}),
    usedPercent: q.usedPercent,
    resetAt: q.resetAt,
    unlimited: q.unlimited ?? false,
    unit: '%' as const,
  }));
}
