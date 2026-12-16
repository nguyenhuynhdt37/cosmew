import {randomBytes} from 'node:crypto';
import {chmodSync, lstatSync, mkdirSync, readFileSync, statSync, writeFileSync} from 'node:fs';
import {dirname} from 'node:path';

export interface KeyringEntryLike {
  getPassword(): Promise<string | null>;
  setPassword(password: string): Promise<void>;
  deleteCredential(): Promise<boolean>;
}

export type VaultBackendMode = 'file' | 'keychain' | 'keyring';

export const VAULT_KEY_FILENAME = 'vault.key';
export const VAULT_FILE_FILENAME = 'vault.v1.enc';
const MASTER_KEY_BYTES = 32;
const BASE64_KEY_PATTERN = /^[A-Za-z0-9+/=]{43,44}$/;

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

export function fileExistsAtPath(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

function assertPrivateParentDirectory(directory: string): void {
  mkdirSync(directory, {recursive: true, mode: 0o700});
  const stat = lstatSync(directory);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error('vault state directory must be a regular directory');
  }
}

/**
 * Reads and validates an existing 0600 file-based master key.
 * Returns `null` when the file does not exist; throws fail-closed on symlink, open permissions, or corrupt content.
 */
export function readValidatedKeyFile(keyPath: string): Buffer | null {
  let stat;
  try {
    stat = lstatSync(keyPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw error;
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error('vault key file must be a regular file');
  }
  if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) {
    throw new Error('vault key file permissions are too open (expected 0600)');
  }
  return parseMasterKeyBase64(readFileSync(keyPath, 'utf8'));
}

/**
 * Atomically creates `vault.key` with `O_CREAT | O_EXCL` (`flag: 'wx'`, mode `0600`).
 * If another Cosmew process raced to create the key first (`EEXIST`), reads and validates that key instead of overwriting.
 */
export function writeExclusiveKeyFile(keyPath: string, key: Buffer): Buffer {
  if (key.length !== MASTER_KEY_BYTES) {
    throw new Error('vault master key is malformed');
  }
  assertPrivateParentDirectory(dirname(keyPath));
  try {
    writeFileSync(keyPath, `${key.toString('base64')}\n`, {flag: 'wx', mode: 0o600});
    if (process.platform !== 'win32') chmodSync(keyPath, 0o600);
    return key;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') {
      const existing = readValidatedKeyFile(keyPath);
      if (existing) return existing;
    }
    throw error;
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
