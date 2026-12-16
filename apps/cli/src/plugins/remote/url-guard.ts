import {lookup} from 'node:dns/promises';
import {existsSync} from 'node:fs';
import {isIP} from 'node:net';
import {isAbsolute, join, resolve} from 'node:path';
import {
  isBlockedHttpsIpv6Hextets,
  isDottedQuadLike,
  isNonPublicIpv4Octets,
  parseIpv4Octets,
  parseIpv6Hextets,
} from '@cosmew/contracts';
import {failPluginError} from '../types';

const SAFE_GIT_REF_PATTERN = /^[A-Za-z0-9._/-]{1,128}$/;

/** Kiểm tra chặt chuỗi Git ref để ngăn chặn chèn cờ tùy chọn hoặc đường dẫn. */
export function validateGitRef(rawRef: string | undefined): string | undefined {
  if (rawRef === undefined) return undefined;
  const trimmed = rawRef.trim();
  if (!trimmed) return undefined;
  if (
    trimmed.startsWith('-') ||
    trimmed.includes('..') ||
    trimmed.includes('@{') ||
    trimmed.endsWith('/') ||
    trimmed.endsWith('.lock') ||
    !SAFE_GIT_REF_PATTERN.test(trimmed)
  ) {
    failPluginError('INVALID_INPUT', `Invalid Git ref "${trimmed}".`);
  }
  return trimmed;
}

/** Kiểm tra và chuẩn hóa đường dẫn con tương đối của plugin (từ chối `..`, byte null và đường dẫn tuyệt đối). */
export function validateRelativeSubpath(rawSubpath: string | undefined): string | undefined {
  if (rawSubpath === undefined) return undefined;
  const trimmed = rawSubpath.trim().replace(/\\/g, '/');
  if (!trimmed) return undefined;
  if (trimmed.includes('\0') || trimmed.startsWith('/') || /^([a-zA-Z]:)/.test(trimmed)) {
    failPluginError('INVALID_INPUT', `Unsafe relative subpath "${trimmed}".`);
  }
  const parts: string[] = [];
  for (const segment of trimmed.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') failPluginError('INVALID_INPUT', `Path traversal in subpath "${trimmed}" is forbidden.`);
    parts.push(segment);
  }
  return parts.length ? parts.join('/') : '.';
}

function isPrivateOrBlockedIpv4(host: string): boolean {
  if (!isDottedQuadLike(host)) return false;
  const octets = parseIpv4Octets(host);
  return !octets || isNonPublicIpv4Octets(octets, {includeTestNets: false, includeSpecialUse: false});
}

function isBlockedIpv6Address(raw: string): boolean {
  if (/\s/.test(raw)) return true;
  const hextets = parseIpv6Hextets(raw);
  if (!hextets) return true;
  return isBlockedHttpsIpv6Hextets(hextets, {blockAllIpv4Mapped: false, blockDocumentation: true});
}

export function isBlockedHostname(hostname: string): boolean {
  const host = hostname
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '')
    .toLowerCase();
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal' ||
    host === 'metadata.goog' ||
    host === '::' ||
    host === '::1'
  ) {
    return true;
  }
  if (host.includes(':')) {
    return isBlockedIpv6Address(host);
  }
  return isPrivateOrBlockedIpv4(host);
}

/**
 * Kiểm tra URL kho Git từ xa bắt buộc là HTTPS công khai không nhúng thông tin xác thực
 * (hoặc đường dẫn kho cục bộ đang tồn tại chỉ khi bật `allowLocalGitPaths` cho test).
 */
