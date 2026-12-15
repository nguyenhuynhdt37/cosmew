import {closeSync, constants as fsConstants, lstatSync, openSync, realpathSync, writeFileSync} from 'node:fs';
import {isAbsolute, join, relative, sep} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {failPluginError} from '../types';
import {
  MAX_NPM_EXTRACTED_BYTES,
  MAX_NPM_TAR_ENTRIES,
  MAX_TAR_HEADER_METADATA_BYTES,
  ensureSafeDirectoryChain,
  isZeroTarBlock,
  parsePaxExtendedHeader,
  parseTarNumberField,
  readTarNullTerminatedUtf8,
  validateTarEntryPath,
  verifyTarHeaderChecksum,
  type ParsedTarEntry,
} from './tar-header';

interface TarHeaderFields {
  headerSize: number;
  typeflag: string;
  name: string;
  prefix: string;
  linkname: string;
  dataStart: number;
}

interface TarMetadataState {
  globalPax: Record<string, string>;
  nextPax?: Record<string, string>;
  nextGnuLongName?: string;
}

export function isInsideCanonicalRoot(canonicalRoot: string, candidate: string): boolean {
  const rel = relative(canonicalRoot, candidate);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}

function decompressTarballHardened(tgzBuf: Buffer): Buffer {
  let tarBuf: Buffer;
  try {
    tarBuf = gunzipSync(tgzBuf, {maxOutputLength: MAX_NPM_EXTRACTED_BYTES});
  } catch (error) {
    const errCode = error && typeof error === 'object' ? (error as {code?: string}).code : undefined;
    if (errCode === 'ERR_BUFFER_TOO_LARGE') {
      failPluginError('POLICY', `Refused npm tarball exceeding ${MAX_NPM_EXTRACTED_BYTES} byte uncompressed limit.`);
    }
    failPluginError('INVALID_INPUT', 'Invalid gzip stream in npm tarball.');
  }
  if (tarBuf.length < 512) {
    failPluginError('INVALID_INPUT', 'npm tarball archive is empty or truncated.');
  }
  return tarBuf;
}

function parseTarHeaderFields(tarBuf: Buffer, offset: number): TarHeaderFields {
  if (!verifyTarHeaderChecksum(tarBuf, offset)) {
    failPluginError('INVALID_INPUT', 'Invalid tar header checksum in npm tarball.');
  }
  const headerSize = parseTarNumberField(tarBuf, offset + 124, 12, true);
  if (headerSize === undefined || headerSize > MAX_NPM_EXTRACTED_BYTES) {
    failPluginError('INVALID_INPUT', 'Invalid entry size in npm tarball.');
  }
  const typeflag = String.fromCharCode(tarBuf[offset + 156]!);
  const magic = tarBuf.subarray(offset + 257, offset + 263).toString('latin1');
  return {
    headerSize,
    typeflag,
    name: readTarNullTerminatedUtf8(tarBuf, offset, 100),
    prefix: magic.startsWith('ustar') ? readTarNullTerminatedUtf8(tarBuf, offset + 345, 155) : '',
    linkname: readTarNullTerminatedUtf8(tarBuf, offset + 157, 100),
    dataStart: offset + 512,
  };
}

function tryConsumeTarMetadataHeader(tarBuf: Buffer, header: TarHeaderFields, meta: TarMetadataState): number | null {
  const {typeflag, headerSize, dataStart} = header;
  if (typeflag === 'x' || typeflag === 'g') {
    if (headerSize > MAX_TAR_HEADER_METADATA_BYTES) {
      failPluginError('POLICY', 'PAX extended header in npm tarball exceeds size limit.');
    }
    if (dataStart + headerSize > tarBuf.length) {
      failPluginError('INVALID_INPUT', 'Truncated PAX extended header in npm tarball.');
    }
    const parsedPax = parsePaxExtendedHeader(tarBuf.subarray(dataStart, dataStart + headerSize));
    if (typeflag === 'g') Object.assign(meta.globalPax, parsedPax);
    else meta.nextPax = {...(meta.nextPax ?? {}), ...parsedPax};
    return dataStart + Math.ceil(headerSize / 512) * 512;
  }
  if (typeflag === 'L') {
    if (headerSize > MAX_TAR_HEADER_METADATA_BYTES) {
      failPluginError('POLICY', 'GNU LongName header in npm tarball exceeds size limit.');
    }
    if (dataStart + headerSize > tarBuf.length) {
      failPluginError('INVALID_INPUT', 'Truncated GNU LongName header in npm tarball.');
    }
    meta.nextGnuLongName = tarBuf
      .subarray(dataStart, dataStart + headerSize)
      .toString('utf8')
      .replace(/\0+$/, '');
    return dataStart + Math.ceil(headerSize / 512) * 512;
  }
  return null;
}

