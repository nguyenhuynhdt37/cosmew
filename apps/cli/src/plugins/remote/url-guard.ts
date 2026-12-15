import {lookup} from 'node:dns/promises';
import {existsSync} from 'node:fs';
import {isIP} from 'node:net';
import {isAbsolute, join, resolve} from 'node:path';
import {failPluginError} from '../types';

const SAFE_GIT_REF_PATTERN = /^[A-Za-z0-9._/-]{1,128}$/;

/** Validates a Git ref string strictly against option/path injection. */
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

/** Validates and normalizes a relative plugin subpath (rejects `..`, null bytes, and absolute paths). */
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
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return false;
  const a = Number(match[1]);
  const b = Number(match[2]);
  const c = Number(match[3]);
  const d = Number(match[4]);
  if ([a, b, c, d].some(n => n < 0 || n > 255)) return true;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function expandIpv6Hextets(raw: string): number[] | undefined {
  const cleaned = raw.replace(/^\[|\]$/g, '').toLowerCase();
  if (!cleaned || cleaned.includes('%')) return undefined;
  let working = cleaned;
  let ipv4Tail: [number, number] | undefined;
  const lastColon = working.lastIndexOf(':');
  if (lastColon !== -1 && working.slice(lastColon + 1).includes('.')) {
    const ipv4Part = working.slice(lastColon + 1);
    const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ipv4Part);
    if (!match) return undefined;
    const octets = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])];
    if (octets.some(n => n < 0 || n > 255)) return undefined;
    ipv4Tail = [(octets[0]! << 8) | octets[1]!, (octets[2]! << 8) | octets[3]!];
    working = working.slice(0, lastColon);
    if (working.endsWith(':')) working += ':';
  }
  const doubleColonParts = working.split('::');
  if (doubleColonParts.length > 2) return undefined;
  const parseGroup = (part: string): number[] | undefined => {
    if (!part) return [];
    const tokens = part.split(':');
    const out: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return undefined;
      out.push(Number.parseInt(token, 16));
    }
    return out;
  };
  const targetLen = ipv4Tail ? 6 : 8;
  let hextets: number[];
  if (doubleColonParts.length === 2) {
    const left = parseGroup(doubleColonParts[0]!);
    const right = parseGroup(doubleColonParts[1]!);
    if (!left || !right || left.length + right.length >= targetLen) return undefined;
    const missing = targetLen - left.length - right.length;
    hextets = [...left, ...Array<number>(missing).fill(0), ...right];
  } else {
    const full = parseGroup(doubleColonParts[0]!);
    if (!full || full.length !== targetLen) return undefined;
    hextets = full;
  }
  return ipv4Tail ? [...hextets, ipv4Tail[0], ipv4Tail[1]] : hextets;
}

function isBlockedIpv6Address(raw: string): boolean {
  const h = expandIpv6Hextets(raw);
  if (!h) return true;
  const allZero = h.every(v => v === 0);
  if (allZero) return true;
  const isLoopback =
    h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0 && h[6] === 0 && h[7] === 1;
  if (isLoopback) return true;
  const dottedTail = `${(h[6]! >> 8) & 0xff}.${h[6]! & 0xff}.${(h[7]! >> 8) & 0xff}.${h[7]! & 0xff}`;
  // IPv4-mapped (::ffff:0:0/96), IPv4-translated (::ffff:0:0:0/96), NAT64 (64:ff9b::/96), IPv4-compatible (::/96).
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff) {
    return isPrivateOrBlockedIpv4(dottedTail);
  }
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0xffff && h[5] === 0) {
    return isPrivateOrBlockedIpv4(dottedTail);
  }
  if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
    return isPrivateOrBlockedIpv4(dottedTail);
  }
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
    return true;
  }
  if ((h[0]! & 0xfe00) === 0xfc00) return true; // ULA fc00::/7
  if ((h[0]! & 0xffc0) === 0xfe80) return true; // Link-local fe80::/10
  if ((h[0]! & 0xffc0) === 0xfec0) return true; // Deprecated site-local fec0::/10
  if ((h[0]! & 0xff00) === 0xff00) return true; // Multicast ff00::/8
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true; // Discard 100::/64
  if (h[0] === 0x2001 && h[1] === 0x0db8) return true; // Documentation 2001:db8::/32
  return false;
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
 * Validates that a remote Git repository URL is strictly public HTTPS with no embedded credentials
 * (or an existing local repo path solely when `allowLocalGitPaths` is enabled for tests).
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

/** True when `dir` is a bare Git repository (`HEAD`, `objects/`, `refs/`, without a `.git/` subdir). */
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

/** Reads an HTTP response body into a Buffer with a strict byte ceiling to prevent memory exhaustion. */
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

/** Verifies via DNS that a public HTTPS host does not resolve to private, loopback, or metadata IP addresses. */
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
