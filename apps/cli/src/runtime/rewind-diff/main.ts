import {
  CosmewError,
  attributeUsage,
  type Account,
  type Message,
  type ModelInfo,
  type ModelPort,
  type RewindOutcome,
  type RewindScope,
  type Selection,
} from '@cosmew/contracts';
import {SAFETY_LIMITS, learnFromUndo, summarizeCheckpointSpan} from '@cosmew/core';
import type {AccountManager} from '@cosmew/models';
import type {CheckpointStore, FileLessons, SqliteConversations, openPrivateDatabase} from '@cosmew/persistence';
import {isSecretFile, redactModel, terminalText, type Redactor} from '@cosmew/security';
import type {CheckpointRestore, ToolDispatcher} from '@cosmew/tools';
import {accountModelUsage} from '../../shared/usage-model';
import {committedMessages} from '../ephemeral-tasks';
import {oneStepHistory} from '../one-step-history';
import {createWorkspaceDiffTracker, readAllowedWithoutApproval, type WorkspaceDiffTracker} from './diff-tracker';

type PersistenceDb = ReturnType<typeof openPrivateDatabase>;

export {createWorkspaceDiffTracker, readAllowedWithoutApproval, type WorkspaceDiffTracker};

export function createHistoryController(deps: {
  db: PersistenceDb;
  canonicalWorkspace: string;
  checkpointStore: CheckpointStore;
  conversations: SqliteConversations;
  accounts: AccountManager;
  cachedModel: (account: Account, modelId: string) => ModelInfo | undefined;
  modelPort: (account: Account, selection: Selection, info: ModelInfo) => ModelPort;
  requireSessionSelection: (selection: Selection) => {account: Account; info: ModelInfo};
  redactor: Redactor;
  tools: () => ToolDispatcher;
  toolsEnabled: () => boolean;
  lessons: () => FileLessons;
  lessonsEnabled: () => boolean;
  assertSessionWorkspace: (id: string) => void;
  workspaceTurns: ReadonlyMap<string, number>;
  historyTransitions: Set<string>;
  hasRunningTasksOrSubagents: (sessionId: string) => boolean;
  getCheckpointRestore: () => {id: string; request: CheckpointRestore} | undefined;
  setCheckpointRestore: (value: {id: string; request: CheckpointRestore} | undefined) => void;
}) {
  const assertHistoryIdle = (sessionId: string) => {
    deps.assertSessionWorkspace(sessionId);
    if (deps.workspaceTurns.has(deps.canonicalWorkspace) || deps.hasRunningTasksOrSubagents(sessionId))
      throw new CosmewError('POLICY');
  };

  const historyTransition = async <T>(action: () => Promise<T>): Promise<T> => {
    if (deps.historyTransitions.has(deps.canonicalWorkspace)) throw new CosmewError('POLICY');
    deps.historyTransitions.add(deps.canonicalWorkspace);
    try {
      return await action();
    } finally {
      deps.historyTransitions.delete(deps.canonicalWorkspace);
    }
  };

  const restoreFiles = async (id: string, request: CheckpointRestore, signal?: AbortSignal) => {
    if (deps.getCheckpointRestore()) throw new CosmewError('POLICY');
    deps.setCheckpointRestore({
      id,
      request: {
        ...request,
        beforeWrite: inverse => deps.toolsEnabled() && (request.beforeWrite?.(inverse) ?? true),
      },
    });
    try {
      return await deps.tools().invokeCheckpointRestore(id, request.trustedRootsOnly ? 'one-step' : 'rewind', signal);
    } finally {
      deps.setCheckpointRestore(undefined);
    }
  };

  const oneStep = oneStepHistory({
    db: deps.db,
    workspace: deps.canonicalWorkspace,
    checkpoints: deps.checkpointStore,
    conversations: deps.conversations,
    dispatcher: deps.tools,
    filesEnabled: deps.toolsEnabled,
    restore: restoreFiles,
    assertIdle: assertHistoryIdle,
    validateSelection: deps.requireSessionSelection,
    onUndo: (session, userRevision, checkpoint) => {
      try {
        if (deps.lessonsEnabled() && session.recovery)
          return learnFromUndo(deps.lessons(), session.id, session.recovery, userRevision, checkpoint);
      } catch {
        // Lesson storage is best effort, including after an already-published undo.
      }
    },
  });

  const rewindCheckpoint = (
    sessionId: string,
    id: string,
    scope: RewindScope,
    signal?: AbortSignal,
    instructions?: string,
  ): Promise<RewindOutcome> =>
    historyTransition(async () => {
      assertHistoryIdle(sessionId);
      const target = deps.checkpointStore.get(id);
      if (!target || target.sessionId !== sessionId || target.workspace !== deps.canonicalWorkspace)
        throw new CosmewError('NOT_FOUND');
      signal?.throwIfAborted();
      if (scope === 'summarize') {
        const previous = deps.conversations.get(sessionId);
        if (!previous) throw new CosmewError('NOT_FOUND');
        const messages: Message[] = committedMessages(previous);
        if (target.conversationIndex < 0 || target.conversationIndex >= messages.length)
          return {checkpointId: id, scope, restored: false, code: 'CHECKPOINT_UNAVAILABLE'};
        const account = deps.accounts.get(previous.selection.accountId);
        const info = deps.cachedModel(account, previous.selection.modelId);
        if (!info) throw new CosmewError('NOT_FOUND');
        if (account.status === 'logged-out') throw new CosmewError('AUTH');
        const summary = await summarizeCheckpointSpan({
          model: accountModelUsage(
            redactModel(deps.modelPort(account, previous.selection, info), deps.redactor),
            usage => deps.conversations.addUsage(sessionId, attributeUsage(usage, {sessionId})),
          ),
          selection: previous.selection,
          messages: messages.slice(target.conversationIndex),
          instructions,
          window: info.contextLimit ?? SAFETY_LIMITS.unknownContextTokens,
          plan: deps.conversations.loadPlan(sessionId),
          signal,
        });
        // Billing has already been recorded. Cancellation must still prevent publishing the fork.
        signal?.throwIfAborted();
        return deps.db
          .transaction(() => {
            signal?.throwIfAborted();
            const next = deps.conversations.create(previous.selection);
            deps.conversations.bindWorkspace(next, deps.canonicalWorkspace);
            conversationsCopyPrefix(deps.conversations, next, sessionId, messages.slice(0, target.conversationIndex));
            deps.conversations.appendContext(next, summary.message, {kind: 'historical'});
            deps.checkpointStore.recordRewind(id, sessionId, next, scope);
            return {
              checkpointId: id,
              scope,
              restored: true,
              sessionId: next,
              strategy: summary.strategy,
              fallback: summary.fallback,
            };
          })
          .immediate();
      }
      if (!target.restorable) return {checkpointId: id, scope, restored: false, code: 'CHECKPOINT_UNAVAILABLE'};
      if (scope !== 'conversation') {
        if (!deps.toolsEnabled()) return {checkpointId: id, scope, restored: false, code: 'TOOLS_DISABLED'};
        let changes: CheckpointRestore['changes'];
        try {
          changes = deps.checkpointStore.restoration(id, sessionId, deps.canonicalWorkspace).changes;
        } catch {
          return {checkpointId: id, scope, restored: false, code: 'CHECKPOINT_CONFLICT'};
        }
        const secret = changes.find(change => change.unrestorable === 'secret-file' || isSecretFile(change.path));
        if (secret) {
          const path = terminalText(deps.redactor.text(secret.path));
          return {
            checkpointId: id,
            scope,
            restored: false,
            code: 'SECRET_FILE_NOT_RESTORABLE',
            message: `Secret file ${path} cannot be restored because checkpoints omit secret-file contents. Choose conversation-only rewind to continue.`,
          };
        }
        const result = await restoreFiles(
          id,
          {
            changes,
            beforeWrite: () => {
              deps.checkpointStore.invalidateRedo(deps.canonicalWorkspace);
              return true;
            },
          },
          signal,
        );
        if (result.status !== 'ok')
          return {checkpointId: id, scope, restored: false, code: result.code ?? 'RESTORE_FAILED'};
      }
      if (scope !== 'code') {
        return deps.db
          .transaction(() => {
            signal?.throwIfAborted();
            const previous = deps.conversations.get(sessionId);
            if (!previous) throw new CosmewError('NOT_FOUND');
            const next = deps.conversations.create(previous.selection);
            deps.conversations.bindWorkspace(next, deps.canonicalWorkspace);
            deps.conversations.copyContextPrefix(next, sessionId, target.messages);
            deps.conversations.appendContext(
              next,
              {
                role: 'user',
                content: `[Rewound conversation to checkpoint ${id}. Original execution evidence remains in session ${sessionId}. Scope: ${scope}. Inspect current files before making further changes.]`,
              },
              {kind: 'historical'},
            );
            deps.checkpointStore.recordRewind(id, sessionId, next, scope);
            return {checkpointId: id, scope, restored: true, sessionId: next};
          })
          .immediate();
      }
      deps.checkpointStore.recordRewind(id, sessionId, sessionId, scope);
      return {checkpointId: id, scope, restored: true, sessionId};
    });

  return {
    assertHistoryIdle,
    historyTransition,
    oneStep,
    rewindCheckpoint,
  };
}

export type HistoryController = ReturnType<typeof createHistoryController>;

function conversationsCopyPrefix(
  conversations: SqliteConversations,
  nextId: string,
  fromId: string,
  prefix: Message[],
): void {
  conversations.copyContextPrefix(nextId, fromId, prefix);
}
