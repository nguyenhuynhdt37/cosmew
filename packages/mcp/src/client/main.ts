import {UnauthorizedError} from '@modelcontextprotocol/sdk/client/auth.js';
import type {Client} from '@modelcontextprotocol/sdk/client/index.js';
import type {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {FutrynError} from '@cosmew/contracts';
import {pinnedMcpOAuthFetch, validateMcpOAuthFetchTarget} from '../oauth/network';
import {coordinateMcpRefresh, extractOAuthRefreshToken, runWithMcpAuthContext} from '../oauth/refresh-coordinator';
import {
  discoverPrompts,
  discoverResources,
  discoverResourceTemplates,
  discoverTools,
  getRemotePrompt,
  readRemoteResource,
} from './discovery';
import {
  buildMcpClientCapabilities,
  createSseEventByteTracker,
  linkAbortSignals,
  registerMcpClientHandlers,
} from './handlers';
import {abortable, normalizeResult} from './result-normalizer';
import {
  MAX_MCP_RESPONSE_BYTES,
  MCP_TIMEOUT_MS,
  McpHttpFailure,
  toolResultSchema,
  type McpClientOptions,
  type McpPromptGetResult,
  type McpResourceReadResult,
  type McpTextResult,
  type RemotePrompt,
  type RemoteResource,
  type RemoteResourceTemplate,
} from './types';

interface ClientSession {
  client: Client;
  transport: StreamableHTTPClientTransport;
  oversize?: FutrynError;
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
