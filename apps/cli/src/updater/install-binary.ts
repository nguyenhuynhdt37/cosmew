import {createHash, randomUUID} from 'node:crypto';
import {chmodSync, existsSync, lstatSync, readdirSync, renameSync, unlinkSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {connectUnixSocketClient, type RemoteClientMessage} from '@cosmew/sdk';
import {version as CLI_VERSION} from '../../package.json';
import {isAllowedRegistryUrl, type FetchLike} from './check-cache';
import {hostReleaseAssetName} from './detect';

const DEFAULT_GITHUB_RELEASE_BASE = 'https://github.com/nguyenhuynhdt37/cosmew/releases/download';
const MAX_BINARY_BYTES = 256 * 1024 * 1024;
const MAX_SHA256SUMS_BYTES = 256 * 1024;
const MAX_REDIRECT_HOPS = 5;
const DOWNLOAD_TIMEOUT_MS = 120_000;
const SHA256_LINE_RE = /^([a-fA-F0-9]{64})\s+\*?(.+)$/;

export function parseSha256Sums(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = SHA256_LINE_RE.exec(line);
    if (!match) continue;
    const hash = match[1]!.toLowerCase();
    const filename = match[2]!.trim().replace(/^\.\//, '');
    if (filename) out.set(filename, hash);
  }
  return out;
}

async function readBoundedBytes(response: Response, maxBytes: number, label = 'Downloaded binary'): Promise<Buffer> {
  const lengthHeader = response.headers.get('content-length');
  if (lengthHeader) {
    const declared = Number(lengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error(`${label} exceeds maximum allowed size (${maxBytes} bytes).`);
    }
  }
  const reader = response.body?.getReader();
  if (!reader) {
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) throw new Error(`${label} exceeds maximum allowed size (${maxBytes} bytes).`);
    return bytes;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const {value, done} = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error(`${label} exceeds maximum allowed size (${maxBytes} bytes).`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total);
}

async function fetchReleaseWithSafeRedirects(
  initialUrl: string,
  options: {fetcher: FetchLike; headers: Record<string, string>; signal: AbortSignal},
): Promise<Response> {
  let url = initialUrl;
  for (let hop = 0; ; hop++) {
    const currentUrl = new URL(url);
    const response = await options.fetcher(currentUrl.toString(), {
      method: 'GET',
      headers: options.headers,
      redirect: 'manual',
      signal: options.signal,
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => {});
      if (!location) {
        throw new Error(`Release download redirect missing Location header (HTTP ${response.status}).`);
      }
      if (hop >= MAX_REDIRECT_HOPS) {
        throw new Error(`Too many redirects (more than ${MAX_REDIRECT_HOPS}) while downloading release.`);
      }
      let nextUrl: URL;
      try {
        nextUrl = new URL(location, currentUrl);
      } catch {
        throw new Error(`Invalid redirect location while downloading release: ${location}`);
      }
      if (currentUrl.protocol === 'https:' && nextUrl.protocol !== 'https:') {
        throw new Error(`Refusing insecure redirect downgrade from https: to ${nextUrl.protocol}`);
      }
      if (!isAllowedRegistryUrl(nextUrl.toString())) {
        throw new Error(`Refusing disallowed redirect target while downloading release: ${nextUrl.toString()}`);
      }
      url = nextUrl.toString();
      continue;
    }
    return response;
  }
}

/**
 * Thay thế tệp thực thi nguyên tử kèm xác minh SHA-256.
 * Trên Windows, đổi tên tệp đang chạy sang `.old` trước để tránh lỗi khóa `EPERM`.
 */
export async function replaceStandaloneBinary(options: {
  targetVersion: string;
  execPath: string;
  platform: NodeJS.Platform;
  arch: string;
  releaseBaseUrl?: string;
  fetcher?: FetchLike;
  signal?: AbortSignal;
}): Promise<{assetName: string; sha256: string}> {
  const assetName = hostReleaseAssetName(options.platform, options.arch);
  if (!assetName) {
    throw new Error(`Unsupported platform for standalone binary update: ${options.platform}-${options.arch}`);
  }
  const baseUrl = (options.releaseBaseUrl ?? DEFAULT_GITHUB_RELEASE_BASE).replace(/\/+$/, '');
  if (!isAllowedRegistryUrl(baseUrl)) {
    throw new Error(`Unsupported release download base URL: ${baseUrl}`);
  }

  const tag = `v${options.targetVersion.replace(/^v/, '')}`;
  const fetcher = options.fetcher ?? fetch;
  const buildSignal = (timeoutMs: number) =>
    options.signal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), options.signal]) : AbortSignal.timeout(timeoutMs);

  const headers = {'user-agent': `cosmew/${CLI_VERSION}`};
  const sumsRes = await fetchReleaseWithSafeRedirects(`${baseUrl}/${encodeURIComponent(tag)}/SHA256SUMS.txt`, {
    fetcher,
    headers,
    signal: buildSignal(15_000),
  });
  if (!sumsRes.ok) {
    throw new Error(`Failed to fetch SHA256SUMS.txt for ${tag} (HTTP ${sumsRes.status}).`);
  }
  const sumsBytes = await readBoundedBytes(sumsRes, MAX_SHA256SUMS_BYTES, 'SHA256SUMS.txt');
  const sums = parseSha256Sums(sumsBytes.toString('utf8'));
  const expectedSha = sums.get(assetName);
  if (!expectedSha) {
    throw new Error(`SHA256SUMS.txt for ${tag} does not list ${assetName}.`);
  }

  const binRes = await fetchReleaseWithSafeRedirects(
    `${baseUrl}/${encodeURIComponent(tag)}/${encodeURIComponent(assetName)}`,
    {
      fetcher,
      headers,
      signal: buildSignal(DOWNLOAD_TIMEOUT_MS),
    },
  );
  if (!binRes.ok) {
    throw new Error(`Failed to download ${assetName} for ${tag} (HTTP ${binRes.status}).`);
  }
  const bytes = await readBoundedBytes(binRes, MAX_BINARY_BYTES, 'Downloaded binary');
  const actualSha = createHash('sha256').update(bytes).digest('hex');
  if (actualSha !== expectedSha) {
    throw new Error(
      `SHA-256 verification failed for ${assetName}: expected ${expectedSha.slice(0, 12)}…, got ${actualSha.slice(0, 12)}….`,
    );
  }

  const targetPath = resolve(options.execPath);
  const targetDir = dirname(targetPath);
  const tempPath = join(targetDir, `.cosmew-update-${randomUUID()}.tmp`);
  writeFileSync(tempPath, bytes, {mode: options.platform === 'win32' ? 0o600 : 0o755, flag: 'wx'});
  try {
    if (options.platform !== 'win32') chmodSync(tempPath, 0o755);
    if (options.platform === 'win32' && existsSync(targetPath)) {
      const backupPath = `${targetPath}.old`;
      try {
        if (existsSync(backupPath)) unlinkSync(backupPath);
      } catch {
        /* Dọn dẹp best-effort tệp thực thi .old cũ. */
      }
      renameSync(targetPath, backupPath);
      try {
        renameSync(tempPath, targetPath);
      } catch (swapError) {
        try {
          renameSync(backupPath, targetPath);
        } catch {
          /* Giữ nguyên swapError ở bên dưới. */
        }
        throw swapError;
      }
    } else {
      renameSync(tempPath, targetPath);
    }
  } catch (error) {
    try {
      if (existsSync(tempPath)) unlinkSync(tempPath);
    } catch {
      /* Bỏ qua lỗi dọn dẹp. */
    }
    throw error;
  }

  return {assetName, sha256: actualSha};
}

