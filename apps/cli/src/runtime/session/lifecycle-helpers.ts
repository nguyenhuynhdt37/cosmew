import {resolve} from 'node:path';
import {
  CosmewError,
  type CommandOutputChunk,
  type HookPort,
  type HookSessionStartSource,
  type Message,
  type Selection,
  type SessionRecord,
  type ToolPort,
} from '@cosmew/contracts';
import type {SubagentManager} from '@cosmew/agents';
import {Conversation, learnFromUserShell} from '@cosmew/core';
import {
  FileLessons,
  FileMemories,
  SqliteConversations,
  type CheckpointStore,
  type openPrivateDatabase,
} from '@cosmew/persistence';
import type {AccountVerificationFailure, CosmewBackendPorts, CosmewClient} from '@cosmew/sdk';
import type {Redactor} from '@cosmew/security';
import type {ToolDispatcher} from '@cosmew/tools';
import type {createProjectInstructionsRuntime} from '../../config/project-instructions';
import {runUserShellCommand} from '../../shared/user-shell';
import {committedMessages} from '../ephemeral-tasks';
import type {ConversationWiring} from '../subagent/types';

type PersistenceDb = ReturnType<typeof openPrivateDatabase>;
type ProjectInstructionsRuntime = ReturnType<typeof createProjectInstructionsRuntime>;

