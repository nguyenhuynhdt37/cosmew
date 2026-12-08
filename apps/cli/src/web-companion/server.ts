import {randomBytes, timingSafeEqual} from 'node:crypto';
import {realpathSync, statSync} from 'node:fs';
import {resolve} from 'node:path';
import {
  FutrynError,
  type PermissionPromptRequest,
  type PermissionResolutionScope,
  type WorkspaceDiffBase,
  type WorkspaceDiffFile,
  type WorkspaceDiffReport,
} from '@cosmew/contracts';
import type {FutrynClient} from '@cosmew/sdk';
import {redactJsonValue} from '../bootstrap/headless';
import {runWithMcpClient} from '../bootstrap/mcp-interactions';
import type {Application} from '../bootstrap/startup';
import {renderWebCompanionHtml} from './ui';

export type WebPermissionMode = 'default' | 'acceptEdits' | 'plan';
export const WEB_PERMISSION_MODES: readonly WebPermissionMode[] = ['default', 'acceptEdits', 'plan'];

const MAX_BODY_BYTES = 256 * 1024;
const MAX_PROMPT_CHARS = 100_000;
const MAX_SSE_CLIENTS = 16;
const MAX_DIFF_FILES = 200;
const MAX_DIFF_CHARS = 256 * 1024;
const MAX_TOOL_SUMMARY_CHARS = 4096;
const MAX_DIFF_PREVIEW_CHARS = 16_384;
const DEFAULT_HEARTBEAT_MS = 15_000;
const LOOPBACK_HOST = '127.0.0.1' as const;

const DIFF_BASES = new Set<WorkspaceDiffBase>(['session', 'uncommitted', 'branch']);

const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

export interface WebCompanionOptions {
  workspace: string;
  port?: number;
  permissionMode?: WebPermissionMode;
  signal?: AbortSignal;
  /** Test-only override for deterministic bearer token verification. */
  token?: string;
  /** SSE ping heartbeat interval in milliseconds. */
  heartbeatMs?: number;
  /** Test seam to inject a pre-configured SDK client. */
  client?: FutrynClient;
}

export interface WebCompanionHandle {
  readonly host: typeof LOOPBACK_HOST;
  readonly port: number;
  readonly token: string;
  readonly url: string;
  readonly origin: string;
  readonly closed: Promise<void>;
  close(): Promise<void>;
}

class HttpStatusError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

type SseClient = {
  controller: ReadableStreamDefaultController<Uint8Array>;
  close: () => void;
};

type ActiveTurn = {
  controller: AbortController;
  done: Promise<void>;
};

function canonicalDirectory(input: string): string {
  if (typeof input !== 'string' || !input.trim() || input.includes('\0') || input.length > 4096) {
    throw new FutrynError('INVALID_INPUT');
  }
  try {
    const resolved = realpathSync.native(resolve(input));
    if (resolved.length <= 4096 && statSync(resolved).isDirectory()) return resolved;
  } catch {
    // Fall through to typed error without leaking host path details.
  }
  throw new FutrynError('INVALID_INPUT');
}

function validatePort(port: number | undefined): number {
  const value = port ?? 0;
  if (!Number.isInteger(value) || value < 0 || value > 65535) throw new FutrynError('INVALID_INPUT');
  return value;
}

function validatePermissionMode(mode: unknown): WebPermissionMode | undefined {
  if (mode === undefined) return undefined;
  if (mode === 'default' || mode === 'acceptEdits' || mode === 'plan') return mode;
  throw new FutrynError('INVALID_INPUT');
}

function resolveToken(provided: string | undefined): string {
  if (provided === undefined) return randomBytes(32).toString('hex');
  if (provided.length < 32 || /[\s\x00-\x1f\x7f]/.test(provided)) throw new FutrynError('INVALID_INPUT');
  return provided;
}

function isAllowedHost(hostHeader: string | null, port: number): boolean {
  if (!hostHeader) return false;
  const normalized = hostHeader.toLowerCase();
  if (normalized === `127.0.0.1:${port}` || normalized === `localhost:${port}`) return true;
  if (port === 80 && (normalized === '127.0.0.1' || normalized === 'localhost')) return true;
  return false;
}

function isAllowedOrigin(originHeader: string | null, port: number): boolean {
  if (originHeader === null) return true;
  const normalized = originHeader.toLowerCase();
  if (normalized === `http://127.0.0.1:${port}` || normalized === `http://localhost:${port}`) return true;
  if (port === 80 && (normalized === 'http://127.0.0.1' || normalized === 'http://localhost')) return true;
  return false;
}

