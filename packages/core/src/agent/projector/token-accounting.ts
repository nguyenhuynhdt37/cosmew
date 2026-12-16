import type {ModelRequest, PromptReplayProfile} from '@cosmew/contracts';
import {SAFETY_LIMITS, estimateTokens} from '../turn-types';

/**
 * Quản lý kích thước cửa sổ ngữ cảnh, hiệu chỉnh mức dùng provider qua các vòng, theo dõi replay profile
 * và bộ nhớ đệm ước lượng token cho tool schema cùng hướng dẫn.
 */
export class TokenBudgetAccountant {
  private _replayProfile?: PromptReplayProfile;
  /** Cửa sổ ngữ cảnh khả dụng theo token (cửa sổ model trừ phần đầu ra caller yêu cầu dự trữ). */
  private modelWindow: number | null = null;
  private window = 1;
  private maxOutputTokens: number | undefined;
  /** Số token do provider đo ở vòng trước: tổng input và output của nó tạo thành tiền tố kế tiếp. */
  private lastInput: number | null | undefined;
  private lastOutput: number | null | undefined;
  /** Bằng true ngay khi provider báo có đọc input từ cache trong turn này. */
  private observedCacheRead = false;
  private lastPreparedEstimate: number | undefined;
  private lastSampledEstimate: number | undefined;
  private cachedToolsTokens?: {tools: ModelRequest['tools']; tokens: number};
  private cachedInstructionsTokens?: {instructions: string; tokens: number};

  constructor(maxOutputTokens?: number) {
    this.maxOutputTokens = maxOutputTokens;
  }

  get replayProfile(): PromptReplayProfile | undefined {
    return this._replayProfile;
  }

  setReplayProfile(profile: PromptReplayProfile | undefined): void {
    this._replayProfile = profile;
  }

  get maxOutputTokenLimit(): number | undefined {
    return this.maxOutputTokens;
  }

  get modelWindowSize(): number | null {
    return this.modelWindow;
  }

  get usableWindow(): number {
    return this.window;
  }

  get hasObservedCacheRead(): boolean {
    return this.observedCacheRead;
  }

  /**
   * Tính cửa sổ ngữ cảnh khả dụng sau khi đã biết metadata của model.
   * Chỉ gửi, kẹp theo giới hạn model và dự trữ mức trần caller chỉ định rõ (`--max-output-tokens`).
   */
  initializeLimits(contextLimit: number | null | undefined, outputLimit: number | null | undefined): void {
    this.modelWindow = contextLimit ?? null;
    const effectiveContext = this.modelWindow ?? SAFETY_LIMITS.unknownContextTokens;
    if (this.maxOutputTokens !== undefined && outputLimit) {
      this.maxOutputTokens = Math.min(this.maxOutputTokens, outputLimit);
    }
    this.window = Math.max(1, effectiveContext - (this.maxOutputTokens ?? 0));
  }

  noteMeasuredUsage(
    inputTokens: number | null | undefined,
    outputTokens: number | null | undefined,
    cacheReadTokens?: number | null,
  ): void {
    this.lastInput = inputTokens;
    this.lastOutput = outputTokens;
    if (typeof cacheReadTokens === 'number' && cacheReadTokens > 0) this.observedCacheRead = true;
    this.lastSampledEstimate =
      inputTokens !== null && inputTokens !== undefined && inputTokens > 0 ? this.lastPreparedEstimate : undefined;
  }

  notePreparedEstimate(estimate: number): void {
    this.lastPreparedEstimate = estimate;
  }

  /** Xoá cận đo của vòng trước mỗi khi tiền tố chiếu bị thu gọn (tỉa/compaction/cắt lại/khôi phục fork). */
  resetMeasuredPrefix(): void {
    this.lastInput = undefined;
    this.lastOutput = undefined;
    this.lastSampledEstimate = undefined;
  }

  calibratedMeasure(estimate: number, round: number): number {
    if (round <= 0) return estimate;
    const measured = (this.lastInput ?? 0) + (this.lastOutput ?? 0);
    if (
      this.lastInput !== null &&
      this.lastInput !== undefined &&
      this.lastInput > 0 &&
      this.lastSampledEstimate !== undefined &&
      this.lastSampledEstimate > this.lastInput &&
      estimate >= this.lastSampledEstimate
    ) {
      const rawRatio = this.lastInput / this.lastSampledEstimate;
      if (rawRatio >= 0.4) {
        const ratio = Math.max(0.5, rawRatio);
        const delta = estimate - this.lastSampledEstimate;
        return Math.ceil(measured + delta * ratio);
      }
    }
    return Math.max(estimate, measured);
  }

  estimate(value: unknown): number {
    return estimateTokens(value, this._replayProfile);
  }

  toolsTokenCount(list: ModelRequest['tools']): number {
    if (this.cachedToolsTokens?.tools === list) return this.cachedToolsTokens.tokens;
    const tokens = estimateTokens(list);
    this.cachedToolsTokens = {tools: list, tokens};
    return tokens;
  }

  instructionsTokenCount(text: string): number {
    if (!text) return 0;
    if (this.cachedInstructionsTokens?.instructions === text) return this.cachedInstructionsTokens.tokens;
    const tokens = estimateTokens(text);
    this.cachedInstructionsTokens = {instructions: text, tokens};
    return tokens;
  }
}
