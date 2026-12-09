import {coordinateMcpRefresh, extractOAuthRefreshToken, runWithMcpAuthContext} from './oauth';
import {pinnedMcpOAuthFetch, validateMcpOAuthFetchTarget, type McpOAuthLookup} from './oauth-network';
import {UnauthorizedError} from '@modelcontextprotocol/sdk/client/auth.js';
import type {OAuthClientProvider} from '@modelcontextprotocol/sdk/client/auth.js';
import {
  CallToolResultSchema,
  ContentBlockSchema,
  CreateMessageRequestSchema,
  ElicitationCompleteNotificationSchema,
  ElicitRequestSchema,
  ErrorCode,
  GetPromptResultSchema,
  ListRootsRequestSchema,
  McpError,
  PromptListChangedNotificationSchema,
  PromptSchema,
  ReadResourceResultSchema,
  ResourceLinkSchema,
  ResourceListChangedNotificationSchema,
  ResourceSchema,
  ResourceTemplateSchema,
  ResultSchema,
  ToolListChangedNotificationSchema,
  ToolSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type {Client} from '@modelcontextprotocol/sdk/client/index.js';
import type {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {FutrynError, type Attachment} from '@cosmew/contracts';
import {MAX_MCP_ATTACHMENTS, validateMcpMediaAttachment} from './media';
import {
  MCP_ELICITATION_TIMEOUT_MS,
  McpHandlerError,
  parseElicitationRequest,
  parseSamplingRequest,
  type McpElicitationRequest,
  type McpElicitationResult,
  type McpHandlerErrorCode,
  type McpSamplingRequest,
  type McpSamplingResult,
} from './sampling-elicitation';

export const MCP_TIMEOUT_MS = 30_000;
export const MCP_SAMPLING_TIMEOUT_MS = MCP_TIMEOUT_MS;
export const MAX_MCP_RESPONSE_BYTES = 2 * 1024 * 1024;
export const MAX_MCP_OUTPUT_BYTES = 64 * 1024;
export const MAX_MCP_RESOURCES = 128;
export const MAX_MCP_PROMPTS = 64;

// The SDK types callTool with its built-in result schema. Defaulting the optional wire name
// to an empty string preserves that parsed result type while accepting URI-only links.
export const toolResultSchema = CallToolResultSchema.extend({
  content: ContentBlockSchema.or(ResourceLinkSchema.extend({name: ResourceLinkSchema.shape.name.default('')}))
    .array()
    .default([]),
}) as unknown as typeof CallToolResultSchema;

export interface McpRoot {
  uri: string;
  name?: string;
}

export interface McpSamplingContext {
  /** Configured timeout for model execution once user consent has been granted. */
  readonly timeoutMs: number;
  /** Pause the sampling timeout while awaiting interactive user approval. */
  beginApproval(): void;
  /** Start the sampling execution deadline after user approval and return its signal. */
  beginExecution(): AbortSignal;
}

const samplingContexts = new WeakMap<McpSamplingRequest, McpSamplingContext>();

/** Retrieves the active sampling timeout phase controller associated with a parsed MCP sampling request. */
export function getMcpSamplingContext(request: McpSamplingRequest): McpSamplingContext | undefined {
  return samplingContexts.get(request);
}

export interface McpClientOptions {
  endpoint: URL;
  serverName?: string;
  authProvider?: OAuthClientProvider;
  onDisconnect?(): void;
  onToolsListChanged?(): void;
  onPromptsListChanged?(): void;
  onResourcesListChanged?(): void;
  roots?: () => readonly McpRoot[];
  onSampling?: (
    request: McpSamplingRequest,
    signal: AbortSignal,
    context?: McpSamplingContext,
  ) => Promise<McpSamplingResult>;
  onElicitation?: (request: McpElicitationRequest, signal: AbortSignal) => Promise<McpElicitationResult>;
  onElicitationComplete?: (serverName: string, elicitationId: string) => void;
  headers?: Record<string, string>;
  redact(text: string): string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  samplingTimeoutMs?: number;
  elicitTimeoutMs?: number;
  maxResponseBytes?: number;
  oauthLookup?: McpOAuthLookup;
}

export interface McpHandlerRegistrationOptions {
  serverName?: string;
  redact(text: string): string;
  timeoutMs?: number;
  samplingTimeoutMs?: number;
  elicitTimeoutMs?: number;
  roots?: () => readonly McpRoot[];
  onSampling?: (
    request: McpSamplingRequest,
    signal: AbortSignal,
    context?: McpSamplingContext,
  ) => Promise<McpSamplingResult>;
  onElicitation?: (request: McpElicitationRequest, signal: AbortSignal) => Promise<McpElicitationResult>;
  onElicitationComplete?: (serverName: string, elicitationId: string) => void;
  onToolsListChanged?(): void;
  onPromptsListChanged?(): void;
  onResourcesListChanged?(): void;
}

/** Builds MCP `Client` capabilities strictly from explicitly registered handlers. */
export function buildMcpClientCapabilities(
  options: Pick<McpHandlerRegistrationOptions, 'roots' | 'onSampling' | 'onElicitation'>,
): Record<string, unknown> {
  const capabilities: Record<string, unknown> = {};
  if (options.roots) capabilities.roots = {listChanged: true};
  if (options.onSampling) capabilities.sampling = {};
  if (options.onElicitation) capabilities.elicitation = {form: {applyDefaults: true}, url: {}};
  return capabilities;
}

const MCP_ERROR_CODES: Record<McpHandlerErrorCode, ErrorCode> = {
  invalid_request: ErrorCode.InvalidRequest,
  invalid_params: ErrorCode.InvalidParams,
  request_timeout: ErrorCode.RequestTimeout,
  internal_error: ErrorCode.InternalError,
};

function mapHandlerError(error: McpHandlerError): McpError {
  return new McpError(MCP_ERROR_CODES[error.code], error.message);
}

function linkAbortSignals(signals: readonly AbortSignal[]): {controller: AbortController; unlink(): void} {
  const controller = new AbortController();
  const forward = function (this: AbortSignal) {
    controller.abort(this.reason);
  };
  for (const sig of signals) {
    if (sig.aborted) {
      controller.abort(sig.reason);
      return {controller, unlink: () => {}};
    }
  }
  for (const sig of signals) sig.addEventListener('abort', forward, {once: true});
  return {
    controller,
    unlink() {
      for (const sig of signals) sig.removeEventListener('abort', forward);
    },
  };
}

/** Tracks per-event byte size across arbitrary chunk boundaries for SSE (`text/event-stream`) streams. */
function createSseEventByteTracker(maxEventBytes: number): (chunk: Uint8Array) => boolean {
  // EOL state: 0 = none, 1 = saw \r, 2 = saw 1 EOL (\n or \r\n), 3 = saw 1 EOL + \r
  let eolState = 0;
  let eventBytes = 0;
  return (chunk: Uint8Array): boolean => {
    for (let i = 0; i < chunk.byteLength; i++) {
      const byte = chunk[i]!;
      if (byte === 0x0a) {
        eventBytes++;
        if (eventBytes > maxEventBytes) return false;
        if (eolState === 2 || eolState === 3) {
          eventBytes = 0;
          eolState = 0;
        } else {
          eolState = 2;
        }
      } else if (byte === 0x0d) {
        if (eolState === 3) {
          eventBytes = 1;
          if (eventBytes > maxEventBytes) return false;
          eolState = 1;
        } else {
          eventBytes++;
          if (eventBytes > maxEventBytes) return false;
          if (eolState === 1) {
            eventBytes = 0;
            eolState = 0;
          } else if (eolState === 2) {
            eolState = 3;
          } else {
            eolState = 1;
          }
        }
      } else {
        eventBytes = eolState === 3 ? 1 : eventBytes + 1;
        if (eventBytes > maxEventBytes) return false;
        eolState = 0;
      }
    }
    return true;
  };
}

/** Registers opt-in MCP server-to-client request handlers and list-changed notifications on `client`. */
export function registerMcpClientHandlers(
  client: Client,
  options: McpHandlerRegistrationOptions,
  lifetimeSignal: AbortSignal,
): void {
  const serverName = options.serverName ?? 'mcp';
  if (options.roots) {
    const readRoots = options.roots;
    client.setRequestHandler(ListRootsRequestSchema, async () => ({
      roots: [...readRoots()],
    }));
  }
  if (options.onSampling) {
    const handleSampling = options.onSampling;
    const samplingTimeoutMs = options.samplingTimeoutMs ?? MCP_SAMPLING_TIMEOUT_MS;
    client.setRequestHandler(CreateMessageRequestSchema, async (request, extra) => {
      const parsed = parseSamplingRequest(serverName, request.params, options.redact);
      const {controller, unlink} = linkAbortSignals([lifetimeSignal, extra.signal]);
      let timedOut = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let phase: 'initial' | 'approval' | 'execution' = 'initial';
      const clearTimer = () => {
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
      };
      const armTimer = () => {
        clearTimer();
        if (controller.signal.aborted) return;
        timer = setTimeout(() => {
          timedOut = true;
          controller.abort(new DOMException('MCP sampling request timed out.', 'TimeoutError'));
        }, samplingTimeoutMs);
        timer.unref?.();
      };
      armTimer();
      const samplingContext: McpSamplingContext = {
        timeoutMs: samplingTimeoutMs,
        beginApproval() {
          if (phase !== 'initial') return;
          phase = 'approval';
          clearTimer();
        },
        beginExecution() {
          if (phase !== 'execution') {
            phase = 'execution';
            armTimer();
          }
          return controller.signal;
        },
      };
      samplingContexts.set(parsed, samplingContext);
      if (controller.signal.aborted) {
        clearTimer();
        unlink();
        samplingContexts.delete(parsed);
        throw new McpError(
          timedOut ? ErrorCode.RequestTimeout : ErrorCode.InvalidRequest,
          'MCP sampling request cancelled or timed out.',
        );
      }
      try {
        const result = await handleSampling(parsed, controller.signal, samplingContext);
        return {
          model: result.model,
          role: result.role,
          content: {type: 'text' as const, text: result.text},
          ...(result.stopReason !== undefined ? {stopReason: result.stopReason} : {}),
        };
      } catch (error) {
        if (error instanceof McpError) throw error;
        if (error instanceof McpHandlerError) throw mapHandlerError(error);
        if (timedOut) throw new McpError(ErrorCode.RequestTimeout, 'MCP sampling request timed out.');
        if (lifetimeSignal.aborted || extra.signal.aborted) {
          throw new McpError(ErrorCode.InvalidRequest, 'MCP sampling request was cancelled.');
        }
        if (error instanceof FutrynError && (error.code === 'POLICY' || error.code === 'AUTH')) {
          throw new McpError(ErrorCode.InvalidRequest, 'MCP sampling request is not permitted.');
        }
        throw new McpError(ErrorCode.InternalError, 'MCP sampling failed.');
      } finally {
        clearTimer();
        unlink();
        samplingContexts.delete(parsed);
      }
    });
  }
  if (options.onElicitation) {
    const handleElicitation = options.onElicitation;
    const elicitTimeoutMs = options.elicitTimeoutMs ?? MCP_ELICITATION_TIMEOUT_MS;
    client.setRequestHandler(ElicitRequestSchema, async (request, extra) => {
      const parsed = parseElicitationRequest(serverName, request.params, options.redact);
      const {controller, unlink} = linkAbortSignals([lifetimeSignal, extra.signal]);
      let timer: ReturnType<typeof setTimeout> | undefined;
      if (!controller.signal.aborted) {
        timer = setTimeout(() => {
          controller.abort(new DOMException('MCP elicitation request timed out.', 'TimeoutError'));
        }, elicitTimeoutMs);
        timer.unref?.();
      }
      if (controller.signal.aborted) {
        if (timer !== undefined) clearTimeout(timer);
        unlink();
        return {action: 'cancel' as const};
      }
      try {
        const result = await handleElicitation(parsed, controller.signal);
        return {
          action: result.action,
          ...(result.content !== undefined ? {content: result.content} : {}),
        };
      } catch (error) {
        if (error instanceof McpError) throw error;
        if (error instanceof McpHandlerError) throw mapHandlerError(error);
        if (controller.signal.aborted) return {action: 'cancel' as const};
        throw new McpError(ErrorCode.InternalError, 'MCP elicitation failed.');
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        unlink();
      }
    });
  }
  if (options.onElicitation || options.onElicitationComplete) {
    client.setNotificationHandler(ElicitationCompleteNotificationSchema, notification => {
      options.onElicitationComplete?.(serverName, notification.params.elicitationId);
    });
  }
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
    options.onToolsListChanged?.();
  });
  client.setNotificationHandler(PromptListChangedNotificationSchema, () => {
    options.onPromptsListChanged?.();
  });
  client.setNotificationHandler(ResourceListChangedNotificationSchema, () => {
    options.onResourcesListChanged?.();
  });
}

