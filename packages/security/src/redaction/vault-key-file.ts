import {randomBytes} from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import {dirname, join} from 'node:path';

export interface KeyringEntryLike {
  getPassword(): Promise<string | null>;
  setPassword(password: string): Promise<void>;
  deleteCredential(): Promise<boolean>;
}

export type VaultBackendMode = 'file' | 'keychain' | 'keyring';

export const VAULT_KEY_FILENAME = 'vault.key';
export const VAULT_FILE_FILENAME = 'vault.v1.enc';
const MASTER_KEY_BYTES = 32;
const MAX_KEY_FILE_BYTES = 128;
const BASE64_KEY_PATTERN = /^[A-Za-z0-9+/=]{43,44}$/;
const NO_FOLLOW_FLAG = typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0;
const HARDLINK_UNSUPPORTED_CODES = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP']);

export function parseMasterKeyBase64(raw: string): Buffer {
  const trimmed = raw.trim();
  if (!BASE64_KEY_PATTERN.test(trimmed)) {
    throw new Error('vault master key is malformed');
  }
  const key = Buffer.from(trimmed, 'base64');
  if (key.length !== MASTER_KEY_BYTES) {
    throw new Error('vault master key is malformed');
  }
  return key;
}

function writeAllToFd(fd: number, data: Buffer): void {
  let offset = 0;
  while (offset < data.length) {
    offset += writeSync(fd, data, offset, data.length - offset);
  }
}

export function safeUnlink(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    /* dọn tệp tạm ở mức tốt nhất có thể */
  }
}

export function fileExistsAtPath(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return false;
    throw error;
  }
}

export function assertPrivateParentDirectory(directory: string): void {
  mkdirSync(directory, {recursive: true, mode: 0o700});
  const stat = lstatSync(directory);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error('vault state directory must be a regular directory');
  }
}

function readBoundedUtf8FromFd(fd: number, maxBytes: number): string {
  const buffer = Buffer.allocUnsafe(maxBytes + 1);
  let total = 0;
  while (total <= maxBytes) {
    const read = readSync(fd, buffer, total, buffer.length - total, null);
    if (read === 0) break;
    total += read;
  }
  if (total > maxBytes) {
    throw new Error('vault key file exceeds maximum size');
  }
  return buffer.subarray(0, total).toString('utf8');
}

/**
 * Đọc và kiểm tra tệp khoá chính 0600 hiện có.
 * Trả về `null` khi tệp không tồn tại; ném lỗi fail-closed nếu là symlink, quyền mở rộng, quá cỡ hoặc hỏng nội dung.
 */
export function readValidatedKeyFile(keyPath: string): Buffer | null {
  if (NO_FOLLOW_FLAG === 0) {
    try {
      const linkStat = lstatSync(keyPath);
      if (linkStat.isSymbolicLink() || !linkStat.isFile()) {
        throw new Error('vault key file must be a regular file');
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
      throw error;
    }
  }
  let fd: number;
  try {
    fd = openSync(keyPath, fsConstants.O_RDONLY | NO_FOLLOW_FLAG);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') return null;
    if (code === 'ELOOP' || code === 'EMLINK' || code === 'EISDIR') {
      throw new Error('vault key file must be a regular file');
    }
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) {
      throw new Error('vault key file must be a regular file');
    }
    if (stat.size > MAX_KEY_FILE_BYTES) {
      throw new Error('vault key file exceeds maximum size');
    }
    if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) {
      throw new Error('vault key file permissions are too open (expected 0600)');
    }
    return parseMasterKeyBase64(readBoundedUtf8FromFd(fd, MAX_KEY_FILE_BYTES));
  } finally {
    closeSync(fd);
  }
}

export function writePrivateExclusiveFile(filePath: string, payload: Buffer): void {
  const flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | NO_FOLLOW_FLAG;
  const fd = openSync(filePath, flags, 0o600);
  let completed = false;
  try {
    writeAllToFd(fd, payload);
    if (process.platform !== 'win32') fchmodSync(fd, 0o600);
    fsyncSync(fd);
    completed = true;
  } finally {
    closeSync(fd);
    if (!completed) safeUnlink(filePath);
  }
}

function writeExclusiveDirectFallback(keyPath: string, payload: Buffer, key: Buffer): Buffer {
  try {
    writePrivateExclusiveFile(keyPath, payload);
    return key;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') {
      const existing = readValidatedKeyFile(keyPath);
      if (existing) return existing;
    }
    throw error;
  }
}

/**
 * Tạo `vault.key` nguyên tử qua tệp tạm riêng đã fsync + `linkSync` (fallback sang `O_CREAT | O_EXCL` + `fsync`).
 * Nếu tiến trình Cosmew khác chạy đua tạo khoá trước (`EEXIST`), đọc và xác thực khoá đó thay vì ghi đè.
 */
export function writeExclusiveKeyFile(keyPath: string, key: Buffer): Buffer {
  if (key.length !== MASTER_KEY_BYTES) {
    throw new Error('vault master key is malformed');
  }
  const directory = dirname(keyPath);
  assertPrivateParentDirectory(directory);
  const payload = Buffer.from(`${key.toString('base64')}\n`, 'utf8');
  if (process.platform === 'win32') {
    return writeExclusiveDirectFallback(keyPath, payload, key);
  }

  const tmpPath = join(directory, `.vault.key.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  writePrivateExclusiveFile(tmpPath, payload);
  try {
    linkSync(tmpPath, keyPath);
    return key;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'EEXIST') {
      const existing = readValidatedKeyFile(keyPath);
      if (existing) return existing;
    }
    if (code && HARDLINK_UNSUPPORTED_CODES.has(code)) {
      safeUnlink(tmpPath);
      return writeExclusiveDirectFallback(keyPath, payload, key);
    }
    throw error;
  } finally {
    safeUnlink(tmpPath);
  }
}

export interface ResolveFileMasterKeyOptions {
  keyPath: string;
  vaultPath: string;
  /** Hàm đọc tuỳ chọn một lần cho khoá chính Keychain ADR 0198 khi nâng cấp tệp `vault.v1.enc` hiện có. */
  readLegacyMasterKey?: () => Promise<string | null>;
}

/**
 * Phân giải khoá chính AES-256-GCM 32 byte từ `vault.key` (ADR 0199):
 * 1. Đã có `vault.key`: xác thực và trả về, không gọi Keychain.
 * 2. Thiếu `vault.key` + đã có `vault.v1.enc`: thử nâng cấp một lần từ khoá chính Keychain ADR 0198,
 *    lưu vào `vault.key` (`0600`), và đóng lỗi an toàn nếu thiếu/bị từ chối để không bao giờ ghi đè `vault.v1.enc`.
 * 3. Thiếu `vault.key` + thiếu `vault.v1.enc`: tạo mới nguyên tử khoá 32 byte, không gọi Keychain.
 */
export async function resolveFileMasterKey(options: ResolveFileMasterKeyOptions): Promise<Buffer> {
  const existing = readValidatedKeyFile(options.keyPath);
  if (existing) return existing;

  if (fileExistsAtPath(options.vaultPath)) {
    const legacyRaw = options.readLegacyMasterKey ? await options.readLegacyMasterKey() : null;
    if (!legacyRaw) {
      throw new Error('vault master key is missing');
    }
    const legacyKey = parseMasterKeyBase64(legacyRaw);
    return writeExclusiveKeyFile(options.keyPath, legacyKey);
  }

  return writeExclusiveKeyFile(options.keyPath, randomBytes(MASTER_KEY_BYTES));
}
