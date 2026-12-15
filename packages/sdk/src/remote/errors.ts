import {CosmewError, ProviderBillingError, type ErrorCode} from '@cosmew/contracts';
import {McpManagementError} from '../domains/types/helpers';

export type RemoteErrorCode = 'UNSUPPORTED_REMOTE' | 'BACKEND_EXITED' | 'PROTOCOL_MISMATCH' | 'REMOTE_DISCONNECTED';

/** Thrown when a synchronous FutrynClient member cannot be served safely from the pushed snapshot. */
export class UnsupportedRemoteError extends CosmewError {
  readonly remoteCode = 'UNSUPPORTED_REMOTE' as const;

  constructor(
    readonly method: string,
    readonly alternative: string,
  ) {
    super('UNSUPPORTED');
    this.name = 'UnsupportedRemoteError';
    this.message = `UNSUPPORTED_REMOTE: ${method}() cannot run synchronously on RemoteCosmewClient; use ${alternative}.`;
  }
}

/** Thrown when the backend child process exits, crashes, or refuses the protocol version. */
export class RemoteBackendError extends CosmewError {
  constructor(
    readonly remoteCode: Exclude<RemoteErrorCode, 'UNSUPPORTED_REMOTE'>,
    message: string,
    readonly exitCode: number | null = null,
    readonly signalCode: string | null = null,
  ) {
    super(remoteCode === 'PROTOCOL_MISMATCH' ? 'PROTOCOL' : 'TRANSPORT');
    this.name = 'RemoteBackendError';
    this.message = message;
  }
}

export interface SerializedError {
  __cosmewWire: 'error';
  kind:
    | 'CosmewError'
    | 'ProviderBillingError'
    | 'McpManagementError'
    | 'UnsupportedRemoteError'
    | 'RemoteBackendError'
    | 'Error';
  name: string;
  message: string;
  code?: string;
  retryable?: boolean;
  retryAfterMs?: number | null;
  providerHint?: string;
  remoteCode?: RemoteErrorCode;
  method?: string;
  alternative?: string;
  exitCode?: number | null;
  signalCode?: string | null;
}

const COSMEW_ERROR_CODES: ReadonlySet<string> = new Set<ErrorCode>([
  'INVALID_INPUT',
  'AUTH',
  'FORBIDDEN',
  'NOT_FOUND',
  'RATE_LIMIT',
  'PROVIDER_BILLING',
  'TIMEOUT',
  'CANCELLED',
  'TRANSPORT',
  'PROTOCOL',
  'POLICY',
  'STORAGE',
  'UNSUPPORTED',
  'BUDGET',
  'RUNTIME_UNAVAILABLE',
  'CONTEXT_LIMIT',
  'OUTPUT_LIMIT',
  'STALLED',
]);

export function serializeError(error: unknown): SerializedError {
  if (error instanceof UnsupportedRemoteError) {
    return {
      __cosmewWire: 'error',
      kind: 'UnsupportedRemoteError',
      name: error.name,
      message: error.message,
      code: error.code,
      retryable: error.retryable,
      retryAfterMs: error.retryAfterMs,
      remoteCode: error.remoteCode,
      method: error.method,
      alternative: error.alternative,
    };
  }
  if (error instanceof RemoteBackendError) {
    return {
      __cosmewWire: 'error',
      kind: 'RemoteBackendError',
      name: error.name,
      message: error.message,
      code: error.code,
      retryable: error.retryable,
      retryAfterMs: error.retryAfterMs,
      remoteCode: error.remoteCode,
      exitCode: error.exitCode,
      signalCode: error.signalCode,
    };
  }
  if (error instanceof ProviderBillingError) {
    return {
      __cosmewWire: 'error',
      kind: 'ProviderBillingError',
      name: error.name,
      message: error.message,
      code: error.code,
      retryable: error.retryable,
      retryAfterMs: error.retryAfterMs,
      providerHint: error.providerHint,
    };
  }
  if (error instanceof CosmewError) {
    return {
      __cosmewWire: 'error',
      kind: 'CosmewError',
      name: error.name,
      message: error.message,
      code: error.code,
      retryable: error.retryable,
      retryAfterMs: error.retryAfterMs,
    };
  }
  if (error instanceof McpManagementError) {
    return {
      __cosmewWire: 'error',
      kind: 'McpManagementError',
      name: error.name,
      message: error.message,
      code: error.code,
    };
  }
  if (error instanceof Error) {
    return {
      __cosmewWire: 'error',
      kind: 'Error',
      name: error.name || 'Error',
      message: error.message,
    };
  }
  return {
    __cosmewWire: 'error',
    kind: 'Error',
    name: 'Error',
    message: typeof error === 'string' ? error : 'Unknown remote error',
  };
}

export function deserializeError(wire: SerializedError): Error {
  if (wire.kind === 'UnsupportedRemoteError') {
    const err = new UnsupportedRemoteError(wire.method ?? 'unknown', wire.alternative ?? 'client.call(...)');
    if (wire.message) err.message = wire.message;
    return err;
  }
  if (wire.kind === 'RemoteBackendError') {
    const remoteCode =
      wire.remoteCode === 'PROTOCOL_MISMATCH' || wire.remoteCode === 'REMOTE_DISCONNECTED'
        ? wire.remoteCode
        : 'BACKEND_EXITED';
    return new RemoteBackendError(
      remoteCode,
      wire.message || 'Backend process exited.',
      wire.exitCode ?? null,
      wire.signalCode ?? null,
    );
  }
  if (wire.kind === 'ProviderBillingError') {
    const err = new ProviderBillingError(wire.providerHint);
    if (wire.message) err.message = wire.message;
    return err;
  }
  if (wire.kind === 'CosmewError' && wire.code && COSMEW_ERROR_CODES.has(wire.code)) {
    const err = new CosmewError(wire.code as ErrorCode, Boolean(wire.retryable), wire.retryAfterMs ?? null);
    err.message = wire.message;
    return err;
  }
  if (wire.kind === 'McpManagementError') {
    return new McpManagementError(wire.code ?? 'INTERNAL', wire.message);
  }
  const err = new Error(wire.message || 'Remote error');
  err.name = wire.name || 'Error';
  return err;
}