/** Bounded result (text + validated vision/PDF attachments). Remote tool results are data, never instructions. */
export interface McpTextResult {
  text: string;
  isError?: boolean;
  structuredContent?: unknown;
  attachments?: Attachment[];
}

export interface McpResourceReadResult {
  text: string;
  attachments?: Attachment[];
}

export interface RemotePromptArgument {
  name: string;
  description?: string;
  required?: boolean;
}

export interface RemotePrompt {
  name: string;
  description?: string;
  arguments: RemotePromptArgument[];
}

export interface McpPromptGetResult {
  description?: string;
  text: string;
  attachments?: Attachment[];
}

interface ClientSession {
  client: Client;
  transport: StreamableHTTPClientTransport;
  oversize?: FutrynError;
}

/** Allowlisted transport facts for the manager. The error message remains generic. */
export class McpHttpFailure extends FutrynError {
  constructor(readonly diagnostic: 'HTTP 401' | 'HTTP 403' | 'HTTP 404' | 'TLS certificate error') {
    super(diagnostic === 'HTTP 401' ? 'AUTH' : 'TRANSPORT');
  }
}

function isTlsFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return [error, error.cause].some(value => {
    if (!(value instanceof Error)) return false;
    const code = (value as NodeJS.ErrnoException).code;
    return (
      typeof code === 'string' &&
      /^(?:ERR_(?:TLS|SSL)_|CERT_|UNABLE_TO_(?:VERIFY_LEAF_SIGNATURE|GET_ISSUER_CERT)|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN)/.test(
        code,
      )
    );
  });
}

