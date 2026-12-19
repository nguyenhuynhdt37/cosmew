import {spawn, type ChildProcess} from 'node:child_process';
import {createServer} from 'node:net';
import {CosmewError} from '@cosmew/contracts';
import {encodeMultipartFormData} from '@cosmew/models';

const SERVER_BOOT_TIMEOUT_MS = 20_000;
const SERVER_REQUEST_TIMEOUT_MS = 60_000;
const SERVER_IDLE_SHUTDOWN_MS = 10 * 60 * 1000;

interface WarmWhisperServer {
  readonly key: string;
  readonly port: number;
  readonly child: ChildProcess;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

let activeServer: WarmWhisperServer | null = null;
let bootPromise: Promise<WarmWhisperServer> | null = null;
let exitHookRegistered = false;

function stopActiveServer(): void {
  const cur = activeServer;
  activeServer = null;
  if (!cur) return;
  if (cur.idleTimer) clearTimeout(cur.idleTimer);
  try {
    cur.child.kill('SIGTERM');
  } catch {
    /* tiến trình đã đóng */
  }
}

function registerExitCleanup(): void {
  if (exitHookRegistered) return;
  exitHookRegistered = true;
  process.once('exit', () => stopActiveServer());
}

function allocateLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      server.close(err => (err ? reject(err) : resolve(port)));
    });
  });
}

function touchIdleTimer(srv: WarmWhisperServer): void {
  if (srv.idleTimer) clearTimeout(srv.idleTimer);
  srv.idleTimer = setTimeout(() => {
    if (activeServer === srv) stopActiveServer();
  }, SERVER_IDLE_SHUTDOWN_MS);
  srv.idleTimer.unref();
}

async function waitForServerReady(port: number, child: ChildProcess, signal?: AbortSignal): Promise<void> {
  const deadline = Date.now() + SERVER_BOOT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new CosmewError('CANCELLED');
    if (child.exitCode !== null) {
      const err = new CosmewError('TRANSPORT');
      err.message = `Local whisper-server exited prematurely with code ${child.exitCode}.`;
      throw err;
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/`, {signal: AbortSignal.timeout(400)});
      if (res.ok || res.status === 404 || res.status === 405) return;
    } catch {
      /* chờ server mở cổng */
    }
    await new Promise(r => setTimeout(r, 90));
  }
  const err = new CosmewError('TIMEOUT', true);
  err.message = 'Timed out starting local whisper-server.';
  throw err;
}

async function ensureWarmWhisperServer(
  serverBin: string,
  modelFile: string,
  signal?: AbortSignal,
): Promise<WarmWhisperServer> {
  const key = `${serverBin}\0${modelFile}`;
  if (activeServer && activeServer.key === key && activeServer.child.exitCode === null) {
    touchIdleTimer(activeServer);
    return activeServer;
  }
  if (activeServer && activeServer.key !== key) stopActiveServer();
  if (bootPromise) return bootPromise;

  registerExitCleanup();
  const starting = (async () => {
    const port = await allocateLoopbackPort();
    const child = spawn(serverBin, ['-m', modelFile, '--host', '127.0.0.1', '--port', String(port)], {
      stdio: ['ignore', 'ignore', 'ignore'],
    });
    child.unref();
    const entry: WarmWhisperServer = {key, port, child, idleTimer: null};
    child.once('exit', () => {
      if (activeServer === entry) {
        if (entry.idleTimer) clearTimeout(entry.idleTimer);
        activeServer = null;
      }
    });
    try {
      await waitForServerReady(port, child, signal);
    } catch (error) {
      try {
        child.kill('SIGTERM');
      } catch {
        /* đã đóng */
      }
      throw error;
    }
    activeServer = entry;
    touchIdleTimer(entry);
    return entry;
  })();

  bootPromise = starting;
  try {
    return await starting;
  } finally {
    if (bootPromise === starting) bootPromise = null;
  }
}

/** Tính RMS tuyến tính của dữ liệu PCM 16-bit trong file WAV để chặn gửi đoạn im lặng tuyệt đối cho Whisper. */
export function computeWavPcm16Rms(wavBytes: Uint8Array): number {
  if (wavBytes.byteLength <= 46) return 0;
  const view = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength);
  const sampleCount = Math.floor((wavBytes.byteLength - 44) / 2);
  if (sampleCount <= 0) return 0;
  let sum = 0;
  const step = Math.max(1, Math.floor(sampleCount / 4000));
  let counted = 0;
  for (let i = 0; i < sampleCount; i += step) {
    const sample = view.getInt16(44 + i * 2, true) / 32768;
    sum += sample * sample;
    counted++;
  }
  return counted > 0 ? Math.sqrt(sum / counted) : 0;
}

/**
 * Phiên âm trực tiếp trên GPU Metal qua `whisper-server` giữ ấm trong RAM (0 ghi đĩa, ~0.8–1.0s/câu thay vì ~31s cold-spawn).
 */
export async function transcribeViaWarmWhisperServer(input: {
  serverBin: string;
  modelFile: string;
  audio: Uint8Array;
  language?: string;
  prompt?: string;
  signal?: AbortSignal;
}): Promise<string> {
  const srv = await ensureWarmWhisperServer(input.serverBin, input.modelFile, input.signal);
  touchIdleTimer(srv);

  // Bảo vệ tuyệt đối chống hallucination YouTube tiếng Việt ("La La School") khi audio hoàn toàn im lặng.
  if (computeWavPcm16Rms(input.audio) < 0.004) return '';

  const fields: Array<readonly [string, string]> = [
    ['response_format', 'json'],
    ['temperature', '0.0'],
    ['language', input.language ?? 'auto'],
  ];
  if (input.prompt) fields.push(['prompt', input.prompt]);
  const payload = encodeMultipartFormData(fields, {
    fieldName: 'file',
    fileName: 'speech.wav',
    mimeType: 'audio/wav',
    bytes: input.audio,
  });

  const combined = AbortSignal.any([
    ...(input.signal ? [input.signal] : []),
    AbortSignal.timeout(SERVER_REQUEST_TIMEOUT_MS),
  ]);
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${srv.port}/inference`, {
      method: 'POST',
      headers: {'content-type': payload.contentType, accept: 'application/json'},
      body: payload.body,
      signal: combined,
    });
  } catch (error) {
    if (input.signal?.aborted) throw new CosmewError('CANCELLED');
    stopActiveServer();
    const err = new CosmewError('TRANSPORT', true);
    err.message = error instanceof Error ? error.message : 'Local whisper-server request failed.';
    throw err;
  }

  if (!res.ok) {
    const err = new CosmewError('PROTOCOL');
    err.message = `Local whisper-server returned HTTP ${res.status}.`;
    throw err;
  }
  const parsed = (await res.json()) as {text?: unknown};
  return typeof parsed.text === 'string' ? parsed.text : '';
}
