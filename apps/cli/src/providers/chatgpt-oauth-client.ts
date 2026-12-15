import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync, constants, lstatSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {FutrynError, type Account, type CredentialVault} from '@cosmew/contracts';
import type {Redactor} from '@cosmew/security';

export const TOKEN_SHARING_SCOPE = 'chatgpt.tokens.use.direct';
export const DEFAULT_ISSUER = 'https://auth.openai.com';
export const RESOURCE = 'https://api.openai.com/v1';

// Provider text is untrusted. Only standard OAuth error names may reach the callback page.
const GRANT_ERRORS = new Set([
  'invalid_request',
  'invalid_client',
  'invalid_grant',
  'unauthorized_client',
  'unsupported_grant_type',
  'invalid_scope',
  'access_denied',
]);

export class OAuthGrantError extends FutrynError {
  constructor(
    readonly status: number,
    readonly reason?: string,
  ) {
    super(status === 429 ? 'RATE_LIMIT' : status >= 500 ? 'TRANSPORT' : 'AUTH', status >= 500);
  }
}

export interface ChatGPTOAuthOptions {
  issuer?: string;
  fetch?: typeof fetch;
  openURL?: (url: string) => Promise<void>;
  now?: () => number;
  hostID?: string;
  /** Optional directory for atomic cross-process refresh lockfiles. */
  lockDir?: string;
  /** Stale threshold (ms) for recovering crashed cross-process refresh locks (default 35_000). */
  lockStaleMs?: number;
}

export interface TokenRecord {
  v: 1;
  access: string;
  refresh: string;
  expires: number;
  clientID: string;
}

export interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  id_token?: string;
  expires_in?: number;
  scope?: string;
}

function parseTokenRecord(raw: string): TokenRecord {
  try {
    const parsed = JSON.parse(raw) as TokenRecord;
    if (parsed.v !== 1 || !parsed.access || !parsed.refresh || !parsed.clientID) throw new Error('shape');
    return parsed;
  } catch {
    throw new FutrynError('AUTH');
  }
}

function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new FutrynError('CANCELLED'));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new FutrynError('CANCELLED'));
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

export async function openExternalURL(url: string): Promise<void> {
  const executable =
    process.platform === 'darwin' ? '/usr/bin/open' : process.platform === 'win32' ? 'rundll32.exe' : 'xdg-open';
  const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(executable, args, {stdio: 'ignore', shell: false});
    child.once('error', reject);
    child.once('exit', code => (code === 0 ? resolve() : reject(new FutrynError('TRANSPORT'))));
  });
}

/** OAuth token exchange, cross-process refresh lock, and single-flight access token refresh. */
export class ChatGPTOAuthTokenClient {
  private readonly refreshing = new Map<string, Promise<TokenRecord>>();
  private readonly invalidated = new Set<string>();
  private readonly issuer: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly lockDir?: string;
  private readonly lockStaleMs: number;

  constructor(
    private readonly redactor: Redactor,
    options: ChatGPTOAuthOptions = {},
  ) {
    this.issuer = options.issuer ?? DEFAULT_ISSUER;
    this.fetchImpl = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.lockDir =
      options.lockDir ??
      (this.issuer === DEFAULT_ISSUER
        ? join(process.env.COSMEW_STATE_DIR || join(homedir(), '.cosmew'), 'locks')
        : undefined);
    this.lockStaleMs = Math.max(100, options.lockStaleMs ?? 35_000);
  }

  private get tokenURL() {
    return `${this.issuer}/api/accounts/oauth/token`;
  }

  record(
    tokens: {access_token: string; refresh_token: string; expires_in?: number},
    clientID: string,
    registerRefresh = true,
  ): TokenRecord {
    this.redactor.register(tokens.access_token);
    if (registerRefresh) this.redactor.register(tokens.refresh_token);
    return {
      v: 1,
      access: tokens.access_token,
      refresh: tokens.refresh_token,
      expires: this.now() + (tokens.expires_in ?? 3600) * 1000,
      clientID,
    } satisfies TokenRecord;
  }