const MAX_MCP_WARNINGS = 64;
const MAX_MCP_DISCOVERY_PAGES = 4;

function pushUniqueWarning(warnings: string[], message: string): void {
  if (warnings.length >= MAX_MCP_WARNINGS || warnings.includes(message)) return;
  warnings.push(message);
}

interface McpPaginationConfig<T> {
  client: Client;
  method: string;
  listKey: string;
  timeout: number;
  signal: AbortSignal;
  warnings: string[];
  maxItems: number;
  itemLimitWarning: string;
  pageOrCursorLimitWarning: string;
  ignoreMethodNotFound?: boolean;
  parseItem(raw: unknown, warnings: string[]): T | undefined;
}

async function paginateMcpCursor<T>(config: McpPaginationConfig<T>): Promise<T[]> {
  const items: T[] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < MAX_MCP_DISCOVERY_PAGES; page++) {
    let listed: Record<string, unknown>;
    try {
      listed = await config.client.request(
        {method: config.method, params: cursor ? {cursor} : undefined},
        ResultSchema,
        {timeout: config.timeout, signal: config.signal},
      );
    } catch (error) {
      if (config.ignoreMethodNotFound && isMcpMethodNotFound(error)) return [];
      throw error;
    }
    const rawItems = listed[config.listKey];
    if (!Array.isArray(rawItems)) throw new FutrynError('PROTOCOL');
    for (const raw of rawItems) {
      const item = config.parseItem(raw, config.warnings);
      if (item === undefined) continue;
      if (items.length >= config.maxItems) {
        pushUniqueWarning(config.warnings, config.itemLimitWarning);
        return items;
      }
      items.push(item);
    }
    const next = typeof listed.nextCursor === 'string' ? listed.nextCursor : undefined;
    if (!next) return items;
    if (items.length >= config.maxItems || page === MAX_MCP_DISCOVERY_PAGES - 1 || cursors.has(next)) {
      pushUniqueWarning(config.warnings, config.pageOrCursorLimitWarning);
      return items;
    }
    cursors.add(next);
    cursor = next;
  }
  return items;
}

/**
 * One SDK Streamable HTTP session per configured endpoint. OAuth and opt-in roots, sampling, and
 * elicitation handlers are injected and authorized by the host; default capability set is `{}`.
 * This client is a transport adapter; callers must authorize capabilities through ToolDispatcher
 * or host policy before calling it (ADR 0044, ADR 0168, ADR 0169).
 */
