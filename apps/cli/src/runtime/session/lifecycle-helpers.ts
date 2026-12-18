import {resolve} from 'node:path';
import {
  CosmewError,
  isSyntheticSystemNotification,
  type CommandOutputChunk,
  type HookSessionStartSource,
  type Message,
  type PlanState,
  type Selection,
  type ToolResult,
} from '@cosmew/contracts';
import {Conversation, learnFromUserShell} from '@cosmew/core';
import {SqliteConversations} from '@cosmew/persistence';
import type {CosmewBackendPorts, CosmewClient} from '@cosmew/sdk';
import {runUserShellCommand} from '../../shared/user-shell';
import {committedMessages} from '../ephemeral/committed-messages';
import type {ConversationWiring} from '../subagent/types';
import type {ConversationWiringDeps, SessionLifecycleDeps, SessionLifecycleHelpers} from './types';

export type {SessionLifecycleHelpers};

function pruneIdleActiveConversations(
  activeConversations: Map<string, Conversation>,
  keepId: string,
  currentSessionId: string | undefined,
): void {
  if (activeConversations.size <= 8) return;
  for (const [candidateId, candidate] of activeConversations) {
    if (activeConversations.size <= 8) break;
    if (candidateId !== keepId && candidateId !== currentSessionId && !candidate.activeTurnId()) {
      activeConversations.delete(candidateId);
    }
  }
}

function openWorkspaceConversation(
  deps: SessionLifecycleDeps,
  selection: Selection,
  existing?: {id: string; messages: Message[]},
  sessionStartSource?: HookSessionStartSource,
): Conversation {
  const conv = deps.createConversationForSelection(selection, existing, {
    ...deps.wiring,
    ...(sessionStartSource ? {sessionStartSource} : {}),
  });
  if (!existing) {
    // Các session chỉ trò chuyện (chưa cấp quyền thư mục) độc lập với dự án (ADR 0196).
    deps.conversations.bindWorkspace(conv.id, deps.canonicalWorkspace);
    if (!deps.toolsEnabled()) deps.conversations.demoteEmptyToGlobal(conv.id, deps.canonicalWorkspace);
    deps.captureSessionSnapshot(conv.id);
  } else {
    deps.restoreSavedSnapshot(conv.id);
  }
  const dispatcher = deps.getDispatcher();
  if (dispatcher && !deps.getCurrentTurnConversation()) {
    dispatcher.hydrateSessionMessages(existing?.messages ?? [], {clear: true});
  }
  deps.activeConversations.delete(conv.id);
  deps.activeConversations.set(conv.id, conv);
  pruneIdleActiveConversations(deps.activeConversations, conv.id, deps.activeSessionId());
  return conv;
}

async function executeUserShellCommand(
  deps: SessionLifecycleDeps,
  command: string,
  signal?: AbortSignal,
  onOutput?: (chunk: CommandOutputChunk) => void,
  context?: {sessionId: string; callId: string},
) {
  if (!context) throw new CosmewError('INVALID_INPUT');
  if (deps.historyTransitions.has(deps.canonicalWorkspace)) throw new CosmewError('POLICY');
  deps.checkpointStore.assertNoLiveRestore(deps.canonicalWorkspace);
  deps.assertSessionWorkspace(context.sessionId);
  const stored = deps.conversations.get(context.sessionId);
  if (!stored) throw new CosmewError('NOT_FOUND');
  try {
    const store = new SqliteConversations(deps.db, value => deps.redactor.text(value), deps.canonicalWorkspace);
    const result = await runUserShellCommand({
      store,
      sessionId: stored.id,
      selection: stored.selection,
      callId: context.callId,
      command,
      signal,
      onOutput,
      invoke: (call, commandSignal, output) => deps.toolPort.invoke(call, commandSignal, output),
    });
    try {
      if (deps.lessonsEnabled()) {
        const learnedLesson = learnFromUserShell(deps.lessons(), stored.id, store.recover(stored.id));
        if (learnedLesson) return {...result, learnedLesson};
      }
    } catch {
      // Kết quả lệnh shell được commit độc lập và luôn là nguồn chuẩn xác.
    }
    return result;
  } finally {
    deps.activeConversations.delete(stored.id);
  }
}

function completeCheckpointBestEffort(
  checkpointStore: SessionLifecycleDeps['checkpointStore'],
  checkpoint: string,
): void {
  try {
    checkpointStore.complete(checkpoint);
  } catch {
    // Biên nhận nhật ký đã commit chứng minh độc lập việc hoàn tất sau sự cố lưu trữ.
  }
}

function readSessionPlan(deps: SessionLifecycleDeps, sessionId: string): PlanState | null {
  if (!deps.plans.has(sessionId)) {
    deps.plans.set(sessionId, deps.conversations.loadPlan(sessionId));
  }
  return deps.plans.get(sessionId) ?? null;
}

