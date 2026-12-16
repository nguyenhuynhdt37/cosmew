import {afterEach, expect, test} from 'bun:test';
import {chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  EncryptedFileVault,
  SecureVault,
  VAULT_FILE_FILENAME,
  VAULT_KEY_FILENAME,
  fileKeyEncryptedEntryOpener,
  isSecretFile,
  readValidatedKeyFile,
  writeExclusiveKeyFile,
  type KeyringEntryLike,
} from '@cosmew/security';
import {resolveVaultBackendMode} from '../../apps/cli/src/app/startup-services';

/** In-memory stand-in for the macOS Keychain that counts every item access (each one is a prompt on macOS). */
function fakeKeychain(seed: Record<string, string> = {}) {
  const items = new Map(Object.entries(seed));
  const touched: string[] = [];
  const open = (key: string): KeyringEntryLike => ({
    async getPassword() {
      touched.push(key);
      return items.get(key) ?? null;
    },
    async setPassword(value) {
      items.set(key, value);
    },
    async deleteCredential() {
      return items.delete(key);
    },
  });
  return {items, touched, open};
}

const dirs: string[] = [];
const tempFile = () => {
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-vault-'));
  dirs.push(dir);
  return join(dir, 'vault.v1.enc');
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, {recursive: true, force: true});
});

test('secrets round-trip through the file and never appear in it as plaintext', async () => {
  const keychain = fakeKeychain();
  const path = tempFile();
  const vault = new EncryptedFileVault({path, openLegacy: keychain.open});
  await vault.entry('a').setPassword('sk-very-secret-value');
  expect(await vault.entry('a').getPassword()).toBe('sk-very-secret-value');
  expect(readFileSync(path, 'utf8')).not.toContain('sk-very-secret-value');
  // A fresh process (new instance) reads the same data with the master key from the Keychain.
  const again = new EncryptedFileVault({path, openLegacy: keychain.open});
  expect(await again.entry('a').getPassword()).toBe('sk-very-secret-value');
  expect(await again.entry('missing').getPassword()).toBeNull();
});

test('many secrets cost one Keychain item access per launch (the prompt storm)', async () => {
  const keychain = fakeKeychain();
  const path = tempFile();
  const first = new EncryptedFileVault({path, openLegacy: keychain.open});
  for (let i = 0; i < 25; i++) await first.entry(`k${i}`).setPassword(`v${i}`);
  keychain.touched.length = 0;
  const launch = new EncryptedFileVault({path, openLegacy: keychain.open});
  for (let i = 0; i < 25; i++) expect(await launch.entry(`k${i}`).getPassword()).toBe(`v${i}`);
  expect(keychain.touched).toEqual(['vault-master-key-v1']);
});

test('legacy per-item Keychain secrets migrate on first read and are then removed from the Keychain', async () => {
  const keychain = fakeKeychain({legacy: 'old-secret'});
  const path = tempFile();
  const vault = new EncryptedFileVault({path, openLegacy: keychain.open});
  expect(await vault.entry('legacy').getPassword()).toBe('old-secret');
  expect(keychain.items.has('legacy')).toBe(false);
  expect(await vault.entry('legacy').getPassword()).toBe('old-secret');
});

test('a tampered file or a lost master key fails closed instead of returning or overwriting data', async () => {
  const keychain = fakeKeychain();
  const path = tempFile();
  const vault = new EncryptedFileVault({path, openLegacy: keychain.open});
  await vault.entry('a').setPassword('secret');

  const body = JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(path, JSON.stringify({...body, ct: Buffer.from('tampered').toString('base64')}));
  await expect(new EncryptedFileVault({path, openLegacy: keychain.open}).entry('a').getPassword()).rejects.toThrow();

  writeFileSync(path, JSON.stringify({...body, tag: Buffer.alloc(4).toString('base64')}));
  await expect(new EncryptedFileVault({path, openLegacy: keychain.open}).entry('a').getPassword()).rejects.toThrow(
    /tag/,
  );

  writeFileSync(path, JSON.stringify(body));
  keychain.items.delete('vault-master-key-v1');
  const lost = new EncryptedFileVault({path, openLegacy: keychain.open});
  await expect(lost.entry('b').setPassword('x')).rejects.toThrow(/master key is missing/);
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(body);
});

test('deleting removes the secret from both stores', async () => {
  const keychain = fakeKeychain({both: 'legacy-copy'});
  const path = tempFile();
  const vault = new EncryptedFileVault({path, openLegacy: keychain.open});
  await vault.entry('both').setPassword('new');
  expect(await vault.entry('both').deleteCredential()).toBe(true);
  expect(keychain.items.has('both')).toBe(false);
  expect(await vault.entry('both').getPassword()).toBeNull();
});

test('SecureVault stores large multipart secrets through the encrypted file backend', async () => {
  const keychain = fakeKeychain();
  const backend = new EncryptedFileVault({path: tempFile(), openLegacy: keychain.open});
  const vault = new SecureVault(undefined, {}, key => backend.entry(key));
  const big = 'x'.repeat(5000);
  const key = crypto.randomUUID();
  await vault.set(key, big);
  expect(await vault.get({kind: 'keyring', key})).toBe(big);
});

