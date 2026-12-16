import type {OAuthDiscoveryState, UnauthorizedError} from '@modelcontextprotocol/sdk/client/auth.js';
import type {OAuthClientInformationMixed, OAuthTokens} from '@modelcontextprotocol/sdk/shared/auth.js';
import type {McpOAuthIssue} from '@cosmew/contracts';

export interface AuthRecord {
  _storeEpoch?: string;
  _storeRevision?: string;
  endpoint: string;
  discovery?: OAuthDiscoveryState;
  client?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
  tokenVersion?: number;
  expiresAt?: number;
  bearer?: string;
}

export interface Login {
  redirect: string;
  state: string;
  verifier?: string;
  consumed: boolean;
  abort: AbortController;
  expiresAt: number;
  stage: McpOAuthIssue;
  tokenAuthMethod: string;
  registrationEndpoint?: string;
  registrationStatus?: number;
  reachedOrigin: boolean;
  originTransportError?: unknown;
}

export interface TokenBaseline {
  tokens: OAuthTokens;
  tokenVersion?: number;
}

export interface TokenContext {
  hasBaseline: boolean;
  baseline?: TokenBaseline;
}

export interface McpBoundProviderHost {
  current(endpoint: string, generation: number): void;
  active(endpoint: string): Login | undefined;
  read(endpoint: string): Promise<AuthRecord>;
  update(endpoint: string, generation: number, change: (record: AuthRecord) => boolean | void): Promise<void>;
  registerSecret(secret: string): void;
  openURL(url: string, endpoint: string, signal?: AbortSignal): Promise<void>;
  reportIssue(endpoint: string, issue: McpOAuthIssue, registrationStatus?: number): UnauthorizedError;
  currentTokenContext(): TokenContext | undefined;
}

export interface McpRefreshHost {
  waitPending(): Promise<void>;
  current(endpoint: string, generation: number): void;
  read(endpoint: string): Promise<AuthRecord>;
  update(endpoint: string, generation: number, change: (record: AuthRecord) => boolean | void): Promise<void>;
  registerTokenSecrets(tokens: OAuthTokens): void;
}

export interface McpAuthProviderOwner {
  runInTokenContext<T>(fn: () => Promise<T>): Promise<T>;
  singleFlightRefresh(
    serverKey: string,
    generation: number,
    callerSignal: AbortSignal | undefined,
    execute: (sharedSignal: AbortSignal) => Promise<Response>,
    submittedRefreshToken?: string,
  ): Promise<Response>;
}

export interface RefreshResponseSnapshot {
  status: number;
  statusText: string;
  headers: [string, string][];
  body: ArrayBuffer;
}

export interface RefreshFlight {
  generation: number;
  abort: AbortController;
  promise: Promise<RefreshResponseSnapshot>;
}
