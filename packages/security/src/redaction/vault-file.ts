import {createCipheriv, createDecipheriv, randomBytes} from 'node:crypto';
import {closeSync, constants as fsConstants, fstatSync, lstatSync, openSync, readFileSync, renameSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {
  VAULT_FILE_FILENAME,
  VAULT_KEY_FILENAME,
  assertPrivateParentDirectory,
  fileExistsAtPath,
  parseMasterKeyBase64,
  resolveFileMasterKey,
  safeUnlink,
  writePrivateExclusiveFile,
  type KeyringEntryLike,
  type VaultBackendMode,
} from './vault-key-file';
import {runVaultLegacyMigration, type LegacyMigrationOptions, type LegacyMigrationReport} from './vault-migration';

export type {KeyringEntryLike, LegacyMigrationOptions, LegacyMigrationReport, VaultBackendMode};

/**
 * Kho lưu thông tin xác thực AES-256-GCM hợp nhất (ADR 0198 & ADR 0199).
 *
 * macOS Keychain (`SecKeychain`) hỏi mật khẩu theo từng mục và chữ ký binary (`bun`, `cosmew` biên dịch, bản nâng cấp).
 * ADR 0199 mặc định trên macOS dùng khoá chính dạng tệp 0600 (`vault.key`) ghép với `vault.v1.enc` để khởi chạy
 * bình thường không bật hộp thoại mật khẩu Apple. Chế độ khoá chính Keychain (`COSMEW_VAULT_BACKEND=keychain`) vẫn
 * có thể bật tuỳ chọn với bộ ngắt mạch nghiêm ngặt theo phiên để một lần huỷ/từ chối không gây bão prompt.
 */

// Giữ nguyên định danh dịch vụ keyring cũ để các thông tin xác thực hiện có vẫn truy cập được.
const KEYRING_SERVICE = 'hannes.provider-auth.v1';
const FILE_VERSION = 1;
const MASTER_KEY_ACCOUNT = 'vault-master-key-v1';
const TAG_LENGTH = 16;
const AAD = Buffer.from('cosmew-vault-file-v1');
const NO_FOLLOW_FLAG = typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0;

function readRegularVaultFile(vaultPath: string): {
  raw: string;
  fileStat: {mtimeMs: number; size: number; ino: number};
} {
  let fd: number;
  try {
    fd = openSync(vaultPath, fsConstants.O_RDONLY | NO_FOLLOW_FLAG);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'ELOOP' || code === 'EMLINK' || code === 'EISDIR') {
      throw new Error('vault file must be a regular file');
    }
    throw error;
  }
  try {
    const fileStat = fstatSync(fd);
    if (!fileStat.isFile()) {
      throw new Error('vault file must be a regular file');
    }
    return {raw: readFileSync(fd, 'utf8'), fileStat};
  } finally {
    closeSync(fd);
  }
}

function writeAtomicVaultFile(tmpPath: string, targetPath: string, serialized: string): void {
  writePrivateExclusiveFile(tmpPath, Buffer.from(serialized, 'utf8'));
  try {
    renameSync(tmpPath, targetPath);
  } catch (error) {
    safeUnlink(tmpPath);
    throw error;
  }
}

interface EncryptedFile {
  v: number;
  iv: string;
  tag: string;
  ct: string;
}

export interface EncryptedVaultOptions {
  /** Đường dẫn tuyệt đối của tệp vault đã mã hoá. */
  path: string;
  /** Đường dẫn tuỳ chọn tới tệp khoá chính 0600 (ADR 0199). Khi đặt, bỏ qua Keychain lúc khởi động thường. */
  keyFilePath?: string;
  /** Mở mục kiểu Keychain; dùng cho chế độ keychain, nâng cấp ADR 0198 một lần và di trú tường minh. */
  openLegacy?: (key: string) => Promise<KeyringEntryLike> | KeyringEntryLike;
  /** Tự động truy vấn `openLegacy` khi trượt cache. Mặc định là `false` khi đã thiết lập `keyFilePath`. */
  migrateLegacyOnRead?: boolean;
  /** Đồng thời xoá khoá khỏi `openLegacy` khi gọi `deleteCredential()`. Mặc định theo `migrateLegacyOnRead`. */
  deleteLegacyOnRemove?: boolean;
}

