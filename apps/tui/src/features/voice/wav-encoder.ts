const WAVEFORM_BARS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'] as const;

/** Tính RMS tuyến tính thô (`0..1`) phục vụ phát hiện giọng nói (VAD) chính xác theo năng lượng vật lý. */
export function computeRawRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSquares = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i]!;
    sumSquares += v * v;
  }
  const rms = Math.sqrt(sumSquares / samples.length);
  return Number.isFinite(rms) ? rms : 0;
}

/** Tính biên độ âm lượng RMS chuẩn hóa về `0..1` (có khuếch đại nhẹ dải giọng nói tự nhiên để vẽ waveform). */
export function computeRmsLevel(samples: Float32Array): number {
  const rms = computeRawRms(samples);
  if (rms <= 0.0005) return 0;
  return Math.min(1, Math.pow(Math.min(1, rms * 6.5), 0.65));
}

/** Kết xuất chuỗi sóng âm Unicode mượt mà (`▁▂▄▆█`) từ lịch sử mức âm lượng gần nhất. */
export function renderWaveformBars(history: readonly number[], barCount = 8): string {
  const count = Math.max(1, barCount);
  const chars: string[] = [];
  const start = Math.max(0, history.length - count);
  const pad = count - (history.length - start);
  for (let i = 0; i < pad; i++) chars.push(WAVEFORM_BARS[0]);
  for (let i = start; i < history.length; i++) {
    const level = Math.max(0, Math.min(1, history[i] ?? 0));
    const idx = Math.min(WAVEFORM_BARS.length - 1, Math.round(level * (WAVEFORM_BARS.length - 1)));
    chars.push(WAVEFORM_BARS[idx]!);
  }
  return chars.join('');
}

/** Trộn đa kênh về mono và lấy mẫu lại tuyến tính về 16kHz PCM 16-bit signed (`Int16Array`). */
export function downsampleTo16kMono(
  chunks: readonly Float32Array[],
  sourceSampleRate: number,
  channels: number,
  targetSampleRate = 16_000,
): Int16Array {
  const ch = Math.max(1, Math.floor(channels));
  let totalInterleaved = 0;
  for (const chunk of chunks) totalInterleaved += chunk.length;
  const totalSourceFrames = Math.floor(totalInterleaved / ch);
  if (totalSourceFrames <= 0) return new Int16Array(0);

  const mono = new Float32Array(totalSourceFrames);
  let frameWrite = 0;
  if (ch === 1) {
    for (const chunk of chunks) {
      mono.set(chunk, frameWrite);
      frameWrite += chunk.length;
    }
  } else {
    let carry: number[] = [];
    for (const chunk of chunks) {
      for (let i = 0; i < chunk.length; i++) {
        carry.push(chunk[i]!);
        if (carry.length === ch) {
          let sum = 0;
          for (let c = 0; c < ch; c++) sum += carry[c]!;
          if (frameWrite < totalSourceFrames) mono[frameWrite++] = sum / ch;
          carry = [];
        }
      }
    }
  }

  const effectiveSourceRate = sourceSampleRate > 0 ? sourceSampleRate : targetSampleRate;
  const ratio = effectiveSourceRate / targetSampleRate;
  const outLength = Math.max(1, Math.round(frameWrite / ratio));
  const pcm = new Int16Array(outLength);

  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio;
    const idx0 = Math.min(frameWrite - 1, Math.floor(pos));
    const idx1 = Math.min(frameWrite - 1, idx0 + 1);
    const frac = pos - idx0;
    const sample = mono[idx0]! * (1 - frac) + mono[idx1]! * frac;
    const clamped = Math.max(-1, Math.min(1, Number.isFinite(sample) ? sample : 0));
    pcm[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
  }
  return pcm;
}

/** Đóng gói PCM 16-bit mono thành buffer RIFF/WAVE hoàn chỉnh ngay trong RAM (0 ghi đĩa). */
export function encodePcm16MonoWav(pcm: Int16Array, sampleRate = 16_000): Uint8Array {
  const dataBytes = pcm.length * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const out = new Uint8Array(buffer);
  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) out[offset + i] = text.charCodeAt(i);
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);

  for (let i = 0; i < pcm.length; i++) {
    view.setInt16(44 + i * 2, pcm[i]!, true);
  }
  return out;
}