export class McpClient {
  readonly warnings: string[] = [];
  private session?: ClientSession;
  private pendingClient?: Client;
  private attempt?: AbortController;
  private activeCalls = 0;
  private connecting?: Promise<ClientSession>;
  private closed = false;
  private closing?: Promise<void>;
  private readonly lifetime = new AbortController();
  constructor(private readonly options: McpClientOptions) {
    const endpoint = options.endpoint;
    if (!['https:', 'http:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.hash)
      throw new FutrynError('POLICY');
  }

  private async connect(
    Transport: typeof StreamableHTTPClientTransport,
    combined: AbortSignal,
  ): Promise<ClientSession> {
    if (this.closed) throw new FutrynError('RUNTIME_UNAVAILABLE');
    if (this.session) return this.session;
    if (this.connecting) return this.connecting;
    const {Client} = await abortable(import('@modelcontextprotocol/sdk/client/index.js'), combined);
    combined.throwIfAborted();
    if (this.closed) throw new FutrynError('RUNTIME_UNAVAILABLE');
    if (this.session) return this.session;
    return (this.connecting ??= (async () => {
      const attempt = new AbortController();
      this.attempt = attempt;
      const client = new Client(
        {name: 'cosmew', version: '0.1.0'},
        {capabilities: buildMcpClientCapabilities(this.options)},
      );
      registerMcpClientHandlers(client, this.options, this.lifetime.signal);
      this.pendingClient = client;
      const fetchImpl = this.options.fetch ?? fetch;
      const maxResponseBytes = this.options.maxResponseBytes ?? MAX_MCP_RESPONSE_BYTES;
      const failOversize = () => {
        const error = new FutrynError('PROTOCOL');
        session.oversize ??= error;
        if (this.session === session) this.session = undefined;
        attempt.abort(error);
        // Close the transport so SSE-backed requests reject immediately instead of idling until MCP_TIMEOUT_MS.
        void transport.close().catch(() => undefined);
        return error;
      };
      const boundedFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const linked = linkAbortSignals([this.lifetime.signal, attempt.signal, ...(init?.signal ? [init.signal] : [])]);
        const signal = linked.controller.signal;
        const timeoutMs = this.options.timeoutMs ?? MCP_TIMEOUT_MS;
        let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
        const clearTimeoutTimer = () => {
          if (timeoutTimer !== undefined) {
            clearTimeout(timeoutTimer);
            timeoutTimer = undefined;
          }
        };
        const cleanupFetchControl = () => {
          clearTimeoutTimer();
          linked.unlink();
        };
        if (!signal.aborted) {
          timeoutTimer = setTimeout(() => {
            linked.controller.abort(new DOMException('The operation timed out.', 'TimeoutError'));
          }, timeoutMs);
          timeoutTimer.unref?.();
        }
        try {
          const target = new URL(input instanceof Request ? input.url : input);
          const sameOrigin = target.origin === this.options.endpoint.origin;
          if (!sameOrigin)
            await validateMcpOAuthFetchTarget(this.options.endpoint, target, this.options.oauthLookup, signal);
          // Configured headers never enter SDK requestInit: that wrapper reuses them for OAuth discovery.
          const headers = new Headers(sameOrigin ? this.options.headers : undefined);
          new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)).forEach((value, key) =>
            headers.set(key, value),
          );
          // The SDK must never follow redirects, leak credentials cross-origin or use ambient cookies.
          const requestInit: RequestInit = {
            ...init,
            headers,
            redirect: 'error',
            credentials: 'omit',
            signal,
          };
          const refreshToken = extractOAuthRefreshToken(requestInit);
          const dispatchFetch = (fetchSignal: AbortSignal) => {
            const nextInit: RequestInit = {...requestInit, signal: fetchSignal};
            return !sameOrigin && !this.options.fetch
              ? pinnedMcpOAuthFetch(this.options.endpoint, target, nextInit, this.options.oauthLookup)
              : fetchImpl(input, nextInit);
          };
          const response =
            refreshToken !== undefined && this.options.authProvider
              ? await coordinateMcpRefresh(this.options.authProvider, signal, dispatchFetch, refreshToken)
              : await dispatchFetch(signal);
          if (!response.body) {
            cleanupFetchControl();
            return response;
          }
          const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
          const acceptHeader = headers.get('accept')?.toLowerCase() ?? '';
          const contentType = response.headers.get('content-type')?.toLowerCase().split(';', 1)[0]?.trim() ?? '';
          const isSseResponse =
            contentType === 'text/event-stream' ||
            (!contentType && method === 'GET' && acceptHeader.includes('text/event-stream'));
          if (isSseResponse) {
            // Long-lived SSE streams only enforce timeout during connect/response headers.
            clearTimeoutTimer();
          }
          const reader = response.body.getReader();
          const trackSseEvent = isSseResponse ? createSseEventByteTracker(maxResponseBytes) : undefined;
          let total = 0;
          const stream = new ReadableStream<Uint8Array>({
            async pull(controller) {
              try {
                const chunk = await reader.read();
                if (chunk.done) {
                  cleanupFetchControl();
                  controller.close();
                  return;
                }
                if (trackSseEvent) {
                  if (!trackSseEvent(chunk.value)) {
                    cleanupFetchControl();
                    await reader.cancel();
                    controller.error(failOversize());
                    return;
                  }
                } else {
                  total += chunk.value.byteLength;
                  if (total > maxResponseBytes) {
                    cleanupFetchControl();
                    await reader.cancel();
                    controller.error(failOversize());
                    return;
                  }
                }
                controller.enqueue(chunk.value);
              } catch (error) {
                cleanupFetchControl();
                controller.error(error);
              }
            },
            cancel: reason => {
              cleanupFetchControl();
              return reader.cancel(reason);
            },
          });
          return new Response(stream, {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
          });
        } catch (error) {
          cleanupFetchControl();
          throw error;
        }
      };
      const transport = new Transport(this.options.endpoint, {
        fetch: boundedFetch,
        authProvider: this.options.authProvider,
      });
      const session: ClientSession = {client, transport};
      try {
        await runWithMcpAuthContext(this.options.authProvider, () =>
          client.connect(transport, {
            timeout: this.options.timeoutMs ?? MCP_TIMEOUT_MS,
            signal: AbortSignal.any([this.lifetime.signal, attempt.signal]),
          }),
        );
        if (session.oversize) throw session.oversize;
        if (this.closed || attempt.signal.aborted) throw new FutrynError('CANCELLED');
        this.session = session;
        client.onclose = () => {
          if (this.session === session) {
            this.session = undefined;
            this.options.onDisconnect?.();
          }
        };
        return session;
      } catch (error) {
        attempt.abort();
        await client.close().catch(() => undefined);
        throw session.oversize ?? error;
      } finally {
        if (this.pendingClient === client) this.pendingClient = undefined;
        if (this.attempt === attempt) this.attempt = undefined;
        this.connecting = undefined;
      }
    })());
  }

  private async run<T>(
    signal: AbortSignal | undefined,
    execute: (client: Client, combined: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (signal?.aborted) throw new FutrynError('CANCELLED');
    const deadline = AbortSignal.timeout(this.options.timeoutMs ?? MCP_TIMEOUT_MS);
    const combined = AbortSignal.any([this.lifetime.signal, deadline, ...(signal ? [signal] : [])]);
    this.activeCalls++;
    let session: ClientSession | undefined;
    let HttpError: typeof StreamableHTTPError | undefined;
    try {
      const http = await abortable(import('@modelcontextprotocol/sdk/client/streamableHttp.js'), combined);
      HttpError = http.StreamableHTTPError;
      return await runWithMcpAuthContext(this.options.authProvider, async () => {
        session = await abortable(this.connect(http.StreamableHTTPClientTransport, combined), combined);
        if (session.oversize) throw session.oversize;
        if (combined.aborted) throw new FutrynError('CANCELLED');
        return await execute(session.client, combined);
      });
    } catch (error) {
      if (session?.oversize) throw session.oversize;
      if (error instanceof FutrynError && error.code === 'PROTOCOL') throw error;
      if (signal?.aborted || this.lifetime.signal.aborted) throw new FutrynError('CANCELLED');
      if (deadline.aborted || (error instanceof Error && /timed out/i.test(error.message)))
        throw new FutrynError('TIMEOUT');
      if (error instanceof FutrynError) throw error;
      if (error instanceof UnauthorizedError) throw new FutrynError('AUTH');
      // Session-bearing HTTP 404 means the server no longer recognizes this session.
      // Discard it before any later request; the current operation is never replayed.
      if (
        session &&
        session === this.session &&
        session.transport.sessionId &&
        HttpError &&
        error instanceof HttpError &&
        error.code === 404
      ) {
        this.session = undefined;
        void session.client.close().catch(() => undefined);
        this.options.onDisconnect?.();
        throw new FutrynError('TRANSPORT');
      }
      if (HttpError && error instanceof HttpError && (error.code === 401 || error.code === 403 || error.code === 404))
        throw new McpHttpFailure(`HTTP ${error.code}`);
      if (isTlsFailure(error)) throw new McpHttpFailure('TLS certificate error');
      // SDK errors may embed endpoint query credentials or remote response bodies. Never return them.
      throw new FutrynError('TRANSPORT');
    } finally {
      this.activeCalls--;
      if (!this.activeCalls && this.connecting) this.attempt?.abort();
    }
  }

  async call(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<McpTextResult> {
    return this.run(signal, async (client, combined) => {
      const result = await client.callTool({name, arguments: args}, toolResultSchema, {
        signal: combined,
        timeout: this.options.timeoutMs ?? MCP_TIMEOUT_MS,
      });
      return normalizeResult(result, this.options.redact);
    });
  }

  /** Tool names and schemas. Same deadlines and error mapping as `call`. */
  async listTools(
    signal?: AbortSignal,
  ): Promise<{name: string; description?: string; inputSchema?: Record<string, unknown>; readOnlyHint?: boolean}[]> {
    return this.run(signal, (client, combined) =>
      discoverTools(client, this.options.timeoutMs ?? MCP_TIMEOUT_MS, combined, this.warnings),
    );
  }

  async listResources(signal?: AbortSignal): Promise<RemoteResource[]> {
    return this.run(signal, (client, combined) =>
      discoverResources(client, this.options.timeoutMs ?? MCP_TIMEOUT_MS, combined, this.options.redact, this.warnings),
    );
  }

  async listResourceTemplates(signal?: AbortSignal): Promise<RemoteResourceTemplate[]> {
    return this.run(signal, (client, combined) =>
      discoverResourceTemplates(
        client,
        this.options.timeoutMs ?? MCP_TIMEOUT_MS,
        combined,
        this.options.redact,
        this.warnings,
      ),
    );
  }

  async readResource(uri: string, signal?: AbortSignal): Promise<string | McpResourceReadResult> {
    return this.run(signal, (client, combined) =>
      readRemoteResource(client, uri, this.options.timeoutMs ?? MCP_TIMEOUT_MS, combined, this.options.redact),
    );
  }

  async listPrompts(signal?: AbortSignal): Promise<RemotePrompt[]> {
    return this.run(signal, (client, combined) =>
      discoverPrompts(client, this.options.timeoutMs ?? MCP_TIMEOUT_MS, combined, this.options.redact, this.warnings),
    );
  }

  async getPrompt(name: string, args: Record<string, string>, signal?: AbortSignal): Promise<McpPromptGetResult> {
    return this.run(signal, (client, combined) =>
      getRemotePrompt(client, name, args, this.options.timeoutMs ?? MCP_TIMEOUT_MS, combined, this.options.redact),
    );
  }

  async notifyRootsChanged(): Promise<void> {
    if (!this.options.roots || this.closed || !this.session) return;
    await this.session.client.sendRootsListChanged().catch(() => undefined);
  }

  async close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    this.lifetime.abort();
    this.attempt?.abort();
    this.closing = Promise.allSettled([this.session?.client.close(), this.pendingClient?.close()]).then(
      () => undefined,
    );
    return this.closing;
  }
}

