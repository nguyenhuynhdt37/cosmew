import type {InteractionEvent, PermissionPromptRequest, PlanProposal} from '@cosmew/contracts';
import type {CosmewClient, ReactiveAgentEvent} from '@cosmew/sdk';
import {buildTasksPayload, serializePermission} from './serializers';
import {
  broadcastSseEvent,
  closeAllSseClients,
  createSseStreamResponse,
  createSseStreamStore,
  type SseEmitFn,
  type SseStreamStore,
} from './sse-stream';
import type {BroadcastOptions} from './types';

export interface SseHubDeps {
  readonly client: CosmewClient;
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

interface SseHubState {
  readonly deps: SseHubDeps;
  readonly store: SseStreamStore;
  readonly permissionExpiryTimers: Map<string, ReturnType<typeof setTimeout>>;
  readonly stopListeners: (() => void)[];
  heartbeat: ReturnType<typeof setInterval> | undefined;
}

const TASK_REACTIVE_KINDS = new Set<ReactiveAgentEvent['kind']>([
  'subagent.started',
  'subagent.progress',
  'subagent.finished',
  'task.started',
  'task.updated',
  'task.finished',
]);

const STATUS_REACTIVE_KINDS = new Set<ReactiveAgentEvent['kind']>(['idle', 'done', 'error', 'question.answered']);

function clearPermissionExpiryTimer(hub: SseHubState, approvalId: string): void {
  const timer = hub.permissionExpiryTimers.get(approvalId);
  if (!timer) return;
  clearTimeout(timer);
  hub.permissionExpiryTimers.delete(approvalId);
}

function schedulePermissionExpiryTimer(hub: SseHubState, req: PermissionPromptRequest): void {
  const {client, isClosing, buildStatus} = hub.deps;
  if (isClosing() || req.capability === 'settings.trust' || hub.permissionExpiryTimers.has(req.approvalId)) return;

  const expiresAtMs = Date.parse(req.expiresAt);
  if (!Number.isFinite(expiresAtMs)) return;

  const delay = Math.max(0, expiresAtMs - Date.now()) + 25;
  const timer = setTimeout(() => {
    hub.permissionExpiryTimers.delete(req.approvalId);
    if (isClosing()) return;
    const stillPending = client.listPendingPermissions().some(item => item.approvalId === req.approvalId);
    if (stillPending) return;
    const recorded = client.listPermissions().find(item => item.approvalId === req.approvalId);
    if (!recorded || recorded.status === 'expired') {
      broadcastSseEvent(hub.store, 'permissionExpired', {
        approvalId: req.approvalId,
        sessionId: client.activeSession()?.id ?? null,
      });
      broadcastSseEvent(hub.store, 'status', buildStatus());
    }
  }, delay);
  if (typeof timer.unref === 'function') timer.unref();
  hub.permissionExpiryTimers.set(req.approvalId, timer);
}

function handleInteractionEvent(hub: SseHubState, event: InteractionEvent): void {
  const {client, buildStatus} = hub.deps;
  if (event.type === 'permission.requested') {
    if (event.request.capability === 'settings.trust') {
      try {
        client.dismissPermissionDialog(event.request.approvalId);
      } catch {
        // Bỏ qua các yêu cầu đã được xử lý xong.
      }
      return;
    }
    schedulePermissionExpiryTimer(hub, event.request);
    broadcastSseEvent(hub.store, 'permissionRequest', serializePermission(event.request));
    broadcastSseEvent(hub.store, 'status', buildStatus());
    return;
  }

  if (event.type === 'question.asked') {
    broadcastSseEvent(hub.store, 'questionRequest', {
      sessionId: client.activeSession()?.id ?? null,
      ...event.request,
    });
    broadcastSseEvent(hub.store, 'status', buildStatus());
  }
}

function handleReactiveEvent(hub: SseHubState, event: ReactiveAgentEvent): void {
  const {client, buildStatus} = hub.deps;
  if (event.kind === 'plan.updated') {
    broadcastSseEvent(hub.store, 'planUpdated', {
      sessionId: client.activeSession()?.id ?? null,
      plan: client.plan(),
      proposal: client.planProposal(),
    });
    broadcastSseEvent(hub.store, 'status', buildStatus());
    return;
  }
  if (event.kind === 'plan.resolved') {
    broadcastSseEvent(hub.store, 'planApprovalResolved', {
      sessionId: client.activeSession()?.id ?? null,
      proposal: client.planProposal(),
    });
    broadcastSseEvent(hub.store, 'status', buildStatus());
    return;
  }
  if (TASK_REACTIVE_KINDS.has(event.kind)) {
    broadcastSseEvent(hub.store, 'tasksUpdated', buildTasksPayload(client));
    return;
  }
  if (STATUS_REACTIVE_KINDS.has(event.kind)) {
    broadcastSseEvent(hub.store, 'status', buildStatus());
  }
}

function sendInitialSnapshot(hub: SseHubState, emit: SseEmitFn): void {
  const {client, buildStatus} = hub.deps;
  emit('status', buildStatus());
  for (const pending of client.listPendingPermissions()) {
    if (pending.capability === 'settings.trust') continue;
    schedulePermissionExpiryTimer(hub, pending);
    emit('permissionRequest', serializePermission(pending));
  }
  const activeId = client.activeSession()?.id ?? null;
  for (const question of client.listPendingQuestions()) {
    emit('questionRequest', {sessionId: activeId, ...question});
  }
  const pendingPlan = client.pendingPlanApproval();
  if (pendingPlan) emit('planApproval', pendingPlan);
  emit('tasksUpdated', buildTasksPayload(client));
}

function startHubObservers(hub: SseHubState): void {
  const {client, heartbeatMs, isClosing, buildStatus} = hub.deps;
  const onPlanProposed = (proposal: PlanProposal) => {
    broadcastSseEvent(hub.store, 'planApproval', proposal);
    broadcastSseEvent(hub.store, 'status', buildStatus());
  };
  const onTasksUpdated = () => {
    broadcastSseEvent(hub.store, 'tasksUpdated', buildTasksPayload(client));
  };

  hub.stopListeners.push(client.onInteractionEvent(event => handleInteractionEvent(hub, event)));
  hub.stopListeners.push(client.onPlanProposed(onPlanProposed));
  hub.stopListeners.push(client.onBackgroundTaskEvent(onTasksUpdated));
  hub.stopListeners.push(client.onSubagentNotice(onTasksUpdated));
  hub.stopListeners.push(client.onReactiveEvent(event => handleReactiveEvent(hub, event)));

  hub.heartbeat = setInterval(() => {
    if (!isClosing()) broadcastSseEvent(hub.store, 'ping', {ts: Date.now()}, {replayable: false});
  }, heartbeatMs);
  hub.heartbeat.unref?.();
}

function stopHubObservers(hub: SseHubState): void {
  clearInterval(hub.heartbeat);
  for (const timer of hub.permissionExpiryTimers.values()) clearTimeout(timer);
  hub.permissionExpiryTimers.clear();
  for (const stop of hub.stopListeners.splice(0)) stop();
}

export function createSseHub(deps: SseHubDeps): SseHub {
  const hub: SseHubState = {
    deps,
    store: createSseStreamStore(deps.redact),
    permissionExpiryTimers: new Map(),
    stopListeners: [],
    heartbeat: undefined,
  };

  return {
    broadcast: (event, payload, opts) => broadcastSseEvent(hub.store, event, payload, opts),
    clearPermissionExpiry: approvalId => clearPermissionExpiryTimer(hub, approvalId),
    schedulePermissionExpiry: req => schedulePermissionExpiryTimer(hub, req),
    handleGetEvents: req =>
      createSseStreamResponse({
        store: hub.store,
        req,
        securityHeaders: deps.securityHeaders,
        isClosing: deps.isClosing,
        jsonError: deps.jsonError,
        sendStatus: emit => emit('status', deps.buildStatus()),
        sendSnapshot: emit => sendInitialSnapshot(hub, emit),
      }),
    startObservers: () => startHubObservers(hub),
    stopObservers: () => stopHubObservers(hub),
    closeAllClients: () => closeAllSseClients(hub.store),
  };
}
