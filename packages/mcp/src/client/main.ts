import {UnauthorizedError} from '@modelcontextprotocol/sdk/client/auth.js';
import type {Client} from '@modelcontextprotocol/sdk/client/index.js';
import type {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {FutrynError} from '@cosmew/contracts';
import {runWithMcpAuthContext} from '../oauth/refresh-coordinator';
import {createBoundedMcpFetch} from './bounded-fetch';
import {getRemotePrompt, readRemoteResource} from './content-reader';
import {discoverPrompts, discoverResources, discoverResourceTemplates, discoverTools} from './discovery';
import {buildMcpClientCapabilities, registerMcpClientHandlers} from './handlers';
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
 * Một session SDK Streamable HTTP cho mỗi endpoint cấu hình. OAuth cùng các handler tuỳ chọn roots,
 * sampling và elicitation do host tiêm vào và cấp quyền; tập capability mặc định là `{}`.
 * Client này chỉ là transport adapter; caller phải duyệt capability qua ToolDispatcher
 * hoặc policy của host trước khi gọi (ADR 0044, ADR 0168, ADR 0169).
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
      const failOversize = () => {
        const error = new FutrynError('PROTOCOL');
        session.oversize ??= error;
        if (this.session === session) this.session = undefined;
        attempt.abort(error);
        // Đóng transport để các request chạy trên SSE reject ngay thay vì chờ rỗi tới MCP_TIMEOUT_MS.
        void transport.close().catch(() => undefined);
        return error;
      };
      const boundedFetch = createBoundedMcpFetch({
        endpoint: this.options.endpoint,
        headers: this.options.headers,
        timeoutMs: this.options.timeoutMs ?? MCP_TIMEOUT_MS,
        maxResponseBytes: this.options.maxResponseBytes ?? MAX_MCP_RESPONSE_BYTES,
        fetchImpl: this.options.fetch ?? fetch,
        hasCustomFetch: Boolean(this.options.fetch),
        authProvider: this.options.authProvider,
        oauthLookup: this.options.oauthLookup,
        lifetimeSignal: this.lifetime.signal,
        attemptSignal: attempt.signal,
        onOversize: failOversize,
      });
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
      // HTTP 404 kèm session nghĩa là server không còn nhận diện session này nữa.
      // Huỷ bỏ nó trước mọi request sau; thao tác hiện tại không bao giờ được phát lại.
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
      if (
        HttpError &&
        error instanceof HttpError &&
        (error.code === 401 || error.code === 402 || error.code === 403 || error.code === 404 || error.code === 429)
      )
        throw new McpHttpFailure(`HTTP ${error.code}`);
      if (isTlsFailure(error)) throw new McpHttpFailure('TLS certificate error');
      // Lỗi SDK có thể chứa thông tin xác thực trong query endpoint hoặc thân phản hồi từ xa; cấm trả về.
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

  /** Tên tool và schema; áp dụng cùng hạn thời gian và ánh xạ lỗi như `call`. */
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
