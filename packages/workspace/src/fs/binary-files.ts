import {randomUUID} from 'node:crypto';
import {
  closeSync,
  constants,
  fchmodSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import {dirname, join, relative, sep} from 'node:path';
import type {ImageMimeType} from '@cosmew/contracts';
import {WriteBoundaryError} from './secure-files';

export const MAX_BINARY_IMAGE_BYTES = 20 * 1024 * 1024;

/** Detects an image container strictly from magic bytes (never trusts provider MIME headers alone). */
export function sniffImageMimeType(bytes: Uint8Array): ImageMimeType | null {
  if (bytes.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  // GIF87a / GIF89a
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif';
  }
  return null;
}

export function extensionForImageMime(mimeType: ImageMimeType): string {
  switch (mimeType) {
    case 'image/png':
      return '.png';
    case 'image/jpeg':
      return '.jpg';
    case 'image/webp':
      return '.webp';
    case 'image/gif':
      return '.gif';
  }
}

function ensureNoSymlinkAncestors(baseRoot: string, targetDir: string): void {
  const baseStat = lstatSync(baseRoot);
  if (baseStat.isSymbolicLink() || !baseStat.isDirectory()) {
    throw new WriteBoundaryError('UNSAFE_PATH');
  }
  const rel = relative(baseRoot, targetDir);
  if (rel.startsWith('..') || (rel.length > 0 && rel.startsWith(sep))) {
    throw new WriteBoundaryError('UNSAFE_PATH');
  }
  if (!rel || rel === '.') return;
  let current = baseRoot;
  for (const segment of rel.split(sep).filter(Boolean)) {
    current = join(current, segment);
    try {
      const st = lstatSync(current);
      if (st.isSymbolicLink() || !st.isDirectory()) throw new WriteBoundaryError('UNSAFE_PATH');
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
      mkdirSync(current, {mode: 0o755});
      const created = lstatSync(current);
      if (created.isSymbolicLink() || !created.isDirectory()) throw new WriteBoundaryError('UNSAFE_PATH');
    }
  }
}

export interface WriteBinaryFileOptions {
  baseRoot: string;
  targetPath: string;
  bytes: Uint8Array;
  overwrite?: boolean;
}

/**
 * Atomically writes bounded binary data inside `baseRoot` while refusing symlinks on every ancestor
 * and on the destination itself. Uses `O_CREAT | O_EXCL | O_NOFOLLOW` for the staging file.
 */
export function writeBinaryFileSecure(options: WriteBinaryFileOptions): {bytesWritten: number; existed: boolean} {
  const {baseRoot, targetPath, bytes, overwrite = true} = options;
  if (bytes.length === 0 || bytes.length > MAX_BINARY_IMAGE_BYTES) {
    throw new WriteBoundaryError('FILE_TOO_LARGE');
  }
  const parentDir = dirname(targetPath);
  ensureNoSymlinkAncestors(baseRoot, parentDir);

  let existed = false;
  try {
    const destStat = lstatSync(targetPath);
    if (destStat.isSymbolicLink() || !destStat.isFile()) {
      throw new WriteBoundaryError('UNSAFE_PATH');
    }
    if (!overwrite) throw new WriteBoundaryError('STALE_CONTENT');
    existed = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
  }

  const tempPath = join(parentDir, `.cosmew-img-${randomUUID()}.tmp`);
  const flags =
    constants.O_WRONLY |
    constants.O_CREAT |
    constants.O_EXCL |
    (typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0);
  const fd = openSync(tempPath, flags, 0o600);
  try {
    let offset = 0;
    while (offset < bytes.length) {
      const written = writeSync(fd, bytes, offset, bytes.length - offset);
      if (written <= 0) throw new WriteBoundaryError('WRITE_FAILED');
      offset += written;
    }
    if (process.platform !== 'win32') {
      fchmodSync(fd, 0o644 & ~process.umask());
    }
    fsyncSync(fd);
  } catch (error) {
    try {
      unlinkSync(tempPath);
    } catch {
      /* ignore cleanup error */
    }
    throw error;
  } finally {
    closeSync(fd);
  }

  try {
    // Re-check destination immediately before publishing to guard against symlink swap.
    try {
      const latest = lstatSync(targetPath);
      if (latest.isSymbolicLink() || !latest.isFile()) throw new WriteBoundaryError('UNSAFE_PATH');
      if (!overwrite) throw new WriteBoundaryError('STALE_CONTENT');
      existed = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
    }
    if (!existed && !overwrite) {
      linkSync(tempPath, targetPath);
      unlinkSync(tempPath);
    } else {
      renameSync(tempPath, targetPath);
    }
  } catch (error) {
    try {
      unlinkSync(tempPath);
    } catch {
      /* ignore cleanup error */
    }
    throw error;
  }

  return {bytesWritten: bytes.length, existed};
}
