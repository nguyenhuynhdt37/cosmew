/**
 * Giá trị mặc định luồng model chuyển từ Codex (openai/codex `75fc67e8`, `model-provider-info/src/lib.rs`,
 * `codex-client/src/retry.rs`, `async-utils/src/backoff.rs`; ADR 0036). Giống Codex, Cosmew không đặt
 * trần byte cho phản hồi, văn bản hay đối số tool call, và không gửi giới hạn output token
 * trừ khi người dùng yêu cầu (Anthropic bắt buộc có `max_tokens` trong API nên sẽ lấy giới hạn của model).
 */
export const GENERATION_LIMITS = {
  /** DEFAULT_STREAM_IDLE_TIMEOUT_MS: khoảng thời gian im lặng tối đa cho phép khi chờ hoặc đọc phản hồi. */
  streamIdleTimeoutMs: 300_000,
  /** DEFAULT_STREAM_MAX_RETRIES: số lần gọi lại khi luồng streaming bị đứt hoặc thất bại. */
  streamMaxRetries: 5,
  /** DEFAULT_REQUEST_MAX_RETRIES: số lần thử lại khi yêu cầu HTTP gặp lỗi 5xx hoặc lỗi truyền tải trước lúc streaming. */
  requestMaxRetries: 4,
  /** backoff(): khởi điểm 200 ms tăng gấp đôi sau mỗi lần thử lại, kèm độ nhiễu ±10%. */
  retryBaseDelayMs: 200,
  /** Giá trị `max_tokens` cho Anthropic khi chưa rõ giới hạn đầu ra của model (API bắt buộc phải truyền). */
  anthropicFallbackOutputTokens: 32_000,
} as const;

/** Hàm backoff(attempt) của Codex: lần thử 0 và 1 chờ độ trễ gốc rồi nhân đôi dần; hệ số jitter 0.9–1.1. */
export function codexBackoffMs(attempt: number, random: () => number = Math.random): number {
  const base = GENERATION_LIMITS.retryBaseDelayMs * 2 ** Math.max(0, attempt - 1);
  return Math.floor(base * (0.9 + random() * 0.2));
}