function isAllowedFetchSite(secFetchSite: string | null): boolean {
  if (secFetchSite === null) return true;
  return secFetchSite.toLowerCase() !== 'cross-site';
}

function isJsonContentType(header: string | null): boolean {
  if (!header) return false;
  const mediaType = header.split(';', 1)[0]?.trim().toLowerCase();
  return mediaType === 'application/json';
}

function verifyBearerToken(authHeader: string | null, expectedToken: string): boolean {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
  const candidate = authHeader.slice(7);
  if (!candidate) return false;
  const expectedBuf = Buffer.from(expectedToken, 'utf8');
  const candidateBuf = Buffer.from(candidate, 'utf8');
  if (candidateBuf.length !== expectedBuf.length) {
    timingSafeEqual(expectedBuf, expectedBuf);
    return false;
  }
  return timingSafeEqual(candidateBuf, expectedBuf);
}

async function readBoundedJsonBody(req: Request, maxBytes: number): Promise<Record<string, unknown>> {
  const lengthHeader = req.headers.get('content-length');
  if (lengthHeader !== null) {
    const declared = Number(lengthHeader);
    if (!Number.isFinite(declared) || declared < 0) throw new HttpStatusError(400, 'Invalid Content-Length');
    if (declared > maxBytes) throw new HttpStatusError(413, 'Request body exceeds 256 KiB limit');
  }
  if (!req.body) throw new HttpStatusError(400, 'Expected JSON request body');
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new HttpStatusError(413, 'Request body exceeds 256 KiB limit');
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let parsed: unknown;
  try {
    const raw = new TextDecoder('utf-8', {fatal: true}).decode(merged);
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpStatusError(400, 'Malformed JSON request body');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpStatusError(400, 'Expected a JSON object body');
  }
  return parsed as Record<string, unknown>;
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return text.slice(0, maxChars) + '\n[truncated]';
}

function serializePermission(req: PermissionPromptRequest) {
  const decisions = req.decisions.filter((d): d is 'once' | 'session' => d === 'once' || d === 'session');
  return {
    approvalId: req.approvalId,
    capability: req.capability,
    action: req.action,
    target: req.target,
    riskLevel: req.riskLevel,
    reason: req.reason.split(' "Always" saves ', 1)[0],
    commandSandbox: req.commandSandbox,
    review: req.review,
    createdAt: req.createdAt,
    expiresAt: req.expiresAt,
    ...(req.diffPreview ? {diffPreview: truncateText(req.diffPreview, MAX_DIFF_PREVIEW_CHARS)} : {}),
    ...(req.subagent ? {subagent: req.subagent} : {}),
    decisions: decisions.length ? decisions : (['once'] as const),
    status: req.status,
  };
}

function boundDiffReport(report: WorkspaceDiffReport): WorkspaceDiffReport {
  const files: WorkspaceDiffFile[] = [];
  let chars = 0;
  let truncated = Boolean(report.truncated);
  for (const file of report.files) {
    if (files.length >= MAX_DIFF_FILES || chars >= MAX_DIFF_CHARS) {
      truncated = true;
      break;
    }
    const keptLines: WorkspaceDiffFile['lines'] = [];
    let fileTruncated = Boolean(file.truncated);
    for (const line of file.lines) {
      if (chars + line.content.length > MAX_DIFF_CHARS) {
        fileTruncated = true;
        truncated = true;
        break;
      }
      chars += line.content.length;
      keptLines.push(line);
    }
    files.push({
      ...file,
      lines: keptLines,
      ...(fileTruncated ? {truncated: true} : {}),
    });
  }
  return {
    ...report,
    ...(truncated ? {truncated: true} : {}),
    files,
  };
}

function summarizeToolInput(input: unknown): string {
  if (input === undefined || input === null) return '';
  try {
    return truncateText(JSON.stringify(input), 512);
  } catch {
    return '';
  }
}

async function loadWorkspaceDiff(
  client: FutrynClient,
  requestedBase?: WorkspaceDiffBase,
): Promise<WorkspaceDiffReport> {
  if (requestedBase) return client.refreshWorkspaceDiff({base: requestedBase});
  const primary = await client.refreshWorkspaceDiff({base: 'uncommitted'});
  if (primary.state === 'not-repository' || primary.state === 'git-unavailable') {
    const fallback = await client.refreshWorkspaceDiff({base: 'session'});
    if (fallback.state === 'ready') return fallback;
  }
  return primary;
}

