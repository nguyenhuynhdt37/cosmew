import {join, resolve} from 'node:path';
import {
  CosmewError,
  attributeUsage,
  normalizeVerificationQaPath,
  permissionRuleDecision,
  type Account,
  type Message,
  type ModelInfo,
  type ModelPort,
  type PermissionRuleSet,
  type RewindOutcome,
  type RewindScope,
  type Selection,
  type SessionRecord,
  type WorkspaceDiffBase,
  type WorkspaceDiffOptions,
  type WorkspaceDiffReport,
} from '@cosmew/contracts';
import {SAFETY_LIMITS, learnFromUndo, summarizeCheckpointSpan} from '@cosmew/core';
import type {AccountManager} from '@cosmew/models';
import type {CheckpointStore, FileLessons, SqliteConversations, openPrivateDatabase} from '@cosmew/persistence';

type PersistenceDb = ReturnType<typeof openPrivateDatabase>;
import {evaluateRead, redactModel, terminalText, type Redactor} from '@cosmew/security';
import type {CheckpointRestore, ToolDispatcher} from '@cosmew/tools';
import {
  WorkspaceDenied,
  captureWorkspaceDiffSnapshot,
  type WorkspaceDiffSnapshot,
  type WorkspaceRoot,
} from '@cosmew/workspace';
import {committedMessages} from './ephemeral-tasks';
import {oneStepHistory} from './one-step-history';
import {LEGACY_STATE_DIRECTORIES} from './paths';
import {accountModelUsage} from './usage-model';
import {refreshWorkspaceGitDiff} from './workspace-info';

/**
 * Whether a Git-reported workspace path may reach the model without approval. Mirrors the read tool.
 */
export function readAllowedWithoutApproval(workspace: WorkspaceRoot, path: string, stateDirectory: string): boolean {
  const allowed = (relativePath: string, absolutePath: string) =>
    evaluateRead(relativePath, absolutePath, {stateDirectory}).effect === 'allow';
  if (!allowed(path, join(workspace.root, path))) return false;
  try {
    const file = workspace.resolve(path);
    return allowed(file.relative, file.absolute);
  } catch (error) {
    return error instanceof WorkspaceDenied && error.reason === 'not-found';
  }
}

