import {createCipheriv, createDecipheriv, randomBytes} from 'node:crypto';
import {chmodSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {
  VAULT_FILE_FILENAME,
  VAULT_KEY_FILENAME,
  fileExistsAtPath,
  parseMasterKeyBase64,
  resolveFileMasterKey,
  type KeyringEntryLike,
  type VaultBackendMode,
} from './vault-key-file';
import {runVaultLegacyMigration, type LegacyMigrationOptions, type LegacyMigrationReport} from './vault-migration';

export type {KeyringEntryLike, LegacyMigrationOptions, LegacyMigrationReport, VaultBackendMode};

/**
 * Consolidated AES-256-GCM credential store (ADR 0198 & ADR 0199).
 *
 * macOS Keychain (`SecKeychain`) prompts per item and per binary signature (`bun` vs compiled `cosmew` vs upgrades).
 * ADR 0199 defaults macOS to a 0600 file-based master key (`vault.key`) paired with `vault.v1.enc` so normal launches
 * never trigger Apple password prompts. Keychain master-key mode (`COSMEW_VAULT_BACKEND=keychain`) remains opt-in with
 * strict session circuit-breakers so a single cancel/denial never causes a prompt storm.
 */

// Keep the legacy keyring service identity so existing credentials remain accessible.
const KEYRING_SERVICE = 'hannes.provider-auth.v1';
const FILE_VERSION = 1;
const MASTER_KEY_ACCOUNT = 'vault-master-key-v1';
const TAG_LENGTH = 16;
const AAD = Buffer.from('cosmew-vault-file-v1');

interface EncryptedFile {
  v: number;
  iv: string;
  tag: string;
  ct: string;
}

export interface EncryptedVaultOptions {
  /** Absolute path of the encrypted vault file. */
  path: string;
  /** Optional path of the 0600 master key file (ADR 0199). When set, Keychain is bypassed during normal startup. */
  keyFilePath?: string;
  /** Opens a Keychain-like entry; used for keychain mode, one-time ADR 0198 upgrade, and explicit migration. */
  openLegacy?: (key: string) => Promise<KeyringEntryLike> | KeyringEntryLike;
  /** Automatically query `openLegacy` on cache miss. Defaults to `false` when `keyFilePath` is set. */
  migrateLegacyOnRead?: boolean;
  /** Also remove keys from `openLegacy` during `deleteCredential()`. Defaults to `migrateLegacyOnRead`. */
  deleteLegacyOnRemove?: boolean;
}

export class EncryptedFileVault {
  private masterKey: Buffer | undefined;
  private masterKeyFailure: Error | undefined;
  private cache: {mtimeMs: number; size: number; data: Map<string, string>} | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly legacyChecked = new Set<string>();
  private legacyAborted = false;
  private readonly migrateLegacyOnRead: boolean;
  private readonly deleteLegacyOnRemove: boolean;

  constructor(private readonly options: EncryptedVaultOptions) {
    this.migrateLegacyOnRead = options.migrateLegacyOnRead ?? !options.keyFilePath;
    this.deleteLegacyOnRemove = options.deleteLegacyOnRemove ?? this.migrateLegacyOnRead;
  }

  entry(key: string): KeyringEntryLike {
    return {
      getPassword: () => this.serial(() => this.get(key)),
      setPassword: password => this.serial(() => this.set(key, password)),
      deleteCredential: () => this.serial(() => this.remove(key)),
    };
  }

  /**
   * Explicitly migrates credential keys (including multipart chunks) from the legacy Keychain into `vault.v1.enc`.
   * Aborts immediately on any Keychain denial/error instead of looping into a prompt storm.
   */
  migrateLegacyKeys(keys: readonly string[], options: LegacyMigrationOptions = {}): Promise<LegacyMigrationReport> {
    return this.serial(() =>
      runVaultLegacyMigration(
        {
          openLegacy: this.options.openLegacy,
          loadVaultData: () => this.load(),
          saveVaultData: data => this.save(data),
          ensureMasterKey: async () => {
            await this.key();
          },
          vaultExists: () => fileExistsAtPath(this.options.path),
          onLegacyAborted: () => {
            this.legacyAborted = true;
          },
        },
        keys,
        options,
      ),
    );
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async key(): Promise<Buffer> {
    if (this.masterKey) return this.masterKey;
    if (this.masterKeyFailure) throw this.masterKeyFailure;
    try {
      const resolved = this.options.keyFilePath
        ? await resolveFileMasterKey({
            keyPath: this.options.keyFilePath,
            vaultPath: this.options.path,
            readLegacyMasterKey: this.options.openLegacy
              ? async () => (await this.options.openLegacy!(MASTER_KEY_ACCOUNT)).getPassword()
              : undefined,
          })
        : await this.resolveKeychainMasterKey();
      return (this.masterKey = resolved);
    } catch (error) {
      const normalized = error instanceof Error ? error : new Error(String(error));
      this.masterKeyFailure = normalized;
      throw normalized;
    }
  }

  private async resolveKeychainMasterKey(): Promise<Buffer> {
    if (!this.options.openLegacy) throw new Error('vault master key backend is not configured');
    const entry = await this.options.openLegacy(MASTER_KEY_ACCOUNT);
    const stored = await entry.getPassword();
    if (stored) return parseMasterKeyBase64(stored);
    // A missing key with an existing file would make the file unreadable: never overwrite it silently.
    if (fileExistsAtPath(this.options.path)) throw new Error('vault master key is missing');
    const created = randomBytes(32);
    await entry.setPassword(created.toString('base64'));
    return created;
  }

  private async load(): Promise<Map<string, string>> {
    let stat;
    try {
      stat = statSync(this.options.path);
    } catch {
      this.cache = undefined;
      return new Map();
    }
    if (this.cache && this.cache.mtimeMs === stat.mtimeMs && this.cache.size === stat.size) return this.cache.data;
    const file = JSON.parse(readFileSync(this.options.path, 'utf8')) as EncryptedFile;
    if (file.v !== FILE_VERSION) throw new Error('unsupported vault file version');
    const decipher = createDecipheriv('aes-256-gcm', await this.key(), Buffer.from(file.iv, 'base64'), {
      authTagLength: TAG_LENGTH,
    });
    decipher.setAAD(AAD);
    const tag = Buffer.from(file.tag, 'base64');
    if (tag.length !== TAG_LENGTH) throw new Error('vault file authentication tag is malformed');
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(Buffer.from(file.ct, 'base64')), decipher.final()]);
    const data = new Map<string, string>(Object.entries(JSON.parse(plain.toString('utf8')) as Record<string, string>));
    this.cache = {mtimeMs: stat.mtimeMs, size: stat.size, data};
    return data;
  }

  private async save(data: Map<string, string>): Promise<void> {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', await this.key(), iv, {authTagLength: TAG_LENGTH});
    cipher.setAAD(AAD);
    const ct = Buffer.concat([cipher.update(JSON.stringify(Object.fromEntries(data)), 'utf8'), cipher.final()]);
    const body: EncryptedFile = {
      v: FILE_VERSION,
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      ct: ct.toString('base64'),
    };
    mkdirSync(dirname(this.options.path), {recursive: true, mode: 0o700});
    const tmp = `${this.options.path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(tmp, JSON.stringify(body), {flag: 'wx', mode: 0o600});
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.options.path);
    const stat = statSync(this.options.path);
    this.cache = {mtimeMs: stat.mtimeMs, size: stat.size, data};
  }

  private async get(key: string): Promise<string | null> {
    const data = await this.load();
    const found = data.get(key);
    if (found !== undefined) return found;
    if (!this.migrateLegacyOnRead || !this.options.openLegacy || this.legacyAborted || this.legacyChecked.has(key)) {
      return null;
    }
    let legacy: KeyringEntryLike;
    let old: string | null;
    try {
      legacy = await this.options.openLegacy(key);
      old = await legacy.getPassword();
    } catch (error) {
      // Stop further legacy Keychain queries in this process to prevent a prompt storm on Cancel/Deny.
      this.legacyAborted = true;
      throw error;
    }
    this.legacyChecked.add(key);
    if (old === null || old === undefined) return null;
    const next = new Map(data);
    next.set(key, old);
    await this.save(next);
    await legacy.deleteCredential().catch(() => false);
    return old;
  }

  private async set(key: string, password: string): Promise<void> {
    const next = new Map(await this.load());
    next.set(key, password);
    await this.save(next);
  }

  private async remove(key: string): Promise<boolean> {
    const data = await this.load();
    const had = data.has(key);
    if (had) {
      const next = new Map(data);
      next.delete(key);
      await this.save(next);
    }
    if (!this.deleteLegacyOnRemove || !this.options.openLegacy || this.legacyAborted) return had;
    const legacy = await this.options.openLegacy(key);
    const removedLegacy = await legacy.deleteCredential().catch(() => false);
    return had || removedLegacy;
  }
}

export async function openKeychainEntry(key: string): Promise<KeyringEntryLike> {
  const {AsyncEntry} = await import('@napi-rs/keyring');
  // Require persistent Secret Service on Linux, never silently switch backend.
  return new AsyncEntry(KEYRING_SERVICE, key, {linux: {store: 'secret-service'}});
}

/**
 * Default macOS entry opener (ADR 0199): stores secrets in `vault.v1.enc` encrypted by a 0600 `vault.key` file.
 * Zero Keychain prompts on normal startup; upgrades an existing ADR 0198 `vault.v1.enc` master key once if needed.
 */
export function fileKeyEncryptedEntryOpener(
  directory: string,
  options: {openLegacy?: (key: string) => Promise<KeyringEntryLike> | KeyringEntryLike} = {},
): (key: string) => KeyringEntryLike {
  const vault = new EncryptedFileVault({
    path: join(directory, VAULT_FILE_FILENAME),
    keyFilePath: join(directory, VAULT_KEY_FILENAME),
    openLegacy: options.openLegacy ?? openKeychainEntry,
    migrateLegacyOnRead: false,
    deleteLegacyOnRemove: false,
  });
  return key => vault.entry(key);
}

/**
 * Opt-in entry opener backed by `vault.v1.enc` plus one Keychain master key (`COSMEW_VAULT_BACKEND=keychain`, ADR 0198).
 * Disables automatic per-key legacy Keychain scanning on startup so missing keys never trigger prompt storms.
 */
export function encryptedFileEntryOpener(
  path: string,
  options: {migrateLegacyOnRead?: boolean; deleteLegacyOnRemove?: boolean} = {},
): (key: string) => KeyringEntryLike {
  const vault = new EncryptedFileVault({
    path,
    openLegacy: openKeychainEntry,
    migrateLegacyOnRead: options.migrateLegacyOnRead ?? false,
    deleteLegacyOnRemove: options.deleteLegacyOnRemove ?? false,
  });
  return key => vault.entry(key);
}
