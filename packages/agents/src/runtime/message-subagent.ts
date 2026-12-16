import {
  agentMessageInputSchema,
  type SubagentChildLimits,
  type SubagentSessionRecord,
  type SubagentToolOutcome,
  type SubagentWorktree,
} from '@cosmew/contracts';
import {startBackgroundLoop} from './background-loop';
import {prepareChildSetup} from './child-setup';
import {awaitWithAbort} from './fork';
import {inspectSubagent} from './inspection';
import {recheckParentCaps} from './reservations';
import type {SubagentRuntimeState} from './state';
import type {ActiveSubagentTask, ChildRunContext} from './task-types';
import {acquireWorktree, finishWorktree} from './worktree-lifecycle';

interface OwnedChildRecord {
  record: SubagentSessionRecord;
  parentId: string;
}

async function deliverToRunningChild(
  state: SubagentRuntimeState,
  task: ActiveSubagentTask,
  id: string,
  text: string,
  signal?: AbortSignal,
): Promise<SubagentToolOutcome | null> {
  if (task.background && task.settling && task.done) {
    await awaitWithAbort(task.done, signal);
    return null;
  }
  const outcome = state.deps.steerChild?.(id, text);
  if (outcome?.accepted) {
    return {status: 'ok', content: JSON.stringify({id, status: 'running', delivery: 'steered'})};
  }
  if (!task.background) {
    return {
      status: 'error',
      code: 'AGENT_BUSY',
      content: 'Foreground subagent cannot queue follow-up messages while busy; wait for it to finish first.',
    };
  }
  task.inbox.push(text);
  return {status: 'ok', content: JSON.stringify({id, status: 'running', delivery: 'queued'})};
}

function resetTaskForResume(params: {
  state: SubagentRuntimeState;
  id: string;
  owned: OwnedChildRecord;
  existingTask?: ActiveSubagentTask;
  parentTurnId: string | null;
  reasoningEffort?: string;
  effectiveReservation: SubagentChildLimits;
}): ActiveSubagentTask {
  const {state, id, owned, existingTask, parentTurnId, reasoningEffort, effectiveReservation} = params;
  const {record} = owned;
  const inspected = inspectSubagent(state, id);
  const resumed: ActiveSubagentTask = existingTask ?? {
    agentId: id,
    parentConversationId: owned.parentId,
    parentTurnId,
    callId: record.callId,
    depth: record.depth,
    agentType: record.agentType,
    description: record.description,
    modelId: record.selection!.modelId,
    ...(reasoningEffort ? {reasoningEffort} : {}),
    forkContext: false,
    background: true,
    status: 'running',
    startedAt: Date.now(),
    toolCount: inspected?.toolCount ?? 0,
    usage: inspected?.usage ?? null,
    steps: inspected?.steps.slice(-64) ?? [],
    abortController: new AbortController(),
    inbox: [],
    waiters: 0,
    listeners: new Set(),
    ...(record.isolation ? {isolation: record.isolation} : {}),
  };
  resumed.status = 'running';
  resumed.settling = false;
  resumed.inbox.splice(0);
  resumed.deferredNotification = undefined;
  resumed.reasoningEffort = reasoningEffort;
  resumed.reservation = effectiveReservation;
  resumed.background = true;
  resumed.parentTurnId = parentTurnId;
  resumed.cancelReason = undefined;
  resumed.abortController = new AbortController();
  resumed.finalSummary = undefined;
  resumed.errorCode = undefined;
  resumed.finishedAt = undefined;
  resumed.turnUsage = null;
  return resumed;
}

function markFailedResumeTask(state: SubagentRuntimeState, id: string, task: ActiveSubagentTask): void {
  task.reservation = undefined;
  task.turnUsage = null;
  if (task.status !== 'running') return;
  task.status = 'failed';
  task.finishedAt ??= Date.now();
  task.errorCode ??= 'EXECUTION_FAILED';
  try {
    state.deps.store.updateSubagentSession?.(id, {
      status: 'failed',
      finishedAt: new Date(task.finishedAt).toISOString(),
      errorCode: task.errorCode,
    });
  } catch {
    /* dọn dẹp theo nỗ lực tối đa */
  }
}

