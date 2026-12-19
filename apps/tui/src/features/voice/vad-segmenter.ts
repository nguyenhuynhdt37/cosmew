import {computeRawRms, computeRmsLevel, downsampleTo16kMono, encodePcm16MonoWav} from './wav-encoder';

export interface VadSegmenterOptions {
  readonly sampleRate: number;
  readonly channels: number;
  readonly preRollMs?: number;
  readonly trailingPadMs?: number;
  readonly minSpeechMs?: number;
  readonly minFinalSpeechMs?: number;
  readonly pauseFlushMs?: number;
  readonly maxSegmentMs?: number;
  readonly splitSearchWindowMs?: number;
  readonly overlapMs?: number;
  readonly minSpeechRms?: number;
}

export interface VadFrameResult {
  readonly rms: number;
  readonly displayLevel: number;
  readonly isSpeech: boolean;
  readonly segment: Uint8Array | null;
}

interface BufferedFrame {
  readonly samples: Float32Array;
  readonly rms: number;
  readonly durationMs: number;
  readonly isSpeech: boolean;
}

const DEFAULT_PRE_ROLL_MS = 220;
const DEFAULT_TRAILING_PAD_MS = 130;
const DEFAULT_MIN_SPEECH_MS = 450;
const DEFAULT_MIN_FINAL_SPEECH_MS = 200;
const DEFAULT_PAUSE_FLUSH_MS = 550;
const DEFAULT_MAX_SEGMENT_MS = 5500;
const DEFAULT_SPLIT_SEARCH_MS = 600;
const DEFAULT_OVERLAP_MS = 0;
const DEFAULT_MIN_SPEECH_RMS = 0.032;
const MIN_SILENCE_RMS = 0.02;
const NOISE_FLOOR_MIN = 0.008;
const NOISE_FLOOR_MAX = 0.045;
const FALLBACK_MIN_PEAK_RMS = 0.026;
const FALLBACK_MAX_MS = 12_000;

function trimHeadToDuration(frames: BufferedFrame[], maxMs: number): number {
  let total = 0;
  for (const f of frames) total += f.durationMs;
  while (frames.length > 1 && total - frames[0]!.durationMs >= maxMs) {
    total -= frames.shift()!.durationMs;
  }
  return total;
}

function takeTailWithinDuration(frames: readonly BufferedFrame[], maxMs: number): BufferedFrame[] {
  const out: BufferedFrame[] = [];
  let acc = 0;
  for (let i = frames.length - 1; i >= 0; i--) {
    const f = frames[i]!;
    out.push(f);
    acc += f.durationMs;
    if (acc >= maxMs) break;
  }
  out.reverse();
  return out;
}

/**
 * Bộ phân đoạn giọng nói thời gian thực (Adaptive Noise-Floor VAD) chạy hoàn toàn trong RAM.
 * - Tự hiệu chỉnh độ ồn nền phòng trong [0.004, 0.035] kèm trễ hysteresis để tránh bật/tắt chập chờn.
 * - Giữ pre-roll ~240ms trước âm đầu tiên để không cắt cụt từ mở đầu.
 * - Cắt cụm câu sạch khi gặp nhịp nghỉ ~520ms, hoặc cắt tại khung năng lượng thấp nhất nếu nói liền mạch >3.2s.
 */