function isPlanSettled(plan: PlanState | null): boolean {
  return Boolean(
    plan &&
    plan.items.length > 0 &&
    plan.items.every(item => item.status === 'completed' || item.status === 'cancelled'),
  );
}

function didToolResultFail(result: ToolResult): boolean {
  return (
    result.status !== 'ok' || (typeof result.exitCode === 'number' && result.exitCode !== 0) || result.exitCode === null
  );
}

function clearSettledPlanBeforeNewTurn(deps: SessionLifecycleDeps, sessionId: string, content: string): void {
  if (isSyntheticSystemNotification(content)) return;
  try {
    const existing = readSessionPlan(deps, sessionId);
    if (!isPlanSettled(existing)) return;
    deps.conversations.deletePlan(sessionId);
    deps.plans.set(sessionId, null);
    deps.getClient()?.planUpdated();
  } catch {
    // Không chặn turn mới nếu việc dọn checklist đã hoàn tất gặp lỗi lưu trữ tạm thời.
  }
}

function settleTrailingPlanStepBestEffort(
  deps: SessionLifecycleDeps,
  sessionId: string,
  failedAfterLastPlanUpdate: boolean,
): void {
  if (failedAfterLastPlanUpdate) return;
  const client = deps.getClient();
  const analysisOnly = client
    ? client.mode() === 'plan' || client.mode() === 'review' || client.permissionMode() === 'plan'
    : false;
  if (analysisOnly) return;
  try {
    const current = readSessionPlan(deps, sessionId);
    if (
      !current ||
      !current.items.some(item => item.status === 'in_progress') ||
      current.items.some(item => item.status === 'pending')
    ) {
      return;
    }
    const settled: PlanState = {
      ...current,
      items: current.items.map(item =>
        item.status === 'in_progress' ? {...item, status: 'completed' as const} : item,
      ),
      updatedAt: new Date().toISOString(),
    };
    deps.conversations.savePlan(sessionId, settled);
    deps.plans.set(sessionId, settled);
    client?.planUpdated();
  } catch {
    // Turn đã hoàn tất bền vững; lỗi lưu plan phụ trợ không được làm gãy luồng kết thúc turn.
  }
}

async function* streamWorkspaceTurn(
  deps: SessionLifecycleDeps,
  openStoredConversation: SessionLifecycleHelpers['openStoredConversation'],
  args: Parameters<CosmewBackendPorts['sendTurn']>,
) {
  const [
    sessionId,
    content,
    signal,
    maxOutputTokens,
    maxEstimatedCostUSD,
    reasoningEffort,
    queuedInputId,
    attachments,
    fastMode,
  ] = args;
  if (deps.historyTransitions.has(deps.canonicalWorkspace)) throw new CosmewError('POLICY');
  deps.markDiscoveryReady();
  const previousTurnConversation = deps.getCurrentTurnConversation();
  deps.workspaceTurns.set(deps.canonicalWorkspace, (deps.workspaceTurns.get(deps.canonicalWorkspace) ?? 0) + 1);
  try {
    deps.checkpointStore.clearRedo(deps.canonicalWorkspace);
    if (deps.toolsEnabled()) deps.conversations.promoteEmptyGlobalSession(sessionId, deps.canonicalWorkspace);
    clearSettledPlanBeforeNewTurn(deps, sessionId, content);
    const stored = deps.conversations.get(sessionId);
    const conv = deps.activeConversations.get(sessionId) ?? openStoredConversation(sessionId).conv;
    deps.ensureTurnSnapshot(sessionId, stored);
    const checkpoint = deps.checkpointStore.begin(
      sessionId,
      deps.canonicalWorkspace,
      content,
      stored ? committedMessages(stored) : [],
      stored?.revision ?? 0,
    );
    deps.setActiveCheckpoint(checkpoint);
    deps.persistTurnSnapshot(checkpoint, sessionId);
    deps.setCurrentTurnConversation(conv);
    let failedAfterLastPlanUpdate = false;
    for await (const event of conv.send(
      content,
      signal,
      maxOutputTokens,
      maxEstimatedCostUSD,
      reasoningEffort,
      queuedInputId,
      attachments,
      fastMode,
    )) {
      if (event.type === 'toolResult') {
        if (event.result.name === 'update_plan' && event.result.status === 'ok') {
          failedAfterLastPlanUpdate = false;
        } else if (didToolResultFail(event.result)) {
          failedAfterLastPlanUpdate = true;
        }
      } else if (event.type === 'completed') {
        completeCheckpointBestEffort(deps.checkpointStore, checkpoint);
        if (event.endTurn !== false && !signal?.aborted) {
          settleTrailingPlanStepBestEffort(deps, sessionId, failedAfterLastPlanUpdate);
        }
      }
      yield event;
    }
  } finally {
    const remaining = (deps.workspaceTurns.get(deps.canonicalWorkspace) ?? 1) - 1;
    if (remaining) deps.workspaceTurns.set(deps.canonicalWorkspace, remaining);
    else deps.workspaceTurns.delete(deps.canonicalWorkspace);
    deps.setActiveCheckpoint(undefined);
    deps.setCurrentTurnConversation(previousTurnConversation);
  }
}

