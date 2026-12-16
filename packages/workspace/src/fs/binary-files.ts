import {MAX_IMAGE_GENERATION_BYTES, sniffImageMimeType} from '@cosmew/contracts';
import {randomUUID} from 'node:crypto';
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import {dirname, isAbsolute, join, relative, sep} from 'node:path';
import {
  POSIX_CLOSE_ON_EXEC,
  POSIX_EEXIST,
  POSIX_ENOENT,
  POSIX_ENOTSUP,
  POSIX_EPERM,
  cString,
  mapPosixErrno,
  openPosixParentDirectory,
  posixErrno,
  posixNative,
} from './posix-native';
import {WriteBoundaryError} from './secure-files-shared';

/** Default hard limit (20 MiB) on binary image writes; aliases the canonical `@cosmew/contracts` cap. */
export const MAX_BINARY_IMAGE_BYTES = MAX_IMAGE_GENERATION_BYTES;
export {sniffImageMimeType};

export interface BinaryWriteTargetOptions {
  baseRoot: string;
  targetPath: string;
  overwrite?: boolean;
}

export interface WriteBinaryFileOptions extends BinaryWriteTargetOptions {
  bytes: Uint8Array;
  maxBytes?: number;
  tempPrefix?: string;
}

const DEFAULT_CREATE_MODE = () => 0o644 & ~process.umask();
const POSIX_OPEN_PROBE_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | POSIX_CLOSE_ON_EXEC;
const POSIX_OPEN_TEMP_FLAGS =
  constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW | POSIX_CLOSE_ON_EXEC;
const DARWIN_RENAME_EXCL = 0x00000004;

function mapNodeErrno(error: unknown, fallback: 'UNSAFE_PATH' | 'WRITE_FAILED' = 'WRITE_FAILED'): WriteBoundaryError {
  if (error instanceof WriteBoundaryError) return error;
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === 'EEXIST') return new WriteBoundaryError('STALE_CONTENT');
  if (code === 'ELOOP' || code === 'ENOTDIR' || code === 'EISDIR') return new WriteBoundaryError('UNSAFE_PATH');
  return new WriteBoundaryError(fallback);
}

function parseRelativeTarget(baseRoot: string, targetPath: string): {parentSegments: string[]; fileName: string} {
  const rel = relative(baseRoot, targetPath);
  if (!rel || rel === '.' || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
    throw new WriteBoundaryError('UNSAFE_PATH');
  }
  const parts = rel.split(sep).filter(Boolean);
  if (parts.length === 0) throw new WriteBoundaryError('UNSAFE_PATH');
  for (const part of parts) {
    if (part === '.' || part === '..' || part.includes('\0')) throw new WriteBoundaryError('UNSAFE_PATH');
  }
  const fileName = parts.pop()!;
  return {parentSegments: parts, fileName};
}

function inspectPosixTarget(
  parentFd: number,
  fileNameBuf: Buffer,
  overwrite: boolean,
): {existed: boolean; mode: number} {
  const fd = posixNative!.symbols.openat(parentFd, fileNameBuf, POSIX_OPEN_PROBE_FLAGS, 0);
  if (fd < 0) {
    const err = posixErrno();
    if (err === POSIX_ENOENT) return {existed: false, mode: DEFAULT_CREATE_MODE()};
    throw mapPosixErrno(err, 'UNSAFE_PATH');
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new WriteBoundaryError('UNSAFE_PATH');
    if (!overwrite) throw new WriteBoundaryError('STALE_CONTENT');
    return {existed: true, mode: st.mode & 0o777};
  } finally {
    closeSync(fd);
  }
}

function writeAllBytes(fd: number, bytes: Uint8Array, mode: number): void {
  let offset = 0;
  while (offset < bytes.length) {
    const written = writeSync(fd, bytes, offset, bytes.length - offset);
    if (written <= 0) throw new WriteBoundaryError('WRITE_FAILED');
    offset += written;
  }
  if (process.platform !== 'win32') fchmodSync(fd, mode);
  fsyncSync(fd);
}

