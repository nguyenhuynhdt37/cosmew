import {createCipheriv, createDecipheriv, randomBytes} from 'node:crypto';
import {chmodSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync} from 'node:fs';
import {dirname} from 'node:path';

/**
 * Consolidated credential store (ADR 0198). macOS asks for Keychain access per item and per program, so a
 * profile with many accounts and MCP servers produced dozens of password prompts at every launch. Here every
 * secret lives in one AES-256-GCM file and only the 32-byte master key stays in the Keychain: one item, one prompt.
 * Items still present in the legacy per-item Keychain store are moved into the file the first time they are read.
 */

export interface KeyringEntryLike {
  getPassword(): Promise<string | null>;
  setPassword(password: string): Promise<void>;
  deleteCredential(): Promise<boolean>;
}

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
  /** Absolute path of the encrypted file. */
  path: string;
  /** Opens a Keychain-like entry; used for the master key and for legacy per-item entries. */
  openLegacy: (key: string) => Promise<KeyringEntryLike> | KeyringEntryLike;
}

export class EncryptedFileVault {
  private masterKey: Buffer | undefined;
  private cache: {mtimeMs: number; size: number; data: Map<string, string>} | undefined;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: EncryptedVaultOptions) {}

  entry(key: string): KeyringEntryLike {
    return {
      getPassword: () => this.serial(() => this.get(key)),
      setPassword: password => this.serial(() => this.set(key, password)),
      deleteCredential: () => this.serial(() => this.remove(key)),
    };
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async key(): Promise<Buffer> {
    if (this.masterKey) return this.masterKey;
    const entry = await this.options.openLegacy(MASTER_KEY_ACCOUNT);
    const stored = await entry.getPassword();
    if (stored) {
      const key = Buffer.from(stored, 'base64');
      if (key.length !== 32) throw new Error('vault master key is malformed');
      return (this.masterKey = key);
    }
    // A missing key with an existing file would make the file unreadable: never overwrite it silently.
    if (this.fileExists()) throw new Error('vault master key is missing');
    const created = randomBytes(32);
    await entry.setPassword(created.toString('base64'));
    return (this.masterKey = created);
  }

  private fileExists(): boolean {
    try {
      statSync(this.options.path);
      return true;
    } catch {
      return false;
    }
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
    const tmp = `${this.options.path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(body), {mode: 0o600});
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.options.path);
    const stat = statSync(this.options.path);
    this.cache = {mtimeMs: stat.mtimeMs, size: stat.size, data};
  }

  private async get(key: string): Promise<string | null> {
    const data = await this.load();
    const found = data.get(key);
    if (found !== undefined) return found;
    // Legacy per-item Keychain entry: migrate on first read, then drop the old item.
    const legacy = await this.options.openLegacy(key);
    const old = await legacy.getPassword();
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
 * Entry opener backed by one encrypted file plus a single Keychain master key (ADR 0198), so macOS shows one
 * Keychain prompt instead of one per stored secret. Legacy Keychain items migrate on first read.
 */
export function encryptedFileEntryOpener(path: string): (key: string) => KeyringEntryLike {
  const vault = new EncryptedFileVault({path, openLegacy: openKeychainEntry});
  return key => vault.entry(key);
}
