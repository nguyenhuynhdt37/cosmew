import {FutrynError, type SubagentEvent, type SubagentToolOutcome, type SubagentWorktree} from '@cosmew/contracts';
import {startBackgroundLoop} from './background-loop';
import {prepareChildSetup} from './child-setup';
import {parseRunSubagentInput, prepareForkedParentMessages, saveInitialChildSession} from './fork';
import {recheckParentCaps} from './reservations';
import {
  buildInitialTaskAndContext,
  runForegroundChild,
  settleFailedChildRun,
  type ChildExecutionEnv,
} from './run-subagent-phases';
import type {SubagentRuntimeState} from './state';
import {finishWorktree, runSpawnHooksAndWorktree} from './worktree-lifecycle';

function markBudgetExhaustedSession(state: SubagentRuntimeState, agentId: string): void {
  try {
    state.deps.store.updateSubagentSession?.(agentId, {
      status: 'failed',
      finishedAt: new Date().toISOString(),
      errorCode: 'AGENT_BUDGET_EXHAUSTED',
    });
  } catch {
    /* nỗ lực tối đa */
  }
}

export async function executeRunSubagent(
  state: SubagentRuntimeState,
  callId: string,
  rawInput: unknown,
  signal?: AbortSignal,
  onEvent?: (event: SubagentEvent) => void,
): Promise<SubagentToolOutcome> {
  signal?.throwIfAborted();
  const parsedInput = parseRunSubagentInput(rawInput, state.deps.redact);
  if (!parsedInput.ok) return parsedInput.outcome;
  const {input, description, prompt} = parsedInput;

  const background = input.background === true;
  const isolated = input.isolation === 'worktree';
  const setupResult = prepareChildSetup(state, {
    mode: 'run',
    agentType: input.agent_type,
    description,
    requestedModel: input.model,
    requestedEffort: input.reasoning_effort,
    background,
    isolated,
  });
  if (!setupResult.ok) return setupResult.outcome;

  const setup = setupResult.value;
  const {cfg, childDepth, profile, parent, inheritedLimits, initialReservation, resolved, slot} = setup;
  const {selection, reasoningEffort} = resolved;
  const forkContext = input.fork_context === true;
  const forkedPromptPrefix =
    forkContext &&
    !isolated &&
    selection.accountId === parent.selection.accountId &&
    selection.modelId === parent.selection.modelId
      ? parent.promptPrefix
      : undefined;
  const startedAt = Date.now();
  const childAbort = new AbortController();
  // Tác vụ con chạy nền tồn tại vượt qua parent turn: chỉ dừng thủ công, agent_close hoặc đóng session mới hủy được chúng.
  const onParentAbort = () => childAbort.abort();
  if (!background) {
    signal?.addEventListener('abort', onParentAbort, {once: true});
    if (signal?.aborted) childAbort.abort();
  }

  let agentId: string | undefined;
  let worktree: SubagentWorktree | undefined;
  let worktreeNote = '';
  let worktreeClosed = false;
  const closeWorktree = async () => {
    if (worktreeClosed || !worktree || !agentId) return worktreeNote;
    worktreeClosed = true;
    worktreeNote = await finishWorktree(state, agentId);
    return worktreeNote;
  };
  const emit = (event: SubagentEvent) => {
    onEvent?.(event);
    state.deps.onSubagentEvent?.(event);
  };
  const env: ChildExecutionEnv = {
    state,
    callId,
    agentType: profile.id,
    description,
    startedAt,
    signal,
    childAbort,
    closeWorktree,
    emit,
    usageRef: {latest: null},
  };

  let handedOff = false;
  let resolveSyncDone: (() => void) | undefined;
  const syncDone = !background
    ? new Promise<void>(resolve => {
        resolveSyncDone = resolve;
      })
    : undefined;

  try {
    const initialMessages = forkContext ? prepareForkedParentMessages(parent.messages) : [];
    agentId = state.deps.store.create(selection);
    saveInitialChildSession(state.deps.store, agentId, initialMessages, {
      parentConversationId: parent.sessionId,
      parentTurnId: parent.turnId ?? null,
      callId,
      depth: childDepth,
      agentType: profile.id,
      description,
      prompt: state.deps.redact(prompt),
      selection,
      forkContext,
      background,
      isolated,
      startedAt,
    });

    const spawnPrep = await runSpawnHooksAndWorktree(state, {
      sessionId: parent.sessionId,
      turnId: parent.turnId,
      analysisOnly: parent.analysisOnly,
      modelId: selection.modelId,
      agentId,
      agentType: profile.id,
      description,
      isolated,
      signal,
    });
    if (!spawnPrep.ok) return spawnPrep.outcome;
    worktree = spawnPrep.worktree;
    if (signal?.aborted || childAbort.signal.aborted || state.scheduler.closed) throw new FutrynError('CANCELLED');

    const rechecked = recheckParentCaps(state, {
      pendingReservationId: setup.pendingReservationId,
      cfg,
      defaultBudget: profile.defaultBudget,
      inheritedLimits,
      initialReservation,
    });
    if (!rechecked.ok) {
      markBudgetExhaustedSession(state, agentId);
      return {status: 'error', code: 'AGENT_BUDGET_EXHAUSTED', content: rechecked.message, target: description};
    }

    const {task, runContext} = buildInitialTaskAndContext({
      state,
      setup,
      agentId,
      callId,
      description,
      prompt,
      explicitModel: Boolean(input.model?.trim()),
      forkContext,
      forkedPromptPrefix,
      initialMessages,
      background,
      isolated,
      startedAt,
      childAbort,
      syncDone,
      startHookContext: spawnPrep.startHookContext,
      limits: rechecked.limits,
      reservation: rechecked.reservation,
      worktree,
    });
    state.scheduler.registerTask(task);
    setup.releasePendingReservation();

    emit({
      type: 'subagent.started',
      callId,
      agentId,
      agentType: profile.id,
      description,
      modelId: selection.modelId,
      ...(reasoningEffort ? {reasoningEffort} : {}),
      ...(forkContext ? {forkContext: true} : {}),
      background,
    });

    if (background) {
      handedOff = true;
      startBackgroundLoop(state, task, runContext, slot);
      return {status: 'ok', target: description, content: JSON.stringify({id: agentId, status: 'running'})};
    }

    return await runForegroundChild(env, agentId, task, runContext);
  } catch (error) {
    return await settleFailedChildRun(env, error, agentId);
  } finally {
    signal?.removeEventListener('abort', onParentAbort);
    if (!handedOff) {
      setup.releasePendingReservation();
      if (agentId) {
        const active = state.scheduler.getTask(agentId);
        if (active) {
          active.reservation = undefined;
          active.turnUsage = null;
        }
      }
      await closeWorktree();
      if (agentId) state.scheduler.removeTask(agentId);
      slot.release();
    }
    resolveSyncDone?.();
  }
}