export function validateRemoteGitUrl(rawUrl: string, options?: {allowLocalGitPaths?: boolean}): string {
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    failPluginError('INVALID_INPUT', 'Empty or malformed Git repository URL.');
  }
  if (trimmed.startsWith('-')) {
    failPluginError('INVALID_INPUT', 'Git URL cannot start with "-".');
  }
  if (options?.allowLocalGitPaths) {
    if (trimmed.startsWith('file://')) {
      let parsedFile: URL;
      try {
        parsedFile = new URL(trimmed);
      } catch {
        failPluginError('INVALID_INPUT', 'Invalid file:// URL.');
      }
      if (!existsSync(parsedFile.pathname)) {
        failPluginError('NOT_FOUND', `Local Git repository not found: ${parsedFile.pathname}`);
      }
      return parsedFile.href;
    }
    if (
      (isAbsolute(trimmed) || trimmed.startsWith('./') || trimmed.startsWith('../')) &&
      existsSync(resolve(trimmed))
    ) {
      return resolve(trimmed);
    }
  }

  if (trimmed.startsWith('git@') || trimmed.startsWith('ssh://') || trimmed.startsWith('git://')) {
    failPluginError('POLICY', 'Only HTTPS Git repositories are allowed (SSH and git:// URLs are disabled).');
  }
  if (trimmed.startsWith('file://')) {
    failPluginError('POLICY', 'file:// Git URLs are blocked; pass a plain local directory path instead.');
  }
  if (trimmed.startsWith('http://')) {
    failPluginError('POLICY', 'Insecure http:// Git URLs are blocked; use https://.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    failPluginError('INVALID_INPUT', `Invalid Git repository URL: "${trimmed}".`);
  }
  if (parsed.protocol !== 'https:') {
    failPluginError('POLICY', `Unsupported Git protocol "${parsed.protocol}"; only https:// is allowed.`);
  }
  if (parsed.username || parsed.password) {
    failPluginError('POLICY', 'Embedded credentials in Git URLs are forbidden.');
  }
  if (isBlockedHostname(parsed.hostname)) {
    failPluginError(
      'POLICY',
      `Refused remote Git host "${parsed.hostname}": private, loopback, or metadata hosts are blocked.`,
    );
  }
  parsed.hash = '';
  return parsed.href;
}

/** Trả về true khi `dir` là một kho Git bare (`HEAD`, `objects/`, `refs/`, không có thư mục con `.git/`). */
export function isBareGitRepoDirectory(dir: string): boolean {
  try {
    return (
      existsSync(join(dir, 'HEAD')) &&
      existsSync(join(dir, 'objects')) &&
      existsSync(join(dir, 'refs')) &&
      !existsSync(join(dir, '.git'))
    );
  } catch {
    return false;
  }
}

/** Đọc phần thân phản hồi HTTP vào Buffer với trần byte nghiêm ngặt để ngăn cạn kiệt bộ nhớ. */
export async function readBoundedResponseBytes(
  response: Response,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel?.().catch(() => {});
      failPluginError('POLICY', `Remote response exceeds maximum allowed size (${maxBytes} bytes).`);
    }
  }
  if (!response.body) {
    const arr = await response.arrayBuffer();
    if (arr.byteLength > maxBytes) {
      failPluginError('POLICY', `Remote response exceeds maximum allowed size (${maxBytes} bytes).`);
    }
    return Buffer.from(arr);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => {});
        failPluginError('CANCELLED', 'Remote download aborted.');
      }
      const {done, value} = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        failPluginError('POLICY', `Remote response exceeds maximum allowed size (${maxBytes} bytes).`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

/** Xác minh qua DNS rằng host HTTPS công khai không phân giải về địa chỉ IP private, loopback hoặc metadata. */
export async function assertPublicRemoteGitDns(validatedUrl: string, signal?: AbortSignal): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(validatedUrl);
  } catch {
    failPluginError('INVALID_INPUT', 'Invalid remote HTTPS URL.');
  }
  if (parsed.protocol !== 'https:') {
    failPluginError('POLICY', `Refused non-HTTPS remote URL protocol "${parsed.protocol}".`);
  }
  if (parsed.username || parsed.password) {
    failPluginError('POLICY', 'Embedded credentials in remote HTTPS URLs are forbidden.');
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (isBlockedHostname(host)) {
    failPluginError('POLICY', `Refused remote host "${host}": private, loopback, or metadata hosts are blocked.`);
  }
  if (isIP(host) !== 0) return;
  let resolved: {address: string; family: number}[];
  try {
    resolved = await lookup(host, {all: true, verbatim: true});
  } catch {
    failPluginError('TRANSPORT', `DNS lookup failed for remote Git host "${host}".`);
  }
  signal?.throwIfAborted();
  if (!resolved.length || resolved.some(addr => isIP(addr.address) === 0 || isBlockedHostname(addr.address))) {
    failPluginError(
      'POLICY',
      `Refused remote Git host "${host}": resolved to a private, loopback, or non-public address.`,
    );
  }
}
