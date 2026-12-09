import {randomBytes, timingSafeEqual} from 'node:crypto';
import {realpathSync, statSync} from 'node:fs';
import {resolve} from 'node:path';
import {
  FutrynError,
  type InteractionEvent,
  type PermissionPromptRequest,
  type PermissionResolutionScope,
  type PlanApprovalResolution,
  type PlanProposal,
  type UserAnswers,
  type WorkspaceDiffBase,
  type WorkspaceDiffFile,
  type WorkspaceDiffReport,
} from '@cosmew/contracts';
import type {FutrynClient, ReactiveAgentEvent} from '@cosmew/sdk';
import {redactJsonValue} from '../bootstrap/headless';
import {runWithMcpClient} from '../bootstrap/mcp-interactions';
import type {Application} from '../bootstrap/startup';
import {renderWebCompanionHtml} from './ui';

export type WebPermissionMode = 'default' | 'acceptEdits' | 'plan';
export const WEB_PERMISSION_MODES: readonly WebPermissionMode[] = ['default', 'acceptEdits', 'plan'];
export const WEB_SESSION_COOKIE_NAME = '__cosmew_web_session' as const;

const MAX_BODY_BYTES = 256 * 1024;
const MAX_ATTACHMENT_UPLOAD_BYTES = 2 * 1024 * 1024;
const MAX_ATTACHMENT_BODY_BYTES = 3 * 1024 * 1024;
const MAX_SESSION_MESSAGES_BYTES = 512 * 1024;
const MAX_PROMPT_CHARS = 100_000;
const MAX_SSE_CLIENTS = 16;
const MAX_SESSION_COOKIES = 32;
const SSE_RING_BUFFER_SIZE = 256;
const SSE_BACKPRESSURE_LIMIT = -64;
const MAX_DIFF_FILES = 200;
const MAX_DIFF_CHARS = 256 * 1024;
const MAX_TOOL_SUMMARY_CHARS = 4096;
const MAX_REASONING_SUMMARY_CHARS = 16_384;
const MAX_DIFF_PREVIEW_CHARS = 16_384;
const DEFAULT_HEARTBEAT_MS = 15_000;
const LOOPBACK_HOST = '127.0.0.1' as const;

const DIFF_BASES = new Set<WorkspaceDiffBase>(['session', 'uncommitted', 'branch']);
const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const);
type AllowedImageMime = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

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
  closed: boolean;
};

type SseBufferedEvent = {
  id: number;
  event: string;
  frame: Uint8Array;
};

type ActiveTurn = {
  controller: AbortController;
  done: Promise<void>;
};

type SerializedSessionMessage = {
  role: 'user' | 'assistant' | 'tool';
  content: string;
  state?: 'pending' | 'committed' | 'interrupted';
  revision?: number;
  reasoning?: string;
  toolCalls?: {id: string; name: string; inputPreview: string}[];
  toolResults?: {callId: string; name: string; content: string}[];
  toolCallId?: string;
  toolName?: string;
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

function constantTimeMatch(candidate: string, expected: string): boolean {
  if (!candidate) return false;
  const expectedBuf = Buffer.from(expected, 'utf8');
  const candidateBuf = Buffer.from(candidate, 'utf8');
  if (candidateBuf.length !== expectedBuf.length) {
    timingSafeEqual(expectedBuf, expectedBuf);
    return false;
  }
  return timingSafeEqual(candidateBuf, expectedBuf);
}

function verifyBearerToken(authHeader: string | null, expectedToken: string): boolean {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
  const candidate = authHeader.slice(7);
  return constantTimeMatch(candidate, expectedToken);
}

function parseCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  const prefix = `${name}=`;
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      const value = trimmed.slice(prefix.length).trim();
      return value || null;
    }
  }
  return null;
}

function validateDeclaredContentLength(lengthHeader: string | null, maxBytes: number): number | null {
  if (lengthHeader === null) return null;
  const trimmed = lengthHeader.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new HttpStatusError(400, 'Invalid Content-Length');
  }
  const declared = Number(trimmed);
  if (!Number.isSafeInteger(declared) || declared < 0) {
    throw new HttpStatusError(400, 'Invalid Content-Length');
  }
  if (declared > maxBytes) {
    throw new HttpStatusError(413, `Request body exceeds ${Math.round(maxBytes / 1024)} KiB limit`);
  }
  return declared;
}

async function readBoundedBytes(req: Request, maxBytes: number): Promise<Uint8Array> {
  validateDeclaredContentLength(req.headers.get('content-length'), maxBytes);
  if (!req.body) return new Uint8Array(0);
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
        throw new HttpStatusError(413, `Request body exceeds ${Math.round(maxBytes / 1024)} KiB limit`);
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
  return merged;
}

async function readBoundedJsonBody(req: Request, maxBytes: number): Promise<Record<string, unknown>> {
  validateDeclaredContentLength(req.headers.get('content-length'), maxBytes);
  if (!req.body) throw new HttpStatusError(400, 'Expected JSON request body');
  const merged = await readBoundedBytes(req, maxBytes);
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

async function readOptionalBoundedJsonBody(req: Request, maxBytes: number): Promise<Record<string, unknown>> {
  const declared = validateDeclaredContentLength(req.headers.get('content-length'), maxBytes);
  const contentType = req.headers.get('content-type');
  const transferEncoding = req.headers.get('transfer-encoding');
  const hasChunked = Boolean(transferEncoding && transferEncoding.toLowerCase().includes('chunked'));
  const expectBody = (declared !== null && declared > 0) || hasChunked;
  if (expectBody && !isJsonContentType(contentType)) {
    throw new HttpStatusError(415, 'Content-Type must be application/json');
  }
  if (!req.body) return {};
  const merged = await readBoundedBytes(req, maxBytes);
  if (merged.byteLength === 0) return {};
  if (!isJsonContentType(contentType)) {
    throw new HttpStatusError(415, 'Content-Type must be application/json');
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
    decisions,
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

function normalizeUserAnswers(raw: unknown): UserAnswers | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: UserAnswers = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(value)) {
      const strs = value.filter((item): item is string => typeof item === 'string');
      out[key] = {answers: strs};
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      const inner = (value as Record<string, unknown>).answers;
      if (!Array.isArray(inner)) return null;
      const strs = inner.filter((item): item is string => typeof item === 'string');
      out[key] = {answers: strs};
    } else {
      return null;
    }
  }
  return out;
}