function assertAllowedTarEntryType(typeflag: string, name: string): void {
  if (typeflag === 'K') failPluginError('POLICY', 'Refused GNU long link entry inside npm tarball.');
  if (typeflag === '1')
    failPluginError('POLICY', `Refused hardlink entry inside npm tarball: "${name.slice(0, 120)}".`);
  if (typeflag === '2') failPluginError('POLICY', `Refused symlink entry inside npm tarball: "${name.slice(0, 120)}".`);
  if (typeflag !== '0' && typeflag !== '\0' && typeflag !== '5') {
    failPluginError(
      'POLICY',
      `Refused unsupported tar entry type "${typeflag}" inside npm tarball: "${name.slice(0, 120)}".`,
    );
  }
}

function resolveTarEntrySize(headerSize: number, paxSizeRaw: string | undefined): number {
  if (paxSizeRaw === undefined) return headerSize;
  if (!/^\d+$/.test(paxSizeRaw)) {
    failPluginError('INVALID_INPUT', 'Invalid PAX size override in npm tarball.');
  }
  const effectiveSize = Number.parseInt(paxSizeRaw, 10);
  if (!Number.isSafeInteger(effectiveSize) || effectiveSize < 0 || effectiveSize > MAX_NPM_EXTRACTED_BYTES) {
    failPluginError('POLICY', 'PAX file size in npm tarball exceeds allowed limit.');
  }
  return effectiveSize;
}

function buildValidatedTarEntry(
  tarBuf: Buffer,
  header: TarHeaderFields,
  meta: TarMetadataState,
  totalDataBytes: number,
): {entry?: ParsedTarEntry; nextOffset: number; nextTotalDataBytes: number} {
  assertAllowedTarEntryType(header.typeflag, header.name);
  const paxPath = meta.nextPax?.path ?? meta.globalPax.path;
  const paxSizeRaw = meta.nextPax?.size ?? meta.globalPax.size;
  const paxLinkPath = meta.nextPax?.linkpath ?? meta.globalPax.linkpath;
  const effectivePath =
    paxPath ?? meta.nextGnuLongName ?? (header.prefix ? `${header.prefix}/${header.name}` : header.name);
  meta.nextPax = undefined;
  meta.nextGnuLongName = undefined;

  if (header.linkname.length > 0 || (paxLinkPath && paxLinkPath.length > 0)) {
    failPluginError('POLICY', `Refused link target on tar entry inside npm tarball: "${effectivePath.slice(0, 120)}".`);
  }

  const effectiveSize = resolveTarEntrySize(header.headerSize, paxSizeRaw);
  const dataEnd = header.dataStart + effectiveSize;
  if (dataEnd > tarBuf.length) {
    failPluginError('INVALID_INPUT', 'Truncated file payload in npm tarball.');
  }

  const nextOffset = header.dataStart + Math.ceil(effectiveSize / 512) * 512;
  const isDir =
    header.typeflag === '5' || (header.typeflag === '\0' && effectivePath.endsWith('/') && effectiveSize === 0);
  if (isDir) {
    if (effectiveSize !== 0) {
      failPluginError('INVALID_INPUT', 'Directory entry in npm tarball must have zero byte size.');
    }
    const segments = validateTarEntryPath(effectivePath, true);
    return {entry: segments ? {kind: 'dir', segments} : undefined, nextOffset, nextTotalDataBytes: totalDataBytes};
  }

  const segments = validateTarEntryPath(effectivePath, false)!;
  const nextTotalDataBytes = totalDataBytes + effectiveSize;
  if (nextTotalDataBytes > MAX_NPM_EXTRACTED_BYTES) {
    failPluginError('POLICY', `Refused npm tarball exceeding ${MAX_NPM_EXTRACTED_BYTES} byte extracted size limit.`);
  }
  return {
    entry: {kind: 'file', segments, dataStart: header.dataStart, dataEnd},
    nextOffset,
    nextTotalDataBytes,
  };
}