export function createVadSegmenter(options: VadSegmenterOptions) {
  const sampleRate = Math.max(8_000, options.sampleRate || 16_000);
  const channels = Math.max(1, options.channels || 1);
  const preRollMs = options.preRollMs ?? DEFAULT_PRE_ROLL_MS;
  const trailingPadMs = options.trailingPadMs ?? DEFAULT_TRAILING_PAD_MS;
  const minSpeechMs = options.minSpeechMs ?? DEFAULT_MIN_SPEECH_MS;
  const minFinalSpeechMs = options.minFinalSpeechMs ?? DEFAULT_MIN_FINAL_SPEECH_MS;
  const pauseFlushMs = options.pauseFlushMs ?? DEFAULT_PAUSE_FLUSH_MS;
  const maxSegmentMs = options.maxSegmentMs ?? DEFAULT_MAX_SEGMENT_MS;
  const splitSearchWindowMs = options.splitSearchWindowMs ?? DEFAULT_SPLIT_SEARCH_MS;
  const overlapMs = options.overlapMs ?? DEFAULT_OVERLAP_MS;
  const minSpeechRms = options.minSpeechRms ?? DEFAULT_MIN_SPEECH_RMS;

  let noiseFloor = 0.012;
  let inSpeech = false;
  let speechMs = 0;
  let silenceMs = 0;
  let activeTotalMs = 0;
  let activePeakRms = 0;
  let emittedCount = 0;
  let maxObservedRms = 0;

  let preRoll: BufferedFrame[] = [];
  let activeFrames: BufferedFrame[] = [];
  let fallbackFrames: BufferedFrame[] = [];
  let fallbackMs = 0;

  const encodeFrames = (frames: readonly BufferedFrame[]): Uint8Array | null => {
    if (frames.length === 0) return null;
    const chunks = frames.map(f => f.samples);
    const pcm = downsampleTo16kMono(chunks, sampleRate, channels, 16_000);
    if (pcm.length < 160) return null;
    return encodePcm16MonoWav(pcm, 16_000);
  };

  const emitPauseSegment = (): Uint8Array | null => {
    // Giữ lại tối đa trailingPadMs sau khung nói cuối cùng để âm cuối tự nhiên, chuyển phần im lặng dư về preRoll.
    let lastSpeechIdx = activeFrames.length - 1;
    while (lastSpeechIdx >= 0 && !activeFrames[lastSpeechIdx]!.isSpeech) lastSpeechIdx--;
    let endIdx = lastSpeechIdx;
    let padAcc = 0;
    while (endIdx + 1 < activeFrames.length && padAcc < trailingPadMs) {
      endIdx++;
      padAcc += activeFrames[endIdx]!.durationMs;
    }
    const toEmit = activeFrames.slice(0, Math.max(1, endIdx + 1));
    const tail = activeFrames.slice(Math.max(1, endIdx + 1));
    preRoll = takeTailWithinDuration(tail, preRollMs);
    const currentSpeechThreshold = Math.max(minSpeechRms, noiseFloor * 2.5);
    const hasRealSpeech =
      activePeakRms >= currentSpeechThreshold * 1.1 && speechMs / Math.max(1, activeTotalMs) >= 0.25;
    activeFrames = [];
    inSpeech = false;
    speechMs = 0;
    silenceMs = 0;
    activeTotalMs = 0;
    activePeakRms = 0;
    const wav = hasRealSpeech ? encodeFrames(toEmit) : null;
    if (wav) {
      emittedCount++;
      fallbackFrames = [];
      fallbackMs = 0;
    }
    return wav;
  };

  const emitContinuousSplitSegment = (): Uint8Array | null => {
    // Quét splitSearchWindowMs cuối tìm khung có RMS nhỏ nhất (kẽ hở giữa 2 từ) để cắt mượt.
    let windowMs = 0;
    let searchStart = activeFrames.length - 1;
    while (searchStart > 0 && windowMs < splitSearchWindowMs) {
      windowMs += activeFrames[searchStart]!.durationMs;
      searchStart--;
    }
    let cutIdx = activeFrames.length - 1;
    let minRms = Number.POSITIVE_INFINITY;
    for (let i = Math.max(1, searchStart); i < activeFrames.length; i++) {
      if (activeFrames[i]!.rms < minRms) {
        minRms = activeFrames[i]!.rms;
        cutIdx = i;
      }
    }
    const toEmit = activeFrames.slice(0, cutIdx + 1);
    const overlap = overlapMs > 0 ? takeTailWithinDuration(toEmit, overlapMs) : [];
    const remainder = activeFrames.slice(cutIdx + 1);
    const currentSpeechThreshold = Math.max(minSpeechRms, noiseFloor * 2.5);
    const hasRealSpeech =
      activePeakRms >= currentSpeechThreshold * 1.1 && speechMs / Math.max(1, activeTotalMs) >= 0.25;
    activeFrames = [...overlap, ...remainder];
    activeTotalMs = activeFrames.reduce((sum, f) => sum + f.durationMs, 0);
    speechMs = activeFrames.reduce((sum, f) => sum + (f.isSpeech ? f.durationMs : 0), 0);
    activePeakRms = activeFrames.reduce((m, f) => Math.max(m, f.rms), 0);
    silenceMs = 0;
    const wav = hasRealSpeech ? encodeFrames(toEmit) : null;
    if (wav) {
      emittedCount++;
      fallbackFrames = [];
      fallbackMs = 0;
    }
    return wav;
  };

  return {
    pushFrame(samples: Float32Array): VadFrameResult {
      const frameCount = Math.floor(samples.length / channels);
      if (frameCount <= 0) return {rms: 0, displayLevel: 0, isSpeech: false, segment: null};
      const durationMs = (frameCount / sampleRate) * 1000;
      const rms = computeRawRms(samples);
      const displayLevel = computeRmsLevel(samples);
      if (rms > maxObservedRms) maxObservedRms = rms;

      const speechThreshold = Math.max(minSpeechRms, noiseFloor * 2.5);
      const silenceThreshold = Math.max(MIN_SILENCE_RMS, speechThreshold * 0.65);
      const isSpeech = inSpeech ? rms >= silenceThreshold : rms >= speechThreshold;

      const frame: BufferedFrame = {samples, rms, durationMs, isSpeech};

      if (emittedCount === 0) {
        fallbackFrames.push(frame);
        fallbackMs += durationMs;
        if (fallbackMs > FALLBACK_MAX_MS) {
          fallbackMs = trimHeadToDuration(fallbackFrames, FALLBACK_MAX_MS);
        }
      }

      if (!inSpeech) {
        if (!isSpeech) {
          noiseFloor = Math.min(NOISE_FLOOR_MAX, Math.max(NOISE_FLOOR_MIN, noiseFloor * 0.9 + rms * 0.1));
          preRoll.push(frame);
          trimHeadToDuration(preRoll, preRollMs);
          return {rms, displayLevel, isSpeech: false, segment: null};
        }
        inSpeech = true;
        activeFrames = [...preRoll, frame];
        preRoll = [];
        activeTotalMs = activeFrames.reduce((sum, f) => sum + f.durationMs, 0);
        activePeakRms = rms;
        speechMs = durationMs;
        silenceMs = 0;
        return {rms, displayLevel, isSpeech: true, segment: null};
      }

      activeFrames.push(frame);
      activeTotalMs += durationMs;
      if (rms > activePeakRms) activePeakRms = rms;
      if (isSpeech) {
        speechMs += durationMs;
        silenceMs = 0;
      } else {
        silenceMs += durationMs;
        noiseFloor = Math.min(NOISE_FLOOR_MAX, Math.max(NOISE_FLOOR_MIN, noiseFloor * 0.96 + rms * 0.04));
      }

      if (speechMs >= minSpeechMs && silenceMs >= pauseFlushMs) {
        return {rms, displayLevel, isSpeech, segment: emitPauseSegment()};
      }
      if (activeTotalMs >= maxSegmentMs && speechMs >= minSpeechMs) {
        return {rms, displayLevel, isSpeech, segment: emitContinuousSplitSegment()};
      }
      return {rms, displayLevel, isSpeech, segment: null};
    },

    flushFinal(): Uint8Array | null {
      let wav: Uint8Array | null = null;
      const threshold = Math.max(minSpeechRms, noiseFloor * 2.5);
      if (activeFrames.length > 0 && speechMs >= minFinalSpeechMs && activePeakRms >= threshold) {
        wav = encodeFrames(activeFrames);
        if (wav) emittedCount++;
      } else if (emittedCount === 0 && fallbackMs >= minFinalSpeechMs && maxObservedRms >= FALLBACK_MIN_PEAK_RMS) {
        wav = encodeFrames(fallbackFrames);
        if (wav) emittedCount++;
      }
      this.reset();
      return wav;
    },

    emittedCount(): number {
      return emittedCount;
    },

    reset(): void {
      inSpeech = false;
      speechMs = 0;
      silenceMs = 0;
      activeTotalMs = 0;
      activePeakRms = 0;
      preRoll = [];
      activeFrames = [];
      fallbackFrames = [];
      fallbackMs = 0;
    },
  };
}
