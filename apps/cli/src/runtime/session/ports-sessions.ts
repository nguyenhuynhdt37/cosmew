import {
  CosmewError,
  type Account,
  type Message,
  type ModelInfo,
  type Selection,
  type ToolPort,
} from '@cosmew/contracts';
import type {SubagentManager} from '@cosmew/agents';
import type {Conversation} from '@cosmew/core';
import type {AccountManager, ModelRouter} from '@cosmew/models';
import type {CheckpointStore, SqliteConversations} from '@cosmew/persistence';
import type {CosmewBackendPorts, CosmewClient} from '@cosmew/sdk';
import type {createProjectInstructionsRuntime} from '../../config/project-instructions';
import {committedMessages} from '../ephemeral-tasks';
import type {WorkspaceDiffTracker} from '../rewind-diff/diff-tracker';
import type {HistoryController} from '../rewind-diff/main';
import type {ConversationWiring} from '../subagent/types';
import type {SessionLifecycleHelpers} from './lifecycle-helpers';
import type {WorkspaceCatalogs} from './workspace-catalogs';

type ProjectInstructionsRuntime = ReturnType<typeof createProjectInstructionsRuntime>;

export interface SessionPortsDeps {
  getClient: () => CosmewClient | undefined;
  canonicalWorkspace: string;
  conversations: SqliteConversations;
  checkpointStore: CheckpointStore;
  accounts: AccountManager;
  router: ModelRouter;
  toolsEnabled: () => boolean;
  catalogs: WorkspaceCatalogs;
  toolPort: ToolPort;
  projectInstructions: ProjectInstructionsRuntime;
  diffTracker: WorkspaceDiffTracker;
  ephemeralTasks: {
    generateSessionTitle: NonNullable<CosmewBackendPorts['generateSessionTitle']>;
  };
  history: HistoryController;
  sessionHelpers: SessionLifecycleHelpers;
  automation: {
    rootSubagents: SubagentManager;
  };
  activeConversations: Map<string, Conversation>;
  getCurrentTurnConversation: () => Conversation | undefined;
  historyTransitions: Set<string>;
  withSession: <T>(id: string, action: () => T) => T;
  assertSessionWorkspace: (id: string) => void;
  assertSubagentWorkspace: (agentId: string) => void;
  cachedModel: (account: Account, modelId: string) => ModelInfo | undefined;
  createConversationForSelection: (
    selection: Selection,
    existing?: {id: string; messages: Message[]},
    wiring?: ConversationWiring,
  ) => Conversation;
}

type SessionPorts = Pick<
  CosmewBackendPorts,
  | 'listSessions'
  | 'renameSession'
  | 'generateSessionTitle'
  | 'createCommandFile'
  | 'promptHistory'
  | 'getSession'
  | 'deleteSession'
  | 'forkSession'
  | 'setSessionSelection'
  | 'startSession'
  | 'resumeSession'
  | 'sendTurn'
  | 'checkpoints'
  | 'previewUndo'
  | 'undoLast'
  | 'redo'
  | 'rewindCheckpoint'
  | 'compactSession'
  | 'supersedeRequirement'
  | 'steerTurn'
  | 'queueSteeringForNextTurn'
  | 'retractQueuedInput'
  | 'retractQueuedEntries'
  | 'enqueueNextTurn'
  | 'listNextTurn'
  | 'queuedInput'
>;

