import {
  FutrynError,
  type ForkedPromptPrefix,
  type Message,
  type SubagentChildLimits,
  type SubagentEvent,
  type SubagentToolOutcome,
  type SubagentWorktree,
  type Usage,
} from '@cosmew/contracts';
import {formatSubagentResultContent} from '../transcript/format';
import {classifyChildError} from './child-errors';
import {buildChildContextNotes, buildEffectiveChildPrompt} from './fork';
import {settleChildRun} from './settlement';
import type {PreparedChildSetup, SubagentRuntimeState} from './state';
import type {ActiveSubagentTask, ChildRunContext} from './task-types';
import {consumeTurn} from './turn-consumer';

export interface InitialChildSpec {
  state: SubagentRuntimeState;
  setup: PreparedChildSetup;
  agentId: string;
  callId: string;
  description: string;
  prompt: string;
  explicitModel: boolean;
  forkContext: boolean;
  forkedPromptPrefix?: ForkedPromptPrefix;
  initialMessages: Message[];
  background: boolean;
  isolated: boolean;
  startedAt: number;
  childAbort: AbortController;
  syncDone?: Promise<void>;
  startHookContext?: string;
  limits: SubagentChildLimits;
  reservation: SubagentChildLimits;
  worktree?: SubagentWorktree;
}

export interface ChildExecutionEnv {
  state: SubagentRuntimeState;
  callId: string;
  agentType: ChildRunContext['profile']['id'];
  description: string;
  startedAt: number;
  signal?: AbortSignal;
  childAbort: AbortController;
  closeWorktree: () => Promise<string>;
  emit: (event: SubagentEvent) => void;
  usageRef: {latest: Usage | null};
}

export function buildInitialTaskAndContext(spec: InitialChildSpec): {
  task: ActiveSubagentTask;
  runContext: ChildRunContext;
} {
  const {cfg, childDepth, profile, parent, resolved} = spec.setup;
  const {selection, modelInfo, reasoningEffort} = resolved;
  const task: ActiveSubagentTask = {
    agentId: spec.agentId,
    parentConversationId: parent.sessionId,
    parentTurnId: parent.turnId ?? null,
    callId: spec.callId,
    depth: childDepth,
    agentType: profile.id,
    description: spec.description,
    modelId: selection.modelId,
    reasoningEffort,
    forkContext: spec.forkContext,
    background: spec.background,
    status: 'running',
    startedAt: spec.startedAt,
    toolCount: 0,
    usage: null,
    turnUsage: null,
    steps: [],
    reservation: spec.reservation,
    abortController: spec.childAbort,
    inbox: [],
    waiters: 0,
    listeners: new Set(),
    ...(spec.syncDone ? {done: spec.syncDone} : {}),
    ...(spec.isolated ? {isolation: 'worktree' as const} : {}),
  };
  const contextNotes = buildChildContextNotes({
    customGuidance: profile.custom?.guidance,
    startHookContext: spec.startHookContext,
    redact: spec.state.deps.redact,
  });
  const effectivePrompt = buildEffectiveChildPrompt({
    prompt: spec.prompt,
    forkContext: spec.forkContext,
    hasForkedPromptPrefix: !!spec.forkedPromptPrefix,
    developerInstructions: profile.developerInstructions,
    readOnly: profile.readOnly,
    contextNotes,
  });
  const runContext: ChildRunContext = {
    agentId: spec.agentId,
    parentConversationId: parent.sessionId,
    parentTurnId: parent.turnId ?? null,
    callId: spec.callId,
    depth: childDepth,
    maxDepth: cfg.maxDepth,
    profile,
    description: spec.description,
    prompt: effectivePrompt,
    selection,
    modelInfo,
    reasoningEffort,
    ...(spec.explicitModel ? {explicitModel: true} : {}),
    forkContext: spec.forkContext,
    ...(spec.forkedPromptPrefix ? {forkedPromptPrefix: spec.forkedPromptPrefix} : {}),
    initialMessages: spec.initialMessages,
    attribution: {agentId: spec.agentId, agentType: profile.id, description: spec.description},
    resume: false,
    contextNotes,
    limits: spec.limits,
    ...(spec.worktree ? {worktree: spec.worktree} : {}),
  };
  return {task, runContext};
}

export async function runForegroundChild(
  env: ChildExecutionEnv,
  agentId: string,
  task: ActiveSubagentTask,
  runContext: ChildRunContext,
): Promise<SubagentToolOutcome> {
  const finalText = await consumeTurn({
    state: env.state,
    task,
    runContext,
    childSignal: env.childAbort.signal,
    emit: env.emit,
    onUsage: usage => {
      env.usageRef.latest = usage;
    },
  });
  if (env.signal?.aborted || env.childAbort.signal.aborted) throw new FutrynError('CANCELLED');

  const settled = await settleChildRun(env.state, {
    agentId,
    task,
    callId: env.callId,
    agentType: env.agentType,
    description: env.description,
    status: 'completed',
    durationMs: Math.max(0, Date.now() - env.startedAt),
    latestUsage: env.usageRef.latest,
    priorUsage: null,
    closeWorktree: env.closeWorktree,
    rawSummary: env.state.deps.redact(finalText.trim()),
    includeSummaryInEvent: true,
    background: false,
    emit: env.emit,
  });
  return {
    status: 'ok',
    target: env.description,
    content: formatSubagentResultContent({
      agentId,
      agentType: env.agentType,
      description: env.description,
      toolCount: task.toolCount,
      usage: settled.finalUsage,
      steps: task.steps,
      summary: settled.summary,
    }),
  };
}

export async function settleFailedChildRun(
  env: ChildExecutionEnv,
  error: unknown,
  agentId?: string,
): Promise<SubagentToolOutcome> {
  const {status, errorCode, safeMessage} = classifyChildError(
    error,
    Boolean(env.signal?.aborted || env.childAbort.signal.aborted),
  );
  let worktreeNote = '';
  if (agentId) {
    const settled = await settleChildRun(env.state, {
      agentId,
      task: env.state.scheduler.getTask(agentId),
      callId: env.callId,
      agentType: env.agentType,
      description: env.description,
      status,
      errorCode,
      durationMs: Math.max(0, Date.now() - env.startedAt),
      latestUsage: env.usageRef.latest,
      priorUsage: null,
      closeWorktree: env.closeWorktree,
      rawSummary: '',
      includeSummaryInEvent: false,
      background: false,
      emit: env.emit,
    });
    worktreeNote = settled.worktreeNote;
  } else {
    await env.closeWorktree();
  }
  if (env.signal?.aborted) throw new FutrynError('CANCELLED');

  return {
    status: 'error',
    code: errorCode,
    target: env.description,
    content: `Subagent [${env.agentType}] "${env.description}" failed (${errorCode}): ${env.state.deps.redact(safeMessage)}${worktreeNote ? `\n\n${worktreeNote}` : ''}`,
  };
}
