import {
  FutrynError,
  type Account,
  type CredentialVault,
  type ProviderAuthChallenge,
  type ProviderAuthProgress,
} from '@cosmew/contracts';
import type {Redactor} from '@cosmew/security';
import {openExternalURL} from '../../shared/open-url';
import {buildAuthorizationURL, startCallbackServer, type PendingChatGPTLogin} from './callback-server';
import {verifyChatGPTIdToken} from './id-token';
import {ChatGPTOAuthTokenClient} from './token-client';
import {DEFAULT_ISSUER, OAuthGrantError, RESOURCE, TOKEN_SHARING_SCOPE, type ChatGPTOAuthOptions} from './types';

/**
 * "Sign in with ChatGPT" cho API trực tiếp (ADR 0047): mã ủy quyền OAuth + PKCE tới
 * auth.openai.com bằng client đăng ký động do Cosmew sở hữu. Yêu cầu ủy quyền chỉ định
 * client đăng ký `dynamic_agent_client` với `agent_name_hint=Cosmew`; callback trả về
 * client id do OpenAI cấp. Cơ chế và endpoint theo OpenCode 0ac0d7e
 * (packages/core/src/plugin/provider/chatgpt.ts); hành vi live cần xác minh (Needs verification, ADR 0047).
 * Các token chỉ lưu trong keyring hệ điều hành (bí mật của tài khoản) và được làm mới tại đây.
 */
const LOGIN_WINDOW_MS = 600_000;

const b64url = (bytes: ArrayBuffer | Uint8Array) => Buffer.from(bytes as ArrayBuffer).toString('base64url');
const random = (n = 32) => b64url(crypto.getRandomValues(new Uint8Array(n)));

export class ChatGPTOAuth {
  private readonly logins = new Map<string, PendingChatGPTLogin>();
  private readonly issuer: string;
  private readonly fetchImpl: typeof fetch;
  private readonly openURL: (url: string) => Promise<void>;
  private readonly now: () => number;
  private readonly hostID: string;
  private readonly tokenClient: ChatGPTOAuthTokenClient;

  constructor(
    private readonly redactor: Redactor,
    options: ChatGPTOAuthOptions = {},
  ) {
    this.issuer = options.issuer ?? DEFAULT_ISSUER;
    this.fetchImpl = options.fetch ?? fetch;
    this.openURL = options.openURL ?? openExternalURL;
    this.now = options.now ?? Date.now;
    this.hostID = options.hostID ?? `urn:uuid:${crypto.randomUUID()}`;
    this.tokenClient = new ChatGPTOAuthTokenClient(redactor, options);
  }

  async begin(signal?: AbortSignal, clientID?: string): Promise<ProviderAuthChallenge> {
    if (signal?.aborted) throw new FutrynError('CANCELLED');
    if (this.logins.size >= 4) throw new FutrynError('POLICY');
    const id = crypto.randomUUID();
    const verifier = random(48);
    const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    const state = random();
    const nonce = random();
    let resolve!: (value: {code: string; clientID?: string}) => void;
    let reject!: (error: unknown) => void;
    const received = new Promise<{code: string; clientID?: string}>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    void received.catch(() => {});
    const server = startCallbackServer({id, state, getLogin: key => this.logins.get(key), resolve, reject});
    const redirect = `http://127.0.0.1:${server.port}/auth/callback`;
    const authorizationURL = buildAuthorizationURL({
      issuer: this.issuer,
      hostID: this.hostID,
      redirect,
      state,
      nonce,
      challenge,
      clientID,
    });
    const login: PendingChatGPTLogin = {
      server,
      received,
      pkce: {verifier},
      nonce,
      redirect,
      progress: {state: 'pending', authorizationURL, message: 'Complete ChatGPT sign-in in your browser.'},
      reject,
      clientID,
      recoveryUsed: clientID !== undefined,
      abort: new AbortController(),
      timer: setTimeout(() => this.cancel(id), LOGIN_WINDOW_MS),
    };
    this.logins.set(id, login);
    this.redactor.register(verifier);
    void this.openURL(authorizationURL).catch(() => {
      login.progress.message = 'Open the URL below to finish signing in.';
    });
    return {
      id,
      authorizationURL,
      expiresAt: new Date(this.now() + LOGIN_WINDOW_MS).toISOString(),
      autoComplete: true,
      message: login.progress.message,
    };
  }

  progress(id: string): ProviderAuthProgress {
    const login = this.logins.get(id);
    if (!login) throw new FutrynError('NOT_FOUND');
    return {...login.progress};
  }

  has(id: string): boolean {
    return this.logins.has(id);
  }

  /** Hủy và xóa bỏ phiên đăng nhập đang chờ: đóng listener và không lưu trữ gì. */
  cancel(id: string): void {
    const login = this.logins.get(id);
    if (!login) return;
    this.logins.delete(id);
    login.abort.abort();
    clearTimeout(login.timer);
    login.progress.state = 'failed';
    login.reject(new FutrynError('CANCELLED'));
    login.respond?.('Sign-in cancelled. Return to Cosmew to start again.', 400);
    login.server.stop();
  }