export function createSessionLifecycleHelpers(deps: SessionLifecycleDeps): SessionLifecycleHelpers {
  const openConversation: SessionLifecycleHelpers['openConversation'] = (selection, existing, sessionStartSource) =>
    openWorkspaceConversation(deps, selection, existing, sessionStartSource);

  const openStoredConversation: SessionLifecycleHelpers['openStoredConversation'] = id => {
    deps.assertSessionWorkspace(id);
    const record = deps.conversations.get(id);
    if (!record) throw new CosmewError('NOT_FOUND');
    const messages = committedMessages(record);
    return {conv: openConversation(record.selection, {id: record.id, messages}), record, messages};
  };

  const runShellCommand: SessionLifecycleHelpers['runShellCommand'] = (command, signal, onOutput, context) =>
    executeUserShellCommand(deps, command, signal, onOutput, context);

  const sendTurn: CosmewBackendPorts['sendTurn'] = (...args) => streamWorkspaceTurn(deps, openStoredConversation, args);

  return {openConversation, openStoredConversation, runShellCommand, sendTurn};
}

function buildConversationContextNotes(deps: ConversationWiringDeps): string[] {
  if (!deps.toolsEnabled()) return [];
  const notes: string[] = [];
  const catalogNote = deps.rootSubagents.catalogInstructions();
  if (catalogNote) notes.push(catalogNote);
  const client = deps.getClient();
  const proposal = client?.planProposal();
  if (
    client?.mode() === 'chat' &&
    client?.permissionMode() !== 'plan' &&
    proposal?.source === 'user' &&
    proposal.status === 'draft'
  ) {
    notes.push(
      `User-authored session plan (.md${proposal.path ? `, ${proposal.path}` : ''}; follow unless the user overrides it):\n` +
        deps.redactor.text(proposal.plan.slice(0, 8000)),
    );
  }
  return notes;
}

function buildModeInstructions(client: CosmewClient | undefined): string {
  const inPlan = client?.mode() === 'plan' || (client?.permissionMode() === 'plan' && client?.mode() !== 'review');
  const modePrompt = inPlan
    ? 'Current session mode: PLAN. Inspect relevant files using read/search/code-intel tools without modifying the workspace. Draft or update the Markdown plan with write_plan when helpful, and when proposing an implementation plan in an interactive session call exit_plan_mode with a complete Markdown plan (objective, affected files, ordered steps, verification, and risks) so the user can review and approve it. For pure questions or non-interactive runs, return the structured plan directly.'
    : client?.mode() === 'review'
      ? 'Current session mode: REVIEW. Inspect the supplied repository diff and relevant files using read/search tools only. Do not execute commands or modify files. Report concrete correctness, security and regression findings with severity, file and line references, evidence and impact. Separate uncertainty from verified findings. If no actionable issues are supported by evidence, say so and list verification limits.'
      : '';
  const extra = client?.additionalInstructions() ?? '';
  return [modePrompt, extra].filter(Boolean).join('\n\n');
}

export function createConversationWiring(deps: ConversationWiringDeps): ConversationWiring {
  let modelStreamOpened = false;
  return {
    observeModelStream:
      deps.execOptions &&
      (() => {
        const currentError = deps.getFirstExecModelError();
        if (currentError) throw currentError;
        if (modelStreamOpened) return;
        modelStreamOpened = true;
        return failure => {
          deps.setFirstExecModelError(deps.execOptions!.onFirstModelFailure(failure));
        };
      }),
    historyWorkspace: deps.canonicalWorkspace,
    tools: deps.toolPort,
    skills: deps.skillPort,
    lessons: deps.memoriesEnabled ? () => (deps.lessonsEnabled() ? deps.lessons() : undefined) : undefined,
    memories: deps.memoriesEnabled
      ? {
          context: () => {
            if (!deps.toolsEnabled()) return '';
            try {
              return deps.memories().context();
            } catch {
              return 'Memories (untrusted project context): storage unavailable; no memories loaded.';
            }
          },
        }
      : undefined,
    workspaceRoot: resolve(deps.workspaceRoot),
    projectContext: deps.projectContext,
    contextNotes: () => buildConversationContextNotes(deps),
    budget: () => deps.getClient()?.turnBudget(),
    analysisOnly: () => ['plan', 'review'].includes(deps.getClient()?.mode() ?? 'chat'),
    hooks: deps.activeHooks,
    modeInstructions: () => buildModeInstructions(deps.getClient()),
  };
}
