import {
  agentMessageInputSchema,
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

/** `agent_message` (Codex send_input): steer a running child, or start a new turn on a finished one. */
export async function executeMessageSubagent(
  state: SubagentRuntimeState,
  rawInput: unknown,
  signal?: AbortSignal,
): Promise<SubagentToolOutcome> {
  signal?.throwIfAborted();
  const parsed = agentMessageInputSchema.safeParse(rawInput);
  if (!parsed.success)
    return {status: 'error', code: 'INVALID_INPUT', content: 'Expected {id, message} for agent_message.'};
  const {id, message} = parsed.data;
  const text = state.deps.redact(message.trim());
  if (!text) return {status: 'error', code: 'INVALID_INPUT', content: 'message must not be empty.'};

  let owned!: {record: SubagentSessionRecord; parentId: string};
  let task: ActiveSubagentTask | undefined;
  for (;;) {
    signal?.throwIfAborted();
    if (state.scheduler.closed)
      return {status: 'error', code: 'CANCELLED', content: 'The session is closing; the message was not sent.'};
    const ownedNow = state.ownedRecord(id);
    if (!ownedNow)
      return {status: 'error', code: 'NOT_FOUND', content: `No subagent with id "${state.deps.redact(id)}".`};
    const taskNow = state.scheduler.getTask(id);
    if (ownedNow.record.status === 'closed' || taskNow?.cancelReason === 'close' || state.closing.has(id))
      return {
        status: 'error',
        code: 'AGENT_CLOSED',
        content: `Subagent ${id} is closed and cannot receive messages.`,
      };

    // Serialize concurrent resume attempts for the same idle agentId so two callers never spawn
    // two parallel background loops (or race on async worktrees.acquire).
    const inflightResume = state.resuming.get(id);
    if (inflightResume) {
      await awaitWithAbort(inflightResume, signal);
      continue;
    }

    if (taskNow && taskNow.status === 'running') {
      if (taskNow.background && taskNow.settling && taskNow.done) {
        await awaitWithAbort(taskNow.done, signal);
        continue;
      }
      const outcome = state.deps.steerChild?.(id, text);
      if (outcome?.accepted)
        return {status: 'ok', content: JSON.stringify({id, status: 'running', delivery: 'steered'})};
      if (!taskNow.background)
        return {
          status: 'error',
          code: 'AGENT_BUSY',
          content: 'Foreground subagent cannot queue follow-up messages while busy; wait for it to finish first.',
        };
      taskNow.inbox.push(text);
      return {status: 'ok', content: JSON.stringify({id, status: 'running', delivery: 'queued'})};
    }

    owned = ownedNow;
    task = taskNow;
    break;
  }

  const {record} = owned;
  // Idle (completed/failed/cancelled/interrupted): reopen the child's conversation for another turn.
  // Like run(), a background loop can only be started from the root session (S5c security review).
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
      taskReasoningEffort: task?.reasoningEffort,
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
      const {limits: effectiveLimits, reservation: effectiveReservation} = rechecked;
      const inspected = inspectSubagent(state, id);
      const task2: ActiveSubagentTask = task ?? {
        agentId: id,
        parentConversationId: owned.parentId,
        parentTurnId: parent.turnId ?? null,
        callId: record.callId,
        depth: record.depth,
        agentType: record.agentType,
        description: record.description,
        modelId: record.selection.modelId,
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
      task2.status = 'running';
      task2.settling = false;
      task2.inbox.splice(0);
      task2.deferredNotification = undefined;
      task2.reasoningEffort = reasoningEffort;
      task2.reservation = effectiveReservation;
      task2.background = true;
      task2.parentTurnId = parent.turnId ?? null;
      task2.cancelReason = undefined;
      task2.abortController = new AbortController();
      task2.finalSummary = undefined;
      task2.errorCode = undefined;
      task2.finishedAt = undefined;
      task2.turnUsage = null;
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
        limits: effectiveLimits,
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
        /* observers cannot break resume */
      }
      handedOff = true;
      startBackgroundLoop(state, task2, context, slot);
      state.notifyListeners(task2);
      return {status: 'ok', content: JSON.stringify({id, status: 'running', delivery: 'resumed'})};
    } finally {
      if (!handedOff) {
        releasePendingReservation();
        if (registeredTask) {
          registeredTask.reservation = undefined;
          registeredTask.turnUsage = null;
          if (registeredTask.status === 'running') {
            registeredTask.status = 'failed';
            registeredTask.finishedAt ??= Date.now();
            registeredTask.errorCode ??= 'EXECUTION_FAILED';
            try {
              state.deps.store.updateSubagentSession?.(id, {
                status: 'failed',
                finishedAt: new Date(registeredTask.finishedAt).toISOString(),
                errorCode: registeredTask.errorCode,
              });
            } catch {
              /* best-effort cleanup */
            }
          }
        }
        slot.release();
        if (reopened) await finishWorktree(state, id);
      }
    }
  } finally {
    state.resuming.delete(id);
    resumeGate.resolve();
  }
}