function publishPosixExclusive(parentFd: number, tempBuf: Buffer, fileNameBuf: Buffer): void {
  const symbols = posixNative!.symbols;
  if (symbols.linkat(parentFd, tempBuf, parentFd, fileNameBuf, 0) === 0) return;
  const err = posixErrno();
  if (err === POSIX_EEXIST) throw new WriteBoundaryError('STALE_CONTENT');
  // Filesystems without hardlink support (e.g. exFAT/FAT32): use Darwin RENAME_EXCL when available.
  if ((err === POSIX_EPERM || err === POSIX_ENOTSUP) && 'renameatx_np' in symbols) {
    if (symbols.renameatx_np(parentFd, tempBuf, parentFd, fileNameBuf, DARWIN_RENAME_EXCL) === 0) return;
    throw mapPosixErrno(posixErrno(), 'WRITE_FAILED');
  }
  throw mapPosixErrno(err, 'WRITE_FAILED');
}

function writeBinaryPosix(
  baseRoot: string,
  parentSegments: readonly string[],
  fileName: string,
  bytes: Uint8Array,
  overwrite: boolean,
  tempPrefix: string,
): {bytesWritten: number; existed: boolean} {
  const {fd: parentFd} = openPosixParentDirectory(baseRoot, parentSegments, true);
  const fileNameBuf = cString(fileName);
  const tempBuf = cString(`${tempPrefix}${randomUUID()}.tmp`);
  let tempCreated = false;
  try {
    const initial = inspectPosixTarget(parentFd, fileNameBuf, overwrite);
    const tmpFd = posixNative!.symbols.openat(parentFd, tempBuf, POSIX_OPEN_TEMP_FLAGS, 0o600);
    if (tmpFd < 0) throw mapPosixErrno(posixErrno(), 'WRITE_FAILED');
    tempCreated = true;
    try {
      writeAllBytes(tmpFd, bytes, initial.mode);
    } finally {
      closeSync(tmpFd);
    }

    const latest = inspectPosixTarget(parentFd, fileNameBuf, overwrite);
    if (!overwrite) {
      publishPosixExclusive(parentFd, tempBuf, fileNameBuf);
    } else {
      if (latest.existed && latest.mode !== initial.mode) {
        const reopen = posixNative!.symbols.openat(parentFd, tempBuf, constants.O_RDONLY | constants.O_NOFOLLOW, 0);
        if (reopen >= 0) {
          try {
            fchmodSync(reopen, latest.mode);
          } finally {
            closeSync(reopen);
          }
        }
      }
      if (posixNative!.symbols.renameat(parentFd, tempBuf, parentFd, fileNameBuf) !== 0) {
        throw mapPosixErrno(posixErrno(), 'WRITE_FAILED');
      }
      tempCreated = false;
    }
    return {bytesWritten: bytes.length, existed: latest.existed};
  } finally {
    if (tempCreated) posixNative!.symbols.unlinkat(parentFd, tempBuf, 0);
    closeSync(parentFd);
  }
}

function ensureNoSymlinkAncestorsFallback(
  baseRoot: string,
  parentSegments: readonly string[],
  create: boolean,
): boolean {
  try {
    const baseStat = lstatSync(baseRoot);
    if (baseStat.isSymbolicLink() || !baseStat.isDirectory()) throw new WriteBoundaryError('UNSAFE_PATH');
  } catch (error) {
    throw mapNodeErrno(error, 'UNSAFE_PATH');
  }
  let current = baseRoot;
  for (const segment of parentSegments) {
    current = join(current, segment);
    try {
      const st = lstatSync(current);
      if (st.isSymbolicLink() || !st.isDirectory()) throw new WriteBoundaryError('UNSAFE_PATH');
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw mapNodeErrno(error, 'UNSAFE_PATH');
      if (!create) return false;
      try {
        mkdirSync(current, {mode: 0o755});
        const created = lstatSync(current);
        if (created.isSymbolicLink() || !created.isDirectory()) throw new WriteBoundaryError('UNSAFE_PATH');
      } catch (mkError) {
        throw mapNodeErrno(mkError, 'WRITE_FAILED');
      }
    }
  }
  return true;
}