  async tokenRequest(form: Record<string, string>, signal?: AbortSignal): Promise<TokenResponse> {
    const combined = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(30_000)]);
    let response: Response;
    try {
      response = await this.fetchImpl(this.tokenURL, {
        method: 'POST',
        headers: {'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'Cosmew'},
        body: new URLSearchParams(form).toString(),
        redirect: 'error',
        credentials: 'omit',
        signal: combined,
      });
    } catch {
      if (signal?.aborted) throw new FutrynError('CANCELLED');
      // AbortSignal.timeout() is part of the bounded exchange deadline. Preserve that
      // distinction so callers can offer retry guidance instead of blaming credentials.
      throw new FutrynError(combined.aborted ? 'TIMEOUT' : 'TRANSPORT', true);
    }
    if (!response.ok) {
      // Read only a bounded error body and expose an allowlisted error name, never its description.
      let reason: string | undefined;
      const reader = response.body?.getReader();
      if (reader) {
        try {
          let size = 0;
          let text = '';
          const decoder = new TextDecoder();
          for (;;) {
            const next = await reader.read();
            if (next.done) break;
            size += next.value.byteLength;
            if (size > 65536) break;
            text += decoder.decode(next.value, {stream: true});
          }
          if (size <= 65536) {
            const data = JSON.parse(text + decoder.decode());
            const value = typeof data?.error === 'string' ? data.error : data?.error?.code;
            if (GRANT_ERRORS.has(value)) reason = value;
          }
        } catch {
          // The status remains useful even if the error body is absent or malformed.
        } finally {
          await reader.cancel().catch(() => {});
        }
      }
      // A refused grant (revoked, expired or reused refresh token) needs a new sign-in.
      throw new OAuthGrantError(response.status, reason);
    }
    const text = await response.text();
    if (text.length > 65536) throw new FutrynError('PROTOCOL');
    let data: any;
    try {
      data = JSON.parse(text);
    } catch {
      throw new FutrynError('PROTOCOL');
    }
    if (
      typeof data?.access_token !== 'string' ||
      !data.access_token ||
      (data.refresh_token !== undefined && (typeof data.refresh_token !== 'string' || !data.refresh_token))
    )
      throw new FutrynError('PROTOCOL');
    return data as TokenResponse;
  }

  /** Mark an account's cached access token as rejected (e.g. after HTTP 401) so the next `accessToken()` refreshes it. */
  invalidate(account: Account): void {
    if (account.credential.kind !== 'keyring') return;
    this.invalidated.add(account.credential.key);
  }

  private async acquireRefreshLock(key: string): Promise<(() => void) | undefined> {
    if (!this.lockDir) return undefined;
    try {
      mkdirSync(this.lockDir, {recursive: true, mode: 0o700});
    } catch {
      return undefined;
    }
    const digest = createHash('sha256').update(key).digest('hex').slice(0, 32);
    const lockPath = join(this.lockDir, `chatgpt-refresh-${digest}.lock`);
    const lockToken = crypto.randomUUID();
    const payload = JSON.stringify({pid: process.pid, token: lockToken, at: Date.now()});
    const waitDeadline = Date.now() + Math.max(this.lockStaleMs, 5_000);
    while (Date.now() <= waitDeadline) {
      try {
        const fd = openSync(
          lockPath,
          constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
          0o600,
        );
        try {
          writeFileSync(fd, payload, 'utf8');
        } finally {
          closeSync(fd);
        }
        return () => {
          try {
            const stat = lstatSync(lockPath);
            if (stat.isFile() && !stat.isSymbolicLink()) {
              const content = readFileSync(lockPath, 'utf8');
              if (content.includes(lockToken)) unlinkSync(lockPath);
            }
          } catch {
            /* Lock already released or removed. */
          }
        };
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code;
        if (code !== 'EEXIST') return undefined;
        try {
          const stat = lstatSync(lockPath);
          if (stat.isSymbolicLink() || !stat.isFile()) return undefined;
          if (Date.now() - stat.mtimeMs > this.lockStaleMs) {
            try {
              unlinkSync(lockPath);
            } catch {
              /* Peer may have already unlinked or replaced it. */
            }
            continue;
          }
        } catch {
          continue;
        }
        await Bun.sleep(25);
      }
    }
    return undefined;
  }

  /** A valid access token for the account, refreshed (single flight) shortly before it expires. */
  async accessToken(
    account: Account,
    vault: CredentialVault,
    signal?: AbortSignal,
    options?: {forceRefresh?: boolean},
  ): Promise<string> {
    if (signal?.aborted) throw new FutrynError('CANCELLED');
    if (account.credential.kind !== 'keyring') throw new FutrynError('AUTH');
    const raw = await vault.get(account.credential);
    if (signal?.aborted) throw new FutrynError('CANCELLED');
    if (!raw) throw new FutrynError('AUTH');
    const record = parseTokenRecord(raw);
    const key = account.credential.key;
    const forceRefresh = options?.forceRefresh === true || this.invalidated.delete(key);
    if (!forceRefresh && record.expires - 60_000 > this.now()) return record.access;
    const staleAccess = record.access;
    let flight = this.refreshing.get(key);
    if (!flight) {
      flight = (async () => {
        const release = await this.acquireRefreshLock(key);
        try {
          // Re-read the vault under the cross-process lock so a peer's rotation is reused
          // instead of replaying a spent rotating refresh token.
          const latestRaw = await vault.get(account.credential);
          if (!latestRaw) throw new FutrynError('AUTH');
          const latest = parseTokenRecord(latestRaw);
          if (latest.access !== staleAccess && latest.expires - 60_000 > this.now()) {
            this.redactor.register(latest.access);
            this.redactor.register(latest.refresh);
            this.invalidated.delete(key);
            return latest;
          }
          const tokens = await this.tokenRequest(
            {
              grant_type: 'refresh_token',
              client_id: latest.clientID,
              refresh_token: latest.refresh,
              resource: RESOURCE,
            },
            undefined,
          );
          const merged = {...tokens, refresh_token: tokens.refresh_token ?? latest.refresh};
          const next = this.record(merged, latest.clientID, Boolean(tokens.refresh_token));
          // Never revive a credential that the user logged out while this refresh was in flight.
          if (!(await vault.get(account.credential))) throw new FutrynError('AUTH');
          // Refresh tokens may rotate: the new record replaces the old one before anything is used.
          await vault.set(key, JSON.stringify(next));
          this.invalidated.delete(key);
          return next;
        } finally {
          release?.();
        }
      })().finally(() => {
        if (this.refreshing.get(key) === flight) this.refreshing.delete(key);
      });
      this.refreshing.set(key, flight);
      void flight.catch(() => {});
    }
    return (await raceAbort(flight, signal)).access;
  }
}
