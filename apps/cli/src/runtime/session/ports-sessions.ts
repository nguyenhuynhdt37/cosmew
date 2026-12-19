import {CosmewError, type Selection} from '@cosmew/contracts';
import type {CosmewBackendPorts} from '@cosmew/sdk';
import {committedMessages} from '../ephemeral/committed-messages';
import type {SessionPortsDeps} from './types';

export type {SessionPortsDeps};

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
  | 'getSessionInterventions'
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

function listWorkspaceSessions(deps: SessionPortsDeps) {
  const running = deps.catalogs.backgroundTasks.runningCounts();
  const openId = deps.getClient()?.activeSession()?.id;
  return deps.conversations.list(deps.canonicalWorkspace, {includeOthers: true}).map(summary => {
    const live = summary.activity;
    const shellTasks = running.get(summary.id) ?? 0;
    // Kiểm tra subagent phải đọc SQLite theo từng session, nên chỉ session có thể có tác vụ con đang sống mới chịu chi phí:
    // session đang mở và các session có turn đang chạy (ADR 0196).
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
}

function createWorkspaceCommandFile(deps: SessionPortsDeps, filename: string, content: string, signal?: AbortSignal) {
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
}

function buildSessionCrudPorts(deps: SessionPortsDeps) {
  return {
    listSessions: () => listWorkspaceSessions(deps),
    renameSession: (id: string, title: string) => {
      deps.assertSessionWorkspace(id);
      return deps.conversations.rename(id, title);
    },
    generateSessionTitle: deps.ephemeralTasks.generateSessionTitle,
    createCommandFile: (filename: string, content: string, signal?: AbortSignal) =>
      createWorkspaceCommandFile(deps, filename, content, signal),
    promptHistory: (input: Parameters<NonNullable<CosmewBackendPorts['promptHistory']>>[0]) => {
      if (input.scope === 'session' && input.sessionId) deps.assertSessionWorkspace(input.sessionId);
      return deps.conversations.promptHistory({...input, workspace: deps.canonicalWorkspace});
    },
    getSession: (id: string) => {
      if (deps.conversations.getSubagentSession(id)) deps.assertSubagentWorkspace(id);
      else if (deps.conversations.workspace(id) !== undefined) deps.assertSessionWorkspace(id);
      return deps.conversations.get(id);
    },
    deleteSession: (id: string) => {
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
    forkSession: (id: string, selection: Selection) => {
      deps.assertSessionWorkspace(id);
      // Xác thực tài khoản/model đích trước khi tạo bất kỳ bản sao bền vững nào.
      deps.createConversationForSelection(selection, {id, messages: []});
      const record = deps.conversations.fork(id, selection);
      deps.conversations.bindWorkspace(record.id, deps.canonicalWorkspace);
      const messages = committedMessages(record);
      const conv = deps.sessionHelpers.openConversation(selection, {id: record.id, messages}, 'fork');
      return {id: conv.id, selection, messages};
    },
    setSessionSelection: (id: string, selection: Selection) => {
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
    startSession: (project: string, selection?: Selection) => {
      const chosen = selection ?? deps.router.resolve(project);
      const conv = deps.sessionHelpers.openConversation(chosen);
      return {id: conv.id, selection: chosen, messages: []};
    },
    resumeSession: (id: string) => {
      const {conv, record, messages} = deps.sessionHelpers.openStoredConversation(id);
      return {id: conv.id, selection: record.selection, messages};
    },
    sendTurn: deps.sessionHelpers.sendTurn,
  };
}

function buildSessionQueueAndHistoryPorts(deps: SessionPortsDeps) {
  return {
    checkpoints: (sessionId: string) =>
      deps.withSession(sessionId, () => deps.checkpointStore.list(sessionId, deps.canonicalWorkspace)),
    previewUndo: (sessionId: string) => deps.history.oneStep.preview(sessionId),
    undoLast: (
      sessionId: string,
      input: Parameters<NonNullable<CosmewBackendPorts['undoLast']>>[1],
      signal?: AbortSignal,
    ) => deps.history.historyTransition(() => deps.history.oneStep.undo(sessionId, input, signal)),
    redo: (sessionId: string, signal?: AbortSignal) =>
      deps.history.historyTransition(() => deps.history.oneStep.redo(sessionId, signal)),
    rewindCheckpoint: deps.history.rewindCheckpoint,
    getSessionInterventions: (sessionId: string) =>
      deps.withSession(sessionId, () => deps.conversations.interventionStats(sessionId)),
    compactSession: (sessionId: string, instructions?: string, signal?: AbortSignal) =>
      (deps.activeConversations.get(sessionId) ?? deps.sessionHelpers.openStoredConversation(sessionId).conv).compact(
        instructions,
        signal,
      ),
    supersedeRequirement: (sessionId: string, id: string, byId: string) =>
      deps.withSession(sessionId, () => deps.conversations.supersedeRequirement(sessionId, id, byId)),
    steerTurn: (sessionId: string, content: string, expectedTurnId?: string) =>
      deps.activeConversations.get(sessionId)?.steer(content, expectedTurnId) ?? {
        accepted: false,
        reason: 'no_active_turn' as const,
      },
    queueSteeringForNextTurn: (sessionId: string) => {
      deps.assertSessionWorkspace(sessionId);
      const conv = deps.activeConversations.get(sessionId);
      if (conv) conv.queueSteeringForNextTurn();
      else deps.conversations.moveQueuedInputToInbox(sessionId, []);
    },
    retractQueuedInput: (sessionId: string) =>
      deps.withSession(
        sessionId,
        () =>
          deps.activeConversations.get(sessionId)?.retractQueuedInput() ??
          deps.conversations
            .retractQueuedInput(sessionId)
            .map(p => p.content)
            .join('\n'),
      ),
    retractQueuedEntries: (
      sessionId: string,
      options?: Parameters<NonNullable<CosmewBackendPorts['retractQueuedEntries']>>[1],
    ) =>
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
    enqueueNextTurn: (sessionId: string, content: string) =>
      deps.withSession(sessionId, () => deps.conversations.enqueueNextTurn(sessionId, content)),
    listNextTurn: (sessionId: string) => deps.withSession(sessionId, () => deps.conversations.listNextTurn(sessionId)),
    queuedInput: (sessionId: string) =>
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

export function buildSessionPorts(deps: SessionPortsDeps): SessionPorts {
  return {
    ...buildSessionCrudPorts(deps),
    ...buildSessionQueueAndHistoryPorts(deps),
  };
}