export function createWorkspaceDiffTracker(deps: {
  workspaceRoot: string;
  canonicalWorkspace: string;
  stateDirectory: string;
  workspaceTree: () => WorkspaceRoot;
  permissionRules: () => PermissionRuleSet | undefined;
  toolsEnabled: () => boolean;
  isReviewMode: () => boolean;
  activeSessionId: () => string | undefined;
  checkpointStore: CheckpointStore;
  redactor: Redactor;
}) {
  const diffReport: WorkspaceDiffReport = {
    workspace: resolve(deps.workspaceRoot),
    gitAvailable: false,
    state: 'error',
    message: 'Diff not loaded. Open /diff to load it.',
    files: [],
    totalAdditions: 0,
    totalDeletions: 0,
  };
  const sessionDiffSnapshots = new Map<string, WorkspaceDiffSnapshot>();
  const diffReports = new Map<string, WorkspaceDiffReport>();
  const diffRawPaths = new WeakMap<WorkspaceDiffReport, Map<string, Set<string>>>();
  const diffRefreshes = new Map<string, Promise<WorkspaceDiffReport>>();
  const diffSession = () => deps.activeSessionId() ?? '';
  const diffKey = (base: WorkspaceDiffBase) => `${diffSession()}:${base}`;

  const diffAllowed = (path: string) =>
    readAllowedWithoutApproval(deps.workspaceTree(), path, deps.stateDirectory) &&
    !['ask', 'deny'].includes(permissionRuleDecision(deps.permissionRules(), {tool: 'Read', target: path}) ?? '');

  const verificationReadAllowed = (path: string) => {
    const decision = permissionRuleDecision(deps.permissionRules(), {tool: 'Tool', target: 'read'});
    if (decision === 'deny' || decision === 'ask') return false;
    if (!normalizeVerificationQaPath(path) || !diffAllowed(path)) return false;
    try {
      const file = deps.workspaceTree().resolve(path);
      return file.kind === 'file' && diffAllowed(file.relative);
    } catch (error) {
      return error instanceof WorkspaceDenied && error.reason === 'not-found';
    }
  };

  const diffMetadataAllowed = (path: string) => {
    const protectedParts = new Set(['..', '.git', '.cosmew', ...LEGACY_STATE_DIRECTORIES]);
    if (path.startsWith('/') || path.split(/[\\/]/).some(part => protectedParts.has(part))) return false;
    const decision = permissionRuleDecision(deps.permissionRules(), {tool: 'Read', target: path});
    const effect = evaluateRead(path, join(deps.workspaceTree().root, path), {
      stateDirectory: deps.stateDirectory,
    }).effect;
    return decision !== 'deny' && effect !== 'deny' && (decision === 'ask' || effect === 'ask');
  };

  const visibleDiff = (report: WorkspaceDiffReport): WorkspaceDiffReport => {
    const rawPaths = diffRawPaths.get(report);
    const allowed = (path: string) => [...(rawPaths?.get(path) ?? [path])].every(diffAllowed);
    const files = deps.toolsEnabled()
      ? report.files.filter(
          file =>
            (allowed(file.path) && (!file.oldPath || allowed(file.oldPath))) ||
            (deps.isReviewMode() &&
              file.lines.length === 0 &&
              [...(rawPaths?.get(file.path) ?? [file.path])].every(diffMetadataAllowed)),
        )
      : [];
    return {
      ...report,
      files,
      totalAdditions: files.reduce((n, f) => n + f.additions, 0),
      totalDeletions: files.reduce((n, f) => n + f.deletions, 0),
    };
  };

  const getWorkspaceDiff = (options: WorkspaceDiffOptions = {}) => {
    const base = options.base ?? 'session';
    return visibleDiff(diffReports.get(diffKey(base)) ?? {...diffReport, base});
  };

  const refreshWorkspaceDiff = (options: WorkspaceDiffOptions = {}) => {
    const base = options.base ?? 'session';
    if (!deps.toolsEnabled()) return Promise.resolve({...diffReport, base, state: 'denied' as const, files: []});
    const key = diffKey(base);
    const sessionId = diffSession();
    const pending = diffRefreshes.get(key);
    if (pending) return pending;
    const snapshot =
      sessionDiffSnapshots.get(sessionId) ??
      deps.checkpointStore.workspaceDiffSnapshot(sessionId, deps.canonicalWorkspace);
    const baseline = snapshot ?? deps.checkpointStore.sessionDiffBaseline(sessionId, deps.canonicalWorkspace);
    const rawPaths = new Map<string, Set<string>>();
    const refresh = refreshWorkspaceGitDiff(deps.workspaceRoot, {
      base,
      canRead: path => {
        const displayed = terminalText(
          deps.redactor.text(path.replace(/[\n\r\t]/g, char => JSON.stringify(char).slice(1, -1))),
        );
        const paths = rawPaths.get(displayed) ?? new Set<string>();
        paths.add(path);
        rawPaths.set(displayed, paths);
        return diffAllowed(path);
      },
      redact: text => terminalText(deps.redactor.text(text)),
      sessionFiles: baseline.files,
      sessionWholeWorkspace: !!snapshot,
      metadataOnly: diffMetadataAllowed,
      sessionUnavailableReason: baseline.reason,
    })
      .then(report => {
        diffRawPaths.set(report, rawPaths);
        if (deps.toolsEnabled() && diffSession() === sessionId) diffReports.set(key, report);
        return diffSession() === sessionId
          ? visibleDiff(report)
          : {...report, state: 'denied' as const, files: [], totalAdditions: 0, totalDeletions: 0};
      })
      .finally(() => {
        diffRefreshes.delete(key);
      });
    diffRefreshes.set(key, refresh);
    return refresh;
  };

  return {
    diffAllowed,
    verificationReadAllowed,
    getWorkspaceDiff,
    refreshWorkspaceDiff,
    captureSessionSnapshot: (sessionId: string) => {
      if (deps.toolsEnabled())
        sessionDiffSnapshots.set(
          sessionId,
          captureWorkspaceDiffSnapshot(deps.canonicalWorkspace, diffAllowed, text => deps.redactor.text(text)),
        );
    },
    ensureTurnSnapshot: (sessionId: string, stored: SessionRecord | undefined) => {
      if (deps.toolsEnabled() && !sessionDiffSnapshots.has(sessionId) && !stored?.messages.length)
        sessionDiffSnapshots.set(
          sessionId,
          captureWorkspaceDiffSnapshot(deps.canonicalWorkspace, diffAllowed, text => deps.redactor.text(text)),
        );
    },
    persistTurnSnapshot: (checkpoint: string, sessionId: string) => {
      const snapshot = sessionDiffSnapshots.get(sessionId);
      if (snapshot && !deps.checkpointStore.workspaceDiffSnapshot(sessionId, deps.canonicalWorkspace)) {
        deps.checkpointStore.saveWorkspaceDiffSnapshot(checkpoint, snapshot);
      }
      if (snapshot) sessionDiffSnapshots.delete(sessionId);
    },
    restoreSavedSnapshot: (sessionId: string) => {
      const saved = deps.checkpointStore.workspaceDiffSnapshot(sessionId, deps.canonicalWorkspace);
      if (saved) sessionDiffSnapshots.set(sessionId, saved);
    },
    deleteSessionDiff: (sessionId: string) => {
      sessionDiffSnapshots.delete(sessionId);
      for (const key of [...diffReports.keys()]) {
        if (key.startsWith(`${sessionId}:`)) diffReports.delete(key);
      }
    },
  };
}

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

function conversationsCopyPrefix(
  conversations: SqliteConversations,
  nextId: string,
  fromId: string,
  prefix: Message[],
): void {
  conversations.copyContextPrefix(nextId, fromId, prefix);
}