test('master key Keychain cancel/denial trips circuit-breaker instead of firing 20 prompts', async () => {
  const keychain = fakeKeychain();
  const path = tempFile();
  const seed = new EncryptedFileVault({path, openLegacy: keychain.open});
  for (let i = 0; i < 20; i++) await seed.entry(`k${i}`).setPassword(`v${i}`);

  const touched: string[] = [];
  const denyingOpen = (key: string): KeyringEntryLike => ({
    async getPassword() {
      touched.push(key);
      throw new Error('User interaction is not allowed (-25308)');
    },
    async setPassword() {
      throw new Error('User interaction is not allowed (-25308)');
    },
    async deleteCredential() {
      throw new Error('User interaction is not allowed (-25308)');
    },
  });

  const launch = new EncryptedFileVault({path, openLegacy: denyingOpen});
  const results = await Promise.allSettled(Array.from({length: 20}, (_, i) => launch.entry(`k${i}`).getPassword()));
  expect(results.every(r => r.status === 'rejected')).toBe(true);
  expect(touched).toEqual(['vault-master-key-v1']);
});

test('file-key mode (ADR 0199) stores, reads, and deletes secrets with zero Keychain accesses', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-file-key-'));
  dirs.push(dir);
  const keychain = fakeKeychain({legacyKey: 'should-not-be-touched'});
  const opener = fileKeyEncryptedEntryOpener(dir, {openLegacy: keychain.open});
  const vault = new SecureVault(undefined, {}, opener);

  const shortKey = crypto.randomUUID();
  const largeKey = crypto.randomUUID();
  const missingKey = crypto.randomUUID();
  const largeSecret = 's'.repeat(4500);

  await vault.set(shortKey, 'sk-file-key-short');
  await vault.set(largeKey, largeSecret);

  const keyPath = join(dir, VAULT_KEY_FILENAME);
  expect(existsSync(keyPath)).toBe(true);
  if (process.platform !== 'win32') {
    expect(statSync(keyPath).mode & 0o777).toBe(0o600);
  }

  // Fresh process opener reads everything back and checks missing keys without touching Keychain.
  const fresh = new SecureVault(undefined, {}, fileKeyEncryptedEntryOpener(dir, {openLegacy: keychain.open}));
  expect(await fresh.get({kind: 'keyring', key: shortKey})).toBe('sk-file-key-short');
  expect(await fresh.get({kind: 'keyring', key: largeKey})).toBe(largeSecret);
  expect(await fresh.get({kind: 'keyring', key: missingKey})).toBeUndefined();
  await fresh.delete({kind: 'keyring', key: shortKey});
  expect(await fresh.get({kind: 'keyring', key: shortKey})).toBeUndefined();

  expect(keychain.touched).toEqual([]);
  expect(keychain.items.has('legacyKey')).toBe(true);
});

test('file-key mode upgrades an existing ADR 0198 vault.v1.enc once from Keychain, then never touches Keychain again', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-upgrade-'));
  dirs.push(dir);
  const vaultPath = join(dir, VAULT_FILE_FILENAME);
  const keychain = fakeKeychain();

  // Seed ADR 0198 vault encrypted with Keychain master key.
  const legacyVault = new EncryptedFileVault({path: vaultPath, openLegacy: keychain.open});
  await legacyVault.entry('k1').setPassword('migrated-secret');
  keychain.touched.length = 0;

  // First launch under ADR 0199 reads vault-master-key-v1 once and writes 0600 vault.key.
  const firstRun = fileKeyEncryptedEntryOpener(dir, {openLegacy: keychain.open});
  expect(await firstRun('k1').getPassword()).toBe('migrated-secret');
  expect(keychain.touched).toEqual(['vault-master-key-v1']);
  expect(existsSync(join(dir, VAULT_KEY_FILENAME))).toBe(true);

  // Second launch reads vault.key directly with zero Keychain accesses.
  keychain.touched.length = 0;
  const secondRun = fileKeyEncryptedEntryOpener(dir, {openLegacy: keychain.open});
  expect(await secondRun('k1').getPassword()).toBe('migrated-secret');
  expect(await secondRun('missing-legacy-key').getPassword()).toBeNull();
  expect(keychain.touched).toEqual([]);
});