export class EncryptedFileVault {
  private masterKey: Buffer | undefined;
  private masterKeyFailure: Error | undefined;
  private legacyMasterKeyFailure: Error | undefined;
  private cache: {mtimeMs: number; size: number; ino: number; data: Map<string, string>} | undefined;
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
   * Di trú tường minh các khoá xác thực (gồm cả phần chia mảnh) từ Keychain cũ sang `vault.v1.enc`.
   * Dừng ngay khi gặp bất kỳ lỗi hoặc từ chối Keychain nào thay vì lặp gây bão hộp thoại.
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
    if (!this.options.keyFilePath && this.masterKeyFailure) throw this.masterKeyFailure;
    try {
      const resolved = this.options.keyFilePath
        ? await resolveFileMasterKey({
            keyPath: this.options.keyFilePath,
            vaultPath: this.options.path,
            readLegacyMasterKey: this.options.openLegacy ? () => this.readLegacyKeychainMasterKey() : undefined,
          })
        : await this.resolveKeychainMasterKey();
      return (this.masterKey = resolved);
    } catch (error) {
      const normalized = error instanceof Error ? error : new Error(String(error));
      if (!this.options.keyFilePath) this.masterKeyFailure = normalized;
      throw normalized;
    }
  }

  private async readLegacyKeychainMasterKey(): Promise<string | null> {
    if (this.legacyMasterKeyFailure) throw this.legacyMasterKeyFailure;
    try {
      return await (await this.options.openLegacy!(MASTER_KEY_ACCOUNT)).getPassword();
    } catch (error) {
      const normalized = error instanceof Error ? error : new Error(String(error));
      this.legacyMasterKeyFailure = normalized;
      throw normalized;
    }
  }

  private async resolveKeychainMasterKey(): Promise<Buffer> {
    if (!this.options.openLegacy) throw new Error('vault master key backend is not configured');
    const entry = await this.options.openLegacy(MASTER_KEY_ACCOUNT);
    const stored = await entry.getPassword();
    if (stored) return parseMasterKeyBase64(stored);
    // Thiếu khoá khi tệp đã tồn tại sẽ khiến tệp không đọc được: tuyệt đối không âm thầm ghi đè.
    if (fileExistsAtPath(this.options.path)) throw new Error('vault master key is missing');
    const created = randomBytes(32);
    await entry.setPassword(created.toString('base64'));
    return created;
  }

  private async load(): Promise<Map<string, string>> {
    let stat;
    try {
      stat = lstatSync(this.options.path);
    } catch (error) {
      this.cache = undefined;
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return new Map();
      throw error;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      this.cache = undefined;
      throw new Error('vault file must be a regular file');
    }
    if (
      this.cache &&
      this.cache.mtimeMs === stat.mtimeMs &&
      this.cache.size === stat.size &&
      this.cache.ino === stat.ino
    ) {
      return this.cache.data;
    }
    this.cache = undefined;
    const {raw, fileStat} = readRegularVaultFile(this.options.path);
    const file = JSON.parse(raw) as EncryptedFile;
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
    this.cache = {mtimeMs: fileStat.mtimeMs, size: fileStat.size, ino: fileStat.ino, data};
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
    assertPrivateParentDirectory(dirname(this.options.path));
    const tmp = `${this.options.path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    writeAtomicVaultFile(tmp, this.options.path, JSON.stringify(body));
    const stat = lstatSync(this.options.path);
    this.cache = {mtimeMs: stat.mtimeMs, size: stat.size, ino: stat.ino, data};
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
      // Dừng mọi truy vấn Keychain cũ khác trong tiến trình này để tránh bão hộp thoại khi người dùng Huỷ/Từ chối.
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
  // Yêu cầu Secret Service bền vững trên Linux, không bao giờ âm thầm chuyển backend.
  return new AsyncEntry(KEYRING_SERVICE, key, {linux: {store: 'secret-service'}});
}

/**
 * Trình mở mục macOS mặc định (ADR 0199): lưu bí mật trong `vault.v1.enc` mã hoá bằng tệp `vault.key` 0600.
 * Không bật hộp thoại Keychain khi khởi chạy thường; nâng cấp khoá chính ADR 0198 của `vault.v1.enc` một lần nếu cần.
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
 * Trình mở mục tuỳ chọn dùng `vault.v1.enc` kết hợp một khoá chính Keychain (`COSMEW_VAULT_BACKEND=keychain`, ADR 0198).
 * Tắt quét tự động từng khoá trên Keychain cũ khi khởi động để khoá thiếu không gây bão hộp thoại.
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