export function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new FutrynError('CANCELLED'));
  return new Promise((resolve, reject) => {
    const abort = () => reject(new FutrynError('CANCELLED'));
    signal.addEventListener('abort', abort, {once: true});
    promise.then(
      value => {
        signal.removeEventListener('abort', abort);
        resolve(value);
      },
      error => {
        signal.removeEventListener('abort', abort);
        reject(error);
      },
    );
  });
}

const TRUNCATED_OUTPUT_SUFFIX = '\n[output truncated]';
const TRUNCATED_OUTPUT_SUFFIX_BYTES = Buffer.byteLength(TRUNCATED_OUTPUT_SUFFIX, 'utf8');

function sliceUtf8Bytes(bytes: Buffer, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  let end = Math.min(bytes.length, maxBytes);
  if (end === bytes.length) return bytes.toString('utf8');
  let start = end;
  while (start > 0 && (bytes[start]! & 0xc0) === 0x80) start--;
  if (start < end) {
    const lead = bytes[start]!;
    const expectedLen =
      lead < 0x80 ? 1 : (lead & 0xe0) === 0xc0 ? 2 : (lead & 0xf0) === 0xe0 ? 3 : (lead & 0xf8) === 0xf0 ? 4 : 1;
    if (start + expectedLen > end) end = start;
  }
  return bytes.subarray(0, end).toString('utf8');
}

