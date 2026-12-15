import {createHash, randomBytes} from 'node:crypto';
import {FutrynError, credentialRefSchema, type CredentialRef, type CredentialVault} from '@cosmew/contracts';
import {Redactor} from './main';
import {openKeychainEntry, type KeyringEntryLike} from './vault-file';

const MULTIPART_PREFIX = 'cosmew-multipart ';
const MULTIPART_PATTERN = /^cosmew-multipart v1 ([0-9a-f]{8}) ([1-9][0-9]*) ([0-9a-f]{64})$/;
const MAX_SECRET_LENGTH = 8192;
const INVALID_SECRET_CHARS = /[\x00-\x20\x7f]/;
// Windows Credential Manager enforces CRED_MAX_CREDENTIAL_BLOB_SIZE = 2560 UTF-16LE bytes (1280 code units).
// Cap each entry at 900 UTF-16 code units / 1800 UTF-8 bytes so every Windows/macOS/Linux store accepts it.
const MAX_CHUNK_UTF16_UNITS = 900;
const MAX_CHUNK_UTF8_BYTES = 1800;
const MAX_MULTIPART_CHUNKS = 32;

interface MultipartManifest {
  generation: string;
  count: number;
  sha256: string;
}

function chunkKey(key: string, generation: string, index: number): string {
  return `${key}:p:${generation}:${index}`;
}

function formatManifest(manifest: MultipartManifest): string {
  return `${MULTIPART_PREFIX}v1 ${manifest.generation} ${manifest.count} ${manifest.sha256}`;
}

function parseManifest(raw: string): MultipartManifest | null {
  const match = MULTIPART_PATTERN.exec(raw);
  if (!match) return null;
  const count = Number(match[2]);
  if (!Number.isSafeInteger(count) || count < 2 || count > MAX_MULTIPART_CHUNKS) return null;
  return {generation: match[1]!, count, sha256: match[3]!};
}

function splitKeyringChunks(secret: string): string[] {
  if (secret.length <= MAX_CHUNK_UTF16_UNITS && Buffer.byteLength(secret, 'utf8') <= MAX_CHUNK_UTF8_BYTES) {
    return [secret];
  }
  const chunks: string[] = [];
  let current = '';
  let utf16Units = 0;
  let utf8Bytes = 0;
  for (const symbol of secret) {
    const symbolUtf16 = symbol.length;
    const symbolUtf8 = Buffer.byteLength(symbol, 'utf8');
    if (
      current &&
      (utf16Units + symbolUtf16 > MAX_CHUNK_UTF16_UNITS || utf8Bytes + symbolUtf8 > MAX_CHUNK_UTF8_BYTES)
    ) {
      chunks.push(current);
      current = symbol;
      utf16Units = symbolUtf16;
      utf8Bytes = symbolUtf8;
    } else {
      current += symbol;
      utf16Units += symbolUtf16;
      utf8Bytes += symbolUtf8;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export class SecureVault implements CredentialVault {
  constructor(
    private readonly redactor = new Redactor(),
    private readonly environment: Record<string, string | undefined> = process.env,
    private readonly openEntry?: (key: string) => Promise<KeyringEntryLike> | KeyringEntryLike,
  ) {}

  private async entry(key: string): Promise<KeyringEntryLike> {
    if (this.openEntry) return await this.openEntry(key);
    return await openKeychainEntry(key);
  }

  private async readMultipart(key: string, raw: string): Promise<string> {
    const manifest = parseManifest(raw);
    if (!manifest) throw new FutrynError('AUTH');
    const parts: string[] = [];
    for (let index = 0; index < manifest.count; index++) {
      const entry = await this.entry(chunkKey(key, manifest.generation, index));
      const chunk = await entry.getPassword();
      if (chunk === null || chunk === undefined) throw new FutrynError('AUTH');
      parts.push(chunk);
    }
    const secret = parts.join('');
    if (createHash('sha256').update(secret, 'utf8').digest('hex') !== manifest.sha256) {
      throw new FutrynError('AUTH');
    }
    return secret;
  }

  private async deleteManifestChunks(key: string, manifest: MultipartManifest, swallowErrors: boolean): Promise<void> {
    for (let index = 0; index < manifest.count; index++) {
      try {
        const entry = await this.entry(chunkKey(key, manifest.generation, index));
        await entry.deleteCredential();
      } catch (error) {
        if (!swallowErrors) throw error;
      }
    }
  }

  async get(reference: CredentialRef): Promise<string | undefined> {
    try {
      const ref = credentialRefSchema.parse(reference);
      if (ref.kind === 'none') return undefined;
      let secret: string | undefined;
      if (ref.kind === 'env') {
        secret = this.environment[ref.name];
      } else {
        const raw = (await (await this.entry(ref.key)).getPassword()) ?? undefined;
        if (raw !== undefined) {
          secret = raw.startsWith(MULTIPART_PREFIX) ? await this.readMultipart(ref.key, raw) : raw;
        }
      }
      if (secret && (secret.length > MAX_SECRET_LENGTH || INVALID_SECRET_CHARS.test(secret))) {
        throw new FutrynError('AUTH');
      }
      if (secret) this.redactor.register(secret);
      return secret;
    } catch (e) {
      if (e instanceof FutrynError) throw e;
      throw new FutrynError('STORAGE');
    }
  }

  async set(key: string, secret: string): Promise<void> {
    if (!secret || secret.length > MAX_SECRET_LENGTH || INVALID_SECRET_CHARS.test(secret)) {
      throw new FutrynError('INVALID_INPUT');
    }
    this.redactor.register(secret);
    try {
      credentialRefSchema.parse({kind: 'keyring', key});
      const rootEntry = await this.entry(key);
      const previousRaw = await rootEntry.getPassword();
      const previousManifest = previousRaw ? parseManifest(previousRaw) : null;
      const chunks = splitKeyringChunks(secret);

      if (chunks.length === 1) {
        await rootEntry.setPassword(chunks[0]!);
        if (previousManifest) await this.deleteManifestChunks(key, previousManifest, true);
        return;
      }

      if (chunks.length > MAX_MULTIPART_CHUNKS) throw new FutrynError('INVALID_INPUT');
      let generation = randomBytes(4).toString('hex');
      while (previousManifest && generation === previousManifest.generation) {
        generation = randomBytes(4).toString('hex');
      }
      const manifest: MultipartManifest = {
        generation,
        count: chunks.length,
        sha256: createHash('sha256').update(secret, 'utf8').digest('hex'),
      };

      try {
        for (let index = 0; index < chunks.length; index++) {
          const entry = await this.entry(chunkKey(key, generation, index));
          await entry.setPassword(chunks[index]!);
        }
        await rootEntry.setPassword(formatManifest(manifest));
      } catch (error) {
        await this.deleteManifestChunks(key, manifest, true);
        throw error;
      }

      if (previousManifest) await this.deleteManifestChunks(key, previousManifest, true);
    } catch (e) {
      if (e instanceof FutrynError && e.code === 'INVALID_INPUT') throw e;
      throw new FutrynError('STORAGE');
    }
  }

  async delete(ref: CredentialRef): Promise<void> {
    try {
      if (ref.kind !== 'keyring') return;
      const rootEntry = await this.entry(ref.key);
      const raw = await rootEntry.getPassword();
      const manifest = raw ? parseManifest(raw) : null;
      if (manifest) await this.deleteManifestChunks(ref.key, manifest, false);
      await rootEntry.deleteCredential();
    } catch {
      throw new FutrynError('STORAGE');
    }
  }
}
