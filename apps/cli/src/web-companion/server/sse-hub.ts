import type {InteractionEvent, PermissionPromptRequest, PlanProposal} from '@cosmew/contracts';
import type {FutrynClient, ReactiveAgentEvent} from '@cosmew/sdk';
import {redactJsonValue} from '../../shared/headless';
import {buildTasksPayload, serializePermission} from './serializers';
import {
  MAX_SSE_CLIENTS,
  SSE_BACKPRESSURE_LIMIT,
  SSE_RING_BUFFER_SIZE,
  type BroadcastOptions,
  type SseBufferedEvent,
  type SseClient,
} from './types';

export interface SseHubDeps {
  readonly client: FutrynClient;
  readonly redact: (value: string) => string;
  readonly securityHeaders: Readonly<Record<string, string>>;
  readonly heartbeatMs: number;
  readonly isClosing: () => boolean;
  readonly buildStatus: () => Record<string, unknown>;
  readonly jsonError: (status: number, message: string, extraHeaders?: Record<string, string>) => Response;
}

export interface SseHub {
  broadcast(event: string, payload: unknown, opts?: BroadcastOptions): void;
  clearPermissionExpiry(approvalId: string): void;
  schedulePermissionExpiry(req: PermissionPromptRequest): void;
  handleGetEvents(req: Request): Response;
  startObservers(): void;
  stopObservers(): void;
  closeAllClients(): void;
}

export function createSseHub(deps: SseHubDeps): SseHub {
  const {client, redact, securityHeaders, heartbeatMs, isClosing, buildStatus, jsonError} = deps;
  const encoder = new TextEncoder();
  const sseClients = new Set<SseClient>();
  const sseRingBuffer: SseBufferedEvent[] = [];
  const permissionExpiryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const stopListeners: (() => void)[] = [];
  let nextSseEventId = 0;
  let heartbeat: ReturnType<typeof setInterval> | undefined;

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

  const broadcast = (event: string, payload: unknown, opts?: BroadcastOptions): void => {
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
    if (isClosing() || req.capability === 'settings.trust' || permissionExpiryTimers.has(req.approvalId)) return;
    const expiresAtMs = Date.parse(req.expiresAt);
    if (!Number.isFinite(expiresAtMs)) return;
    const delay = Math.max(0, expiresAtMs - Date.now()) + 25;
    const timer = setTimeout(() => {
      permissionExpiryTimers.delete(req.approvalId);
      if (isClosing()) return;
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
    broadcast('tasksUpdated', buildTasksPayload(client));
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
      broadcast('tasksUpdated', buildTasksPayload(client));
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

  const handleGetEvents = (req: Request): Response => {
    if (isClosing()) return jsonError(503, 'Server is shutting down');
    if (sseClients.size >= MAX_SSE_CLIENTS) {
      return jsonError(429, 'Too many concurrent SSE connections');
    }
    const rawLastId = req.headers.get('last-event-id')?.trim();
    const lastEventId = rawLastId && /^\d+$/.test(rawLastId) ? Number(rawLastId) : undefined;

    let entry: SseClient | undefined;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        if (isClosing() || req.signal.aborted) {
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
        sendToSse(entry, encodeSseFrame(++nextSseEventId, 'tasksUpdated', buildTasksPayload(client)));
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

  const startObservers = () => {
    stopListeners.push(client.onInteractionEvent(onInteraction));
    stopListeners.push(client.onPlanProposed(onPlanProposed));
    stopListeners.push(client.onBackgroundTaskEvent(onTasksUpdated));
    stopListeners.push(client.onSubagentNotice(onTasksUpdated));
    stopListeners.push(client.onReactiveEvent(onReactive));
    heartbeat = setInterval(() => {
      if (!isClosing()) broadcast('ping', {ts: Date.now()}, {replayable: false});
    }, heartbeatMs);
    heartbeat.unref?.();
  };

  const stopObservers = () => {
    clearInterval(heartbeat);
    for (const timer of permissionExpiryTimers.values()) clearTimeout(timer);
    permissionExpiryTimers.clear();
    for (const stop of stopListeners.splice(0)) stop();
  };

  const closeAllClients = () => {
    for (const sse of [...sseClients]) sse.close();
    sseClients.clear();
  };

  return {
    broadcast,
    clearPermissionExpiry,
    schedulePermissionExpiry,
    handleGetEvents,
    startObservers,
    stopObservers,
    closeAllClients,
  };
}
