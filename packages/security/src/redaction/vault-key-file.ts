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
    /* best-effort cleanup of temp file */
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
 * Reads and validates an existing 0600 file-based master key.
 * Returns `null` when the file does not exist; throws fail-closed on symlink, open permissions, oversized, or corrupt content.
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
 * Atomically creates `vault.key` via a synced private temp file + `linkSync` (falling back to `O_CREAT | O_EXCL` + `fsync`).
 * If another Cosmew process raced to create the key first (`EEXIST`), reads and validates that key instead of overwriting.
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
  /** Optional one-time reader for ADR 0198 Keychain master key when upgrading an existing `vault.v1.enc`. */
  readLegacyMasterKey?: () => Promise<string | null>;
}

/**
 * Resolves the 32-byte AES-256-GCM master key from `vault.key` (ADR 0199):
 * 1. Existing `vault.key`: validated and returned with zero Keychain calls.
 * 2. Missing `vault.key` + existing `vault.v1.enc`: attempts one-time upgrade from ADR 0198 Keychain master key,
 *    persists it into `vault.key` (`0600`), and fails closed if missing/denied so `vault.v1.enc` is never overwritten.
 * 3. Missing `vault.key` + missing `vault.v1.enc`: creates a fresh 32-byte key atomically with zero Keychain calls.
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
