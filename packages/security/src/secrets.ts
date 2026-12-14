import {createHash, randomBytes} from 'node:crypto';
import {FutrynError, credentialRefSchema, type CredentialRef, type CredentialVault} from '@cosmew/contracts';
import {redactDynamicSecrets, streamRedaction} from './stream-redaction';
import {EncryptedFileVault, type KeyringEntryLike} from './vault-file';

const AUTH_SCHEME_VALUE = /^(?:Bearer|Basic|Digest|Token|ApiKey)\s+(.+)$/i;
const URL_USER_PASSWORD = /^[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:([^/\s@]+)@/i;
const SENSITIVE_KEY_WORD =
  /^(?:key|keys|secret|secrets|token|tokens|password|passwords|passwd|pwd|auth|authorization|proxy-authorization|credential|credentials|cookie|cookies|set-cookie|private|bearer|pat|jwt|session|sessions|dsn|signature|signatures|cert|certs)$/i;
const COMPOUND_SENSITIVE_KEY =
  /(?:apikey|pgpassword|authtoken|secretkey|accesstoken|refreshtoken|clientsecret|privatekey|bearertoken|passphrase|sessiontoken|signingkey|encryptionkey)/i;
const NON_SECRET_KEY_SUFFIX =
  /(?:^|[_.-])(?:mode|type|kind|policy|timeout|ttl|port|host|hostname|level|format|enabled|disabled|count|limit|size|interval|retries|version|alg|algorithm|method|scheme|provider|driver|region|zone|env|name)$/i;
const SECRET_VALUE_PATTERN =
  /^(?:sk-|rk-|pk-|gh[pousr]_|github_pat_|glpat-|xox[abprs]-|npm_|pypi-|AIza[0-9A-Za-z_-]{16,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|ak_|pat_)/;

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function isSensitiveConfigKey(key: string): boolean {
  const normalized = key.trim().toLowerCase();
  if (/^(?:authorization|proxy-authorization|cookie|set-cookie)$/.test(normalized)) return true;
  if (NON_SECRET_KEY_SUFFIX.test(normalized)) return false;
  if (COMPOUND_SENSITIVE_KEY.test(normalized.replace(/[-_.\s/:]+/g, ''))) return true;
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-zA-Z])([0-9])/g, '$1 $2')
    .replace(/([0-9])([a-zA-Z])/g, '$1 $2')
    .split(/[-_.\s/:]+/)
    .filter(Boolean);
  return words.some(word => SENSITIVE_KEY_WORD.test(word));
}

const NON_SECRET_CONFIG_VALUES =
  /^(?:true|false|yes|no|null|none|undefined|on|off|0|1|dev|development|prod|production|test|testing|stage|staging|local|debug|info|warn|warning|error|trace|utf-?8|ascii|json|text|html)$/i;

/**
 * Register only credentials and secret-bearing values from config maps (such as MCP `env` or `headers`),
 * avoiding short or benign config strings like `"1"`, `"dev"`, `"info"`, `"true"`, or `"application/json"`.
 */
export function registerConfigSecrets(entries: Record<string, string>, register: (secret: string) => void): void {
  if (!entries || typeof entries !== 'object') return;
  const emit = (candidate: string) => {
    const normalized = candidate.trim();
    if (normalized.length >= 4 && !NON_SECRET_CONFIG_VALUES.test(normalized)) register(normalized);
  };
  for (const [key, value] of Object.entries(entries)) {
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (!trimmed) continue;

    let registeredWhole = false;
    const authMatch = AUTH_SCHEME_VALUE.exec(trimmed);
    if (authMatch) {
      emit(trimmed);
      registeredWhole = true;
      const credential = authMatch[1];
      if (credential) emit(credential);
    }

    const urlMatch = URL_USER_PASSWORD.exec(trimmed);
    if (urlMatch?.[1]) {
      const rawPassword = urlMatch[1];
      const decodedPassword = safeDecodeURIComponent(rawPassword);
      emit(rawPassword);
      if (decodedPassword !== rawPassword) emit(decodedPassword);
    }

    if (!registeredWhole && (isSensitiveConfigKey(key) || SECRET_VALUE_PATTERN.test(trimmed))) emit(trimmed);
  }
}

export class Redactor {
  private readonly secrets = new Set<string>();
  register(secret: string) {
    if (!secret || secret.trim().length < 3) return;
    this.secrets.add(secret);
  }
  text(value: string): string {
    let result = value;
    for (const secret of [...this.secrets].sort((a, b) => b.length - a.length))
      result = result.split(secret).join('[REDACTED]');
    return redactDynamicSecrets(result);
  }
  stream() {
    return streamRedaction(this.secrets);
  }
  scopedStream() {
    const generation = this.secrets.size;
    return {...streamRedaction(this.secrets, true), isCurrent: () => this.secrets.size === generation};
  }
}

// Keep the legacy keyring service identity so existing credentials remain accessible.
const KEYRING_SERVICE = 'hannes.provider-auth.v1';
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

async function openKeychainEntry(key: string): Promise<KeyringEntryLike> {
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

export function terminalText(value: string): string {
  return value.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
}

/** Redact normalized model text before it reaches durable transcripts or UI sinks. */
export function redactModel(
  model: import('@cosmew/contracts').ModelPort,
  redactor: Redactor,
): import('@cosmew/contracts').ModelPort {
  return {
    async *stream(request, signal) {
      const filter = redactor.stream();
      const reasoning = redactor.stream();
      for await (const event of model.stream(request, signal)) {
        if (event.type === 'textDelta') {
          const text = filter.push(event.text);
          if (text) yield {type: 'textDelta', text: terminalText(text)};
        } else if (event.type === 'reasoningDelta') {
          const text = reasoning.push(event.text);
          if (text) yield {type: 'reasoningDelta', text: terminalText(text)};
        } else if (event.type === 'completed') {
          const summary = reasoning.finish();
          if (summary) yield {type: 'reasoningDelta', text: terminalText(summary)};
          const text = filter.finish();
          if (text) yield {type: 'textDelta', text: terminalText(text)};
          yield event;
        } else yield event;
      }
    },
    async generate(request, signal) {
      const result = await model.generate(request, signal);
      return {...result, text: redactor.text(result.text)};
    },
  };
}
