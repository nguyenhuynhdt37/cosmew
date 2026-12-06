import {expect, test} from 'bun:test';
import {FutrynError} from '@cosmew/contracts';
import {Redactor, SecureVault, type KeyringEntryLike} from '@cosmew/security';

// Windows CredWriteW enforces CRED_MAX_CREDENTIAL_BLOB_SIZE = 2560 UTF-16LE bytes and 513-char target/username.
const WIN32_MAX_BLOB_BYTES = 2560;
const WIN32_MAX_USERNAME_CHARS = 513;

interface Win32FakeKeyringOptions {
  failWriteIf?: (key: string, password: string, count: number) => boolean;
  failDeleteIf?: (key: string, count: number) => boolean;
}

function createWin32FakeKeyring(options: Win32FakeKeyringOptions = {}) {
  const entries = new Map<string, string>();
  let writeCount = 0;
  let deleteCount = 0;

  const openEntry = (key: string): KeyringEntryLike => ({
    async getPassword() {
      return entries.get(key) ?? null;
    },
    async setPassword(password: string) {
      writeCount += 1;
      if (key.length > WIN32_MAX_USERNAME_CHARS) {
        throw new Error(`CRED_MAX_USERNAME_LENGTH exceeded: ${key.length}`);
      }
      const utf16Bytes = Buffer.byteLength(password, 'utf16le');
      if (utf16Bytes > WIN32_MAX_BLOB_BYTES) {
        throw new Error(`CRED_MAX_CREDENTIAL_BLOB_SIZE exceeded: ${utf16Bytes} bytes`);
      }
      if (options.failWriteIf?.(key, password, writeCount)) {
        throw new Error('Simulated keyring write failure');
      }
      entries.set(key, password);
    },
    async deleteCredential() {
      deleteCount += 1;
      if (options.failDeleteIf?.(key, deleteCount)) {
        throw new Error('Simulated keyring delete failure');
      }
      return entries.delete(key);
    },
  });

  return {entries, openEntry};
}

async function expectErrorCode(promise: Promise<unknown>, code: FutrynError['code']) {
  try {
    await promise;
    expect.unreachable(`Expected FutrynError(${code})`);
  } catch (error) {
    expect(error).toBeInstanceOf(FutrynError);
    expect((error as FutrynError).code).toBe(code);
  }
}

test('stores and restores large OAuth TokenRecord JSON across 2560-byte Windows CredWriteW blobs', async () => {
  const store = createWin32FakeKeyring();
  const redactor = new Redactor();
  const vault = new SecureVault(redactor, {}, store.openEntry);
  const key = crypto.randomUUID();

  const oauthRecord = JSON.stringify({
    v: 1,
    access: 'eyJhbGciOiJSUzI1NiJ9.' + 'a'.repeat(1650) + '.sig',
    refresh: 'rt_' + 'b'.repeat(650),
    expires: 1_900_000_000_000,
    clientID: 'app_EMoamEEZ73f0CkXaXp7hrann',
  });
  expect(Buffer.byteLength(oauthRecord, 'utf16le')).toBeGreaterThan(WIN32_MAX_BLOB_BYTES);

  await vault.set(key, oauthRecord);
  expect(store.entries.size).toBeGreaterThan(2);
  expect(store.entries.get(key)).toStartWith('cosmew-multipart v1 ');
  for (const blob of store.entries.values()) {
    expect(Buffer.byteLength(blob, 'utf16le')).toBeLessThanOrEqual(WIN32_MAX_BLOB_BYTES);
  }

  const readerRedactor = new Redactor();
  const readerVault = new SecureVault(readerRedactor, {}, store.openEntry);
  expect(await readerVault.get({kind: 'keyring', key})).toBe(oauthRecord);
  expect(redactor.text(`leak ${oauthRecord}`)).toBe('leak [REDACTED]');
  expect(readerRedactor.text(`leak ${oauthRecord}`)).toBe('leak [REDACTED]');
});

test('handles max 8192-char secrets including surrogate pairs and multibyte UTF-8 without splitting surrogate pairs', async () => {
  const store = createWin32FakeKeyring();
  const vault = new SecureVault(new Redactor(), {}, store.openEntry);
  const key = crypto.randomUUID();

  // Odd prefix before repeated 2-code-unit emoji forces boundary pressure on surrogate pairs.
  const secret = ('a' + '🔐'.repeat(2000) + '€'.repeat(2000) + 'z'.repeat(2500)).slice(0, 8192);
  const maxSecret = secret.endsWith('\ud83d') ? secret.slice(0, -1) + 'z' : secret;
  expect(maxSecret.length).toBe(8192);

  await vault.set(key, maxSecret);
  for (const chunk of store.entries.values()) {
    expect(chunk.isWellFormed()).toBe(true);
    expect(Buffer.byteLength(chunk, 'utf16le')).toBeLessThanOrEqual(WIN32_MAX_BLOB_BYTES);
  }
  expect(await vault.get({kind: 'keyring', key})).toBe(maxSecret);
});

