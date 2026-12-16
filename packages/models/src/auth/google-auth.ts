import {createHash, createSign} from 'node:crypto';
import {lstat, readFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {isAbsolute, join} from 'node:path';
import {CosmewError} from '@cosmew/contracts';
import {readBoundedJson} from '../transport/bounded-json';

const MAX_CREDENTIAL_FILE_BYTES = 64 * 1024;
const MAX_TOKEN_RESPONSE_BYTES = 64 * 1024;
const TOKEN_EXCHANGE_TIMEOUT_MS = 15_000;
const REFRESH_MARGIN_MS = 60_000;
const CLOUD_PLATFORM_SCOPE = 'https://www.googleapis.com/auth/cloud-platform';

const ALLOWED_GOOGLE_TOKEN_URIS = new Set([
  'https://oauth2.googleapis.com/token',
  'https://www.googleapis.com/oauth2/v4/token',
]);

export interface GoogleAdcTokenOptions {
  credentialFile?: string;
  env?: Record<string, string | undefined>;
  homeDir?: string;
  fetchImpl?: typeof fetch;
  /** Ghi đè endpoint token cho phép chỉ dùng cho unit test cục bộ tất định. */
  tokenEndpointOverride?: string;
  now?: () => number;
  onSecret?: (secret: string) => void;
  signal?: AbortSignal;
}

function base64Url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function resolveCredentialPath(
  configured: string | undefined,
  env: Record<string, string | undefined>,
  homeDir: string,
): string {
  const raw = configured?.trim() || env.GOOGLE_APPLICATION_CREDENTIALS?.trim();
  if (raw) {
    if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(raw)) throw new CosmewError('POLICY');
    if (raw.startsWith('~/')) return join(homeDir, raw.slice(2));
    if (!isAbsolute(raw)) throw new CosmewError('POLICY');
    return raw;
  }
  return join(homeDir, '.config', 'gcloud', 'application_default_credentials.json');
}

function validateTokenUri(raw: unknown, override?: string): string {
  if (override) {
    const parsed = new URL(override);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) throw new CosmewError('POLICY');
    return parsed.href;
  }
  const uri = typeof raw === 'string' && raw.trim() ? raw.trim() : 'https://oauth2.googleapis.com/token';
  if (!ALLOWED_GOOGLE_TOKEN_URIS.has(uri)) throw new CosmewError('POLICY');
  return uri;
}

/** Tạo JWT assertion ký RS256 để trao đổi OAuth2 cho Google Cloud Service Account. */
export function createGoogleServiceAccountJwt(input: {
  clientEmail: string;
  privateKey: string;
  tokenUri: string;
  scope?: string;
  nowSec: number;
}): string {
  const header = base64Url(JSON.stringify({alg: 'RS256', typ: 'JWT'}));
  const payload = base64Url(
    JSON.stringify({
      iss: input.clientEmail,
      sub: input.clientEmail,
      scope: input.scope ?? CLOUD_PLATFORM_SCOPE,
      aud: input.tokenUri,
      iat: input.nowSec,
      exp: input.nowSec + 3600,
    }),
  );
  const signingInput = `${header}.${payload}`;
  const signer = createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = base64Url(signer.sign(input.privateKey));
  return `${signingInput}.${signature}`;
}

async function awaitWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) throw new CosmewError('CANCELLED');
  if (!signal) return promise;
  return await new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new CosmewError('CANCELLED'));
    signal.addEventListener('abort', onAbort, {once: true});
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      error => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/**
 * Bộ đổi token Google Cloud ADC thuần Node/Bun (không phụ thuộc `google-auth-library`).
 * Hỗ trợ `service_account` (RS256 JWT bearer grant) và `authorized_user` (refresh_token grant).
 * Không bao giờ truy vấn endpoint metadata link-local GCE (`169.254.169.254`) hay đi theo HTTP redirect.
 */
export class GoogleAdcTokenProvider {
  private readonly cache = new Map<string, {token: string; expiresAt: number}>();
  private readonly inFlight = new Map<string, Promise<string>>();
  private cacheEpoch = 0;

  invalidate(): void {
    this.cacheEpoch++;
    this.cache.clear();
    this.inFlight.clear();
  }

  async getAccessToken(options: GoogleAdcTokenOptions = {}): Promise<string> {
    if (options.signal?.aborted) throw new CosmewError('CANCELLED');
    const env = options.env ?? process.env;
    const homeDir = options.homeDir ?? homedir();
    const now = options.now ?? Date.now;
    const fetchImpl = options.fetchImpl ?? fetch;

    const path = resolveCredentialPath(options.credentialFile, env, homeDir);
    let stat;
    try {
      stat = await lstat(path);
    } catch {
      throw new CosmewError('AUTH');
    }
    if (options.signal?.aborted) throw new CosmewError('CANCELLED');
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_CREDENTIAL_FILE_BYTES) {
      throw new CosmewError('POLICY');
    }