  private async exchangeLoginCode(
    login: PendingChatGPTLogin,
    signal: AbortSignal,
    failure: {message: string},
  ): Promise<string> {
    if (signal.aborted) throw new FutrynError('CANCELLED');
    const result = await login.received;
    if (signal.aborted) throw new FutrynError('CANCELLED');
    if (login.clientID && result.clientID && login.clientID !== result.clientID) throw new FutrynError('AUTH');
    const clientID = login.clientID ?? result.clientID;
    if (!clientID) throw new FutrynError('PROTOCOL');
    login.clientID = clientID;
    this.redactor.register(result.code);
    failure.message = 'ChatGPT token exchange failed. Return to Cosmew to check the connection or sign in again.';
    const tokens = await this.tokenClient.tokenRequest(
      {
        grant_type: 'authorization_code',
        client_id: clientID,
        code: result.code,
        code_verifier: login.pkce.verifier,
        redirect_uri: login.redirect,
        resource: RESOURCE,
      },
      signal,
    );
    if (!tokens.refresh_token) throw new FutrynError('PROTOCOL');
    failure.message =
      'ChatGPT did not grant token sharing. Sign in again and allow token sharing, or use an OpenAI API key.';
    if (!tokens.scope?.split(' ').includes(TOKEN_SHARING_SCOPE)) throw new FutrynError('FORBIDDEN');
    failure.message = 'ChatGPT returned a missing or invalid ID token. Return to Cosmew and try signing in again.';
    if (!tokens.id_token) throw new FutrynError('PROTOCOL');
    await verifyChatGPTIdToken({
      token: tokens.id_token,
      clientID,
      nonce: login.nonce,
      issuer: this.issuer,
      fetchImpl: this.fetchImpl,
      now: this.now,
      signal,
    });
    login.respond?.('ChatGPT identity verified. Return to Cosmew to finish checking API access.', 200);
    login.respond = undefined;
    return JSON.stringify(this.tokenClient.record({...tokens, refresh_token: tokens.refresh_token}, clientID));
  }

  private async recoverInvalidGrant(login: PendingChatGPTLogin, signal: AbortSignal): Promise<string> {
    login.respond?.('OpenAI refused the authorization code. A fresh ChatGPT sign-in is opening in your browser.', 400);
    login.respond = undefined;
    login.server.stop();
    clearTimeout(login.timer);
    const next = await this.begin(signal, login.clientID);
    login.progress = this.logins.get(next.id)!.progress;
    login.progress.message = 'OpenAI refused the first code. Complete the fresh browser sign-in. Esc cancels.';
    const reject = login.reject;
    login.reject = error => {
      reject(error);
      this.cancel(next.id);
    };
    return await this.complete(next.id, signal);
  }

  /** Chờ callback trình duyệt, đổi mã lấy token và trả về bí mật vault (bản ghi token). */
  async complete(id: string, signal?: AbortSignal): Promise<string> {
    const login = this.logins.get(id);
    if (!login) throw new FutrynError('AUTH');
    const combined = AbortSignal.any([login.abort.signal, ...(signal ? [signal] : [])]);
    const abort = () => this.cancel(id);
    combined.addEventListener('abort', abort, {once: true});
    const failure = {
      message: 'ChatGPT returned a missing or mismatched client ID. Return to Cosmew and try signing in again.',
    };
    try {
      return await this.exchangeLoginCode(login, combined, failure);
    } catch (error) {
      // Khôi phục lỗi invalid_grant theo tài liệu OpenAI: không bao giờ gửi lại mã cũ. Ủy quyền lại một lần
      // bằng client đã cấp, state/nonce/PKCE mới và cùng danh tính host trong chính lần đăng nhập này.
      if (
        error instanceof OAuthGrantError &&
        error.reason === 'invalid_grant' &&
        login.clientID &&
        !login.recoveryUsed &&
        !combined.aborted
      ) {
        return await this.recoverInvalidGrant(login, combined);
      }
      if (error instanceof FutrynError && ['TRANSPORT', 'TIMEOUT', 'RATE_LIMIT'].includes(error.code)) {
        failure.message =
          'ChatGPT verification service is unavailable or rate limited. Check the connection and retry later.';
      }
      if (error instanceof OAuthGrantError) {
        failure.message = `OpenAI rejected the token exchange (HTTP ${error.status}${error.reason ? `, ${error.reason}` : ''}). Return to Cosmew. No credentials were stored.`;
      }
      login.respond?.(combined.aborted ? 'Sign-in cancelled. Return to Cosmew to start again.' : failure.message, 400);
      login.respond = undefined;
      if (combined.aborted) throw new FutrynError('CANCELLED');
      throw error instanceof FutrynError ? error : new FutrynError('AUTH');
    } finally {
      combined.removeEventListener('abort', abort);
      this.cancel(id);
    }
  }

  /** Đánh dấu access token đang cache của tài khoản đã bị từ chối (vd sau HTTP 401) để lần gọi `accessToken()` tới làm mới. */
  invalidate(account: Account): void {
    this.tokenClient.invalidate(account);
  }

  /** Trả về access token hợp lệ của tài khoản, được làm mới (single-flight) ngay trước khi hết hạn. */
  accessToken(
    account: Account,
    vault: CredentialVault,
    signal?: AbortSignal,
    options?: {forceRefresh?: boolean},
  ): Promise<string> {
    return this.tokenClient.accessToken(account, vault, signal, options);
  }
}