/**
 * Yêu cầu lịch sự các backend workspace tách rời đang nhàn rỗi (ADR 0151) dừng sau khi nâng cấp
 * để các lần khởi chạy tiếp theo không gặp `PROTOCOL_MISMATCH` với daemon cũ.
 */
export async function retireIdleDetachedBackends(stateDirectory: string): Promise<number> {
  if (process.platform === 'win32') return 0;
  const runDirs = [join(resolve(stateDirectory), 'run')];
  if (typeof process.getuid === 'function') {
    runDirs.push(resolve('/tmp', `cosmew-run-${process.getuid()}`));
  }
  let retired = 0;
  for (const dir of runDirs) {
    if (!existsSync(dir)) continue;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (!name.endsWith('.sock')) continue;
      const socketPath = join(dir, name);
      try {
        if (!lstatSync(socketPath).isSocket()) continue;
        const transport = await connectUnixSocketClient(socketPath, {timeoutMs: 250});
        try {
          const outcome = await new Promise<'retired' | 'busy'>(resolveOutcome => {
            let done = false;
            const finish = (value: 'retired' | 'busy') => {
              if (done) return;
              done = true;
              clearTimeout(timer);
              unsubMsg();
              unsubExit();
              resolveOutcome(value);
            };
            const unsubMsg = transport.onMessage(msg => {
              if (msg.type === 'hello-error') finish('busy');
            });
            const unsubExit = transport.onExit(() => finish('retired'));
            const timer = setTimeout(() => finish('busy'), 150);
            timer.unref?.();
            const hello: RemoteClientMessage = {type: 'hello', protocolVersion: 0, restartWhenIdle: true};
            transport.send(hello);
          });
          if (outcome === 'retired') retired++;
        } finally {
          transport.close();
        }
      } catch {
        /* Socket cũ hoặc đang hoạt động — bỏ qua an toàn mà không làm gián đoạn tác vụ đang chạy. */
      }
    }
  }
  return retired;
}
