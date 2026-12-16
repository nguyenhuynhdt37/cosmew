import {dlopen, read} from 'bun:ffi';
import {closeSync, constants, existsSync, fstatSync, openSync} from 'node:fs';
import {WriteBoundaryError} from './secure-files-shared';

/** Chỉ dùng libc hệ thống đáng tin. Không dùng shell, thư viện người dùng chọn hay helper native. */
function loadPosixLibc() {
  if (process.platform !== 'darwin' && process.platform !== 'linux') return null;
  const library =
    process.platform === 'darwin'
      ? '/usr/lib/libSystem.B.dylib'
      : [`/lib/${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-linux-gnu/libc.so.6`, '/lib64/libc.so.6'].find(path =>
          existsSync(path),
        );
  if (!library) return null;
  try {
    return dlopen(library, {
      fdopendir: {args: ['i32'], returns: 'ptr'},
      readdir: {args: ['ptr'], returns: 'ptr'},
      closedir: {args: ['ptr'], returns: 'i32'},
      openat: {args: ['i32', 'buffer', 'i32', 'u32'], returns: 'i32'},
      mkdirat: {args: ['i32', 'buffer', 'u32'], returns: 'i32'},
      unlinkat: {args: ['i32', 'buffer', 'i32'], returns: 'i32'},
      renameat: {args: ['i32', 'buffer', 'i32', 'buffer'], returns: 'i32'},
      linkat: {args: ['i32', 'buffer', 'i32', 'buffer', 'i32'], returns: 'i32'},
      ...(process.platform === 'darwin'
        ? {
            __error: {args: [], returns: 'ptr'} as const,
            renameatx_np: {args: ['i32', 'buffer', 'i32', 'buffer', 'u32'], returns: 'i32'} as const,
          }
        : {__errno_location: {args: [], returns: 'ptr'} as const}),
    });
  } catch {
    return null;
  }
}

export const posixNative = loadPosixLibc();

export const cString = (value: string): Buffer => Buffer.from(value + '\0');

export const posixErrno = (): number => {
  const symbols = posixNative!.symbols;
  return read.i32(('__error' in symbols ? symbols.__error : symbols.__errno_location)()!);
};

export const POSIX_CLOSE_ON_EXEC = process.platform === 'darwin' ? 0x1000000 : 0x80000;
export const POSIX_DIRECTORY_FLAGS =
  constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW | POSIX_CLOSE_ON_EXEC;
export const POSIX_ENOENT = 2;
export const POSIX_EEXIST = 17;
export const POSIX_ENOTDIR = 20;
export const POSIX_EISDIR = 21;
export const POSIX_ELOOP = process.platform === 'darwin' ? 62 : 40;
export const POSIX_EPERM = 1;
export const POSIX_ENOTSUP = process.platform === 'darwin' ? 45 : 95;

/** Ánh xạ các giá trị errno POSIX tầng thấp sang mã lỗi định kiểu `WriteBoundaryError`. */
export function mapPosixErrno(
  code: number,
  fallback: 'UNSAFE_PATH' | 'WRITE_FAILED' = 'WRITE_FAILED',
): WriteBoundaryError {
  if (code === POSIX_EEXIST) return new WriteBoundaryError('STALE_CONTENT');
  if (code === POSIX_ELOOP || code === POSIX_ENOTDIR || code === POSIX_EISDIR) {
    return new WriteBoundaryError('UNSAFE_PATH');
  }
  return new WriteBoundaryError(fallback);
}

/**
 * Duyệt các phân đoạn `segments` dưới `baseRoot` thuần qua `openat(..., O_DIRECTORY | O_NOFOLLOW)`,
 * tuỳ chọn tạo thư mục còn thiếu bằng `mkdirat`, và trả về fd thư mục cha đã ghim.
 */
export function openPosixParentDirectory(
  baseRoot: string,
  segments: readonly string[],
  create: boolean,
): {fd: number; missing: boolean} {
  if (!posixNative) throw new WriteBoundaryError('WRITE_UNAVAILABLE');
  let fd: number;
  try {
    fd = openSync(baseRoot, POSIX_DIRECTORY_FLAGS);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'ELOOP' || code === 'ENOTDIR' || code === 'ENOENT') {
      throw new WriteBoundaryError('UNSAFE_PATH');
    }
    throw new WriteBoundaryError('WRITE_FAILED');
  }

  try {
    if (!fstatSync(fd).isDirectory()) throw new WriteBoundaryError('UNSAFE_PATH');
    for (const segment of segments) {
      let next = posixNative.symbols.openat(fd, cString(segment), POSIX_DIRECTORY_FLAGS, 0);
      if (next < 0) {
        const err = posixErrno();
        if (err !== POSIX_ENOENT) throw mapPosixErrno(err, 'UNSAFE_PATH');
        if (!create) return {fd, missing: true};
        if (posixNative.symbols.mkdirat(fd, cString(segment), 0o755) !== 0) {
          const mkErr = posixErrno();
          if (mkErr !== POSIX_EEXIST) throw mapPosixErrno(mkErr, 'WRITE_FAILED');
        }
        next = posixNative.symbols.openat(fd, cString(segment), POSIX_DIRECTORY_FLAGS, 0);
        if (next < 0) throw mapPosixErrno(posixErrno(), 'UNSAFE_PATH');
      }
      closeSync(fd);
      fd = next;
    }
    return {fd, missing: false};
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}