export function createSessionLifecycleHelpers(deps: {
  db: PersistenceDb;
  canonicalWorkspace: string;
  conversations: SqliteConversations;
  checkpointStore: CheckpointStore;
  redactor: Redactor;
  toolPort: ToolPort;
  activeConversations: Map<string, Conversation>;
  workspaceTurns: Map<string, number>;
  historyTransitions: Set<string>;
  toolsEnabled: () => boolean;
  lessons: () => FileLessons;
  lessonsEnabled: () => boolean;
  getDispatcher: () => ToolDispatcher | undefined;
  getCurrentTurnConversation: () => Conversation | undefined;
  setCurrentTurnConversation: (conv: Conversation | undefined) => void;
  setActiveCheckpoint: (id: string | undefined) => void;
  markDiscoveryReady: () => void;
  activeSessionId: () => string | undefined;
  assertSessionWorkspace: (id: string) => void;
  captureSessionSnapshot: (sessionId: string) => void;
  ensureTurnSnapshot: (sessionId: string, stored: SessionRecord | undefined) => void;
  persistTurnSnapshot: (checkpoint: string, sessionId: string) => void;
  restoreSavedSnapshot: (sessionId: string) => void;
  createConversationForSelection: (
    selection: Selection,
    existing?: {id: string; messages: Message[]},
    wiring?: ConversationWiring,
  ) => Conversation;
  wiring: ConversationWiring;
}) {
  const openConversation = (
    selection: Selection,
    existing?: {id: string; messages: Message[]},
    sessionStartSource?: HookSessionStartSource,
  ) => {
    const conv = deps.createConversationForSelection(selection, existing, {
      ...deps.wiring,
      ...(sessionStartSource ? {sessionStartSource} : {}),
    });
    if (!existing) {
      // Chat-only sessions (no folder consent) are project-independent (ADR 0196).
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
    if (deps.activeConversations.size > 8) {
      const currentSessionId = deps.activeSessionId();
      for (const [candidateId, candidate] of deps.activeConversations) {
        if (deps.activeConversations.size <= 8) break;
        if (candidateId !== conv.id && candidateId !== currentSessionId && !candidate.activeTurnId()) {
          deps.activeConversations.delete(candidateId);
        }
      }
    }
    return conv;
  };

  const openStoredConversation = (id: string) => {
    deps.assertSessionWorkspace(id);
    const record = deps.conversations.get(id);
    if (!record) throw new CosmewError('NOT_FOUND');
    const messages = committedMessages(record);
    return {conv: openConversation(record.selection, {id: record.id, messages}), record, messages};
  };

  const runShellCommand: NonNullable<CosmewBackendPorts['runShellCommand']> = async (
    command: string,
    signal?: AbortSignal,
    onOutput?: (chunk: CommandOutputChunk) => void,
    context?: {sessionId: string; callId: string},
  ) => {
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
        // The shell result is independently committed and remains authoritative.
      }
      return result;
    } finally {
      deps.activeConversations.delete(stored.id);
    }
  };

  const sendTurn: CosmewBackendPorts['sendTurn'] = async function* (
    sessionId,
    content,
    signal,
    maxOutputTokens,
    maxEstimatedCostUSD,
    reasoningEffort,
    queuedInputId,
    attachments,
    fastMode,
  ) {
    if (deps.historyTransitions.has(deps.canonicalWorkspace)) throw new CosmewError('POLICY');
    deps.markDiscoveryReady();
    const previousTurnConversation = deps.getCurrentTurnConversation();
    deps.workspaceTurns.set(deps.canonicalWorkspace, (deps.workspaceTurns.get(deps.canonicalWorkspace) ?? 0) + 1);
    try {
      deps.checkpointStore.clearRedo(deps.canonicalWorkspace);
      if (deps.toolsEnabled()) deps.conversations.promoteEmptyGlobalSession(sessionId, deps.canonicalWorkspace);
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
        if (event.type === 'completed') {
          try {
            deps.checkpointStore.complete(checkpoint);
          } catch {
            // The committed journal receipt independently proves completion after a storage failure.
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
  };

  return {openConversation, openStoredConversation, runShellCommand, sendTurn};
}

export type SessionLifecycleHelpers = ReturnType<typeof createSessionLifecycleHelpers>;

export function createConversationWiring(deps: {
  canonicalWorkspace: string;
  workspaceRoot: string;
  toolPort: ToolPort;
  skillPort: ProjectInstructionsRuntime['skillPort'];
  projectContext: ProjectInstructionsRuntime['projectContext'];
  memoriesEnabled: boolean;
  lessons: () => FileLessons;
  lessonsEnabled: () => boolean;
  memories: () => FileMemories;
  toolsEnabled: () => boolean;
  redactor: Redactor;
  rootSubagents: SubagentManager;
  activeHooks: HookPort;
  getClient: () => CosmewClient | undefined;
  execOptions?: {onFirstModelFailure: (failure: AccountVerificationFailure) => CosmewError | undefined};
  setFirstExecModelError: (error: CosmewError | undefined) => void;
  getFirstExecModelError: () => CosmewError | undefined;
}): ConversationWiring {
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
    contextNotes: () => {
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
    },
    budget: () => deps.getClient()?.turnBudget(),
    analysisOnly: () => ['plan', 'review'].includes(deps.getClient()?.mode() ?? 'chat'),
    hooks: deps.activeHooks,
    modeInstructions: () => {
      const client = deps.getClient();
      const inPlan = client?.mode() === 'plan' || (client?.permissionMode() === 'plan' && client?.mode() !== 'review');
      const modePrompt = inPlan
        ? 'Current session mode: PLAN. Inspect relevant files using read/search/code-intel tools without modifying the workspace. Draft or update the Markdown plan with write_plan when helpful, and when proposing an implementation plan in an interactive session call exit_plan_mode with a complete Markdown plan (objective, affected files, ordered steps, verification, and risks) so the user can review and approve it. For pure questions or non-interactive runs, return the structured plan directly.'
        : client?.mode() === 'review'
          ? 'Current session mode: REVIEW. Inspect the supplied repository diff and relevant files using read/search tools only. Do not execute commands or modify files. Report concrete correctness, security and regression findings with severity, file and line references, evidence and impact. Separate uncertainty from verified findings. If no actionable issues are supported by evidence, say so and list verification limits.'
          : '';
      const extra = client?.additionalInstructions() ?? '';
      return [modePrompt, extra].filter(Boolean).join('\n\n');
    },
  };
}
