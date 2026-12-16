import {lstatSync, mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {failPluginError} from '../types';

export const MAX_NPM_EXTRACTED_BYTES = 64 * 1024 * 1024;
export const MAX_NPM_TAR_ENTRIES = 5_000;
export const MAX_TAR_HEADER_METADATA_BYTES = 64 * 1024;
const MAX_TAR_PATH_LENGTH = 1_024;

export interface ParsedTarEntry {
  kind: 'dir' | 'file';
  segments: string[];
  dataStart?: number;
  dataEnd?: number;
}

export function isZeroTarBlock(buf: Buffer, offset: number): boolean {
  const end = Math.min(offset + 512, buf.length);
  for (let i = offset; i < end; i++) {
    if (buf[i] !== 0) return false;
  }
  return true;
}

export function readTarNullTerminatedUtf8(buf: Buffer, start: number, length: number): string {
  const end = Math.min(start + length, buf.length);
  let nul = start;
  while (nul < end && buf[nul] !== 0) nul++;
  return buf.subarray(start, nul).toString('utf8');
}

export function parseTarNumberField(
  buf: Buffer,
  start: number,
  length: number,
  allowEmptyZero: boolean,
): number | undefined {
  if (start + length > buf.length) return undefined;
  const firstByte = buf[start]!;
  // Mã hóa nhị phân base-256 chuẩn GNU/POSIX (bật bit cao). Từ chối giá trị âm (0xff).
  if ((firstByte & 0x80) !== 0) {
    if ((firstByte & 0x40) !== 0) return undefined;
    let value = firstByte & 0x7f;
    for (let i = 1; i < length; i++) {
      value = value * 256 + buf[start + i]!;
      if (!Number.isSafeInteger(value) || value > MAX_NPM_EXTRACTED_BYTES) return undefined;
    }
    return value;
  }
  const raw = buf
    .subarray(start, start + length)
    .toString('latin1')
    .replace(/\0.*$/, '')
    .trim();
  if (!raw) return allowEmptyZero ? 0 : undefined;
  if (!/^[0-7]+$/.test(raw)) return undefined;
  const parsed = Number.parseInt(raw, 8);
  if (!Number.isSafeInteger(parsed) || parsed < 0) return undefined;
  return parsed;
}

export function verifyTarHeaderChecksum(buf: Buffer, offset: number): boolean {
  const expected = parseTarNumberField(buf, offset + 148, 8, false);
  if (expected === undefined) return false;
  let unsignedSum = 0;
  let signedSum = 0;
  for (let i = 0; i < 512; i++) {
    const byte = i >= 148 && i < 156 ? 0x20 : buf[offset + i]!;
    unsignedSum += byte;
    signedSum += byte > 127 ? byte - 256 : byte;
  }
  return expected === unsignedSum || expected === signedSum;
}

export function parsePaxExtendedHeader(payload: Buffer): Record<string, string> {
  const records: Record<string, string> = {};
  let pos = 0;
  while (pos < payload.length) {
    const spaceIdx = payload.indexOf(0x20, pos);
    if (spaceIdx <= pos) {
      failPluginError('INVALID_INPUT', 'Malformed PAX extended header length in npm tarball.');
    }
    const lenStr = payload.subarray(pos, spaceIdx).toString('ascii');
    if (!/^\d+$/.test(lenStr)) {
      failPluginError('INVALID_INPUT', 'Invalid PAX extended header record length in npm tarball.');
    }
    const recordLen = Number.parseInt(lenStr, 10);
    if (
      !Number.isSafeInteger(recordLen) ||
      recordLen < spaceIdx - pos + 3 ||
      pos + recordLen > payload.length ||
      payload[pos + recordLen - 1] !== 0x0a
    ) {
      failPluginError('INVALID_INPUT', 'Truncated or invalid PAX extended header record in npm tarball.');
    }
    const body = payload.subarray(spaceIdx + 1, pos + recordLen - 1).toString('utf8');
    const eqIdx = body.indexOf('=');
    if (eqIdx <= 0) {
      failPluginError('INVALID_INPUT', 'Malformed PAX extended header key/value pair in npm tarball.');
    }
    const key = body.slice(0, eqIdx);
    const value = body.slice(eqIdx + 1);
    records[key] = value;
    pos += recordLen;
  }
  return records;
}

export function validateTarEntryPath(rawPath: string, isDirectory: boolean): string[] | null {
  if (rawPath.includes('\0') || /[\u0000-\u001f\u007f]/.test(rawPath)) {
    failPluginError('POLICY', `Refused control characters in npm tarball entry path: "${rawPath.slice(0, 120)}".`);
  }
  const normalized = rawPath.replace(/\\/g, '/');
  if (normalized.length > MAX_TAR_PATH_LENGTH) {
    failPluginError('POLICY', `Refused overly long path inside npm tarball (max ${MAX_TAR_PATH_LENGTH} chars).`);
  }
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
    failPluginError('POLICY', `Refused unsafe absolute path inside npm tarball: "${normalized.slice(0, 120)}".`);
  }
  const segments: string[] = [];
  for (const segment of normalized.split('/')) {
    if (segment === '..') {
      failPluginError('POLICY', `Refused path traversal entry inside npm tarball: "${normalized.slice(0, 120)}".`);
    }
    if (!segment || segment === '.') continue;
    segments.push(segment);
  }
  if (segments.length === 0) {
    if (isDirectory) return null;
    failPluginError('INVALID_INPUT', 'npm tarball contains a file entry with an empty path.');
  }
  return segments;
}

export function ensureSafeDirectoryChain(canonicalRoot: string, segments: readonly string[]): string {
  let current = canonicalRoot;
  for (const segment of segments) {
    current = join(current, segment);
    let existing: ReturnType<typeof lstatSync> | undefined;
    try {
      existing = lstatSync(current);
    } catch {
      existing = undefined;
    }
    if (existing) {
      if (existing.isSymbolicLink() || !existing.isDirectory()) {
        failPluginError(
          'POLICY',
          `Refused conflicting non-directory or symlink path during tarball extraction: "${segment}".`,
        );
      }
      continue;
    }
    mkdirSync(current, {mode: 0o700});
  }
  return current;
}
