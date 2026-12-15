import {
  FutrynError,
  type SubagentEvent,
  type SubagentToolOutcome,
  type SubagentWorktree,
  type Usage,
} from '@cosmew/contracts';
import {formatSubagentResultContent} from '../transcript/format';
import {startBackgroundLoop} from './background-loop';
import {prepareChildSetup} from './child-setup';
import {
  buildChildContextNotes,
  buildEffectiveChildPrompt,
  parseRunSubagentInput,
  prepareForkedParentMessages,
  saveInitialChildSession,
} from './fork';
import {recheckParentCaps} from './reservations';
import {settleChildRun} from './settlement';
import type {SubagentRuntimeState} from './state';
import type {ActiveSubagentTask, ChildRunContext} from './task-types';
import {consumeTurn} from './turn-consumer';
import {finishWorktree, runSpawnHooksAndWorktree} from './worktree-lifecycle';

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

  const {
    cfg,
    childDepth,
    profile,
    parent,
    inheritedLimits,
    initialReservation,
    resolved,
    slot,
    pendingReservationId,
    releasePendingReservation,
  } = setupResult.value;
  const {selection, modelInfo, reasoningEffort} = resolved;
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
  // Background children outlive the parent turn: only a user stop, agent_close or session close aborts them.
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
  let latestUsage: Usage | null = null;
  const emit = (event: SubagentEvent) => {
    onEvent?.(event);
    state.deps.onSubagentEvent?.(event);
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
    const {startHookContext} = spawnPrep;
    worktree = spawnPrep.worktree;

    if (signal?.aborted || childAbort.signal.aborted || state.scheduler.closed) {
      throw new FutrynError('CANCELLED');
    }

    const rechecked = recheckParentCaps(state, {
      pendingReservationId,
      cfg,
      defaultBudget: profile.defaultBudget,
      inheritedLimits,
      initialReservation,
    });
    if (!rechecked.ok) {
      try {
        state.deps.store.updateSubagentSession?.(agentId, {
          status: 'failed',
          finishedAt: new Date().toISOString(),
          errorCode: 'AGENT_BUDGET_EXHAUSTED',
        });
      } catch {
        /* best effort */
      }
      return {
        status: 'error',
        code: 'AGENT_BUDGET_EXHAUSTED',
        content: rechecked.message,
        target: description,
      };
    }
    const {limits: effectiveLimits, reservation: effectiveReservation} = rechecked;

    const task: ActiveSubagentTask = {
      agentId,
      parentConversationId: parent.sessionId,
      parentTurnId: parent.turnId ?? null,
      callId,
      depth: childDepth,
      agentType: profile.id,
      description,
      modelId: selection.modelId,
      reasoningEffort,
      forkContext,
      background,
      status: 'running',
      startedAt,
      toolCount: 0,
      usage: null,
      turnUsage: null,
      steps: [],
      reservation: effectiveReservation,
      abortController: childAbort,
      inbox: [],
      waiters: 0,
      listeners: new Set(),
      ...(syncDone ? {done: syncDone} : {}),
      ...(isolated ? {isolation: 'worktree' as const} : {}),
    };
    state.scheduler.registerTask(task);
    releasePendingReservation();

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

    const contextNotes = buildChildContextNotes({
      customGuidance: profile.custom?.guidance,
      startHookContext,
      redact: state.deps.redact,
    });
    const effectivePrompt = buildEffectiveChildPrompt({
      prompt,
      forkContext,
      hasForkedPromptPrefix: !!forkedPromptPrefix,
      developerInstructions: profile.developerInstructions,
      readOnly: profile.readOnly,
      contextNotes,
    });
    const runContext: ChildRunContext = {
      agentId,
      parentConversationId: parent.sessionId,
      parentTurnId: parent.turnId ?? null,
      callId,
      depth: childDepth,
      maxDepth: cfg.maxDepth,
      profile,
      description,
      prompt: effectivePrompt,
      selection,
      modelInfo,
      reasoningEffort,
      ...(input.model?.trim() ? {explicitModel: true} : {}),
      forkContext,
      ...(forkedPromptPrefix ? {forkedPromptPrefix} : {}),
      initialMessages,
      attribution: {agentId, agentType: profile.id, description},
      resume: false,
      contextNotes,
      limits: effectiveLimits,
      ...(worktree ? {worktree} : {}),
    };

    if (background) {
      handedOff = true;
      startBackgroundLoop(state, task, runContext, slot);
      return {
        status: 'ok',
        target: description,
        content: JSON.stringify({id: agentId, status: 'running'}),
      };
    }

    const finalText = await consumeTurn(state, task, runContext, childAbort.signal, emit, usage => {
      latestUsage = usage;
    });

    if (signal?.aborted || childAbort.signal.aborted) {
      throw new FutrynError('CANCELLED');
    }

    const settled = await settleChildRun(state, {
      agentId,
      task,
      callId,
      agentType: profile.id,
      description,
      status: 'completed',
      durationMs: Math.max(0, Date.now() - startedAt),
      latestUsage,
      priorUsage: null,
      closeWorktree,
      rawSummary: state.deps.redact(finalText.trim()),
      includeSummaryInEvent: true,
      background: false,
      emit,
    });

    return {
      status: 'ok',
      target: description,
      content: formatSubagentResultContent({
        agentId,
        agentType: profile.id,
        description,
        toolCount: task.toolCount,
        usage: settled.finalUsage,
        steps: task.steps,
        summary: settled.summary,
      }),
    };
  } catch (error) {
    const cancelled =
      signal?.aborted || childAbort.signal.aborted || (error instanceof FutrynError && error.code === 'CANCELLED');
    const errorCode = cancelled ? 'CANCELLED' : error instanceof FutrynError ? error.code : 'EXECUTION_FAILED';
    const status = cancelled ? 'cancelled' : 'failed';

    if (agentId) {
      const settled = await settleChildRun(state, {
        agentId,
        task: state.scheduler.getTask(agentId),
        callId,
        agentType: profile.id,
        description,
        status,
        errorCode,
        durationMs: Math.max(0, Date.now() - startedAt),
        latestUsage,
        priorUsage: null,
        closeWorktree,
        rawSummary: '',
        includeSummaryInEvent: false,
        background: false,
        emit,
      });
      worktreeNote = settled.worktreeNote;
    } else {
      await closeWorktree();
    }

    if (signal?.aborted) {
      throw new FutrynError('CANCELLED');
    }
    const safeMessage = error instanceof FutrynError ? error.message : 'The subagent encountered an unexpected error.';
    return {
      status: 'error',
      code: errorCode,
      target: description,
      content: `Subagent [${profile.id}] "${description}" failed (${errorCode}): ${state.deps.redact(safeMessage)}${worktreeNote ? `\n\n${worktreeNote}` : ''}`,
    };
  } finally {
    signal?.removeEventListener('abort', onParentAbort);
    if (!handedOff) {
      releasePendingReservation();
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