export function clip(text: string, maximum: number): string {
  if (Number.isNaN(maximum) || maximum <= 0) return '';
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= maximum) return text;
  const limit = Math.floor(maximum);
  if (limit < 24) return sliceUtf8Bytes(bytes, limit);
  return sliceUtf8Bytes(bytes, limit - TRUNCATED_OUTPUT_SUFFIX_BYTES) + TRUNCATED_OUTPUT_SUFFIX;
}

export interface RemoteTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  readOnlyHint?: boolean;
}

export interface RemoteResource {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
  size?: number;
}

export interface RemoteResourceTemplate {
  uriTemplate: string;
  name: string;
  description?: string;
  mimeType?: string;
}

export function isMcpMethodNotFound(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  if ((error as {code?: unknown}).code === -32601) return true;
  if (error instanceof Error && /method not found|-32601/i.test(error.message)) return true;
  return false;
}

/** Bound resource discovery visibly; servers without resource capability return an empty list. */
export async function discoverResources(
  client: Client,
  timeout: number,
  signal: AbortSignal,
  redact: (text: string) => string,
  warnings: string[],
): Promise<RemoteResource[]> {
  return paginateMcpCursor({
    client,
    method: 'resources/list',
    listKey: 'resources',
    timeout,
    signal,
    warnings,
    maxItems: MAX_MCP_RESOURCES,
    itemLimitWarning: `MCP resource discovery truncated at ${MAX_MCP_RESOURCES} resources.`,
    pageOrCursorLimitWarning: `MCP resource discovery truncated (${MAX_MCP_RESOURCES} resources, 4 pages or repeated cursor).`,
    ignoreMethodNotFound: true,
    parseItem(raw, listWarnings) {
      const parsed = ResourceSchema.safeParse(raw);
      if (!parsed.success) {
        pushUniqueWarning(listWarnings, 'A resource was skipped: invalid resource metadata.');
        return undefined;
      }
      const item = parsed.data;
      return {
        uri: clip(redact(item.uri), 2048),
        name: clip(redact(item.name), 256),
        ...(item.description !== undefined ? {description: clip(redact(item.description), 500)} : {}),
        ...(item.mimeType !== undefined ? {mimeType: clip(redact(item.mimeType), 128)} : {}),
        ...(typeof item.size === 'number' && Number.isFinite(item.size) && item.size >= 0 ? {size: item.size} : {}),
      };
    },
  });
}

/** Bound resource template discovery visibly; servers without templates return an empty list. */
export async function discoverResourceTemplates(
  client: Client,
  timeout: number,
  signal: AbortSignal,
  redact: (text: string) => string,
  warnings: string[],
): Promise<RemoteResourceTemplate[]> {
  return paginateMcpCursor({
    client,
    method: 'resources/templates/list',
    listKey: 'resourceTemplates',
    timeout,
    signal,
    warnings,
    maxItems: MAX_MCP_RESOURCES,
    itemLimitWarning: `MCP resource template discovery truncated at ${MAX_MCP_RESOURCES} templates.`,
    pageOrCursorLimitWarning: `MCP resource template discovery truncated (${MAX_MCP_RESOURCES} templates, 4 pages or repeated cursor).`,
    ignoreMethodNotFound: true,
    parseItem(raw, listWarnings) {
      const parsed = ResourceTemplateSchema.safeParse(raw);
      if (!parsed.success) {
        pushUniqueWarning(listWarnings, 'A resource template was skipped: invalid template metadata.');
        return undefined;
      }
      const item = parsed.data;
      return {
        uriTemplate: clip(redact(item.uriTemplate), 2048),
        name: clip(redact(item.name), 256),
        ...(item.description !== undefined ? {description: clip(redact(item.description), 500)} : {}),
        ...(item.mimeType !== undefined ? {mimeType: clip(redact(item.mimeType), 128)} : {}),
      };
    },
  });
}

/** Read one MCP server resource strictly via MCP JSON-RPC. Valid images/PDFs become attachments; other binary blobs are omitted. */
export async function readRemoteResource(
  client: Client,
  uri: string,
  timeout: number,
  signal: AbortSignal,
  redact: (text: string) => string,
): Promise<string | McpResourceReadResult> {
  if (!uri.trim() || uri.length > 2048 || /[\x00-\x1f\x7f]/.test(uri)) throw new FutrynError('INVALID_INPUT');
  let raw: Record<string, unknown>;
  try {
    raw = await client.request({method: 'resources/read', params: {uri}}, ResultSchema, {timeout, signal});
  } catch (error) {
    if (
      isMcpMethodNotFound(error) ||
      (error && typeof error === 'object' && (error as {code?: unknown}).code === -32002)
    )
      throw new FutrynError('NOT_FOUND');
    throw error;
  }
  const parsed = ReadResourceResultSchema.safeParse(raw);
  if (!parsed.success) throw new FutrynError('PROTOCOL');
  const sections: string[] = [];
  const attachments: Attachment[] = [];
  for (const item of parsed.data.contents) {
    const headerParts = [`URI: ${redact(item.uri)}`];
    if (item.mimeType) headerParts.push(`MIME: ${redact(item.mimeType)}`);
    const header = headerParts.join(' | ');
    if ('text' in item && typeof item.text === 'string') {
      sections.push(`${header}\n${safeText(item.text, redact)}`);
    } else if ('blob' in item && typeof item.blob === 'string') {
      const mime = item.mimeType ? redact(item.mimeType) : 'application/octet-stream';
      if (attachments.length < MAX_MCP_ATTACHMENTS) {
        const validated = validateMcpMediaAttachment({
          data: item.blob,
          mimeType: item.mimeType,
          name: item.uri,
          redact,
        });
        if (validated.ok) {
          attachments.push(validated.attachment);
          sections.push(`${header}\n${validated.summary}`);
          continue;
        }
        if (validated.reason === 'secret') {
          sections.push(`${header}\n[MCP binary resource content (${mime}) omitted: contained a registered secret.]`);
          continue;
        }
        if (validated.reason === 'oversize') {
          sections.push(`${header}\n[MCP binary resource content (${mime}) omitted: exceeds size limit.]`);
          continue;
        }
      }
      sections.push(`${header}\n[MCP binary resource content (${mime}) is unsupported; content was omitted.]`);
    }
  }
  const text = sections.length
    ? clip(sections.join('\n\n---\n\n'), MAX_MCP_OUTPUT_BYTES)
    : '[MCP resource returned no content.]';
  return attachments.length ? {text, attachments} : text;
}

