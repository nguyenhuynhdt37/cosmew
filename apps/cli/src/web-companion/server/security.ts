import {randomBytes, timingSafeEqual} from 'node:crypto';
import {realpathSync, statSync} from 'node:fs';
import {resolve} from 'node:path';
import {FutrynError} from '@cosmew/contracts';
import {HttpStatusError, WEB_SESSION_COOKIE_NAME, type WebPermissionMode} from './types';

export function canonicalDirectory(input: string): string {
  if (typeof input !== 'string' || !input.trim() || input.includes('\0') || input.length > 4096) {
    throw new FutrynError('INVALID_INPUT');
  }
  try {
    const resolved = realpathSync.native(resolve(input));
    if (resolved.length <= 4096 && statSync(resolved).isDirectory()) return resolved;
  } catch {
    // Rơi xuống lỗi có kiểu rõ ràng mà không làm lộ chi tiết đường dẫn trên host.
  }
  throw new FutrynError('INVALID_INPUT');
}

export function validatePort(port: number | undefined): number {
  const value = port ?? 0;
  if (!Number.isInteger(value) || value < 0 || value > 65535) throw new FutrynError('INVALID_INPUT');
  return value;
}

export function validatePermissionMode(mode: unknown): WebPermissionMode | undefined {
  if (mode === undefined) return undefined;
  if (mode === 'default' || mode === 'acceptEdits' || mode === 'plan') return mode;
  throw new FutrynError('INVALID_INPUT');
}

export function resolveToken(provided: string | undefined): string {
  if (provided === undefined) return randomBytes(32).toString('hex');
  if (provided.length < 32 || /[\s\x00-\x1f\x7f]/.test(provided)) throw new FutrynError('INVALID_INPUT');
  return provided;
}

export function createSecurityHeaders(scriptNonce: string, styleNonce: string): Readonly<Record<string, string>> {
  return {
    'Content-Security-Policy':
      `default-src 'none'; script-src 'nonce-${scriptNonce}'; style-src 'nonce-${styleNonce}'; ` +
      "connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
  };
}

export function isAllowedHost(hostHeader: string | null, port: number): boolean {
  if (!hostHeader) return false;
  const normalized = hostHeader.toLowerCase();
  if (normalized === `127.0.0.1:${port}` || normalized === `localhost:${port}`) return true;
  if (port === 80 && (normalized === '127.0.0.1' || normalized === 'localhost')) return true;
  return false;
}

export function isAllowedOrigin(originHeader: string | null, port: number): boolean {
  if (originHeader === null) return true;
  const normalized = originHeader.toLowerCase();
  if (normalized === `http://127.0.0.1:${port}` || normalized === `http://localhost:${port}`) return true;
  if (port === 80 && (normalized === 'http://127.0.0.1' || normalized === 'http://localhost')) return true;
  return false;
}

export function isAllowedFetchSite(secFetchSite: string | null): boolean {
  if (secFetchSite === null) return true;
  return secFetchSite.toLowerCase() !== 'cross-site';
}

export function isJsonContentType(header: string | null): boolean {
  if (!header) return false;
  const mediaType = header.split(';', 1)[0]?.trim().toLowerCase();
  return mediaType === 'application/json';
}

export function constantTimeMatch(candidate: string, expected: string): boolean {
  if (!candidate) return false;
  const expectedBuf = Buffer.from(expected, 'utf8');
  const candidateBuf = Buffer.from(candidate, 'utf8');
  if (candidateBuf.length !== expectedBuf.length) {
    timingSafeEqual(expectedBuf, expectedBuf);
    return false;
  }
  return timingSafeEqual(candidateBuf, expectedBuf);
}

export function verifyBearerToken(authHeader: string | null, expectedToken: string): boolean {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
  const candidate = authHeader.slice(7);
  return constantTimeMatch(candidate, expectedToken);
}

export function parseCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  const prefix = `${name}=`;
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      const value = trimmed.slice(prefix.length).trim();
      return value || null;
    }
  }
  return null;
}

export function verifySessionCookie(req: Request, activeSessionCookies: ReadonlySet<string>): string | null {
  const candidate = parseCookieValue(req.headers.get('cookie'), WEB_SESSION_COOKIE_NAME);
  if (!candidate || activeSessionCookies.size === 0) return null;
  let matched: string | null = null;
  for (const expected of activeSessionCookies) {
    if (constantTimeMatch(candidate, expected)) matched = expected;
  }
  return matched;
}

export function validateDeclaredContentLength(lengthHeader: string | null, maxBytes: number): number | null {
  if (lengthHeader === null) return null;
  const trimmed = lengthHeader.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new HttpStatusError(400, 'Invalid Content-Length');
  }
  const declared = Number(trimmed);
  if (!Number.isSafeInteger(declared) || declared < 0) {
    throw new HttpStatusError(400, 'Invalid Content-Length');
  }
  if (declared > maxBytes) {
    throw new HttpStatusError(413, `Request body exceeds ${Math.round(maxBytes / 1024)} KiB limit`);
  }
  return declared;
}

export async function readBoundedBytes(req: Request, maxBytes: number): Promise<Uint8Array> {
  validateDeclaredContentLength(req.headers.get('content-length'), maxBytes);
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new HttpStatusError(413, `Request body exceeds ${Math.round(maxBytes / 1024)} KiB limit`);
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

export async function readBoundedJsonBody(req: Request, maxBytes: number): Promise<Record<string, unknown>> {
  validateDeclaredContentLength(req.headers.get('content-length'), maxBytes);
  if (!req.body) throw new HttpStatusError(400, 'Expected JSON request body');
  const merged = await readBoundedBytes(req, maxBytes);
  let parsed: unknown;
  try {
    const raw = new TextDecoder('utf-8', {fatal: true}).decode(merged);
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpStatusError(400, 'Malformed JSON request body');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpStatusError(400, 'Expected a JSON object body');
  }
  return parsed as Record<string, unknown>;
}

export async function readOptionalBoundedJsonBody(req: Request, maxBytes: number): Promise<Record<string, unknown>> {
  const declared = validateDeclaredContentLength(req.headers.get('content-length'), maxBytes);
  const contentType = req.headers.get('content-type');
  const transferEncoding = req.headers.get('transfer-encoding');
  const hasChunked = Boolean(transferEncoding && transferEncoding.toLowerCase().includes('chunked'));
  const expectBody = (declared !== null && declared > 0) || hasChunked;
  if (expectBody && !isJsonContentType(contentType)) {
    throw new HttpStatusError(415, 'Content-Type must be application/json');
  }
  if (!req.body) return {};
  const merged = await readBoundedBytes(req, maxBytes);
  if (merged.byteLength === 0) return {};
  if (!isJsonContentType(contentType)) {
    throw new HttpStatusError(415, 'Content-Type must be application/json');
  }
  let parsed: unknown;
  try {
    const raw = new TextDecoder('utf-8', {fatal: true}).decode(merged);
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpStatusError(400, 'Malformed JSON request body');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpStatusError(400, 'Expected a JSON object body');
  }
  return parsed as Record<string, unknown>;
}
