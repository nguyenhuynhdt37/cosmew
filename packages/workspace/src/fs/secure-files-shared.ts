import {createHash} from 'node:crypto';
import {validWindowsName} from './windows-file-abi';

export class WriteBoundaryError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
export const fail = (code = 'UNSAFE_PATH'): never => {
  throw new WriteBoundaryError(code);
};
export type FileEncoding = 'utf-8' | 'utf-16le' | 'utf-16be';

export interface FileSnapshot {
  path: string;
  content: string | null;
  hash: string | null;
  dev: number | string | null;
  ino: number | string | null;
  mode: number;
  parents: {path: string; dev: number | string; ino: number | string}[];
  /** Thư mục gốc để mở khi file không nằm trong dự án. Bỏ trống với snapshot thuộc dự án. */
  base?: string;
  /** Khoá sổ cái và phân giải khi khác với `path` (đường dẫn tuyệt đối của file được cấp phép). */
  identity?: string;
  /** Thao tác di chuyển chỉ đổi chữ hoa/thường phân biệt mục thư mục chưa có với alias đang tồn tại của nó. */
  exactName?: true;
  /** Bảng mã BOM phát hiện được cho file UTF-16; bỏ trống hoặc `'utf-8'` cho UTF-8. */
  encoding?: FileEncoding;
}
export const contentHash = (s: string) => createHash('sha256').update(s).digest('hex');
export function writePath(path: string): string {
  if (
    !path ||
    path.length > 1024 ||
    /[\x00-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069\\]/.test(path) ||
    path.startsWith('/') ||
    /^[a-z]:/i.test(path) ||
    path.split('/').some(p => p === '..' || p === '' || p === '.') ||
    path.normalize('NFC') !== path ||
    (process.platform === 'win32' && !path.split('/').every(validWindowsName))
  )
    fail();
  return path;
}
export const MAX_PATCH_FILE_BYTES = 1024 * 1024;

export function decodeSecureText(bytes: Uint8Array): {content: string; encoding: FileEncoding} | undefined {
  if (bytes.length >= 2) {
    const utf16: 'utf-16le' | 'utf-16be' | undefined =
      bytes[0] === 0xff && bytes[1] === 0xfe
        ? 'utf-16le'
        : bytes[0] === 0xfe && bytes[1] === 0xff
          ? 'utf-16be'
          : undefined;
    if (utf16) {
      if (bytes.length % 2 !== 0) return undefined;
      try {
        const content = new TextDecoder(utf16, {fatal: true, ignoreBOM: true}).decode(bytes.subarray(2));
        if (content.includes('\0')) return undefined;
        return {content, encoding: utf16};
      } catch {
        return undefined;
      }
    }
  }
  if (bytes.includes(0)) return undefined;
  try {
    const content = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);
    return {content, encoding: 'utf-8'};
  } catch {
    return undefined;
  }
}

export function encodeSecureText(content: string, encoding?: FileEncoding): Buffer {
  if (encoding === 'utf-16le') {
    return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(content, 'utf16le')]);
  }
  if (encoding === 'utf-16be') {
    const payload = Buffer.from(content, 'utf16le');
    payload.swap16();
    return Buffer.concat([Buffer.from([0xfe, 0xff]), payload]);
  }
  return Buffer.from(content, 'utf8');
}

export interface SecureFilesBackend {
  readonly createdDirectories: string[];
  executionBytes(path: string, maxBytes: number): {bytes: Buffer; mode: number};
  executionDirectory(path: string): {names: string[]; identity: string};
  snapshot(path: string, base?: string, exactName?: true): FileSnapshot;
  revalidate(snapshot: FileSnapshot): void;
  recase(source: FileSnapshot, destination: FileSnapshot): FileSnapshot;
  removeEmpty?(path: string, expectedIdentity: string): void;
  apply(snapshot: FileSnapshot, content: string | null, mode?: number): void;
}
