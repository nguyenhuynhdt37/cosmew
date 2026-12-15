import {FutrynError} from '@cosmew/contracts';

export const TOKEN_SHARING_SCOPE = 'chatgpt.tokens.use.direct';
export const DEFAULT_ISSUER = 'https://auth.openai.com';
export const RESOURCE = 'https://api.openai.com/v1';

// Provider text is untrusted. Only standard OAuth error names may reach the callback page.
export const GRANT_ERRORS = new Set([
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