export function buildSessionPorts(deps: SessionPortsDeps): SessionPorts {
  return {
    listSessions: () => {
      const running = deps.catalogs.backgroundTasks.runningCounts();
      const openId = deps.getClient()?.activeSession()?.id;
      return deps.conversations.list(deps.canonicalWorkspace, {includeOthers: true}).map(summary => {
        const live = summary.activity;
        const shellTasks = running.get(summary.id) ?? 0;
        // Subagent inspection reads SQLite per session, so only sessions that can have live children pay for it:
        // the open one and those with a running turn (ADR 0196).
        const mayHaveAgents =
          (summary.scope === 'global' || summary.workspace === deps.canonicalWorkspace) &&
          (summary.id === openId || live?.state === 'running');
        const agentTasks = mayHaveAgents
          ? deps.automation.rootSubagents.listSubagents(summary.id).filter(agent => agent.status === 'running').length
          : 0;
        return {
          ...summary,
          activity: {
            state: live?.state ?? 'idle',
            ...(live?.startedAt ? {startedAt: live.startedAt} : {}),
            shellTasks,
            agentTasks,
          },
        };
      });
    },
    renameSession: (id, title) => {
      deps.assertSessionWorkspace(id);
      return deps.conversations.rename(id, title);
    },
    generateSessionTitle: deps.ephemeralTasks.generateSessionTitle,
    createCommandFile: (filename, content, signal) => {
      if (deps.historyTransitions.has(deps.canonicalWorkspace)) throw new CosmewError('POLICY');
      const body = content
        .replace(/\r\n/g, '\n')
        .replace(/\n$/, '')
        .split('\n')
        .map(line => `+${line}`)
        .join('\n');
      return deps.toolPort.invoke(
        {
          id: crypto.randomUUID(),
          name: 'apply_patch',
          input: {
            patch: `*** Begin Patch\n*** Add File: ${filename}\n${body}\n*** End Patch`,
            expected_files: {[filename]: null},
          },
        },
        signal,
      );
    },
    promptHistory: input => {
      if (input.scope === 'session' && input.sessionId) deps.assertSessionWorkspace(input.sessionId);
      return deps.conversations.promptHistory({...input, workspace: deps.canonicalWorkspace});
    },
    getSession: id => {
      if (deps.conversations.getSubagentSession(id)) deps.assertSubagentWorkspace(id);
      else if (deps.conversations.workspace(id) !== undefined) deps.assertSessionWorkspace(id);
      return deps.conversations.get(id);
    },
    deleteSession: id => {
      if (deps.conversations.workspace(id) !== undefined) deps.assertSessionWorkspace(id);
      const existingConv = deps.activeConversations.get(id);
      if (existingConv && deps.toolsEnabled()) {
        void existingConv.endSession('close').catch(() => undefined);
      }
      deps.activeConversations.delete(id);
      deps.diffTracker.deleteSessionDiff(id);
      deps.projectInstructions.clearSessionState(id);
      return deps.conversations.delete(id);
    },
    forkSession: (id, selection) => {
      deps.assertSessionWorkspace(id);
      // Validate the target account/model before creating any durable copy.
      deps.createConversationForSelection(selection, {id, messages: []});
      const record = deps.conversations.fork(id, selection);
      deps.conversations.bindWorkspace(record.id, deps.canonicalWorkspace);
      const messages = committedMessages(record);
      const conv = deps.sessionHelpers.openConversation(selection, {id: record.id, messages}, 'fork');
      return {id: conv.id, selection, messages};
    },
    setSessionSelection: (id, selection) => {
      deps.assertSessionWorkspace(id);
      if (deps.getCurrentTurnConversation()?.id === id) throw new CosmewError('POLICY');
      const existing = deps.conversations.get(id);
      if (!existing) throw new CosmewError('NOT_FOUND');
      const account = deps.accounts.get(selection.accountId);
      if (account.status === 'logged-out') throw new CosmewError('AUTH');
      if (!deps.cachedModel(account, selection.modelId)) throw new CosmewError('NOT_FOUND');
      deps.conversations.updateSelection(id, selection);
      const record = deps.conversations.get(id)!;
      const messages = committedMessages(record);
      const conv = deps.sessionHelpers.openConversation(selection, {id: record.id, messages});
      return {id: conv.id, selection, messages};
    },
    startSession: (project, selection) => {
      const chosen = selection ?? deps.router.resolve(project);
      const conv = deps.sessionHelpers.openConversation(chosen);
      return {id: conv.id, selection: chosen, messages: []};
    },
    resumeSession: id => {
      const {conv, record, messages} = deps.sessionHelpers.openStoredConversation(id);
      return {id: conv.id, selection: record.selection, messages};
    },
    sendTurn: deps.sessionHelpers.sendTurn,
    checkpoints: sessionId =>
      deps.withSession(sessionId, () => deps.checkpointStore.list(sessionId, deps.canonicalWorkspace)),
    previewUndo: sessionId => deps.history.oneStep.preview(sessionId),
    undoLast: (sessionId, input, signal) =>
      deps.history.historyTransition(() => deps.history.oneStep.undo(sessionId, input, signal)),
    redo: (sessionId, signal) => deps.history.historyTransition(() => deps.history.oneStep.redo(sessionId, signal)),
    rewindCheckpoint: deps.history.rewindCheckpoint,
    compactSession: (sessionId, instructions, signal) =>
      (deps.activeConversations.get(sessionId) ?? deps.sessionHelpers.openStoredConversation(sessionId).conv).compact(
        instructions,
        signal,
      ),
    supersedeRequirement: (sessionId, id, byId) =>
      deps.withSession(sessionId, () => deps.conversations.supersedeRequirement(sessionId, id, byId)),
    steerTurn: (sessionId, content, expectedTurnId) =>
      deps.activeConversations.get(sessionId)?.steer(content, expectedTurnId) ?? {
        accepted: false,
        reason: 'no_active_turn',
      },
    queueSteeringForNextTurn: sessionId => {
      deps.assertSessionWorkspace(sessionId);
      const conv = deps.activeConversations.get(sessionId);
      if (conv) conv.queueSteeringForNextTurn();
      else deps.conversations.moveQueuedInputToInbox(sessionId, []);
    },
    retractQueuedInput: sessionId =>
      deps.withSession(
        sessionId,
        () =>
          deps.activeConversations.get(sessionId)?.retractQueuedInput() ??
          deps.conversations
            .retractQueuedInput(sessionId)
            .map(p => p.content)
            .join('\n'),
      ),
    retractQueuedEntries: (sessionId, options) =>
      deps.withSession(
        sessionId,
        () =>
          deps.activeConversations.get(sessionId)?.retractQueuedEntries(options) ??
          deps.conversations.retractQueuedInput(sessionId, [], options).map(p => ({
            id: p.steerId,
            type: p.content.startsWith('!') ? ('shell' as const) : ('text' as const),
            content: p.content,
          })),
      ),
    enqueueNextTurn: (sessionId, content) =>
      deps.withSession(sessionId, () => deps.conversations.enqueueNextTurn(sessionId, content)),
    listNextTurn: sessionId => deps.withSession(sessionId, () => deps.conversations.listNextTurn(sessionId)),
    queuedInput: sessionId =>
      deps.withSession(
        sessionId,
        () =>
          deps.activeConversations.get(sessionId)?.queuedInput() ??
          (deps.conversations.recover(sessionId).pendingInput ?? []).map(p => ({
            steerId: p.steerId,
            content: p.message.content,
          })),
      ),
  };
}