function sanitizeTitle(raw: string, redact: (text: string) => string): string {
  return [
    ...redact(raw)
      .replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\s]+/gu, ' ')
      .trim(),
  ]
    .slice(0, 200)
    .join('');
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

  // Per-server 128-bit cryptographic CSP nonces (eliminates 'unsafe-inline').
  const scriptNonce = randomBytes(16).toString('base64');
  const styleNonce = randomBytes(16).toString('base64');
  const securityHeaders: Readonly<Record<string, string>> = {
    'Content-Security-Policy':
      `default-src 'none'; script-src 'nonce-${scriptNonce}'; style-src 'nonce-${styleNonce}'; ` +
      "connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
  };

  const redact = (value: string) => app.redactor.text(value);

  const lifecycle = new AbortController();
  const encoder = new TextEncoder();
  const sseClients = new Set<SseClient>();
  const sseRingBuffer: SseBufferedEvent[] = [];
  const activeSessionCookies = new Set<string>();
  const permissionExpiryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const html = renderWebCompanionHtml({scriptNonce, styleNonce});

  let nextSseEventId = 0;
  let activeTurn: ActiveTurn | undefined;
  let turnStarting = false;
  let opInFlight = false;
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

  if (canonicalDirectory(client.workspace()) !== workspace) throw new FutrynError('INVALID_INPUT');
  const initialTools = client.toolsEnabled();
  const initialMode = client.permissionMode();
  const initialUserInput = client.userInputReady();

  let selectedMode: WebPermissionMode | undefined = configuredMode;

  const enforceSafeMode = () => {
    if (selectedMode) {
      client.setPermissionMode(selectedMode);
    } else if (client.permissionMode() === 'bypassPermissions') {
      client.setPermissionMode('default');
    }
  };

  const isBusy = () => turnStarting || activeTurn !== undefined || client.isSending() || opInFlight;

  const jsonResponse = (status: number, body: unknown, extraHeaders?: Record<string, string>): Response => {
    const safeBody = redactJsonValue(body, redact);
    return new Response(JSON.stringify(safeBody), {
      status,
      headers: {
        ...securityHeaders,
        'Content-Type': 'application/json; charset=utf-8',
        ...extraHeaders,
      },
    });
  };

  const jsonError = (status: number, message: string, extraHeaders?: Record<string, string>): Response =>
    jsonResponse(status, {error: message}, extraHeaders);

  const encodeSseFrame = (id: number, event: string, payload: unknown): Uint8Array => {
    const safePayload = redactJsonValue(payload, redact);
    return encoder.encode(`id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(safePayload)}\n\n`);
  };

  const sendToSse = (target: SseClient, frame: Uint8Array): void => {
    if (target.closed) return;
    const before = target.controller.desiredSize;
    if (before !== null && before <= SSE_BACKPRESSURE_LIMIT) {
      target.close();
      return;
    }
    try {
      target.controller.enqueue(frame);
      const after = target.controller.desiredSize;
      if (after !== null && after <= SSE_BACKPRESSURE_LIMIT) {
        target.close();
      }
    } catch {
      target.close();
    }
  };

  const broadcast = (event: string, payload: unknown, opts?: {replayable?: boolean}): void => {
    const id = ++nextSseEventId;
    const frame = encodeSseFrame(id, event, payload);
    if (opts?.replayable !== false) {
      sseRingBuffer.push({id, event, frame});
      if (sseRingBuffer.length > SSE_RING_BUFFER_SIZE) sseRingBuffer.shift();
    }
    if (!sseClients.size) return;
    for (const target of [...sseClients]) sendToSse(target, frame);
  };

  const clearPermissionExpiry = (approvalId: string): void => {
    const timer = permissionExpiryTimers.get(approvalId);
    if (timer) {
      clearTimeout(timer);
      permissionExpiryTimers.delete(approvalId);
    }
  };

  const schedulePermissionExpiry = (req: PermissionPromptRequest): void => {
    if (closing || req.capability === 'settings.trust' || permissionExpiryTimers.has(req.approvalId)) return;
    const expiresAtMs = Date.parse(req.expiresAt);
    if (!Number.isFinite(expiresAtMs)) return;
    const delay = Math.max(0, expiresAtMs - Date.now()) + 25;
    const timer = setTimeout(() => {
      permissionExpiryTimers.delete(req.approvalId);
      if (closing) return;
      const stillPending = client.listPendingPermissions().some(item => item.approvalId === req.approvalId);
      if (stillPending) return;
      const recorded = client.listPermissions().find(item => item.approvalId === req.approvalId);
      if (!recorded || recorded.status === 'expired') {
        broadcast('permissionExpired', {
          approvalId: req.approvalId,
          sessionId: client.activeSession()?.id ?? null,
        });
        broadcast('status', buildStatus());
      }
    }, delay);
    if (typeof timer.unref === 'function') timer.unref();
    permissionExpiryTimers.set(req.approvalId, timer);
  };

  const buildTasks = () => {
    const sessionId = client.activeSession()?.id ?? null;
    const backgroundTasks = client.backgroundTasks(sessionId ?? undefined);
    const subagents = client.subagents(sessionId ?? undefined).map(agent => ({
      id: agent.id,
      agentType: agent.agentType,
      description: agent.description,
      status: agent.status,
      background: agent.background,
      toolCount: agent.toolCount,
      createdAt: agent.createdAt,
      finishedAt: agent.finishedAt,
      ...(agent.errorCode ? {errorCode: agent.errorCode} : {}),
      summary: truncateText(agent.summary || '', MAX_TOOL_SUMMARY_CHARS),
    }));
    return {sessionId, backgroundTasks, subagents};
  };

  const buildStatus = () => {
    const status = client.status();
    const rawPending = client.listPendingPermissions().filter(req => req.capability !== 'settings.trust');
    for (const req of rawPending) schedulePermissionExpiry(req);
    const pendingPermissions = rawPending.map(serializePermission);
    const pendingQuestions = client.listPendingQuestions();
    const pendingPlanApproval = client.pendingPlanApproval();
    const plan = client.plan();
    const planProposal = client.planProposal();
    return {
      sessionId: status.activeSessionId,
      sessionTitle: status.sessionTitle,
      workspace: status.workspace,
      mode: status.mode,
      permissionMode: status.permissionMode,
      model: status.activeModel?.id ?? status.selection?.modelId ?? null,
      provider: status.activeProvider?.id ?? null,
      providerName: status.activeProvider?.name ?? status.activeProvider?.id ?? null,
      reasoningEffort: status.reasoningEffort ?? null,
      reasoningEfforts: status.activeModel?.reasoningEfforts ?? [],
      fastMode: Boolean(status.fastMode),
      fastModeSupported: Boolean(status.fastModeSupported),
      sandboxEnabled: status.sandbox.enabled,
      sandbox: status.sandbox,
      toolsEnabled: client.toolsEnabled(),
      busy: isBusy(),
      usage: status.usage,
      attachments: client.imageAttachments(),
      pendingPermissions,
      pendingQuestions,
      pendingPlanApproval,
      plan,
      planProposal,
    };
  };

  const cancelPendingPlan = (): boolean => {
    const pending = client.pendingPlanApproval();
    if (!pending) return false;
    const maybeCancel = (client as {cancelPlanApproval?: () => void}).cancelPlanApproval;
    if (typeof maybeCancel === 'function') {
      maybeCancel.call(client);
      return true;
    }
    if (activeTurn) {
      activeTurn.controller.abort();
    }
    if (client.pendingPlanApproval()) {
      client.setUserInputAvailable(false);
      if (!closing) client.setUserInputAvailable(true);
    }
    return true;
  };

  const onInteraction = (event: InteractionEvent) => {
    if (event.type === 'permission.requested') {
      if (event.request.capability === 'settings.trust') {
        try {
          client.dismissPermissionDialog(event.request.approvalId);
        } catch {
          // Ignore already-settled requests.
        }
        return;
      }
      schedulePermissionExpiry(event.request);
      broadcast('permissionRequest', serializePermission(event.request));
      broadcast('status', buildStatus());
      return;
    }
    if (event.type === 'question.asked') {
      broadcast('questionRequest', {
        sessionId: client.activeSession()?.id ?? null,
        ...event.request,
      });
      broadcast('status', buildStatus());
    }
  };

  const onPlanProposed = (proposal: PlanProposal) => {
    broadcast('planApproval', proposal);
    broadcast('status', buildStatus());
  };

  const onTasksUpdated = () => {
    broadcast('tasksUpdated', buildTasks());
  };

  const onReactive = (event: ReactiveAgentEvent) => {
    if (event.kind === 'plan.updated') {
      broadcast('planUpdated', {
        sessionId: client.activeSession()?.id ?? null,
        plan: client.plan(),
        proposal: client.planProposal(),
      });
      broadcast('status', buildStatus());
      return;
    }
    if (event.kind === 'plan.resolved') {
      broadcast('planApprovalResolved', {
        sessionId: client.activeSession()?.id ?? null,
        proposal: client.planProposal(),
      });
      broadcast('status', buildStatus());
      return;
    }
    if (
      event.kind === 'subagent.started' ||
      event.kind === 'subagent.progress' ||
      event.kind === 'subagent.finished' ||
      event.kind === 'task.started' ||
      event.kind === 'task.updated' ||
      event.kind === 'task.finished'
    ) {
      broadcast('tasksUpdated', buildTasks());
      return;
    }
    if (
      event.kind === 'idle' ||
      event.kind === 'done' ||
      event.kind === 'error' ||
      event.kind === 'question.answered'
    ) {
      broadcast('status', buildStatus());
    }
  };

  const stopListeners: (() => void)[] = [];
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const stopObservers = () => {
    clearInterval(heartbeat);
    for (const timer of permissionExpiryTimers.values()) clearTimeout(timer);
    permissionExpiryTimers.clear();
    for (const stop of stopListeners.splice(0)) stop();
  };

  let actualPort = requestedPort;

  const verifySessionCookie = (req: Request): string | null => {
    const candidate = parseCookieValue(req.headers.get('cookie'), WEB_SESSION_COOKIE_NAME);
    if (!candidate || activeSessionCookies.size === 0) return null;
    let matched: string | null = null;
    for (const expected of activeSessionCookies) {
      if (constantTimeMatch(candidate, expected)) matched = expected;
    }
    return matched;
  };

  const handlePostAuthSession = async (req: Request): Promise<Response> => {
    if (!verifyBearerToken(req.headers.get('authorization'), token)) {
      return jsonError(401, 'Unauthorized', {'WWW-Authenticate': 'Bearer realm="cosmew-web"'});
    }
    await readOptionalBoundedJsonBody(req, MAX_BODY_BYTES);
    const cookieToken = randomBytes(32).toString('hex');
    app.redactor.register(cookieToken);
    activeSessionCookies.add(cookieToken);
    if (activeSessionCookies.size > MAX_SESSION_COOKIES) {
      const oldest = activeSessionCookies.values().next().value;
      if (oldest) activeSessionCookies.delete(oldest);
    }
    return jsonResponse(
      200,
      {authenticated: true},
      {'Set-Cookie': `${WEB_SESSION_COOKIE_NAME}=${cookieToken}; HttpOnly; SameSite=Strict; Path=/`},
    );
  };

  const handlePostAuthLogout = async (req: Request, matchedCookie: string | null): Promise<Response> => {
    await readOptionalBoundedJsonBody(req, MAX_BODY_BYTES);
    if (matchedCookie) activeSessionCookies.delete(matchedCookie);
    return jsonResponse(
      200,
      {authenticated: false},
      {'Set-Cookie': `${WEB_SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`},
    );
  };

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
    if (closing) return jsonError(503, 'Server is shutting down');
    if (isBusy()) {
      return jsonError(409, 'A turn is currently running. Cancel it before switching sessions.');
    }
    const body = await readBoundedJsonBody(req, MAX_BODY_BYTES);
    // Re-check synchronously after awaiting body to eliminate TOCTOU races.
    if (closing) return jsonError(503, 'Server is shutting down');
    if (isBusy()) {
      return jsonError(409, 'A turn is currently running. Cancel it before switching sessions.');
    }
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

  const handlePatchSession = async (req: Request, rawId: string): Promise<Response> => {
    if (!isJsonContentType(req.headers.get('content-type'))) {
      return jsonError(415, 'Content-Type must be application/json');
    }
    let sessionId: string;
    try {
      sessionId = decodeURIComponent(rawId);
    } catch {
      return jsonError(400, 'Invalid session ID');
    }
    if (!sessionId || sessionId.length > 128) return jsonError(400, 'Invalid session ID');
    if (closing) return jsonError(503, 'Server is shutting down');
    if (isBusy()) return jsonError(409, 'Cannot rename a session while a turn is running');

    const body = await readBoundedJsonBody(req, MAX_BODY_BYTES);
    if (closing) return jsonError(503, 'Server is shutting down');
    if (isBusy()) return jsonError(409, 'Cannot rename a session while a turn is running');

    if (typeof body.title !== 'string') return jsonError(400, 'Expected string field "title"');
    const cleanedTitle = sanitizeTitle(body.title, redact);
    if (!cleanedTitle) return jsonError(400, 'Session title must not be empty');

    opInFlight = true;
    try {
      let updatedTitle: string;
      if (client.activeSession()?.id === sessionId) {
        updatedTitle = await client.renameCurrentSession(cleanedTitle, lifecycle.signal);
      } else {
        const record = client.getSession(sessionId);
        if (!record) return jsonError(404, 'Session not found');
        if (!app.conversations.rename(sessionId, cleanedTitle)) {
          return jsonError(404, 'Session not found');
        }
        updatedTitle = cleanedTitle;
      }
      const status = buildStatus();
      broadcast('status', status);
      return jsonResponse(200, {sessionId, title: updatedTitle, status});
    } catch (error) {
      if (error instanceof FutrynError) {
        if (error.code === 'NOT_FOUND') return jsonError(404, 'Session not found');
        if (error.code === 'INVALID_INPUT') return jsonError(400, 'Invalid session title');
        if (error.code === 'POLICY') return jsonError(409, error.message);
      }
      return jsonError(500, 'Could not rename session');
    } finally {
      opInFlight = false;
    }
  };

  const handleDeleteSession = (rawId: string): Response => {
    let sessionId: string;
    try {
      sessionId = decodeURIComponent(rawId);
    } catch {
      return jsonError(400, 'Invalid session ID');
    }
    if (!sessionId || sessionId.length > 128) return jsonError(400, 'Invalid session ID');
    if (closing) return jsonError(503, 'Server is shutting down');
    if (turnStarting || opInFlight || (client.activeSession()?.id === sessionId && isBusy())) {
      return jsonError(409, 'Cannot delete a session while a turn is running');
    }
    try {
      const deleted = client.deleteSession(sessionId);
      if (!deleted) return jsonError(404, 'Session not found');
      const status = buildStatus();
      broadcast('status', status);
      return jsonResponse(200, {deleted: true, sessionId, status});
    } catch (error) {
      if (error instanceof FutrynError && error.code === 'POLICY') {
        return jsonError(409, error.message);
      }
      return jsonError(404, 'Session not found');
    }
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

      const sourceMessages = record.messages.length ? record.messages : (record.recovery?.messages ?? []);
      const combined: SerializedSessionMessage[] = [];

      for (const msg of sourceMessages) {
        const storedState: SerializedSessionMessage['state'] =
          'state' in msg && (msg.state === 'pending' || msg.state === 'committed' || msg.state === 'interrupted')
            ? msg.state
            : undefined;
        const storedRevision: number | undefined =
          'revision' in msg && typeof msg.revision === 'number' ? msg.revision : undefined;
        if (msg.role === 'user') {
          combined.push({
            role: 'user',
            content: msg.content,
            ...(storedState ? {state: storedState} : {}),
            ...(storedRevision !== undefined ? {revision: storedRevision} : {}),
          });
        } else if (msg.role === 'assistant') {
          const entry: SerializedSessionMessage = {
            role: 'assistant',
            content: msg.content,
            ...(storedState ? {state: storedState} : {}),
            ...(storedRevision !== undefined ? {revision: storedRevision} : {}),
            ...(msg.reasoning ? {reasoning: truncateText(msg.reasoning, MAX_REASONING_SUMMARY_CHARS)} : {}),
            ...(msg.toolCalls?.length
              ? {
                  toolCalls: msg.toolCalls.map(call => ({
                    id: call.id,
                    name: call.name,
                    inputPreview: summarizeToolInput(call.input),
                  })),
                }
              : {}),
          };
          combined.push(entry);
        } else if (msg.role === 'tool') {
          const resultItem = {
            callId: msg.toolCallId ?? '',
            name: msg.toolName ?? 'tool',
            content: truncateText(msg.content, MAX_TOOL_SUMMARY_CHARS),
          };
          let attached = false;
          for (let i = combined.length - 1; i >= 0; i--) {
            const candidate = combined[i]!;
            if (candidate.role === 'assistant' && candidate.toolCalls?.some(c => c.id === resultItem.callId)) {
              candidate.toolResults ??= [];
              candidate.toolResults.push(resultItem);
              attached = true;
              break;
            }
          }
          if (!attached) {
            combined.push({
              role: 'tool',
              content: resultItem.content,
              toolCallId: resultItem.callId,
              toolName: resultItem.name,
              ...(storedState ? {state: storedState} : {}),
              ...(storedRevision !== undefined ? {revision: storedRevision} : {}),
            });
          }
        }
      }

      // Enforce 512 KiB response bound, keeping the newest messages.
      let totalBytes = 0;
      let truncated = false;
      const keptReversed: SerializedSessionMessage[] = [];
      for (let i = combined.length - 1; i >= 0; i--) {
        const item = combined[i]!;
        const size = Buffer.byteLength(JSON.stringify(item), 'utf8');
        if (totalBytes + size > MAX_SESSION_MESSAGES_BYTES) {
          truncated = true;
          if (keptReversed.length === 0) {
            const budgetChars = Math.max(1024, Math.floor((MAX_SESSION_MESSAGES_BYTES - 8192) / 2));
            const trimmedItem: SerializedSessionMessage = {
              role: item.role,
              content: truncateText(item.content, budgetChars),
              ...(item.state ? {state: item.state} : {}),
              ...(item.revision !== undefined ? {revision: item.revision} : {}),
              ...(item.reasoning ? {reasoning: truncateText(item.reasoning, Math.min(4096, budgetChars))} : {}),
              ...(item.toolCalls ? {toolCalls: item.toolCalls.slice(0, 16)} : {}),
              ...(item.toolResults ? {toolResults: item.toolResults.slice(0, 16)} : {}),
              ...(item.toolCallId ? {toolCallId: item.toolCallId} : {}),
              ...(item.toolName ? {toolName: item.toolName} : {}),
            };
            keptReversed.push(trimmedItem);
          }
          break;
        }
        totalBytes += size;
        keptReversed.push(item);
      }
      const messages = keptReversed.reverse();

      return jsonResponse(200, {
        sessionId: record.id,
        title: record.title,
        messages,
        ...(truncated ? {truncated: true} : {}),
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
    if (closing) return jsonError(503, 'Server is shutting down');
    if (sseClients.size >= MAX_SSE_CLIENTS) {
      return jsonError(429, 'Too many concurrent SSE connections');
    }
    const rawLastId = req.headers.get('last-event-id')?.trim();
    const lastEventId = rawLastId && /^\d+$/.test(rawLastId) ? Number(rawLastId) : undefined;

    let entry: SseClient | undefined;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        if (closing || req.signal.aborted) {
          try {
            controller.close();
          } catch {
            // Stream already closed.
          }
          return;
        }
        const closeClient = () => {
          if (!entry || entry.closed) return;
          entry.closed = true;
          sseClients.delete(entry);
          req.signal.removeEventListener('abort', closeClient);
          try {
            controller.close();
          } catch {
            // Stream already closed.
          }
        };
        entry = {controller, close: closeClient, closed: false};
        sseClients.add(entry);
        req.signal.addEventListener('abort', closeClient, {once: true});

        if (lastEventId !== undefined) {
          for (const buffered of sseRingBuffer) {
            if (buffered.id > lastEventId) {
              sendToSse(entry, buffered.frame);
            }
          }
          sendToSse(entry, encodeSseFrame(++nextSseEventId, 'status', buildStatus()));
          return;
        }

        sendToSse(entry, encodeSseFrame(++nextSseEventId, 'status', buildStatus()));
        for (const pending of client.listPendingPermissions()) {
          if (pending.capability === 'settings.trust') continue;
          schedulePermissionExpiry(pending);
          sendToSse(entry, encodeSseFrame(++nextSseEventId, 'permissionRequest', serializePermission(pending)));
        }
        const activeId = client.activeSession()?.id ?? null;
        for (const q of client.listPendingQuestions()) {
          sendToSse(entry, encodeSseFrame(++nextSseEventId, 'questionRequest', {sessionId: activeId, ...q}));
        }
        const pendingPlan = client.pendingPlanApproval();
        if (pendingPlan) {
          sendToSse(entry, encodeSseFrame(++nextSseEventId, 'planApproval', pendingPlan));
        }
        sendToSse(entry, encodeSseFrame(++nextSseEventId, 'tasksUpdated', buildTasks()));
      },
      cancel() {
        entry?.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: {
        ...securityHeaders,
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
    if (closing) return jsonError(503, 'Server is shutting down');
    if (isBusy()) {
      return jsonError(409, 'A turn is already in progress');
    }
    const body = await readBoundedJsonBody(req, MAX_BODY_BYTES);
    // Re-check synchronously right after awaiting the body to prevent TOCTOU races.
    if (closing) return jsonError(503, 'Server is shutting down');
    if (isBusy()) {
      return jsonError(409, 'A turn is already in progress');
    }

    if (typeof body.text !== 'string') return jsonError(400, 'Expected string field "text"');
    const text = body.text.trim();
    const pendingAttachments = client.imageAttachments();
    if (!text && pendingAttachments.length === 0) return jsonError(400, 'Prompt text must not be empty');
    if (text.length > MAX_PROMPT_CHARS) {
      return jsonError(400, `Prompt text exceeds maximum length (${MAX_PROMPT_CHARS} chars)`);
    }
    const clientMessageId =
      typeof body.clientMessageId === 'string' &&
      body.clientMessageId.trim().length > 0 &&
      body.clientMessageId.length <= 128
        ? body.clientMessageId.trim()
        : undefined;

    turnStarting = true;
    try {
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
                  broadcast('responseDiscarded', {
                    sessionId: currentSessionId,
                    reason: event.reason,
                    ...(event.attempt !== undefined ? {attempt: event.attempt} : {}),
                    ...(event.maxRetries !== undefined ? {maxRetries: event.maxRetries} : {}),
                  });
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
      const userDisplayText = [text, ...pendingAttachments.map(item => item.label)].filter(Boolean).join('\n');
      broadcast('userMessage', {
        sessionId: currentSessionId,
        text: userDisplayText,
        ...(clientMessageId ? {clientMessageId} : {}),
      });
      turnEntry.done = runTurn();
      broadcast('status', buildStatus());
      return jsonResponse(202, {accepted: true, sessionId: currentSessionId});
    } finally {
      turnStarting = false;
    }
  };

  const handlePostCancel = async (req: Request): Promise<Response> => {
    await readOptionalBoundedJsonBody(req, MAX_BODY_BYTES);
    const hadActive = activeTurn !== undefined || client.isSending();
    if (activeTurn) activeTurn.controller.abort();
    for (const pending of client.listPendingPermissions()) {
      clearPermissionExpiry(pending.approvalId);
      try {
        client.dismissPermissionDialog(pending.approvalId);
        broadcast('permissionResolved', {approvalId: pending.approvalId, decision: 'deny'});
      } catch {
        // Ignore already settled permissions.
      }
    }
    for (const q of client.listPendingQuestions()) {
      try {
        client.dismissQuestion(q.questionId);
        broadcast('questionResolved', {questionId: q.questionId, outcome: 'dismissed'});
      } catch {
        // Ignore already settled questions.
      }
    }
    if (client.pendingPlanApproval()) {
      cancelPendingPlan();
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
      const recorded = client.listPermissions().find(item => item.approvalId === approvalId);
      if (recorded?.status === 'expired') {
        clearPermissionExpiry(approvalId);
        broadcast('permissionExpired', {approvalId, sessionId: client.activeSession()?.id ?? null});
        broadcast('status', buildStatus());
        return jsonError(404, 'Permission request expired or no longer pending');
      }
      return jsonError(404, 'Permission request not found or no longer pending');
    }
    if (pending.capability === 'settings.trust') {
      clearPermissionExpiry(pending.approvalId);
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
      clearPermissionExpiry(pending.approvalId);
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

  const handlePostQuestion = async (req: Request, rawId: string): Promise<Response> => {
    if (!isJsonContentType(req.headers.get('content-type'))) {
      return jsonError(415, 'Content-Type must be application/json');
    }
    let questionId: string;
    try {
      questionId = decodeURIComponent(rawId);
    } catch {
      return jsonError(400, 'Invalid question ID');
    }
    if (!questionId || questionId.length > 128) return jsonError(400, 'Invalid question ID');
    const body = await readBoundedJsonBody(req, MAX_BODY_BYTES);
    const action = body.action ?? (body.answers !== undefined ? 'answer' : undefined);

    if (action === 'dismiss') {
      try {
        client.dismissQuestion(questionId);
        broadcast('questionResolved', {questionId, outcome: 'dismissed'});
        broadcast('status', buildStatus());
        return jsonResponse(200, {questionId, outcome: 'dismissed'});
      } catch (error) {
        if (error instanceof FutrynError && error.code === 'NOT_FOUND') {
          return jsonError(404, 'Question not found or no longer pending');
        }
        return jsonError(400, 'Question could not be dismissed');
      }
    }

    if (action === 'answer') {
      const answers = normalizeUserAnswers(body.answers);
      if (!answers) return jsonError(400, 'Expected answers object mapping questionId to {answers: string[]}');
      try {
        client.answerQuestion(questionId, answers);
        broadcast('questionResolved', {questionId, outcome: 'answered'});
        broadcast('status', buildStatus());
        return jsonResponse(200, {questionId, outcome: 'answered'});
      } catch (error) {
        if (error instanceof FutrynError) {
          if (error.code === 'NOT_FOUND') return jsonError(404, 'Question not found or no longer pending');
          if (error.code === 'INVALID_INPUT') return jsonError(400, 'Invalid or incomplete answers');
        }
        return jsonError(400, 'Question could not be answered');
      }
    }

    return jsonError(400, 'action must be "answer" or "dismiss"');
  };

  const handleGetPlan = (): Response =>
    jsonResponse(200, {
      sessionId: client.activeSession()?.id ?? null,
      plan: client.plan(),
      proposal: client.planProposal(),
      pendingApproval: client.pendingPlanApproval(),
    });

  const handlePostPlanApproval = async (req: Request): Promise<Response> => {
    if (!isJsonContentType(req.headers.get('content-type'))) {
      return jsonError(415, 'Content-Type must be application/json');
    }
    const body = await readBoundedJsonBody(req, MAX_BODY_BYTES);
    const pending = client.pendingPlanApproval();
    if (!pending) return jsonError(404, 'No pending plan approval');
    if (typeof body.proposalId === 'string' && body.proposalId !== pending.id) {
      return jsonError(409, 'Plan proposal has changed');
    }

    const action = body.action;
    if (action === 'cancel') {
      cancelPendingPlan();
      const status = buildStatus();
      broadcast('status', status);
      return jsonResponse(200, {proposalId: pending.id, action: 'cancel', status});
    }

    if (action === 'feedback') {
      const feedback = typeof body.feedback === 'string' ? body.feedback.trim() : '';
      if (!feedback || feedback.length > 4000) {
        return jsonError(400, 'feedback must be a non-empty string up to 4000 characters');
      }
      try {
        client.resolvePlanApproval({feedback});
        const status = buildStatus();
        broadcast('status', status);
        return jsonResponse(200, {proposalId: pending.id, action: 'feedback', status});
      } catch (error) {
        if (error instanceof FutrynError) {
          if (error.code === 'NOT_FOUND') return jsonError(404, 'No pending plan approval');
          if (error.code === 'INVALID_INPUT') return jsonError(400, error.message);
          if (error.code === 'POLICY') return jsonError(409, error.message);
        }
        return jsonError(400, 'Plan feedback could not be applied');
      }
    }

    if (action === 'approve') {
      const rawMode = body.mode;
      const mode =
        rawMode === undefined ? 'manual' : rawMode === 'manual' || rawMode === 'acceptEdits' ? rawMode : null;
      if (!mode) return jsonError(400, 'mode must be "manual" or "acceptEdits"');
      const feedback = typeof body.feedback === 'string' && body.feedback.trim() ? body.feedback.trim() : undefined;
      if (feedback && feedback.length > 4000) {
        return jsonError(400, 'feedback must be at most 4000 characters');
      }
      const resolution: PlanApprovalResolution = feedback ? {mode, feedback} : mode;
      try {
        client.resolvePlanApproval(resolution);
        selectedMode = mode === 'acceptEdits' ? 'acceptEdits' : 'default';
        const status = buildStatus();
        broadcast('status', status);
        return jsonResponse(200, {proposalId: pending.id, action: 'approve', mode, status});
      } catch (error) {
        if (error instanceof FutrynError) {
          if (error.code === 'NOT_FOUND') return jsonError(404, 'No pending plan approval');
          if (error.code === 'INVALID_INPUT') return jsonError(400, error.message);
          if (error.code === 'POLICY') return jsonError(409, error.message);
        }
        return jsonError(400, 'Plan approval failed');
      }
    }

    return jsonError(400, 'action must be one of: approve, feedback, cancel');
  };

  const handleGetTasks = (): Response => jsonResponse(200, buildTasks());

  const handlePostTrust = async (req: Request): Promise<Response> => {
    if (!isJsonContentType(req.headers.get('content-type'))) {
      return jsonError(415, 'Content-Type must be application/json');
    }
    if (closing) return jsonError(503, 'Server is shutting down');
    const {decision} = await readBoundedJsonBody(req, MAX_BODY_BYTES);
    if (closing) return jsonError(503, 'Server is shutting down');
    if (decision !== 'allow_session' && decision !== 'allow_always') {
      return jsonError(400, 'decision must be one of: allow_session, allow_always');
    }
    if (isBusy()) return jsonError(409, 'Wait for the current operation to finish before trusting this folder.');
    try {
      if (canonicalDirectory(options.workspace) !== workspace || canonicalDirectory(client.workspace()) !== workspace) {
        return jsonError(409, 'Workspace path changed.');
      }
      if (decision === 'allow_always') client.trustWorkspace();
      else client.setToolsEnabled(true);
      const status = buildStatus();
      broadcast('status', status);
      return jsonResponse(200, {status});
    } catch {
      return jsonError(400, 'Could not grant folder consent.');
    }
  };

  const handlePostMode = async (req: Request): Promise<Response> => {
    if (!isJsonContentType(req.headers.get('content-type'))) {
      return jsonError(415, 'Content-Type must be application/json');
    }
    if (closing) return jsonError(503, 'Server is shutting down');
    const body = await readBoundedJsonBody(req, MAX_BODY_BYTES);
    if (closing) return jsonError(503, 'Server is shutting down');
    const mode = body.mode;
    if (mode === 'bypassPermissions') {
      return jsonError(403, 'bypassPermissions is not permitted in cosmew web');
    }
    if (mode !== 'default' && mode !== 'acceptEdits' && mode !== 'plan') {
      return jsonError(400, 'mode must be one of: default, acceptEdits, plan');
    }
    try {
      selectedMode = mode;
      client.setPermissionMode(mode);
      const status = buildStatus();
      broadcast('status', status);
      return jsonResponse(200, {permissionMode: mode, status});
    } catch (error) {
      if (error instanceof FutrynError && error.code === 'POLICY') {
        return jsonError(403, error.message);
      }
      return jsonError(400, 'Could not change permission mode');
    }
  };

  const handleGetModels = (): Response => {
    const status = client.status();
    const models = client.cachedModels().map(m => ({
      id: m.id,
      name: m.name,
      reasoningEfforts: m.reasoningEfforts ?? [],
      defaultReasoningEffort: m.defaultReasoningEffort ?? null,
      capabilities: m.capabilities,
      contextLimit: m.contextLimit,
      outputLimit: m.outputLimit,
    }));
    return jsonResponse(200, {
      accountId: status.activeAccount?.id ?? null,
      providerId: status.activeProvider?.id ?? null,
      activeModelId: status.activeModel?.id ?? status.selection?.modelId ?? null,
      reasoningEffort: status.reasoningEffort ?? null,
      fastMode: Boolean(status.fastMode),
      fastModeSupported: Boolean(status.fastModeSupported),
      models,
    });
  };

  const handlePostModel = async (req: Request): Promise<Response> => {
    if (!isJsonContentType(req.headers.get('content-type'))) {
      return jsonError(415, 'Content-Type must be application/json');
    }
    if (closing) return jsonError(503, 'Server is shutting down');
    if (isBusy()) return jsonError(409, 'Cannot change model settings while a turn is running');
    const body = await readBoundedJsonBody(req, MAX_BODY_BYTES);
    if (closing) return jsonError(503, 'Server is shutting down');
    if (isBusy()) return jsonError(409, 'Cannot change model settings while a turn is running');

    const hasModelId = body.modelId !== undefined;
    const hasEffort = body.reasoningEffort !== undefined;
    const hasFastMode = body.fastMode !== undefined;
    if (!hasModelId && !hasEffort && !hasFastMode) {
      return jsonError(400, 'Provide at least one of: modelId, reasoningEffort, fastMode');
    }
    if (hasModelId && (typeof body.modelId !== 'string' || !body.modelId.trim() || body.modelId.length > 200)) {
      return jsonError(400, 'Invalid modelId');
    }
    if (
      hasEffort &&
      (typeof body.reasoningEffort !== 'string' || !body.reasoningEffort.trim() || body.reasoningEffort.length > 40)
    ) {
      return jsonError(400, 'Invalid reasoningEffort');
    }
    if (hasFastMode && typeof body.fastMode !== 'boolean') {
      return jsonError(400, 'fastMode must be a boolean');
    }
    const scope = body.scope === 'session' ? ('session' as const) : undefined;
    if (body.scope !== undefined && scope === undefined) {
      return jsonError(400, 'scope must be "session" when provided');
    }

    try {
      if (hasModelId) {
        client.selectModel((body.modelId as string).trim(), scope ? {scope} : undefined);
      }
      if (hasEffort) {
        client.setReasoningEffort((body.reasoningEffort as string).trim(), scope ? {scope} : undefined);
      }
      if (hasFastMode) {
        client.setFastMode(body.fastMode as boolean);
      }
      const status = buildStatus();
      broadcast('status', status);
      return jsonResponse(200, {status});
    } catch (error) {
      if (error instanceof FutrynError) {
        if (error.code === 'NOT_FOUND') return jsonError(404, error.message);
        if (error.code === 'POLICY') return jsonError(409, error.message);
        if (error.code === 'INVALID_INPUT' || error.code === 'UNSUPPORTED' || error.code === 'AUTH') {
          return jsonError(400, error.message);
        }
      }
      return jsonError(400, 'Could not update model settings');
    }
  };

  const handlePostCompact = async (req: Request): Promise<Response> => {
    if (closing) return jsonError(503, 'Server is shutting down');
    if (isBusy()) return jsonError(409, 'Cannot compact while a turn is running');
    const body = await readOptionalBoundedJsonBody(req, MAX_BODY_BYTES);
    if (closing) return jsonError(503, 'Server is shutting down');
    if (isBusy()) return jsonError(409, 'Cannot compact while a turn is running');

    let focus: string | undefined;
    if (body.focus !== undefined) {
      if (typeof body.focus !== 'string' || body.focus.length > 4000) {
        return jsonError(400, 'focus must be a string up to 4000 characters');
      }
      focus = body.focus.trim() || undefined;
    }

    opInFlight = true;
    broadcast('status', buildStatus());
    try {
      const outcome = await client.compact(focus, {signal: lifecycle.signal});
      const status = buildStatus();
      broadcast('status', status);
      return jsonResponse(200, {outcome, status});
    } catch (error) {
      if (error instanceof FutrynError) {
        if (error.code === 'NOT_FOUND') return jsonError(404, 'No active session to compact');
        if (error.code === 'POLICY') return jsonError(409, error.message);
        if (error.code === 'INVALID_INPUT' || error.code === 'UNSUPPORTED') return jsonError(400, error.message);
      }
      return jsonError(500, 'Compaction failed');
    } finally {
      opInFlight = false;
      broadcast('status', buildStatus());
    }
  };

  const handlePostAttachment = async (req: Request): Promise<Response> => {
    if (!isJsonContentType(req.headers.get('content-type'))) {
      return jsonError(415, 'Content-Type must be application/json');
    }
    if (closing) return jsonError(503, 'Server is shutting down');
    if (isBusy()) return jsonError(409, 'Cannot attach images while a turn is running');
    const body = await readBoundedJsonBody(req, MAX_ATTACHMENT_BODY_BYTES);
    if (closing) return jsonError(503, 'Server is shutting down');
    if (isBusy()) return jsonError(409, 'Cannot attach images while a turn is running');

    // Never allow browser clients to attach arbitrary host filesystem paths.
    if (body.path !== undefined) {
      return jsonError(400, 'Only base64 image uploads are accepted via the Web Companion');
    }
    const mediaType = body.mediaType;
    if (typeof mediaType !== 'string' || !ALLOWED_IMAGE_MIMES.has(mediaType as AllowedImageMime)) {
      return jsonError(400, 'mediaType must be one of: image/png, image/jpeg, image/gif, image/webp');
    }
    const data = body.data;
    if (typeof data !== 'string' || !data.length) {
      return jsonError(400, 'Expected non-empty base64 string field "data"');
    }
    const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
    const decodedBytes = Math.floor((data.length * 3) / 4) - padding;
    if (decodedBytes > MAX_ATTACHMENT_UPLOAD_BYTES) {
      return jsonError(413, 'Image attachment exceeds 2 MiB limit');
    }

    try {
      const attachment = await client.attachImage({
        mediaType: mediaType as AllowedImageMime,
        data,
      });
      const attachments = client.imageAttachments();
      broadcast('status', buildStatus());
      return jsonResponse(201, {attachment, attachments});
    } catch (error) {
      if (error instanceof FutrynError) {
        if (error.code === 'POLICY') return jsonError(409, error.message);
        if (error.code === 'INVALID_INPUT' || error.code === 'UNSUPPORTED') {
          return jsonError(400, 'Invalid or unsupported image attachment');
        }
      }
      return jsonError(400, 'Invalid image attachment');
    }
  };

  const handleDeleteAttachment = (rawId: string): Response => {
    let attachmentId: string;
    try {
      attachmentId = decodeURIComponent(rawId);
    } catch {
      return jsonError(400, 'Invalid attachment ID');
    }
    if (!attachmentId || attachmentId.length > 128) return jsonError(400, 'Invalid attachment ID');
    const removed = client.removeImageAttachment(attachmentId);
    if (!removed) return jsonError(404, 'Attachment not found');
    const attachments = client.imageAttachments();
    broadcast('status', buildStatus());
    return jsonResponse(200, {deleted: true, attachments});
  };

  const serverOptions = {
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

        // 2. Root single-page HTML (no token embedded; JS reads #token= or existing HttpOnly cookie).
        if (pathname === '/' && method === 'GET') {
          return new Response(html, {
            status: 200,
            headers: {
              ...securityHeaders,
              'Content-Type': 'text/html; charset=utf-8',
            },
          });
        }

        // 3. All /api/* routes require strict constant-time Bearer token OR HttpOnly SameSite=Strict session cookie.
        if (pathname === '/api' || pathname.startsWith('/api/')) {
          if (pathname === '/api/auth/session' && method === 'POST') {
            return await handlePostAuthSession(req);
          }

          const bearerValid = verifyBearerToken(req.headers.get('authorization'), token);
          const matchedCookie = bearerValid ? null : verifySessionCookie(req);
          if (!bearerValid && !matchedCookie) {
            return jsonError(401, 'Unauthorized', {'WWW-Authenticate': 'Bearer realm="cosmew-web"'});
          }
          // Defense-in-depth CSRF guard for cookie-authenticated requests (blocks cross-port same-site).
          if (!bearerValid && matchedCookie) {
            const fetchSite = req.headers.get('sec-fetch-site')?.toLowerCase();
            if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
              return jsonError(403, 'Cross-origin cookie requests are forbidden');
            }
          }

          if (pathname === '/api/auth/logout' && method === 'POST') {
            return await handlePostAuthLogout(req, matchedCookie ?? verifySessionCookie(req));
          }
          if (pathname === '/api/status' && method === 'GET') return handleGetStatus();
          if (pathname === '/api/sessions' && method === 'GET') return handleGetSessions();
          if (pathname === '/api/sessions' && method === 'POST') return await handlePostSessions(req);
          if (pathname === '/api/diff' && method === 'GET') return await handleGetDiff(url);
          if (pathname === '/api/events' && method === 'GET') return handleGetEvents(req);
          if (pathname === '/api/prompt' && method === 'POST') return await handlePostPrompt(req);
          if (pathname === '/api/cancel' && method === 'POST') return await handlePostCancel(req);
          if (pathname === '/api/plan' && method === 'GET') return handleGetPlan();
          if (pathname === '/api/plan/approval' && method === 'POST') return await handlePostPlanApproval(req);
          if (pathname === '/api/tasks' && method === 'GET') return handleGetTasks();
          if (pathname === '/api/trust' && method === 'POST') return await handlePostTrust(req);
          if (pathname === '/api/mode' && method === 'POST') return await handlePostMode(req);
          if (pathname === '/api/models' && method === 'GET') return handleGetModels();
          if (pathname === '/api/model' && method === 'POST') return await handlePostModel(req);
          if (pathname === '/api/compact' && method === 'POST') return await handlePostCompact(req);
          if (pathname === '/api/attachments' && method === 'POST') return await handlePostAttachment(req);

          const messagesMatch = /^\/api\/sessions\/([^/]+)\/messages$/.exec(pathname);
          if (messagesMatch && method === 'GET') return handleGetSessionMessages(messagesMatch[1]!);

          const sessionMatch = /^\/api\/sessions\/([^/]+)$/.exec(pathname);
          if (sessionMatch && method === 'PATCH') return await handlePatchSession(req, sessionMatch[1]!);
          if (sessionMatch && method === 'DELETE') return handleDeleteSession(sessionMatch[1]!);

          const permissionMatch = /^\/api\/permissions\/([^/]+)$/.exec(pathname);
          if (permissionMatch && method === 'POST') return await handlePostPermission(req, permissionMatch[1]!);

          const questionMatch = /^\/api\/questions\/([^/]+)$/.exec(pathname);
          if (questionMatch && method === 'POST') return await handlePostQuestion(req, questionMatch[1]!);

          const attachmentMatch = /^\/api\/attachments\/([^/]+)$/.exec(pathname);
          if (attachmentMatch && method === 'DELETE') return handleDeleteAttachment(attachmentMatch[1]!);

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
  };

  const startListening = () => {
    let listener: ReturnType<typeof Bun.serve> | undefined;
    try {
      // Bind before altering the client or starting observers. A failed bind leaves an attached
      // client untouched, including its pending prompts and grants.
      listener = Bun.serve(serverOptions);
      actualPort = listener.port ?? requestedPort;
      app.redactor.register(token);
      const trusted = client.workspaceTrusted();
      stopListeners.push(client.onInteractionEvent(onInteraction));
      stopListeners.push(client.onPlanProposed(onPlanProposed));
      stopListeners.push(client.onBackgroundTaskEvent(onTasksUpdated));
      stopListeners.push(client.onSubagentNotice(onTasksUpdated));
      stopListeners.push(client.onReactiveEvent(onReactive));
      heartbeat = setInterval(() => {
        if (!closing) broadcast('ping', {ts: Date.now()}, {replayable: false});
      }, heartbeatMs);
      heartbeat.unref?.();
      enforceSafeMode();
      client.setSettingsTrustPrompts(false);
      if (trusted !== initialTools) client.setToolsEnabled(trusted);
      client.setUserInputAvailable(true);
      client.setPromptsAvailable(true);
      return listener;
    } catch (error) {
      closing = true;
      stopObservers();
      lifecycle.abort();
      if (listener) void listener.stop(true).catch(() => undefined);
      if (client.toolsEnabled() !== initialTools) client.setToolsEnabled(initialTools);
      if (client.permissionMode() !== initialMode) client.setPermissionMode(initialMode);
      if (client.userInputReady() !== initialUserInput) client.setUserInputAvailable(initialUserInput);
      throw error;
    }
  };
  const server = startListening();
  const origin = `http://${LOOPBACK_HOST}:${actualPort}`;
  const url = `${origin}/#token=${token}`;

  const close = (): Promise<void> => {
    if (closePromise) return closePromise;
    closing = true;
    closePromise = (async () => {
      stopObservers();
      activeSessionCookies.clear();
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
      for (const q of client.listPendingQuestions()) {
        try {
          client.dismissQuestion(q.questionId);
        } catch {
          // Ignore already settled questions.
        }
      }
      if (client.pendingPlanApproval()) {
        cancelPendingPlan();
      }
      for (const sse of [...sseClients]) sse.close();
      sseClients.clear();
      try {
        await server.stop(true);
      } finally {
        if (activeTurn) await Promise.allSettled([activeTurn.done]);
        if (!options.client) client.setUserInputAvailable(false);
        if (!options.client || (!initialTools && client.toolsEnabled())) {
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