/**
 * Start the loopback-only HTTP + SSE Local Web Companion server attached directly to
 * Cosmew's `Application` / `FutrynClient` (ADR 0190).
 */
export function startWebCompanionServer(app: Application, options: WebCompanionOptions): WebCompanionHandle {
  const workspace = canonicalDirectory(options.workspace);
  const requestedPort = validatePort(options.port);
  const configuredMode = validatePermissionMode(options.permissionMode);
  const token = resolveToken(options.token);
  const heartbeatMs = Math.max(500, options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS);

  // Register the bearer token so it can never leak through any redacted payload or error.
  app.redactor.register(token);
  const redact = (value: string) => app.redactor.text(value);

  const lifecycle = new AbortController();
  const encoder = new TextEncoder();
  const sseClients = new Set<SseClient>();
  const html = renderWebCompanionHtml();
  let activeTurn: ActiveTurn | undefined;
  let closing = false;
  let closePromise: Promise<void> | undefined;
  let resolveClosed!: () => void;
  const closed = new Promise<void>(resolveDone => {
    resolveClosed = resolveDone;
  });

  const client =
    options.client ??
    app.createFutrynClient(
      workspace,
      {},
      {
        deferWorkspaceDiscovery: true,
        migrateLegacyRules: 'overlay',
        waitForMcp: async waitSignal => {
          try {
            await app.connectMcp(waitSignal ?? lifecycle.signal);
          } catch {
            // User MCP startup failure is non-fatal for the Web Companion.
          }
        },
      },
    );

  const enforceSafeMode = () => {
    if (configuredMode) {
      client.setPermissionMode(configuredMode);
    } else if (client.permissionMode() === 'bypassPermissions') {
      client.setPermissionMode('default');
    }
  };

  client.setSettingsTrustPrompts(false);
  client.setUserInputAvailable(false);
  client.setPromptsAvailable(true);
  client.setToolsEnabled(true);
  enforceSafeMode();

  const jsonResponse = (status: number, body: unknown, extraHeaders?: Record<string, string>): Response => {
    const safeBody = redactJsonValue(body, redact);
    return new Response(JSON.stringify(safeBody), {
      status,
      headers: {
        ...SECURITY_HEADERS,
        'Content-Type': 'application/json; charset=utf-8',
        ...extraHeaders,
      },
    });
  };

  const jsonError = (status: number, message: string, extraHeaders?: Record<string, string>): Response =>
    jsonResponse(status, {error: message}, extraHeaders);

  const buildStatus = () => {
    const status = client.status();
    const pendingPermissions = client
      .listPendingPermissions()
      .filter(req => req.capability !== 'settings.trust')
      .map(serializePermission);
    return {
      sessionId: status.activeSessionId,
      sessionTitle: status.sessionTitle,
      workspace: status.workspace,
      mode: status.mode,
      permissionMode: status.permissionMode,
      model: status.activeModel?.id ?? status.selection?.modelId ?? null,
      provider: status.activeProvider?.id ?? null,
      providerName: status.activeProvider?.name ?? status.activeProvider?.id ?? null,
      sandboxEnabled: status.sandbox.enabled,
      sandbox: status.sandbox,
      toolsEnabled: client.toolsEnabled(),
      busy: activeTurn !== undefined || client.isSending(),
      usage: status.usage,
      pendingPermissions,
    };
  };

  const formatSseFrame = (event: string, payload: unknown): Uint8Array => {
    const safePayload = redactJsonValue(payload, redact);
    return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(safePayload)}\n\n`);
  };

  const sendToSse = (target: SseClient, frame: Uint8Array): void => {
    try {
      target.controller.enqueue(frame);
    } catch {
      target.close();
    }
  };

  const broadcast = (event: string, payload: unknown): void => {
    if (!sseClients.size) return;
    const frame = formatSseFrame(event, payload);
    for (const target of [...sseClients]) sendToSse(target, frame);
  };

  const stopInteraction = client.onInteractionEvent(event => {
    if (event.type !== 'permission.requested') return;
    if (event.request.capability === 'settings.trust') {
      try {
        client.dismissPermissionDialog(event.request.approvalId);
      } catch {
        // Ignore already-settled requests.
      }
      return;
    }
    broadcast('permissionRequest', serializePermission(event.request));
    broadcast('status', buildStatus());
  });

  const stopReactive = client.onReactiveEvent(event => {
    if (event.kind === 'idle' || event.kind === 'done' || event.kind === 'error') {
      broadcast('status', buildStatus());
    }
  });

  const heartbeat = setInterval(() => {
    if (closing) return;
    broadcast('ping', {ts: Date.now()});
  }, heartbeatMs);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();

  let actualPort = requestedPort;

  const handleGetStatus = () => jsonResponse(200, buildStatus());

  const handleGetSessions = () => {
    const sessions = client
      .listSessions()
      .slice(0, 100)
      .map(s => ({
        id: s.id,
        title: s.title,
        messageCount: s.messageCount,
        lastState: s.lastState,
        preview: s.preview,
        modelId: s.selection.modelId,
      }));
    return jsonResponse(200, {
      activeSessionId: client.activeSession()?.id ?? null,
      sessions,
    });
  };

  const handlePostSessions = async (req: Request): Promise<Response> => {
    if (!isJsonContentType(req.headers.get('content-type'))) {
      return jsonError(415, 'Content-Type must be application/json');
    }
    if (activeTurn !== undefined || client.isSending()) {
      return jsonError(409, 'A turn is currently running. Cancel it before switching sessions.');
    }
    const body = await readBoundedJsonBody(req, MAX_BODY_BYTES);
    const action = body.action;
    if (action === 'new') {
      try {
        const created = client.createSession();
        enforceSafeMode();
        const status = buildStatus();
        broadcast('status', status);
        return jsonResponse(201, {sessionId: created.id, status});
      } catch (error) {
        if (error instanceof FutrynError && ['AUTH', 'NOT_FOUND', 'POLICY'].includes(error.code)) {
          return jsonError(400, 'No active account or model selected. Run cosmew and /login first.');
        }
        return jsonError(500, 'Could not create a new session.');
      }
    }
    if (action === 'open') {
      const sessionId = body.sessionId;
      if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 128) {
        return jsonError(400, 'Expected a valid sessionId');
      }
      try {
        client.resumeSession(sessionId);
        enforceSafeMode();
        const status = buildStatus();
        broadcast('status', status);
        return jsonResponse(200, {sessionId, status});
      } catch (error) {
        if (error instanceof FutrynError) {
          if (error.code === 'NOT_FOUND') return jsonError(404, 'Session not found');
          if (error.code === 'POLICY') return jsonError(403, error.message);
        }
        return jsonError(400, 'Could not open the requested session');
      }
    }
    return jsonError(400, 'action must be "new" or "open"');
  };

  const handleGetSessionMessages = (rawId: string): Response => {
    let sessionId: string;
    try {
      sessionId = decodeURIComponent(rawId);
    } catch {
      return jsonError(400, 'Invalid session ID');
    }
    if (!sessionId || sessionId.length > 128) return jsonError(400, 'Invalid session ID');
    try {
      const record = client.getSession(sessionId);
      if (!record) return jsonError(404, 'Session not found');
      const messages = record.messages
        .filter(msg => msg.role === 'user' || msg.role === 'assistant')
        .map(msg => ({
          role: msg.role,
          content: msg.content,
          state: msg.state,
          revision: msg.revision,
        }));
      return jsonResponse(200, {
        sessionId: record.id,
        title: record.title,
        messages,
      });
    } catch (error) {
      if (error instanceof FutrynError && error.code === 'POLICY') return jsonError(403, error.message);
      return jsonError(404, 'Session not found');
    }
  };

  const handleGetDiff = async (url: URL): Promise<Response> => {
    const baseParam = url.searchParams.get('base');
    let requestedBase: WorkspaceDiffBase | undefined;
    if (baseParam !== null) {
      if (!DIFF_BASES.has(baseParam as WorkspaceDiffBase)) {
        return jsonError(400, 'base must be one of: session, uncommitted, branch');
      }
      requestedBase = baseParam as WorkspaceDiffBase;
    }
    try {
      const report = await loadWorkspaceDiff(client, requestedBase);
      return jsonResponse(200, boundDiffReport(report));
    } catch {
      return jsonError(500, 'Failed to compute workspace diff');
    }
  };

  const handleGetEvents = (req: Request): Response => {
    if (sseClients.size >= MAX_SSE_CLIENTS) {
      return jsonError(429, 'Too many concurrent SSE connections');
    }
    let entry: SseClient | undefined;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let closedClient = false;
        const closeClient = () => {
          if (closedClient) return;
          closedClient = true;
          if (entry) sseClients.delete(entry);
          req.signal.removeEventListener('abort', closeClient);
          try {
            controller.close();
          } catch {
            // Stream already closed.
          }
        };
        entry = {controller, close: closeClient};
        sseClients.add(entry);
        req.signal.addEventListener('abort', closeClient, {once: true});
        sendToSse(entry, formatSseFrame('status', buildStatus()));
        for (const pending of client.listPendingPermissions()) {
          if (pending.capability === 'settings.trust') continue;
          sendToSse(entry, formatSseFrame('permissionRequest', serializePermission(pending)));
        }
      },
      cancel() {
        entry?.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: {
        ...SECURITY_HEADERS,
        'Content-Type': 'text/event-stream; charset=utf-8',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    });
  };

  const handlePostPrompt = async (req: Request): Promise<Response> => {
    if (!isJsonContentType(req.headers.get('content-type'))) {
      return jsonError(415, 'Content-Type must be application/json');
    }
    if (activeTurn !== undefined || client.isSending()) {
      return jsonError(409, 'A turn is already in progress');
    }
    const body = await readBoundedJsonBody(req, MAX_BODY_BYTES);
    if (typeof body.text !== 'string') return jsonError(400, 'Expected string field "text"');
    const text = body.text.trim();
    if (!text) return jsonError(400, 'Prompt text must not be empty');
    if (text.length > MAX_PROMPT_CHARS) {
      return jsonError(400, `Prompt text exceeds maximum length (${MAX_PROMPT_CHARS} chars)`);
    }

    let sessionId = client.activeSession()?.id;
    if (!sessionId) {
      try {
        sessionId = client.createSession().id;
        enforceSafeMode();
      } catch (error) {
        if (error instanceof FutrynError && ['AUTH', 'NOT_FOUND', 'POLICY'].includes(error.code)) {
          return jsonError(400, 'No active account or model selected. Run cosmew and /login first.');
        }
        return jsonError(500, 'Failed to initialize session');
      }
    }

    const turnController = new AbortController();
    const turnSignal = AbortSignal.any([turnController.signal, lifecycle.signal]);
    const currentSessionId = sessionId;

    const runTurn = async () => {
      let textStream = app.redactor.stream();
      let reasoningStream = app.redactor.stream();
      let finishReason: string | undefined;
      let usage: unknown;
      let stopReason: 'end_turn' | 'cancelled' | 'error' = 'end_turn';
      let turnError: {code: string; message: string} | undefined;

      const flushStreams = () => {
        const textTail = textStream.finish();
        if (textTail) broadcast('textDelta', {sessionId: currentSessionId, text: textTail});
        const reasoningTail = reasoningStream.finish();
        if (reasoningTail) broadcast('reasoningDelta', {sessionId: currentSessionId, text: reasoningTail});
        textStream = app.redactor.stream();
        reasoningStream = app.redactor.stream();
      };

      try {
        await runWithMcpClient(client, async () => {
          for await (const event of client.sendMessage(text, {signal: turnSignal})) {
            switch (event.type) {
              case 'textDelta': {
                const safe = textStream.push(event.text);
                if (safe) broadcast('textDelta', {sessionId: currentSessionId, text: safe});
                break;
              }
              case 'reasoningDelta': {
                const safe = reasoningStream.push(event.text);
                if (safe) broadcast('reasoningDelta', {sessionId: currentSessionId, text: safe});
                break;
              }
              case 'responseDiscarded': {
                textStream = app.redactor.stream();
                reasoningStream = app.redactor.stream();
                break;
              }
              case 'toolCallComplete': {
                flushStreams();
                broadcast('toolStart', {
                  sessionId: currentSessionId,
                  callId: event.call.id,
                  name: event.call.name,
                  inputPreview: summarizeToolInput(event.call.input),
                });
                break;
              }
              case 'toolResult': {
                flushStreams();
                broadcast('toolEnd', {
                  sessionId: currentSessionId,
                  callId: event.result.callId,
                  name: event.result.name,
                  status: event.result.status,
                  summary: truncateText(event.result.content, MAX_TOOL_SUMMARY_CHARS),
                });
                break;
              }
              case 'completed': {
                flushStreams();
                finishReason = event.finishReason;
                usage = event.usage;
                break;
              }
            }
          }
        });
        if (turnSignal.aborted) stopReason = 'cancelled';
      } catch (error) {
        if (turnSignal.aborted || (error instanceof FutrynError && error.code === 'CANCELLED')) {
          stopReason = 'cancelled';
        } else {
          stopReason = 'error';
          turnError =
            error instanceof FutrynError
              ? {code: error.code, message: error.message}
              : {code: 'INTERNAL', message: 'Turn failed'};
          broadcast('error', turnError);
        }
      } finally {
        if (stopReason === 'end_turn') flushStreams();
        if (activeTurn === turnEntry) activeTurn = undefined;
        broadcast('turnEnd', {
          sessionId: currentSessionId,
          stopReason,
          ...(finishReason ? {finishReason} : {}),
          ...(usage ? {usage} : {}),
          ...(turnError ? {error: turnError} : {}),
        });
        broadcast('status', buildStatus());
      }
    };

    const turnEntry: ActiveTurn = {controller: turnController, done: Promise.resolve()};
    activeTurn = turnEntry;
    turnEntry.done = runTurn();
    broadcast('status', buildStatus());
    return jsonResponse(202, {accepted: true, sessionId: currentSessionId});
  };

  const handlePostCancel = async (req: Request): Promise<Response> => {
    const contentLength = Number(req.headers.get('content-length') ?? '0');
    const contentType = req.headers.get('content-type');
    if (contentLength > 0 && !isJsonContentType(contentType)) {
      return jsonError(415, 'Content-Type must be application/json');
    }
    if (contentLength > MAX_BODY_BYTES) {
      return jsonError(413, 'Request body exceeds 256 KiB limit');
    }
    const hadActive = activeTurn !== undefined || client.isSending();
    if (activeTurn) activeTurn.controller.abort();
    for (const pending of client.listPendingPermissions()) {
      try {
        client.dismissPermissionDialog(pending.approvalId);
        broadcast('permissionResolved', {approvalId: pending.approvalId, decision: 'deny'});
      } catch {
        // Ignore already settled permissions.
      }
    }
    broadcast('status', buildStatus());
    return jsonResponse(200, {cancelled: hadActive});
  };

  const handlePostPermission = async (req: Request, rawId: string): Promise<Response> => {
    if (!isJsonContentType(req.headers.get('content-type'))) {
      return jsonError(415, 'Content-Type must be application/json');
    }
    let approvalId: string;
    try {
      approvalId = decodeURIComponent(rawId);
    } catch {
      return jsonError(400, 'Invalid permission ID');
    }
    const body = await readBoundedJsonBody(req, MAX_BODY_BYTES);
    const decision = body.decision;
    if (decision !== 'once' && decision !== 'session' && decision !== 'deny') {
      return jsonError(400, 'decision must be one of: once, session, deny');
    }
    const pending = client.listPendingPermissions().find(item => item.approvalId === approvalId);
    if (!pending) {
      return jsonError(404, 'Permission request not found or no longer pending');
    }
    if (pending.capability === 'settings.trust') {
      try {
        client.dismissPermissionDialog(pending.approvalId);
      } catch {
        // Ignore already dismissed.
      }
      return jsonError(403, 'Repository settings trust must be approved in the Cosmew TUI');
    }
    if (decision !== 'deny' && !pending.decisions.includes(decision)) {
      return jsonError(403, 'Requested decision is not permitted for this approval');
    }
    try {
      const resolution = client.resolvePermission(
        pending.approvalId,
        pending.scopeHash,
        decision as PermissionResolutionScope,
      );
      broadcast('permissionResolved', {approvalId: pending.approvalId, decision});
      broadcast('status', buildStatus());
      return jsonResponse(200, {
        approvalId: resolution.approvalId,
        decision: resolution.decision,
        resolvedAt: resolution.resolvedAt,
      });
    } catch (error) {
      if (error instanceof FutrynError && error.code === 'NOT_FOUND') {
        return jsonError(404, 'Permission request not found or no longer pending');
      }
      return jsonError(403, 'Permission request could not be resolved');
    }
  };

  const server = Bun.serve({
    hostname: LOOPBACK_HOST,
    port: requestedPort,
    idleTimeout: 0,
    maxRequestBodySize: 4 * 1024 * 1024,
    async fetch(req: Request): Promise<Response> {
      try {
        // 1. Strict DNS Rebinding & CSRF protection on every request (including GET /).
        if (!isAllowedHost(req.headers.get('host'), actualPort)) {
          return jsonError(403, 'Forbidden Host header');
        }
        if (!isAllowedOrigin(req.headers.get('origin'), actualPort)) {
          return jsonError(403, 'Forbidden Origin header');
        }
        if (!isAllowedFetchSite(req.headers.get('sec-fetch-site'))) {
          return jsonError(403, 'Cross-site requests are forbidden');
        }

        let url: URL;
        try {
          url = new URL(req.url);
        } catch {
          return jsonError(400, 'Malformed request URL');
        }

        const {pathname} = url;
        const method = req.method.toUpperCase();

        // 2. Root single-page HTML (no token embedded; JS reads #token= from URL fragment).
        if (pathname === '/' && method === 'GET') {
          return new Response(html, {
            status: 200,
            headers: {
              ...SECURITY_HEADERS,
              'Content-Type': 'text/html; charset=utf-8',
            },
          });
        }

        // 3. All /api/* routes require strict constant-time Bearer token authentication.
        if (pathname === '/api' || pathname.startsWith('/api/')) {
          if (!verifyBearerToken(req.headers.get('authorization'), token)) {
            return jsonError(401, 'Unauthorized', {'WWW-Authenticate': 'Bearer realm="cosmew-web"'});
          }

          if (pathname === '/api/status' && method === 'GET') return handleGetStatus();
          if (pathname === '/api/sessions' && method === 'GET') return handleGetSessions();
          if (pathname === '/api/sessions' && method === 'POST') return await handlePostSessions(req);
          if (pathname === '/api/diff' && method === 'GET') return await handleGetDiff(url);
          if (pathname === '/api/events' && method === 'GET') return handleGetEvents(req);
          if (pathname === '/api/prompt' && method === 'POST') return await handlePostPrompt(req);
          if (pathname === '/api/cancel' && method === 'POST') return await handlePostCancel(req);

          const messagesMatch = /^\/api\/sessions\/([^/]+)\/messages$/.exec(pathname);
          if (messagesMatch && method === 'GET') return handleGetSessionMessages(messagesMatch[1]!);

          const permissionMatch = /^\/api\/permissions\/([^/]+)$/.exec(pathname);
          if (permissionMatch && method === 'POST') return await handlePostPermission(req, permissionMatch[1]!);

          if (method === 'OPTIONS') return jsonError(405, 'Method not allowed');
          return jsonError(404, 'Not found');
        }

        if (method === 'OPTIONS') return jsonError(405, 'Method not allowed');
        return jsonError(404, 'Not found');
      } catch (error) {
        if (error instanceof HttpStatusError) return jsonError(error.status, error.message);
        return jsonError(500, 'Internal server error');
      }
    },
  });

  actualPort = server.port ?? requestedPort;
  const origin = `http://${LOOPBACK_HOST}:${actualPort}`;
  const url = `${origin}/#token=${token}`;

  const close = (): Promise<void> => {
    if (closePromise) return closePromise;
    closing = true;
    closePromise = (async () => {
      clearInterval(heartbeat);
      options.signal?.removeEventListener('abort', onExternalAbort);
      lifecycle.abort();
      if (activeTurn) activeTurn.controller.abort();
      for (const pending of client.listPendingPermissions()) {
        try {
          client.dismissPermissionDialog(pending.approvalId);
        } catch {
          // Ignore already dismissed permissions.
        }
      }
      for (const sse of [...sseClients]) sse.close();
      sseClients.clear();
      stopInteraction();
      stopReactive();
      try {
        await server.stop(true);
      } finally {
        if (activeTurn) await Promise.allSettled([activeTurn.done]);
        if (!options.client) {
          client.setToolsEnabled(false);
          client.revokeToolGrants();
        }
        resolveClosed();
      }
    })();
    return closePromise;
  };

  const onExternalAbort = () => {
    void close();
  };
  if (options.signal) {
    if (options.signal.aborted) {
      void close();
    } else {
      options.signal.addEventListener('abort', onExternalAbort, {once: true});
    }
  }

  return {
    host: LOOPBACK_HOST,
    port: actualPort,
    token,
    url,
    origin,
    closed,
    close,
  };
}
