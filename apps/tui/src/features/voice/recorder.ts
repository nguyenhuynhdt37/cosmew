import {spawn} from 'node:child_process';
import {chmodSync, existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {MAX_VOICE_DURATION_MS, VOICE_SILENCE_AUTO_STOP_MS, isValidWavBytes} from '@cosmew/contracts';
import {Audio} from '@opentui/core';
import type {ActiveVoiceRecorder, VoiceCaptureDevice, VoiceRecorderCallbacks} from './types';
import {createVadSegmenter} from './vad-segmenter';
import {computeRmsLevel, downsampleTo16kMono, encodePcm16MonoWav} from './wav-encoder';

const SILENCE_RMS_THRESHOLD = 0.045;

/** Liệt kê danh sách thiết bị thu âm native qua `@opentui/core` (`miniaudio`), an toàn tuyệt đối không văng lỗi. */
export function listVoiceCaptureDevices(): VoiceCaptureDevice[] {
  let audio: Audio | null = null;
  try {
    audio = Audio.create({autoStart: false});
    const list = audio.listCaptureDevices();
    if (!Array.isArray(list)) return [];
    return list.map(item => ({
      index: item.index,
      name: item.name,
      isDefault: Boolean(item.isDefault),
    }));
  } catch {
    return [];
  } finally {
    try {
      audio?.dispose();
    } catch {
      /* bỏ qua lỗi đóng thiết bị */
    }
  }
}

async function startNativeInMemoryRecorder(callbacks: VoiceRecorderCallbacks): Promise<ActiveVoiceRecorder> {
  const audio = Audio.create({autoStart: false});
  try {
    if (callbacks.deviceName) {
      const devices = audio.listCaptureDevices() ?? [];
      const match = devices.find(d => d.name === callbacks.deviceName);
      if (match) audio.selectCaptureDevice(match.index);
    }
    const capture = await audio.openCapture({channels: 1});
    const reader = capture.readable.getReader();
    const vad = callbacks.onSegment
      ? createVadSegmenter({
          sampleRate: capture.sampleRate || 16_000,
          channels: capture.channels || 1,
        })
      : null;
    const chunks: Float32Array[] = [];
    const startedAt = Date.now();
    let lastSpeechAt = startedAt;
    let stopped = false;
    let cancelled = false;

    const cleanup = () => {
      try {
        capture.stop();
      } catch {
        /* đã dừng */
      }
      try {
        capture.dispose();
      } catch {
        /* đã giải phóng */
      }
      try {
        audio.dispose();
      } catch {
        /* đã giải phóng */
      }
    };

    const pump = (async () => {
      try {
        while (!stopped && !cancelled) {
          const {done, value} = await reader.read();
          if (done) break;
          if (value && value.length > 0 && !cancelled) {
            const copy = new Float32Array(value);
            let rms: number;
            let speechActive: boolean;
            if (vad) {
              const res = vad.pushFrame(copy);
              rms = res.displayLevel;
              speechActive = res.isSpeech;
              if (res.segment) callbacks.onSegment?.(res.segment);
            } else {
              chunks.push(copy);
              rms = computeRmsLevel(copy);
              speechActive = rms >= SILENCE_RMS_THRESHOLD;
            }
            callbacks.onLevel?.(rms);
            const now = Date.now();
            if (speechActive) lastSpeechAt = now;
            if (now - lastSpeechAt >= VOICE_SILENCE_AUTO_STOP_MS) {
              callbacks.onSilenceLimit?.();
              break;
            }
            if (now - startedAt >= MAX_VOICE_DURATION_MS) {
              callbacks.onMaxDuration?.();
              break;
            }
          }
        }
      } catch (err) {
        if (!stopped && !cancelled) {
          callbacks.onError?.(err instanceof Error ? err : new Error('Microphone stream interrupted.'));
        }
      } finally {
        try {
          reader.releaseLock();
        } catch {
          /* reader đã đóng */
        }
      }
    })();

    return {
      backend: 'opentui-native',
      async stop(): Promise<Uint8Array | null> {
        stopped = true;
        cleanup();
        await pump;
        if (vad) return vad.flushFinal();
        const pcm = downsampleTo16kMono(chunks, capture.sampleRate || 16_000, capture.channels || 1, 16_000);
        return encodePcm16MonoWav(pcm, 16_000);
      },
      cancel(): void {
        cancelled = true;
        stopped = true;
        vad?.reset();
        chunks.length = 0;
        cleanup();
      },
    };
  } catch (error) {
    try {
      audio.dispose();
    } catch {
      /* giải phóng an toàn */
    }
    throw error;
  }
}

function findCliRecorderCommand(wavPath: string): {bin: string; args: string[]} | null {
  const recBin = Bun.which('rec');
  if (recBin) return {bin: recBin, args: ['-q', '-r', '16000', '-c', '1', '-b', '16', wavPath]};
  if (process.platform === 'linux') {
    const arecordBin = Bun.which('arecord');
    if (arecordBin)
      return {bin: arecordBin, args: ['-q', '-f', 'S16_LE', '-r', '16000', '-c', '1', '-t', 'wav', wavPath]};
  }
  const ffmpegBin = Bun.which('ffmpeg');
  if (ffmpegBin) {
    const inputArgs =
      process.platform === 'darwin'
        ? ['-f', 'avfoundation', '-i', ':0']
        : process.platform === 'win32'
          ? ['-f', 'dshow', '-i', 'audio=default']
          : ['-f', 'pulse', '-i', 'default'];
    return {
      bin: ffmpegBin,
      args: ['-nostdin', '-hide_banner', '-loglevel', 'error', ...inputArgs, '-ac', '1', '-ar', '16000', '-y', wavPath],
    };
  }
  return null;
}

async function startCliFallbackRecorder(callbacks: VoiceRecorderCallbacks): Promise<ActiveVoiceRecorder> {
  const tempDir = mkdtempSync(join(tmpdir(), 'cosmew-mic-'));
  if (process.platform !== 'win32') chmodSync(tempDir, 0o700);
  const wavPath = join(tempDir, 'capture.wav');
  const cli = findCliRecorderCommand(wavPath);
  if (!cli) {
    rmSync(tempDir, {recursive: true, force: true});
    throw new Error(
      'Could not access microphone. Grant Microphone permission to your Terminal app (or install sox/ffmpeg).',
    );
  }

  const child = spawn(cli.bin, cli.args, {stdio: ['ignore', 'ignore', 'pipe']});
  const maxTimer = setTimeout(() => callbacks.onMaxDuration?.(), MAX_VOICE_DURATION_MS);
  const pulseTimer = setInterval(() => callbacks.onLevel?.(0.35), 140);
  let cleaned = false;

  const wipeTemp = () => {
    if (cleaned) return;
    cleaned = true;
    clearTimeout(maxTimer);
    clearInterval(pulseTimer);
    try {
      rmSync(tempDir, {recursive: true, force: true});
    } catch {
      /* đã xóa */
    }
  };

  const exited = new Promise<void>(resolvePromise => {
    child.on('close', () => resolvePromise());
    child.on('error', err => {
      callbacks.onError?.(err);
      resolvePromise();
    });
  });

  return {
    backend: 'cli-fallback',
    async stop(): Promise<Uint8Array> {
      try {
        child.kill('SIGINT');
        await Promise.race([exited, new Promise<void>(r => setTimeout(r, 1500))]);
        try {
          child.kill('SIGTERM');
        } catch {
          /* đã kết thúc */
        }
        if (!existsSync(wavPath)) throw new Error('Audio capture produced no output. Check Microphone permissions.');
        const bytes = new Uint8Array(readFileSync(wavPath));
        if (!isValidWavBytes(bytes)) throw new Error('Recorded audio file is invalid or empty.');
        return bytes;
      } finally {
        wipeTemp();
      }
    },
    cancel(): void {
      try {
        child.kill('SIGTERM');
      } catch {
        /* đã kết thúc */
      }
      wipeTemp();
    },
  };
}

/** Khởi động thu âm microphone ưu tiên `@opentui/core` trong RAM (0 chạm đĩa), tự fallback sang CLI nếu cần. */
export async function startVoiceRecording(callbacks: VoiceRecorderCallbacks): Promise<ActiveVoiceRecorder> {
  try {
    return await startNativeInMemoryRecorder(callbacks);
  } catch {
    return startCliFallbackRecorder(callbacks);
  }
}