function inspectFallbackTarget(targetPath: string, overwrite: boolean): {existed: boolean; mode: number} {
  try {
    const st = lstatSync(targetPath);
    if (st.isSymbolicLink() || !st.isFile()) throw new WriteBoundaryError('UNSAFE_PATH');
    if (!overwrite) throw new WriteBoundaryError('STALE_CONTENT');
    return {existed: true, mode: st.mode & 0o777};
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return {existed: false, mode: DEFAULT_CREATE_MODE()};
    throw mapNodeErrno(error, 'UNSAFE_PATH');
  }
}

function writeBinaryFallback(
  baseRoot: string,
  parentSegments: readonly string[],
  targetPath: string,
  bytes: Uint8Array,
  overwrite: boolean,
  tempPrefix: string,
): {bytesWritten: number; existed: boolean} {
  ensureNoSymlinkAncestorsFallback(baseRoot, parentSegments, true);
  const initial = inspectFallbackTarget(targetPath, overwrite);
  const tempPath = join(dirname(targetPath), `${tempPrefix}${randomUUID()}.tmp`);
  const flags =
    constants.O_WRONLY |
    constants.O_CREAT |
    constants.O_EXCL |
    (typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0);
  let fd: number;
  try {
    fd = openSync(tempPath, flags, 0o600);
  } catch (error) {
    throw mapNodeErrno(error, 'WRITE_FAILED');
  }
  try {
    writeAllBytes(fd, bytes, initial.mode);
  } catch (error) {
    try {
      unlinkSync(tempPath);
    } catch {
      /* ignore cleanup error */
    }
    throw mapNodeErrno(error, 'WRITE_FAILED');
  } finally {
    closeSync(fd);
  }
  try {
    const latest = inspectFallbackTarget(targetPath, overwrite);
    if (!overwrite) {
      linkSync(tempPath, targetPath);
      unlinkSync(tempPath);
    } else {
      renameSync(tempPath, targetPath);
    }
    return {bytesWritten: bytes.length, existed: latest.existed};
  } catch (error) {
    try {
      unlinkSync(tempPath);
    } catch {
      /* ignore cleanup error */
    }
    throw mapNodeErrno(error, 'WRITE_FAILED');
  }
}

/**
 * Preflights a binary write destination inside `baseRoot` without creating directories or modifying files.
 * Rejects symlink ancestors, symlink/non-regular targets, and existing files when `overwrite` is `false`.
 */
export function assertBinaryWriteTargetAvailable(options: BinaryWriteTargetOptions): void {
  const {baseRoot, targetPath, overwrite = true} = options;
  const {parentSegments, fileName} = parseRelativeTarget(baseRoot, targetPath);
  if (posixNative) {
    const {fd: parentFd, missing} = openPosixParentDirectory(baseRoot, parentSegments, false);
    try {
      if (!missing) inspectPosixTarget(parentFd, cString(fileName), overwrite);
    } finally {
      closeSync(parentFd);
    }
    return;
  }
  if (ensureNoSymlinkAncestorsFallback(baseRoot, parentSegments, false)) {
    inspectFallbackTarget(targetPath, overwrite);
  }
}

/**
 * Atomically writes bounded binary data inside `baseRoot` while refusing symlinks on every ancestor
 * and on the destination itself. Uses descriptor-relative `openat`/`linkat`/`renameat` on POSIX.
 */
export function writeBinaryFileSecure(options: WriteBinaryFileOptions): {bytesWritten: number; existed: boolean} {
  const {
    baseRoot,
    targetPath,
    bytes,
    overwrite = true,
    maxBytes = MAX_BINARY_IMAGE_BYTES,
    tempPrefix = '.cosmew-img-',
  } = options;
  if (bytes.length === 0 || bytes.length > maxBytes) {
    throw new WriteBoundaryError('FILE_TOO_LARGE');
  }
  const {parentSegments, fileName} = parseRelativeTarget(baseRoot, targetPath);
  if (posixNative) {
    return writeBinaryPosix(baseRoot, parentSegments, fileName, bytes, overwrite, tempPrefix);
  }
  return writeBinaryFallback(baseRoot, parentSegments, targetPath, bytes, overwrite, tempPrefix);
}
