import {spawn} from 'node:child_process';
import {chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {join} from 'node:path';
import {CosmewError} from '@cosmew/contracts';
import type {LocalVoiceBackendInfo, LocalVoiceWireCallInput, VoiceWireOutput} from '@cosmew/models';
import {computeWavPcm16Rms, transcribeViaWarmWhisperServer} from './voice-whisper-server';

const LOCAL_BINARIES = ['whisper-cli', 'whisper-cpp', 'mlx_whisper'] as const;
const CACHE_TTL_MS = 15_000;
const LOCAL_TRANSCRIBE_TIMEOUT_MS = 120_000;

let cachedProbe: {at: number; customKey: string; info: LocalVoiceBackendInfo & {resolvedPath?: string}} | null = null;

function resolveExecutable(customCommand?: string): {binaryName: string; resolvedPath: string} | null {
  if (customCommand?.trim()) {
    const cmd = customCommand.trim();
    const found = cmd.includes('/') || cmd.includes('\\') ? (existsSync(cmd) ? cmd : null) : Bun.which(cmd);
    if (found) {
      const base = cmd.split(/[\\/]/).pop() || cmd;
      return {binaryName: base, resolvedPath: found};
    }
    return null;
  }
  for (const candidate of LOCAL_BINARIES) {
    const found = Bun.which(candidate);
    if (found) return {binaryName: candidate, resolvedPath: found};
  }
  return null;
}

function resolveWhisperCppModelFile(
  explicitPath?: string,
  env: Record<string, string | undefined> = process.env,
): string | null {
  const candidates = [
    explicitPath?.trim(),
    env.COSMEW_WHISPER_MODEL?.trim(),
    join(homedir(), '.cosmew', 'models', 'ggml-large-v3-turbo-q5_0.bin'),
    join(homedir(), '.cosmew', 'models', 'ggml-large-v3-turbo.bin'),
    join(homedir(), '.cosmew', 'models', 'ggml-base.bin'),
    '/opt/homebrew/share/whisper-cpp/ggml-large-v3-turbo.bin',
    '/opt/homebrew/share/whisper-cpp/for-tests-ggml-tiny.bin',
    '/usr/local/share/whisper-cpp/ggml-large-v3-turbo.bin',
  ].filter((p): p is string => Boolean(p));

  for (const path of candidates) {
    try {
      if (existsSync(path)) return path;
    } catch {
      /* bỏ qua đường dẫn không đọc được */
    }
  }
  return null;
}

/** Dò tìm binary Whisper offline trên máy (`whisper-cli`, `whisper-cpp`, hoặc `mlx_whisper`) có cache ngắn hạn. */
export function detectLocalWhisperBackend(
  options: {customCommand?: string; modelPath?: string; env?: Record<string, string | undefined>} = {},
): LocalVoiceBackendInfo & {resolvedPath?: string} {
  const customKey = `${options.customCommand ?? ''}\0${options.modelPath ?? ''}`;
  const now = Date.now();
  if (cachedProbe && cachedProbe.customKey === customKey && now - cachedProbe.at < CACHE_TTL_MS) {
    return cachedProbe.info;
  }
  const resolved = resolveExecutable(options.customCommand);
  if (!resolved) {
    const info: LocalVoiceBackendInfo = {available: false};
    cachedProbe = {at: now, customKey, info};
    return info;
  }
  const isMlx = resolved.binaryName.includes('mlx');
  if (!isMlx) {
    const modelFile = resolveWhisperCppModelFile(options.modelPath, options.env);
    if (!modelFile) {
      const info: LocalVoiceBackendInfo = {available: false, binaryName: resolved.binaryName};
      cachedProbe = {at: now, customKey, info};
      return info;
    }
  }
  const info = {
    available: true,
    binaryName: resolved.binaryName,
    modelId: 'whisper-large-v3-turbo',
    resolvedPath: resolved.resolvedPath,
  };
  cachedProbe = {at: now, customKey, info};
  return info;
}

function normalizePrimaryLanguage(language?: string): string | undefined {
  if (!language) return undefined;
  const trimmed = language.trim().toLowerCase();
  if (!trimmed || trimmed === 'auto') return undefined;
  const code = trimmed.split('-')[0] ?? '';
  return /^[a-z]{2,3}$/.test(code) ? code : undefined;
}

function mapMlxModelRepo(modelId: string, explicitPath?: string): string {
  if (explicitPath?.trim()) return explicitPath.trim();
  if (modelId.includes('/')) return modelId;
  if (/turbo/i.test(modelId)) return 'mlx-community/whisper-large-v3-turbo';
  return `mlx-community/${modelId}`;
}

/**
 * Chạy phiên âm offline qua `whisper-cli` (`whisper.cpp`) hoặc `mlx_whisper` không dùng shell.
 * Tạo thư mục tạm riêng tư `0700` / tệp WAV `0600` và luôn xóa cưỡng bức trong `finally`.
 */
export async function runLocalWhisperTranscription(
  input: LocalVoiceWireCallInput & {env?: Record<string, string | undefined>},
): Promise<VoiceWireOutput> {
  if (input.signal?.aborted) throw new CosmewError('CANCELLED');
  const resolved = resolveExecutable(input.command);
  if (!resolved) {
    const err = new CosmewError('NOT_FOUND');
    err.message =
      'Local Whisper binary not found. Install whisper-cpp (`brew install whisper-cpp`) or mlx-whisper (`pipx install mlx-whisper`).';
    throw err;
  }

  const isMlx = resolved.binaryName.includes('mlx');
  const modelFile = isMlx ? null : resolveWhisperCppModelFile(input.modelPath, input.env);
  if (!isMlx && !modelFile) {
    const err = new CosmewError('NOT_FOUND');
    err.message =
      'Whisper GGML model file not found. Place ggml-large-v3-turbo-q5_0.bin in ~/.cosmew/models/ or set voice.model_path in ~/.cosmew/config.toml.';
    throw err;
  }

  const lang = normalizePrimaryLanguage(input.request.language);
  const prompt = input.request.vocabularyHint?.trim().slice(0, 400);

  // Ưu tiên dùng warm `whisper-server` giữ model trong RAM/GPU (0 ghi đĩa, ~0.8-1s thay vì cold-spawn 30s).
  if (!isMlx && !input.command?.trim()) {
    const serverBin = Bun.which('whisper-server');
    if (serverBin && modelFile) {
      const text = await transcribeViaWarmWhisperServer({
        serverBin,
        modelFile,
        audio: input.request.audio,
        language: lang,
        prompt,
        signal: input.signal,
      });
      return {text: cleanWhisperArtifacts(text)};
    }
  }

  if (computeWavPcm16Rms(input.request.audio) < 0.004) return {text: ''};

  const tempDir = mkdtempSync(join(tmpdir(), 'cosmew-voice-'));
  try {
    if (process.platform !== 'win32') chmodSync(tempDir, 0o700);
    const wavPath = join(tempDir, 'input.wav');
    writeFileSync(wavPath, input.request.audio, {mode: 0o600});

    const args = isMlx
      ? [
          wavPath,
          '--model',
          mapMlxModelRepo(input.candidate.modelId, input.modelPath),
          '--output-dir',
          tempDir,
          '--output-format',
          'txt',
          ...(lang ? ['--language', lang] : []),
          ...(prompt ? ['--initial-prompt', prompt] : []),
        ]
      : ['-m', modelFile!, '-f', wavPath, '-np', '-nt', '-l', lang ?? 'auto', ...(prompt ? ['--prompt', prompt] : [])];

    const stdout = await new Promise<string>((resolvePromise, rejectPromise) => {
      const child = spawn(resolved.resolvedPath, args, {stdio: ['ignore', 'pipe', 'pipe']});
      let out = '';
      let errOut = '';
      let settled = false;

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        input.signal?.removeEventListener('abort', onAbort);
        fn();
      };

      const onAbort = () => {
        try {
          child.kill('SIGTERM');
        } catch {
          /* tiến trình đã đóng */
        }
        finish(() => rejectPromise(new CosmewError('CANCELLED')));
      };

      const timer = setTimeout(() => {
        try {
          child.kill('SIGTERM');
        } catch {
          /* tiến trình đã đóng */
        }
        finish(() => {
          const err = new CosmewError('TIMEOUT', true);
          err.message = `Local Whisper (${resolved.binaryName}) timed out after ${LOCAL_TRANSCRIBE_TIMEOUT_MS / 1000}s.`;
          rejectPromise(err);
        });
      }, LOCAL_TRANSCRIBE_TIMEOUT_MS);

      if (input.signal) {
        if (input.signal.aborted) {
          onAbort();
          return;
        }
        input.signal.addEventListener('abort', onAbort, {once: true});
      }

      child.stdout.on('data', (chunk: Buffer) => {
        if (out.length < 256 * 1024) out += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk: Buffer) => {
        if (errOut.length < 32 * 1024) errOut += chunk.toString('utf8');
      });
      child.on('error', () => {
        finish(() => {
          const err = new CosmewError('TRANSPORT');
          err.message = `Failed to execute local Whisper binary "${resolved.binaryName}".`;
          rejectPromise(err);
        });
      });
      child.on('close', code => {
        finish(() => {
          if (code !== 0) {
            const err = new CosmewError('PROTOCOL');
            const detail = errOut.trim().split('\n').pop()?.slice(0, 180);
            err.message = detail
              ? `Local Whisper exited with code ${code}: ${detail}`
              : `Local Whisper exited with code ${code}.`;
            rejectPromise(err);
            return;
          }
          resolvePromise(out);
        });
      });
    });

    if (isMlx) {
      const txtPath = join(tempDir, 'input.txt');
      const text = existsSync(txtPath) ? readFileSync(txtPath, 'utf8').trim() : stdout.trim();
      return {text: cleanWhisperArtifacts(text)};
    }
    return {text: cleanWhisperArtifacts(stdout)};
  } finally {
    try {
      rmSync(tempDir, {recursive: true, force: true});
    } catch {
      /* thư mục tạm đã được xóa */
    }
  }
}

const WHISPER_HALLUCINATION_RE =
  /^(?:\((?:silence|blank audio|music|noise)\)|hãy subscribe cho kênh.*|đăng ký kênh.*|cảm ơn các bạn đã (?:theo dõi|xem).*|thanks? for watching\.?|thank you for watching\.?)$/i;

function cleanWhisperArtifacts(raw: string): string {
  const cleaned = raw
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line && !/^\[(?:BLANK_AUDIO|SILENCE|MUSIC|NOISE|INAUDIBLE)\]$/i.test(line))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return WHISPER_HALLUCINATION_RE.test(cleaned) ? '' : cleaned;
}