/** Bound prompt discovery visibly; servers without prompt capability return an empty list. */
export async function discoverPrompts(
  client: Client,
  timeout: number,
  signal: AbortSignal,
  redact: (text: string) => string,
  warnings: string[],
): Promise<RemotePrompt[]> {
  const capabilities = client.getServerCapabilities();
  if (capabilities && !capabilities.prompts) return [];
  return paginateMcpCursor({
    client,
    method: 'prompts/list',
    listKey: 'prompts',
    timeout,
    signal,
    warnings,
    maxItems: MAX_MCP_PROMPTS,
    itemLimitWarning: `MCP prompt discovery truncated at ${MAX_MCP_PROMPTS} prompts.`,
    pageOrCursorLimitWarning: `MCP prompt discovery truncated (${MAX_MCP_PROMPTS} prompts, 4 pages or repeated cursor).`,
    ignoreMethodNotFound: true,
    parseItem(raw, listWarnings) {
      const parsed = PromptSchema.safeParse(raw);
      if (!parsed.success) {
        pushUniqueWarning(listWarnings, 'A prompt was skipped: invalid prompt metadata.');
        return undefined;
      }
      const item = parsed.data;
      const args: RemotePromptArgument[] = (item.arguments ?? []).slice(0, 16).map(arg => ({
        name: clip(redact(arg.name), 64),
        ...(arg.description !== undefined ? {description: clip(redact(arg.description), 300)} : {}),
        ...(arg.required === true ? {required: true} : {}),
      }));
      return {
        name: item.name,
        ...(item.description !== undefined ? {description: clip(redact(item.description), 500)} : {}),
        arguments: args,
      };
    },
  });
}

/** Expand one MCP server prompt via `prompts/get`. Content is redacted, bounded, and treated as untrusted data. */
export async function getRemotePrompt(
  client: Client,
  name: string,
  args: Record<string, string>,
  timeout: number,
  signal: AbortSignal,
  redact: (text: string) => string,
): Promise<McpPromptGetResult> {
  if (!name.trim() || name.length > 64 || /[\x00-\x1f\x7f]/.test(name)) throw new FutrynError('INVALID_INPUT');
  let raw: Record<string, unknown>;
  try {
    raw = await client.request(
      {method: 'prompts/get', params: {name, ...(Object.keys(args).length ? {arguments: args} : {})}},
      ResultSchema,
      {timeout, signal},
    );
  } catch (error) {
    const code = error && typeof error === 'object' ? (error as {code?: unknown}).code : undefined;
    if (isMcpMethodNotFound(error) || code === -32002) throw new FutrynError('NOT_FOUND');
    if (code === -32602) throw new FutrynError('INVALID_INPUT');
    throw error;
  }
  const parsed = GetPromptResultSchema.safeParse(raw);
  if (!parsed.success) throw new FutrynError('PROTOCOL');
  const parts: string[] = [];
  const attachments: Attachment[] = [];
  for (const message of parsed.data.messages) {
    const content = message.content;
    const rolePrefix = parsed.data.messages.length > 1 ? `[${message.role}] ` : '';
    if (content.type === 'text') {
      parts.push(`${rolePrefix}${safeText(content.text, redact)}`);
    } else if (content.type === 'image') {
      if (attachments.length < MAX_MCP_ATTACHMENTS) {
        const validated = validateMcpMediaAttachment({
          data: content.data,
          mimeType: content.mimeType,
          name: `${name}-image`,
          redact,
        });
        if (validated.ok) {
          attachments.push(validated.attachment);
          parts.push(`${rolePrefix}${validated.summary}`);
          continue;
        }
        if (validated.reason === 'secret') {
          parts.push(`${rolePrefix}[MCP prompt image omitted: contained a registered secret.]`);
          continue;
        }
      }
      parts.push(`${rolePrefix}[MCP prompt image content is unsupported or invalid; omitted.]`);
    } else if (content.type === 'resource') {
      const resource = content.resource;
      if ('text' in resource && typeof resource.text === 'string') {
        parts.push(`${rolePrefix}Resource ${redact(resource.uri)}:\n${safeText(resource.text, redact)}`);
      } else if ('blob' in resource && typeof resource.blob === 'string' && attachments.length < MAX_MCP_ATTACHMENTS) {
        const validated = validateMcpMediaAttachment({
          data: resource.blob,
          mimeType: resource.mimeType,
          name: resource.uri,
          redact,
        });
        if (validated.ok) {
          attachments.push(validated.attachment);
          parts.push(`${rolePrefix}Resource ${redact(resource.uri)}: ${validated.summary}`);
          continue;
        }
        parts.push(`${rolePrefix}[MCP prompt binary resource omitted.]`);
      } else {
        parts.push(`${rolePrefix}[MCP prompt binary resource omitted.]`);
      }
    } else {
      parts.push(`${rolePrefix}[MCP prompt nontext content omitted.]`);
    }
  }
  const text = clip(parts.join('\n\n').trim() || '[MCP prompt returned no content.]', MAX_MCP_OUTPUT_BYTES);
  const description = parsed.data.description ? clip(redact(parsed.data.description), 500) : undefined;
  return {
    ...(description ? {description} : {}),
    text,
    ...(attachments.length ? {attachments} : {}),
  };
}