async function resumeIdleChild(
  state: SubagentRuntimeState,
  owned: OwnedChildRecord,
  existingTask: ActiveSubagentTask | undefined,
  id: string,
  text: string,
  signal?: AbortSignal,
): Promise<SubagentToolOutcome> {
  const {record} = owned;
  // Rỗi (completed/failed/cancelled/interrupted): mở lại hội thoại của con cho một turn khác.
  // Giống run(), vòng lặp nền chỉ có thể khởi chạy từ phiên gốc (kiểm duyệt bảo mật S5c).
  if (!record.selection) return {status: 'error', code: 'NOT_FOUND', content: 'The subagent has no recorded model.'};

  const resumeGate = Promise.withResolvers<void>();
  state.resuming.set(id, resumeGate.promise);
  try {
    const setupResult = prepareChildSetup(state, {
      mode: 'resume',
      agentType: record.agentType,
      description: record.description,
      requestedModel: `${record.selection.accountId}:${record.selection.modelId}`,
      defaultAccountId: record.selection.accountId,
      taskReasoningEffort: existingTask?.reasoningEffort,
      background: true,
      isolated: record.isolation === 'worktree',
      parentIdOverride: owned.parentId,
    });
    if (!setupResult.ok) return setupResult.outcome;

    const {
      cfg,
      profile,
      parent,
      inheritedLimits,
      initialReservation,
      resolved,
      slot,
      pendingReservationId,
      releasePendingReservation,
    } = setupResult.value;
    const {modelInfo, reasoningEffort} = resolved;
    let handedOff = false;
    let reopened = false;
    let registeredTask: ActiveSubagentTask | undefined;
    try {
      let worktree: SubagentWorktree | undefined;
      if (record.isolation === 'worktree') {
        const acquired = await acquireWorktree(state, id);
        if (!acquired.ok) return {status: 'error', code: acquired.code, content: state.deps.redact(acquired.message)};
        worktree = acquired.worktree;
        reopened = true;
      }
      signal?.throwIfAborted();
      if (state.scheduler.closed) {
        return {status: 'error', code: 'CANCELLED', content: 'The session is closing; the message was not sent.'};
      }
      const freshOwned = state.ownedRecord(id);
      if (!freshOwned || freshOwned.record.status === 'closed' || state.closing.has(id)) {
        return {
          status: 'error',
          code: 'AGENT_CLOSED',
          content: `Subagent ${id} is closed and cannot receive messages.`,
        };
      }
      const rechecked = recheckParentCaps(state, {
        parentId: owned.parentId,
        pendingReservationId,
        cfg,
        defaultBudget: profile.defaultBudget,
        inheritedLimits,
        initialReservation,
      });
      if (!rechecked.ok) {
        return {status: 'error', code: 'AGENT_BUDGET_EXHAUSTED', content: rechecked.message};
      }

      const task2 = resetTaskForResume({
        state,
        id,
        owned,
        existingTask,
        parentTurnId: parent.turnId ?? null,
        reasoningEffort,
        effectiveReservation: rechecked.reservation,
      });
      state.terminalSummaryCache.delete(id);
      state.scheduler.registerTask(task2);
      registeredTask = task2;
      releasePendingReservation();
      state.deps.store.updateSubagentSession?.(id, {status: 'running', finishedAt: null, errorCode: null});

      const context: ChildRunContext = {
        agentId: id,
        parentConversationId: owned.parentId,
        parentTurnId: parent.turnId ?? null,
        callId: record.callId,
        depth: record.depth,
        maxDepth: cfg.maxDepth,
        profile,
        description: record.description,
        prompt: text,
        selection: record.selection,
        modelInfo,
        ...(reasoningEffort ? {reasoningEffort} : {}),
        forkContext: false,
        initialMessages: [],
        attribution: {agentId: id, agentType: record.agentType, description: record.description},
        resume: true,
        contextNotes: profile.custom ? [state.deps.redact(profile.custom.guidance)] : [],
        limits: rechecked.limits,
        ...(worktree ? {worktree} : {}),
      };
      try {
        state.deps.onBackgroundEvent?.({
          type: 'subagent.started',
          callId: record.callId,
          agentId: id,
          agentType: record.agentType,
          description: record.description,
          modelId: record.selection.modelId,
          ...(reasoningEffort ? {reasoningEffort} : {}),
          background: true,
        });
      } catch {
        /* observer không thể làm hỏng thao tác tiếp tục */
      }
      handedOff = true;
      startBackgroundLoop(state, task2, context, slot);
      state.notifyListeners(task2);
      return {status: 'ok', content: JSON.stringify({id, status: 'running', delivery: 'resumed'})};
    } finally {
      if (!handedOff) {
        releasePendingReservation();
        if (registeredTask) markFailedResumeTask(state, id, registeredTask);
        slot.release();
        if (reopened) await finishWorktree(state, id);
      }
    }
  } finally {
    state.resuming.delete(id);
    resumeGate.resolve();
  }
}

/** `agent_message` (Codex send_input): điều hướng con đang chạy, hoặc mở turn mới trên con đã kết thúc. */
export async function executeMessageSubagent(
  state: SubagentRuntimeState,
  rawInput: unknown,
  signal?: AbortSignal,
): Promise<SubagentToolOutcome> {
  signal?.throwIfAborted();
  const parsed = agentMessageInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {status: 'error', code: 'INVALID_INPUT', content: 'Expected {id, message} for agent_message.'};
  }
  const {id, message} = parsed.data;
  const text = state.deps.redact(message.trim());
  if (!text) return {status: 'error', code: 'INVALID_INPUT', content: 'message must not be empty.'};

  let owned!: OwnedChildRecord;
  let task: ActiveSubagentTask | undefined;
  for (;;) {
    signal?.throwIfAborted();
    if (state.scheduler.closed) {
      return {status: 'error', code: 'CANCELLED', content: 'The session is closing; the message was not sent.'};
    }
    const ownedNow = state.ownedRecord(id);
    if (!ownedNow) {
      return {status: 'error', code: 'NOT_FOUND', content: `No subagent with id "${state.deps.redact(id)}".`};
    }
    const taskNow = state.scheduler.getTask(id);
    if (ownedNow.record.status === 'closed' || taskNow?.cancelReason === 'close' || state.closing.has(id)) {
      return {
        status: 'error',
        code: 'AGENT_CLOSED',
        content: `Subagent ${id} is closed and cannot receive messages.`,
      };
    }

    // Tuần tự hoá các lượt tiếp tục đồng thời cho cùng một agentId rỗi để hai bên gọi không bao giờ tạo
    // hai vòng lặp nền song song (hoặc tranh chấp trên worktrees.acquire bất đồng bộ).
    const inflightResume = state.resuming.get(id);
    if (inflightResume) {
      await awaitWithAbort(inflightResume, signal);
      continue;
    }

    if (taskNow && taskNow.status === 'running') {
      const outcome = await deliverToRunningChild(state, taskNow, id, text, signal);
      if (outcome) return outcome;
      continue;
    }

    owned = ownedNow;
    task = taskNow;
    break;
  }

  return resumeIdleChild(state, owned, task, id, text, signal);
}
