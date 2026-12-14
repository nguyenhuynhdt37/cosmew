import {afterEach, expect, test} from 'bun:test';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {EncryptedFileVault, SecureVault, type KeyringEntryLike} from '@cosmew/security';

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
