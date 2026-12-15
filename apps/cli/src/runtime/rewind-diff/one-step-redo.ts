import type {UndoRedoOutcome} from '@cosmew/contracts';
import type {RedoSnapshot} from '@cosmew/persistence';
import {failure, filesChanged, lookupSession, redoPositionMatches, type HistoryPorts} from './one-step-shared';

function publishRedoRecord(ports: HistoryPorts, sessionId: string, snapshot: RedoSnapshot): void {
  const {db, checkpoints} = ports;
  try {
    db.transaction(() => {
      checkpoints.recordRewind(snapshot.checkpointId, sessionId, snapshot.sourceSessionId, 'redo');
      checkpoints.dropRedo(snapshot.id);
    }).immediate();
  } catch (error) {
    checkpoints.abandonRestore(snapshot.id);
    throw error;
  }
}

function formatRedoRestoreFailure(code: string | undefined): UndoRedoOutcome {
  if (['CHECKPOINT_CONFLICT', 'STALE_CONTENT', 'UNSAFE_PATH'].includes(code ?? '')) {
    return filesChanged();
  }
  if (code === 'PARTIAL_APPLY') {
    return failure(code, 'Redo stopped after restoring some files. The conversation is unchanged.');
  }
  return failure(code ?? 'RESTORE_FAILED', 'Redo could not restore files. Check workspace permissions.');
}

export async function executeOneStepRedo(
  ports: HistoryPorts,
  sessionId: string,
  signal?: AbortSignal,
): Promise<UndoRedoOutcome> {
  ports.assertIdle(sessionId);
  signal?.throwIfAborted();
  const snapshot = ports.checkpoints.redoSnapshot(ports.workspace, sessionId);
  if (!snapshot) {
    return ports.checkpoints.redoInvalidated(ports.workspace, sessionId)
      ? filesChanged()
      : failure('NOTHING_TO_REDO', 'Nothing to redo. Redo is available until you start a new turn.');
  }
  if (!redoPositionMatches(ports.conversations, snapshot)) {
    return failure('HISTORY_CHANGED', "Can't redo: the conversation changed.");
  }
  if (!ports.checkpoints.acceptsRedo(snapshot.changes)) {
    return failure('FILES_UNAVAILABLE', "Can't redo: the saved file changes are no longer available.");
  }

  ports.validateSelection(lookupSession(ports.conversations, snapshot.sourceSessionId).selection);
  let staged = false;
  let restored = false;
  const persist = () => {
    if (signal?.aborted || !redoPositionMatches(ports.conversations, snapshot)) return false;
    ports.validateSelection(lookupSession(ports.conversations, snapshot.sourceSessionId).selection);
    staged = ports.checkpoints.stageRedo(ports.workspace, sessionId, snapshot.id);
    return staged;
  };
  const publish = () => {
    publishRedoRecord(ports, sessionId, snapshot);
    restored = true;
  };

  if (!snapshot.changes.length) {
    if (!persist()) return filesChanged();
    publish();
  } else {
    if (!ports.filesEnabled()) return failure('DENIED', 'Redo needs permission to restore files.');
    const result = await ports.restore(
      snapshot.id,
      {
        changes: snapshot.changes,
        trustedRootsOnly: true,
        beforeWrite: persist,
        afterWrite: output => {
          if (!staged) return;
          if (output.status === 'ok') publish();
          else if (output.code === 'PARTIAL_APPLY') ports.checkpoints.abandonRestore(snapshot.id);
          else ports.checkpoints.releaseRedo(snapshot.id);
        },
      },
      signal,
    );
    if (!restored) return formatRedoRestoreFailure(result.code);
  }

  return {restored: true, sessionId: snapshot.sourceSessionId};
}