function parseTarEntriesPass(tarBuf: Buffer, signal?: AbortSignal): ParsedTarEntry[] {
  const entries: ParsedTarEntry[] = [];
  const meta: TarMetadataState = {globalPax: {}};
  let totalDataBytes = 0;
  let totalHeaders = 0;
  let offset = 0;

  while (offset < tarBuf.length) {
    if (signal?.aborted) failPluginError('CANCELLED', 'npm tarball extraction aborted.');
    if (offset + 512 > tarBuf.length) {
      if (isZeroTarBlock(tarBuf, offset)) break;
      failPluginError('INVALID_INPUT', 'Truncated tar header in npm tarball.');
    }
    if (isZeroTarBlock(tarBuf, offset)) {
      if (offset + 512 >= tarBuf.length || isZeroTarBlock(tarBuf, offset + 512)) break;
      offset += 512;
      continue;
    }

    totalHeaders++;
    if (totalHeaders > MAX_NPM_TAR_ENTRIES * 3) {
      failPluginError(
        'POLICY',
        `npm tarball archive exceeds maximum allowed header count (${MAX_NPM_TAR_ENTRIES * 3}).`,
      );
    }

    const header = parseTarHeaderFields(tarBuf, offset);
    const nextMetaOffset = tryConsumeTarMetadataHeader(tarBuf, header, meta);
    if (nextMetaOffset !== null) {
      offset = nextMetaOffset;
      continue;
    }

    const parsed = buildValidatedTarEntry(tarBuf, header, meta, totalDataBytes);
    totalDataBytes = parsed.nextTotalDataBytes;
    if (parsed.entry) entries.push(parsed.entry);
    if (entries.length > MAX_NPM_TAR_ENTRIES) {
      failPluginError('POLICY', `npm tarball archive exceeds maximum allowed entry count (${MAX_NPM_TAR_ENTRIES}).`);
    }
    offset = parsed.nextOffset;
  }

  if (entries.length === 0) failPluginError('INVALID_INPUT', 'npm tarball archive is empty.');
  return entries;
}

function materializeTarEntriesPass(
  tarBuf: Buffer,
  entries: readonly ParsedTarEntry[],
  extractDir: string,
  signal?: AbortSignal,
): void {
  const canonicalExtract = realpathSync(extractDir);
  const writeFlags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC | (fsConstants.O_NOFOLLOW ?? 0);

  for (const entry of entries) {
    if (signal?.aborted) failPluginError('CANCELLED', 'npm tarball extraction aborted.');
    if (entry.kind === 'dir') {
      ensureSafeDirectoryChain(canonicalExtract, entry.segments);
      continue;
    }
    const parentDir = ensureSafeDirectoryChain(canonicalExtract, entry.segments.slice(0, -1));
    const fileName = entry.segments[entry.segments.length - 1]!;
    const targetPath = join(parentDir, fileName);
    let existing: ReturnType<typeof lstatSync> | undefined;
    try {
      existing = lstatSync(targetPath);
    } catch {
      existing = undefined;
    }
    if (existing && (existing.isSymbolicLink() || !existing.isFile())) {
      failPluginError(
        'POLICY',
        `Refused overwriting non-regular file or symlink during tarball extraction: "${fileName}".`,
      );
    }
    const fd = openSync(targetPath, writeFlags, 0o600);
    try {
      writeFileSync(fd, tarBuf.subarray(entry.dataStart!, entry.dataEnd!));
    } finally {
      closeSync(fd);
    }
  }
}

/**
 * Decompresses and extracts a `.tgz` archive entirely in TypeScript without spawning external `tar`:
 * enforces a strict 64 MiB uncompressed ceiling (anti-zip-bomb), validates every 512-byte ustar/PAX/GNU header
 * before writing a single byte to disk, allows ONLY regular files and directories (rejecting symlinks,
 * hardlinks, device nodes, FIFOs, and GNU long links), and writes files with `O_NOFOLLOW`.
 */
export function extractTarGzHardened(tgzBuf: Buffer, extractDir: string, signal?: AbortSignal): void {
  if (signal?.aborted) failPluginError('CANCELLED', 'npm tarball extraction aborted.');
  const tarBuf = decompressTarballHardened(tgzBuf);
  const entries = parseTarEntriesPass(tarBuf, signal);
  materializeTarEntriesPass(tarBuf, entries, extractDir, signal);
}
