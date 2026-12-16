import {CosmewError, type RewindOutcome, type RewindScope} from '@cosmew/contracts';
import {learnFromUndo} from '@cosmew/core';
import type {CheckpointRestore} from '@cosmew/tools';
import {createWorkspaceDiffTracker, readAllowedWithoutApproval, type WorkspaceDiffTracker} from './diff-tracker';
import {oneStepHistory} from './one-step-history';
import {executeRewindCheckpoint, type HistoryControllerDeps} from './rewind-checkpoint';

export {createWorkspaceDiffTracker, readAllowedWithoutApproval, type WorkspaceDiffTracker};

export function createHistoryController(deps: HistoryControllerDeps) {
  const assertHistoryIdle = (sessionId: string) => {
    deps.assertSessionWorkspace(sessionId);
    if (deps.workspaceTurns.has(deps.canonicalWorkspace) || deps.hasRunningTasksOrSubagents(sessionId)) {
      throw new CosmewError('POLICY');
    }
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
        if (deps.lessonsEnabled() && session.recovery) {
          return learnFromUndo(deps.lessons(), session.id, session.recovery, userRevision, checkpoint);
        }
      } catch {
        // Lưu bài học kinh nghiệm theo cơ chế best-effort, kể cả sau khi thao tác hoàn tác đã được công bố.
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
    historyTransition(() =>
      executeRewindCheckpoint({deps, assertHistoryIdle, restoreFiles, sessionId, id, scope, signal, instructions}),
    );

  return {
    assertHistoryIdle,
    historyTransition,
    oneStep,
    rewindCheckpoint,
  };
}

export type HistoryController = ReturnType<typeof createHistoryController>;