test('vault.key fails closed on symlink, open permissions, corrupt content, and handles concurrent EEXIST creation safely', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-key-guard-'));
  dirs.push(dir);

  // 1. Concurrent exclusive creation preserves the first writer's key instead of overwriting.
  const racePath = join(dir, 'race.key');
  const firstKey = Buffer.alloc(32, 0x11);
  const secondKey = Buffer.alloc(32, 0x22);
  expect(writeExclusiveKeyFile(racePath, firstKey)).toEqual(firstKey);
  expect(writeExclusiveKeyFile(racePath, secondKey)).toEqual(firstKey);

  // 2. Open permissions (0644) fail closed on POSIX.
  if (process.platform !== 'win32') {
    const loosePath = join(dir, 'loose.key');
    writeExclusiveKeyFile(loosePath, firstKey);
    chmodSync(loosePath, 0o644);
    expect(() => readValidatedKeyFile(loosePath)).toThrow(/permissions/);
  }

  // 3. Symlink fails closed.
  const linkPath = join(dir, 'link.key');
  symlinkSync(racePath, linkPath);
  expect(() => readValidatedKeyFile(linkPath)).toThrow(/regular file/);

  // 4. Corrupt key material fails closed.
  const badPath = join(dir, 'bad.key');
  writeFileSync(badPath, 'not-a-valid-32-byte-key\n', {mode: 0o600});
  expect(() => readValidatedKeyFile(badPath)).toThrow(/malformed/);

  // 5. Secret-file policy protects vault.key everywhere.
  expect(isSecretFile(join(dir, VAULT_KEY_FILENAME))).toBe(true);
});

test('legacy read circuit-breaker stops after first Keychain denial and caches misses', async () => {
  let failAt = 999;
  let calls = 0;
  const openLegacy = (_key: string): KeyringEntryLike => ({
    async getPassword() {
      calls += 1;
      if (calls >= failAt) throw new Error('User canceled (-128)');
      return null;
    },
    async setPassword() {},
    async deleteCredential() {
      return false;
    },
  });

  const path = tempFile();
  const vault = new EncryptedFileVault({path, openLegacy, migrateLegacyOnRead: true});
  expect(await vault.entry('absent-key').getPassword()).toBeNull();
  expect(await vault.entry('absent-key').getPassword()).toBeNull();
  // Repeated reads of the same missing key hit the negative cache.
  expect(calls).toBe(1);

  failAt = 2;
  await expect(vault.entry('denied-1').getPassword()).rejects.toThrow(/canceled/i);
  // Subsequent keys skip Keychain completely once legacy lookup has been aborted.
  expect(await vault.entry('denied-2').getPassword()).toBeNull();
  expect(await vault.entry('denied-3').getPassword()).toBeNull();
  expect(calls).toBe(2);
});

test('explicit migrateLegacyKeys migrates single and multipart secrets, supports dryRun, and aborts on cancel', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-migrate-'));
  dirs.push(dir);
  const legacyKeychain = fakeKeychain();
  const legacyVault = new SecureVault(undefined, {}, legacyKeychain.open);

  const singleKey = crypto.randomUUID();
  const multiKey = crypto.randomUUID();
  const largeSecret = 'm'.repeat(4200);
  await legacyVault.set(singleKey, 'sk-single-legacy');
  await legacyVault.set(multiKey, largeSecret);
  legacyKeychain.touched.length = 0;

  const target = new EncryptedFileVault({
    path: join(dir, VAULT_FILE_FILENAME),
    keyFilePath: join(dir, VAULT_KEY_FILENAME),
    openLegacy: legacyKeychain.open,
    migrateLegacyOnRead: false,
    deleteLegacyOnRemove: false,
  });

  // Dry-run never touches legacy Keychain.
  const dry = await target.migrateLegacyKeys([singleKey, multiKey], {dryRun: true});
  expect(dry.pending).toBe(2);
  expect(dry.migrated).toBe(0);
  expect(legacyKeychain.touched).toEqual([]);

  // Actual migration moves root + multipart chunks and deletes legacy items when requested.
  const migrated = await target.migrateLegacyKeys([singleKey, multiKey, 'non-existent'], {deleteLegacy: true});
  expect(migrated.migrated).toBe(2);
  expect(migrated.missing).toBe(1);
  expect(migrated.abortedOnKeychainError).toBe(false);
  expect(migrated.deletedLegacyEntries).toBeGreaterThanOrEqual(4);
  expect(legacyKeychain.items.size).toBe(0);

  // Migrated secrets are now readable through SecureVault with zero Keychain calls.
  legacyKeychain.touched.length = 0;
  const reader = new SecureVault(undefined, {}, key => target.entry(key));
  expect(await reader.get({kind: 'keyring', key: singleKey})).toBe('sk-single-legacy');
  expect(await reader.get({kind: 'keyring', key: multiKey})).toBe(largeSecret);
  expect(legacyKeychain.touched).toEqual([]);
});

test('resolveVaultBackendMode defaults to file on macOS, keyring elsewhere, and honors overrides', () => {
  expect(resolveVaultBackendMode({}, 'darwin')).toBe('file');
  expect(resolveVaultBackendMode({}, 'linux')).toBe('keyring');
  expect(resolveVaultBackendMode({}, 'win32')).toBe('keyring');
  expect(resolveVaultBackendMode({COSMEW_VAULT_BACKEND: 'keychain'}, 'darwin')).toBe('keychain');
  expect(resolveVaultBackendMode({COSMEW_VAULT_BACKEND: 'keyring'}, 'darwin')).toBe('keyring');
  expect(resolveVaultBackendMode({COSMEW_VAULT_BACKEND: 'file'}, 'linux')).toBe('file');
});