/** Bound discovery visibly; metadata is untrusted and never grants execution authority. */
export async function discoverTools(
  client: Client,
  timeout: number,
  signal: AbortSignal,
  warnings: string[],
): Promise<RemoteTool[]> {
  return paginateMcpCursor({
    client,
    method: 'tools/list',
    listKey: 'tools',
    timeout,
    signal,
    warnings,
    maxItems: 64,
    itemLimitWarning: 'MCP tool discovery truncated at 64 tools.',
    pageOrCursorLimitWarning: 'MCP tool discovery truncated (64 tools, 4 pages or repeated cursor).',
    parseItem(raw, listWarnings) {
      const parsed = ToolSchema.safeParse(raw);
      if (!parsed.success) {
        pushUniqueWarning(listWarnings, 'A tool was skipped: invalid tool metadata or input schema.');
        return undefined;
      }
      const tool = parsed.data;
      if (tool.execution?.taskSupport === 'required') {
        pushUniqueWarning(listWarnings, 'A task-only MCP tool was skipped (unsupported).');
        return undefined;
      }
      return {
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        readOnlyHint: tool.annotations?.readOnlyHint === true,
      };
    },
  });
}

/** Redact decoded JSON leaves, never serialized JSON syntax. Keys are data too. */
export function redactJson(value: unknown, redact: (text: string) => string, depth = 0): unknown {
  if (depth > 64) return '[nested output truncated]';
  if (typeof value === 'string') return safeText(value, redact);
  if (Array.isArray(value)) return value.map(item => redactJson(item, redact, depth + 1));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [safeText(key, redact), redactJson(item, redact, depth + 1)]),
    );
  return value;
}

function safeText(value: string, redact: (text: string) => string): string {
  // Text can itself contain JSON. Decode it before redaction so escaped registered secrets match.
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed !== null && typeof parsed === 'object') return JSON.stringify(redactJson(parsed, redact));
    if (typeof parsed === 'string') return JSON.stringify(redact(parsed));
  } catch {
    /* Ordinary text. */
  }
  return redact(value);
}

function formatResourceLink(uri: string, item: Record<string, unknown>, redact: (text: string) => string): string {
  const clean = (value: string, max: number) =>
    clip(
      safeText(value, redact)
        .replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g, ' ')
        .trim(),
      max,
    );
  const safeUri = uri
    .trim()
    .replace(/^([a-z][a-z\d+.-]*:\/\/)[^/?#]*@/i, '$1[REDACTED]@')
    .replace(/([?&#](?:access[_-]?token|api[_-]?key|auth|password|secret|signature|token)=)[^&#]*/gi, '$1[REDACTED]');
  const lines = [
    'Untrusted MCP resource link. To read it, use mcp_resource with action="read" and the server from mcp__<server>__<tool>.',
    `URI: ${clean(safeUri, 2048)}`,
  ];
  for (const [key, label, max] of [
    ['name', 'Name', 256],
    ['title', 'Title', 256],
    ['mimeType', 'MIME', 128],
    ['description', 'Description', 500],
  ] as const) {
    const value = item[key];
    if (typeof value !== 'string') continue;
    const text = clean(value, max);
    if (text) lines.push(`${label}: ${text}`);
  }
  return lines.join('\n');
}

export function normalizeResult(result: Record<string, unknown>, redact: (text: string) => string): McpTextResult {
  const blocks = Array.isArray(result.content) ? result.content : [];
  const textParts: string[] = [];
  const attachments: Attachment[] = [];
  let unsupported = false;
  for (const block of blocks) {
    if (!block || typeof block !== 'object') {
      unsupported = true;
      continue;
    }
    const item = block as Record<string, unknown>;
    if (item.type === 'text' && typeof item.text === 'string') {
      textParts.push(safeText(item.text, redact));
      continue;
    }
    if (item.type === 'resource_link' && typeof item.uri === 'string' && item.uri.trim()) {
      textParts.push(formatResourceLink(item.uri, item, redact));
      continue;
    }
    if (item.type === 'image') {
      if (attachments.length < MAX_MCP_ATTACHMENTS) {
        const validated = validateMcpMediaAttachment({
          data: item.data,
          mimeType: item.mimeType,
          name: 'mcp-image',
          redact,
        });
        if (validated.ok) {
          attachments.push(validated.attachment);
          textParts.push(validated.summary);
          continue;
        }
        if (validated.reason === 'secret') {
          textParts.push('[MCP image omitted: contained a registered secret.]');
          continue;
        }
        if (validated.reason === 'oversize') {
          textParts.push('[MCP image omitted: exceeds size limit.]');
          continue;
        }
      }
      unsupported = true;
      continue;
    }
    if (item.type === 'resource' && item.resource && typeof item.resource === 'object') {
      const res = item.resource as Record<string, unknown>;
      const uri = typeof res.uri === 'string' ? redact(res.uri) : 'mcp-resource';
      if (typeof res.text === 'string') {
        textParts.push(`URI: ${uri}\n${safeText(res.text, redact)}`);
        continue;
      }
      if (typeof res.blob === 'string') {
        if (attachments.length < MAX_MCP_ATTACHMENTS) {
          const validated = validateMcpMediaAttachment({
            data: res.blob,
            mimeType: res.mimeType,
            name: uri,
            redact,
          });
          if (validated.ok) {
            attachments.push(validated.attachment);
            textParts.push(`URI: ${uri}\n${validated.summary}`);
            continue;
          }
          if (validated.reason === 'secret') {
            textParts.push(`URI: ${uri}\n[MCP embedded resource omitted: contained a registered secret.]`);
            continue;
          }
          if (validated.reason === 'oversize') {
            textParts.push(`URI: ${uri}\n[MCP embedded resource omitted: exceeds size limit.]`);
            continue;
          }
        }
        unsupported = true;
        continue;
      }
    }
    unsupported = true;
  }
  const text = textParts.join('\n');
  const onlyUnsupported =
    unsupported && !textParts.length && !attachments.length && result.structuredContent === undefined;
  return {
    text: clip(
      text + (unsupported ? '\n[MCP nontext content is unsupported; content was omitted.]' : ''),
      MAX_MCP_OUTPUT_BYTES,
    ),
    isError: result.isError === true || onlyUnsupported,
    ...(result.structuredContent !== undefined
      ? {structuredContent: redactJson(result.structuredContent, redact)}
      : {}),
    ...(attachments.length ? {attachments} : {}),
  };
}
