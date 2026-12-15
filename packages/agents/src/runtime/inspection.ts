import {combineUsage, type SubagentSummaryView, type Usage} from '@cosmew/contracts';
import {cloneTranscriptSteps, extractTranscriptSteps, truncateBalanced} from '../transcript/format';
import type {SubagentRuntimeState} from './state';

/** Reconstruct a subagent's durable summary and transcript from the conversation store. */
export function inspectSubagent(state: SubagentRuntimeState, agentId: string): SubagentSummaryView | undefined {
  const meta = state.deps.store.getSubagentSession?.(agentId);
  if (!meta) {
    state.terminalSummaryCache.delete(agentId);
    return undefined;
  }
  const live = state.scheduler.getTask(agentId);
  if (!live && meta.status !== 'running') {
    const cached = state.terminalSummaryCache.get(agentId);
    if (cached && cached.status === meta.status && cached.finishedAt === meta.finishedAt) {
      state.terminalSummaryCache.delete(agentId);
      state.terminalSummaryCache.set(agentId, cached);
      return {...cached, selection: {...cached.selection}, steps: cloneTranscriptSteps(cached.steps)};
    }
  }
  const session = state.deps.store.get?.(agentId);
  const messages = session?.recovery?.messages ?? session?.messages ?? [];
  let extracted = extractTranscriptSteps(messages, state.deps.redact);
  if (!extracted.lastAssistantText && extracted.steps.length === 0 && session?.messages?.length) {
    const committed = session.messages.filter(m => m.state === 'committed');
    if (committed.length) {
      const fallback = extractTranscriptSteps(committed, state.deps.redact);
      if (fallback.lastAssistantText || fallback.steps.length > 0) extracted = fallback;
    }
  }
  const {steps, toolCount, lastAssistantText} = extracted;
  let usage: Usage | null = null;
  for (const turn of session?.turns ?? []) {
    if (turn.usage) usage = combineUsage(usage, turn.usage);
  }
  const view: SubagentSummaryView = {
    id: meta.id,
    parentConversationId: meta.parentConversationId,
    parentTurnId: meta.parentTurnId,
    callId: meta.callId,
    depth: meta.depth,
    agentType: meta.agentType,
    description: meta.description,
    selection: session?.selection ?? meta.selection ?? {accountId: '', modelId: ''},
    forkContext: meta.forkContext,
    background: meta.background,
    status: live?.status ?? (meta.status === 'running' ? 'interrupted' : meta.status),
    toolCount: live?.toolCount ?? toolCount,
    usage: live?.usage ?? usage,
    createdAt: meta.createdAt,
    finishedAt: meta.finishedAt,
    ...(meta.errorCode
      ? {errorCode: meta.errorCode}
      : !live && meta.status === 'running'
        ? {errorCode: 'PROCESS_EXIT'}
        : {}),
    steps: live
      ? cloneTranscriptSteps(live.steps)
      : steps
          .slice(-200)
          .map(step =>
            step.kind === 'tool' && step.status === 'running' ? {...step, status: 'error' as const} : step,
          ),
    summary: live?.finalSummary ?? truncateBalanced(lastAssistantText, 4000),
  };
  if (!live && meta.status !== 'running') {
    if (state.terminalSummaryCache.has(agentId)) state.terminalSummaryCache.delete(agentId);
    else if (state.terminalSummaryCache.size >= 128) {
      const oldest = state.terminalSummaryCache.keys().next().value;
      if (oldest !== undefined) state.terminalSummaryCache.delete(oldest);
    }
    state.terminalSummaryCache.set(agentId, {
      ...view,
      selection: {...view.selection},
      steps: cloneTranscriptSteps(view.steps),
    });
  } else {
    state.terminalSummaryCache.delete(agentId);
  }
  return view;
}

export function listSubagents(state: SubagentRuntimeState, parentConversationId: string): SubagentSummaryView[] {
  const records = state.deps.store.listSubagentSessions?.(parentConversationId) ?? [];
  return records
    .map(record => inspectSubagent(state, record.id))
    .filter((item): item is SubagentSummaryView => item !== undefined);
}
