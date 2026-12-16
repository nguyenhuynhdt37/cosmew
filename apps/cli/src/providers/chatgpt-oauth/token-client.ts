import {homedir} from 'node:os';
import {join} from 'node:path';
import {FutrynError, type Account, type CredentialVault} from '@cosmew/contracts';
import type {Redactor} from '@cosmew/security';
import {acquireRefreshLock, parseTokenRecord, raceAbort} from './lock';
import {
  DEFAULT_ISSUER,
  GRANT_ERRORS,
  OAuthGrantError,
  RESOURCE,
  type ChatGPTOAuthOptions,
  type TokenRecord,
  type TokenResponse,
} from './types';

async function readGrantErrorReason(response: Response): Promise<string | undefined> {
  // Chỉ đọc phần thân lỗi có giới hạn và lộ tên lỗi nằm trong allowlist, không bao giờ lộ phần mô tả.
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  try {
    let size = 0;
    let text = '';
    const decoder = new TextDecoder();
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > 65536) return undefined;
      text += decoder.decode(next.value, {stream: true});
    }
    const data = JSON.parse(text + decoder.decode());
    const value = typeof data?.error === 'string' ? data.error : data?.error?.code;
    return GRANT_ERRORS.has(value) ? value : undefined;
  } catch {
    // Mã trạng thái vẫn hữu ích ngay cả khi phần thân lỗi trống hoặc sai định dạng.
    return undefined;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function parseTokenResponse(response: Response): Promise<TokenResponse> {
  const text = await response.text();
  if (text.length > 65536) throw new FutrynError('PROTOCOL');
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new FutrynError('PROTOCOL');
  }
  if (
    typeof data?.access_token !== 'string' ||
    !data.access_token ||
    (data.refresh_token !== undefined && (typeof data.refresh_token !== 'string' || !data.refresh_token))
  ) {
    throw new FutrynError('PROTOCOL');
  }
  return data as unknown as TokenResponse;
}

/** Đổi token OAuth, khóa làm mới liên tiến trình và làm mới access token kiểu single-flight. */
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
      // AbortSignal.timeout() thuộc hạn mức thời gian đổi token. Giữ rõ sự phân biệt này
      // để bên gọi hướng dẫn thử lại thay vì quy lỗi cho thông tin xác thực.
      throw new FutrynError(combined.aborted ? 'TIMEOUT' : 'TRANSPORT', true);
    }
    if (!response.ok) {
      const reason = await readGrantErrorReason(response);
      // Grant bị từ chối (refresh token bị thu hồi, hết hạn hoặc dùng lại) yêu cầu đăng nhập mới.
      throw new OAuthGrantError(response.status, reason);
    }
    return parseTokenResponse(response);
  }

  /** Đánh dấu access token đang cache của tài khoản đã bị từ chối (vd sau HTTP 401) để lần gọi `accessToken()` tới làm mới. */
  invalidate(account: Account): void {
    if (account.credential.kind !== 'keyring') return;
    this.invalidated.add(account.credential.key);
  }

  private async refreshUnderLock(
    account: Account,
    vault: CredentialVault,
    key: string,
    staleAccess: string,
  ): Promise<TokenRecord> {
    const release = await acquireRefreshLock(this.lockDir, key, this.lockStaleMs);
    try {
      // Đọc lại vault dưới khóa liên tiến trình để tái sử dụng lượt xoay vòng của tiến trình khác
      // thay vì gửi lại một refresh token xoay vòng đã tiêu thụ.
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
      // Không bao giờ khôi phục thông tin xác thực mà người dùng đã đăng xuất trong lúc lượt làm mới đang chạy.
      if (!(await vault.get(account.credential))) throw new FutrynError('AUTH');
      // Refresh token có thể xoay vòng: bản ghi mới thay thế bản cũ trước khi bất kỳ thứ gì được sử dụng.
      await vault.set(key, JSON.stringify(next));
      this.invalidated.delete(key);
      return next;
    } finally {
      release?.();
    }
  }

  /** Trả về access token hợp lệ của tài khoản, được làm mới (single-flight) ngay trước khi hết hạn. */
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
    let flight = this.refreshing.get(key);
    if (!flight) {
      flight = this.refreshUnderLock(account, vault, key, record.access).finally(() => {
        if (this.refreshing.get(key) === flight) this.refreshing.delete(key);
      });
      this.refreshing.set(key, flight);
      void flight.catch(() => {});
    }
    return (await raceAbort(flight, signal)).access;
  }
}