test('keeps short secrets in a single legacy-compatible entry', async () => {
  const store = createWin32FakeKeyring();
  const vault = new SecureVault(new Redactor(), {}, store.openEntry);
  const key = crypto.randomUUID();

  const shortSecret = 'sk-proj-' + 'x'.repeat(200);
  await vault.set(key, shortSecret);
  expect(store.entries.size).toBe(1);
  expect(store.entries.get(key)).toBe(shortSecret);
  expect(await vault.get({kind: 'keyring', key})).toBe(shortSecret);

  // Pre-existing legacy single-entry format written prior to multipart support remains readable.
  const legacyKey = crypto.randomUUID();
  store.entries.set(legacyKey, 'sk-legacy-short-token');
  expect(await vault.get({kind: 'keyring', key: legacyKey})).toBe('sk-legacy-short-token');
});

test('cleans up old chunks on refresh rotation and when overwriting with a short secret', async () => {
  const store = createWin32FakeKeyring();
  const vault = new SecureVault(new Redactor(), {}, store.openEntry);
  const key = crypto.randomUUID();

  const first = JSON.stringify({v: 1, access: '1'.repeat(2400), refresh: 'r1', expires: 1, clientID: 'c'});
  const second = JSON.stringify({v: 1, access: '2'.repeat(3200), refresh: 'r2', expires: 2, clientID: 'c'});
  await vault.set(key, first);
  const firstManifest = store.entries.get(key)!;
  expect(firstManifest).toStartWith('cosmew-multipart v1 ');

  await vault.set(key, second);
  const secondManifest = store.entries.get(key)!;
  expect(secondManifest).not.toBe(firstManifest);
  expect(await vault.get({kind: 'keyring', key})).toBe(second);

  // Overwriting multipart secret with a short single-entry secret deletes all previous chunks.
  await vault.set(key, 'short-api-key');
  expect(store.entries.size).toBe(1);
  expect(store.entries.get(key)).toBe('short-api-key');
  expect(await vault.get({kind: 'keyring', key})).toBe('short-api-key');
});

test('preserves previous credential and rolls back staged chunks when multipart write fails', async () => {
  let failSecondChunk = false;
  const store = createWin32FakeKeyring({
    failWriteIf: key => failSecondChunk && key.endsWith(':1'),
  });
  const vault = new SecureVault(new Redactor(), {}, store.openEntry);
  const key = crypto.randomUUID();

  const initial = 'initial-' + 'k'.repeat(2400);
  await vault.set(key, initial);
  const snapshotBeforeRotation = new Map(store.entries);

  failSecondChunk = true;
  const replacement = 'replacement-' + 'm'.repeat(2600);
  await expectErrorCode(vault.set(key, replacement), 'STORAGE');

  expect(store.entries).toEqual(snapshotBeforeRotation);
  expect(await vault.get({kind: 'keyring', key})).toBe(initial);
});

test('deletes all chunks idempotently and allows clean retry after partial delete error', async () => {
  let failOnDeleteCall: number | undefined = 2;
  const store = createWin32FakeKeyring({
    failDeleteIf: (_key, count) => count === failOnDeleteCall,
  });
  const vault = new SecureVault(new Redactor(), {}, store.openEntry);
  const key = crypto.randomUUID();

  await vault.set(key, 't'.repeat(3000));
  expect(store.entries.size).toBeGreaterThan(2);

  await expectErrorCode(vault.delete({kind: 'keyring', key}), 'STORAGE');
  expect(store.entries.has(key)).toBe(true);

  failOnDeleteCall = undefined;
  await vault.delete({kind: 'keyring', key});
  expect(store.entries.size).toBe(0);
  expect(await vault.get({kind: 'keyring', key})).toBeUndefined();

  // Deleting an already-absent key stays idempotent.
  await vault.delete({kind: 'keyring', key});
});

test('throws AUTH when multipart chunks are missing, tampered, or manifest is malformed', async () => {
  const store = createWin32FakeKeyring();
  const vault = new SecureVault(new Redactor(), {}, store.openEntry);
  const key = crypto.randomUUID();

  await vault.set(key, 'x'.repeat(2800));
  const chunkKeys = [...store.entries.keys()].filter(k => k !== key);
  expect(chunkKeys.length).toBeGreaterThan(1);

  const originalChunk = store.entries.get(chunkKeys[0]!)!;
  store.entries.set(chunkKeys[0]!, 'y' + originalChunk.slice(1));
  await expectErrorCode(vault.get({kind: 'keyring', key}), 'AUTH');

  store.entries.delete(chunkKeys[0]!);
  await expectErrorCode(vault.get({kind: 'keyring', key}), 'AUTH');

  store.entries.set(key, 'cosmew-multipart v1 malformed-manifest');
  await expectErrorCode(vault.get({kind: 'keyring', key}), 'AUTH');

  // Corrupt manifest still allows delete() to clean up the root entry.
  await vault.delete({kind: 'keyring', key});
  expect(store.entries.has(key)).toBe(false);
});
