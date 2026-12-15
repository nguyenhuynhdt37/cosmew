import {
  CosmewError,
  attributeUsage,
  type Account,
  type CheckpointRecord,
  type Message,
  type ModelInfo,
  type ModelPort,
  type RewindOutcome,
  type RewindScope,
  type Selection,
} from '@cosmew/contracts';
import {SAFETY_LIMITS, summarizeCheckpointSpan} from '@cosmew/core';
import type {AccountManager} from '@cosmew/models';
import type {CheckpointStore, FileLessons, SqliteConversations, openPrivateDatabase} from '@cosmew/persistence';
import {isSecretFile, redactModel, terminalText, type Redactor} from '@cosmew/security';
import type {CheckpointRestore, ToolDispatcher} from '@cosmew/tools';
import {accountModelUsage} from '../../shared/usage-model';
import {committedMessages} from '../ephemeral/committed-messages';

export type PersistenceDb = ReturnType<typeof openPrivateDatabase>;

export interface HistoryControllerDeps {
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
}

async function summarizeAndForkCheckpoint(params: {
  deps: HistoryControllerDeps;
  sessionId: string;
  id: string;
  target: CheckpointRecord;
  signal?: AbortSignal;
  instructions?: string;
}): Promise<RewindOutcome> {
  const {deps, sessionId, id, target, signal, instructions} = params;
  const previous = deps.conversations.get(sessionId);
  if (!previous) throw new CosmewError('NOT_FOUND');
  const messages: Message[] = committedMessages(previous);
  if (target.conversationIndex < 0 || target.conversationIndex >= messages.length) {
    return {checkpointId: id, scope: 'summarize', restored: false, code: 'CHECKPOINT_UNAVAILABLE'};
  }
  const account = deps.accounts.get(previous.selection.accountId);
  const info = deps.cachedModel(account, previous.selection.modelId);
  if (!info) throw new CosmewError('NOT_FOUND');
  if (account.status === 'logged-out') throw new CosmewError('AUTH');

  const summary = await summarizeCheckpointSpan({
    model: accountModelUsage(redactModel(deps.modelPort(account, previous.selection, info), deps.redactor), usage =>
      deps.conversations.addUsage(sessionId, attributeUsage(usage, {sessionId})),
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
      deps.conversations.copyContextPrefix(next, sessionId, messages.slice(0, target.conversationIndex));
      deps.conversations.appendContext(next, summary.message, {kind: 'historical'});
      deps.checkpointStore.recordRewind(id, sessionId, next, 'summarize');
      return {
        checkpointId: id,
        scope: 'summarize' as const,
        restored: true,
        sessionId: next,
        strategy: summary.strategy,
        fallback: summary.fallback,
      };
    })
    .immediate();
}

async function restoreRewindFiles(params: {
  deps: HistoryControllerDeps;
  restoreFiles: (
    id: string,
    request: CheckpointRestore,
    signal?: AbortSignal,
  ) => ReturnType<ToolDispatcher['invokeCheckpointRestore']>;
  sessionId: string;
  id: string;
  scope: RewindScope;
  signal?: AbortSignal;
}): Promise<RewindOutcome | null> {
  const {deps, restoreFiles, sessionId, id, scope, signal} = params;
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
  if (result.status !== 'ok') {
    return {checkpointId: id, scope, restored: false, code: result.code ?? 'RESTORE_FAILED'};
  }
  return null;
}

function forkRewoundConversation(params: {
  deps: HistoryControllerDeps;
  sessionId: string;
  id: string;
  scope: RewindScope;
  target: CheckpointRecord;
  signal?: AbortSignal;
}): RewindOutcome {
  const {deps, sessionId, id, scope, target, signal} = params;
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

export async function executeRewindCheckpoint(params: {
  deps: HistoryControllerDeps;
  assertHistoryIdle: (sessionId: string) => void;
  restoreFiles: (
    id: string,
    request: CheckpointRestore,
    signal?: AbortSignal,
  ) => ReturnType<ToolDispatcher['invokeCheckpointRestore']>;
  sessionId: string;
  id: string;
  scope: RewindScope;
  signal?: AbortSignal;
  instructions?: string;
}): Promise<RewindOutcome> {
  const {deps, assertHistoryIdle, restoreFiles, sessionId, id, scope, signal, instructions} = params;
  assertHistoryIdle(sessionId);
  const target = deps.checkpointStore.get(id);
  if (!target || target.sessionId !== sessionId || target.workspace !== deps.canonicalWorkspace) {
    throw new CosmewError('NOT_FOUND');
  }
  signal?.throwIfAborted();
  if (scope === 'summarize') {
    return summarizeAndForkCheckpoint({deps, sessionId, id, target, signal, instructions});
  }
  if (!target.restorable) return {checkpointId: id, scope, restored: false, code: 'CHECKPOINT_UNAVAILABLE'};

  if (scope !== 'conversation') {
    const fileError = await restoreRewindFiles({deps, restoreFiles, sessionId, id, scope, signal});
    if (fileError) return fileError;
  }
  if (scope !== 'code') {
    return forkRewoundConversation({deps, sessionId, id, scope, target, signal});
  }
  deps.checkpointStore.recordRewind(id, sessionId, sessionId, scope);
  return {checkpointId: id, scope, restored: true, sessionId};
}