    let rawText: string;
    try {
      rawText = await readFile(path, 'utf8');
    } catch {
      throw new CosmewError('AUTH');
    }
    if (options.signal?.aborted) throw new CosmewError('CANCELLED');
    if (Buffer.byteLength(rawText, 'utf8') > MAX_CREDENTIAL_FILE_BYTES) {
      throw new CosmewError('POLICY');
    }

    const contentHash = createHash('sha256').update(rawText).digest('hex');
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([path, stat.size, stat.mtimeMs, contentHash, options.tokenEndpointOverride ?? '']))
      .digest('hex');

    const cached = this.cache.get(fingerprint);
    if (cached && cached.expiresAt - REFRESH_MARGIN_MS > now()) {
      options.onSecret?.(cached.token);
      return cached.token;
    }

    let parsed: Record<string, unknown>;
    try {
      const json: unknown = JSON.parse(rawText);
      if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error();
      parsed = json as Record<string, unknown>;
    } catch {
      throw new CosmewError('AUTH');
    }

    let tokenUri: string;
    let bodyParams: URLSearchParams;

    if (parsed.type === 'service_account') {
      const clientEmail = typeof parsed.client_email === 'string' ? parsed.client_email.trim() : '';
      const privateKey = typeof parsed.private_key === 'string' ? parsed.private_key : '';
      if (!clientEmail || !privateKey) throw new CosmewError('AUTH');
      options.onSecret?.(privateKey);
      tokenUri = validateTokenUri(parsed.token_uri, options.tokenEndpointOverride);
      let assertion: string;
      try {
        assertion = createGoogleServiceAccountJwt({
          clientEmail,
          privateKey,
          tokenUri,
          nowSec: Math.floor(now() / 1000),
        });
      } catch {
        throw new CosmewError('AUTH');
      }
      bodyParams = new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      });
    } else if (parsed.type === 'authorized_user') {
      const clientId = typeof parsed.client_id === 'string' ? parsed.client_id.trim() : '';
      const clientSecret = typeof parsed.client_secret === 'string' ? parsed.client_secret.trim() : '';
      const refreshToken = typeof parsed.refresh_token === 'string' ? parsed.refresh_token.trim() : '';
      if (!clientId || !clientSecret || !refreshToken) throw new CosmewError('AUTH');
      options.onSecret?.(clientSecret);
      options.onSecret?.(refreshToken);
      tokenUri = validateTokenUri(parsed.token_uri, options.tokenEndpointOverride);
      bodyParams = new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
      });
    } else {
      throw new CosmewError('AUTH');
    }

    let pending = this.inFlight.get(fingerprint);
    if (!pending) {
      const epoch = this.cacheEpoch;
      pending = (async () => {
        // Không bao giờ gắn AbortSignal của một caller đơn lẻ vào yêu cầu làm mới mạng dùng chung.
        const refreshSignal = AbortSignal.timeout(TOKEN_EXCHANGE_TIMEOUT_MS);
        let response: Response;
        try {
          response = await fetchImpl(tokenUri, {
            method: 'POST',
            headers: {'content-type': 'application/x-www-form-urlencoded'},
            body: bodyParams.toString(),
            redirect: 'error',
            credentials: 'omit',
            signal: refreshSignal,
          });
        } catch {
          if (refreshSignal.aborted) throw new CosmewError('TIMEOUT');
          throw new CosmewError('TRANSPORT', true);
        }

        if (!response.ok) {
          await response.body?.cancel().catch(() => {});
          if (response.status === 400 || response.status === 401 || response.status === 403)
            throw new CosmewError('AUTH');
          if (response.status === 429) throw new CosmewError('RATE_LIMIT', true);
          throw new CosmewError('TRANSPORT', response.status >= 500);
        }

        const rawPayload = await readBoundedJson(response, MAX_TOKEN_RESPONSE_BYTES, refreshSignal);
        if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
          throw new CosmewError('PROTOCOL');
        }
        const payload = rawPayload as Record<string, unknown>;
        const accessToken = typeof payload.access_token === 'string' ? payload.access_token.trim() : '';
        const expiresIn =
          typeof payload.expires_in === 'number' && Number.isFinite(payload.expires_in) && payload.expires_in > 0
            ? Math.min(payload.expires_in, 86_400)
            : 3600;
        if (!accessToken || /[\r\n\x00-\x1f\x7f\s]/.test(accessToken)) throw new CosmewError('PROTOCOL');

        if (this.cacheEpoch === epoch) {
          this.cache.set(fingerprint, {token: accessToken, expiresAt: now() + expiresIn * 1000});
        }
        return accessToken;
      })().finally(() => {
        if (this.inFlight.get(fingerprint) === pending) {
          this.inFlight.delete(fingerprint);
        }
      });
      pending.catch(() => {});
      this.inFlight.set(fingerprint, pending);
    }

    const accessToken = await awaitWithAbort(pending, options.signal);
    options.onSecret?.(accessToken);
    return accessToken;
  }
}
