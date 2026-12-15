import type {Database} from 'bun:sqlite';
import {
  FutrynError,
  type CheckpointRecord,
  type LessonLearnedEvent,
  type Message,
  type SessionRecord,
  type Selection,
  type UndoInput,
  type UndoPreview,
  type UndoRedoOutcome,
} from '@cosmew/contracts';
import type {CheckpointStore, RedoSnapshot, SqliteConversations} from '@cosmew/persistence';
import type {CheckpointRestore, ToolDispatcher} from '@cosmew/tools';
import {isSecretFile} from '@cosmew/security';

interface HistoryPorts {
  db: Database;
  workspace: string;
  checkpoints: CheckpointStore;
  conversations: SqliteConversations;
  dispatcher(): ToolDispatcher;
  filesEnabled(): boolean;
  restore(
    id: string,
    request: CheckpointRestore,
    signal?: AbortSignal,
  ): ReturnType<ToolDispatcher['invokeCheckpointRestore']>;
  assertIdle(sessionId: string): void;
  validateSelection(selection: Selection): void;
  onUndo?(session: SessionRecord, userRevision: number, checkpoint: string): LessonLearnedEvent | undefined;
}

const failure = (code: string, message: string): UndoRedoOutcome => ({restored: false, code, message});
const nothingToUndo = () => failure('NOTHING_TO_UNDO', 'Nothing to undo yet.');
const filesChanged = () => failure('FILES_CHANGED', "Can't redo: files changed since the undo.");

function storedHistory(session: SessionRecord) {
  return session.messages.filter(message => message.state === 'committed');
}

function matchesPrompt(message: Message | undefined, checkpoint: CheckpointRecord): boolean {
  return message?.role === 'user' && message.content.startsWith(checkpoint.prompt);
}

export function oneStepHistory(ports: HistoryPorts) {
  const {db, workspace, checkpoints, conversations} = ports;
  function candidate(sessionId: string) {
    const target = checkpoints.undoTarget(sessionId, workspace, checkpoint => {
      const session = conversations.get(checkpoint.sessionId);
      if (!session) return false;
      const message = storedHistory(session)[checkpoint.conversationIndex];
      if (!message || !matchesPrompt(message, checkpoint)) return false;
      return (
        session.recovery?.turns.some(turn => turn.userRevision === message.revision && turn.state === 'completed') ===
        true
      );
    });
    if (!target || target.startRevision !== undefined || target.untrackedEffects) return target;
    const owner = conversations.get(target.sessionId);
    const message = owner && storedHistory(owner)[target.conversationIndex];
    const turn = owner?.recovery?.turns.find(turn => turn.userRevision === message?.revision);
    const untrackedEffects = turn?.events.some(
      ({data}) =>
        data.type === 'tool.result' &&
        data.result.status !== 'denied' &&
        (/^(?:exec_command|write_stdin|agent|agent_message)$/.test(data.result.name) ||
          data.result.name.startsWith('mcp__')),
    );
    return {...target, untrackedEffects};
  }

  function preview(target: NonNullable<ReturnType<typeof candidate>>): UndoPreview {
    let restorable: string[] | undefined;
    if (!target.untrackedEffects && target.restorable) {
      if (!target.changes.length) restorable = [];
      else if (ports.filesEnabled())
        restorable = ports
          .dispatcher()
          .previewCheckpointRestore(target.changes, inverse => checkpoints.acceptsRedo(inverse));
    }
    return {
      checkpointId: target.id,
      files: restorable ?? target.fileChanges.map(file => file.path),
      canRestoreFiles: restorable !== undefined,
    };
  }

  function lookup(sessionId: string): SessionRecord {
    const record = conversations.get(sessionId);
    if (!record) throw new FutrynError('NOT_FOUND');
    return record;
  }
  function stillAt(record: SessionRecord): boolean {
    return conversations.get(record.id)?.revision === record.revision;
  }
  function redoPositionMatches(snapshot: RedoSnapshot): boolean {
    return (
      conversations.get(snapshot.sourceSessionId)?.revision === snapshot.sourceRevision &&
      conversations.get(snapshot.targetSessionId)?.revision === snapshot.targetRevision
    );
  }
  return {
    preview(sessionId: string): UndoPreview | null {
      ports.assertIdle(sessionId);
      const target = candidate(sessionId);
      return target ? preview(target) : null;
    },
    async undo(sessionId: string, input: UndoInput, signal?: AbortSignal): Promise<UndoRedoOutcome> {
      ports.assertIdle(sessionId);
      signal?.throwIfAborted();
      const target = candidate(sessionId);
      if (!target) return nothingToUndo();
      if (input.checkpointId && target.id !== input.checkpointId)
        return failure('HISTORY_CHANGED', 'The conversation changed. Open /undo again.');
      const scope = input.scope ?? 'both';
      if (scope === 'both' && target.changes.some(change => change.unrestorable || isSecretFile(change.path)))
        return failure(
          'FILES_UNAVAILABLE',
          'Secret files cannot be restored because checkpoints omit their contents. Undo the conversation only.',
        );
      if (scope === 'both' && !preview(target).canRestoreFiles)
        return failure('FILES_UNAVAILABLE', 'Some file changes can’t be restored. Undo the conversation only.');

      const current = lookup(sessionId);
      ports.validateSelection(current.selection);
      const owner = current.id === target.sessionId ? current : lookup(target.sessionId);
      const history = storedHistory(owner);
      const prompt =
        target.startRevision === undefined
          ? history[target.conversationIndex]
          : history.find(m => m.revision > target.startRevision! && matchesPrompt(m, target));
      const draft = matchesPrompt(prompt, target) ? prompt!.content : target.prompt;
      const messages =
        target.messages.length === target.conversationIndex
          ? target.messages
          : target.startRevision === undefined
            ? history.slice(0, target.conversationIndex)
            : history.filter(message => message.revision <= target.startRevision!);
      let intent: string | undefined;
      let next: string | undefined;
      const persist = (changes: CheckpointRestore['changes']) => {
        if (signal?.aborted || !stillAt(current) || !stillAt(owner) || !checkpoints.acceptsRedo(changes)) return false;
        ports.validateSelection(current.selection);
        intent = checkpoints.stageUndo(workspace, {
          checkpointId: target.id,
          sourceSessionId: sessionId,
          sourceRevision: current.revision,
          changes,
        });
        return true;
      };
      const publish = () => {
        try {
          next = db
            .transaction(() => {
              if (!stillAt(current) || !stillAt(owner)) throw new FutrynError('POLICY');
              const fork = conversations.create(current.selection);
              conversations.bindWorkspace(fork, workspace);
              const revision = conversations.copyContextPrefix(fork, owner.id, messages);
              checkpoints.recordRewind(target.id, sessionId, fork, 'undo:' + scope);
              checkpoints.publishUndo(intent!, fork, revision);
              return fork;
            })
            .immediate();
        } catch (error) {
          checkpoints.abandonRestore(intent!);
          throw error;
        }
      };
      if (scope === 'conversation' || target.changes.length === 0) {
        if (!persist([])) return failure('HISTORY_CHANGED', 'The conversation changed. Open /undo again.');
        publish();
      } else {
        const result = await ports.restore(
          target.id,
          {
            changes: target.changes,
            trustedRootsOnly: true,
            beforeWrite: persist,
            afterWrite: output => {
              if (!intent) return;
              if (output.status === 'ok') publish();
              else if (output.code === 'PARTIAL_APPLY') checkpoints.abandonRestore(intent);
              else checkpoints.dropRedo(intent);
            },
          },
          signal,
        );
        if (!next)
          return failure(
            result.code ?? 'RESTORE_FAILED',
            result.code === 'CHECKPOINT_CONFLICT'
              ? 'The files changed. Open /undo again to review your options.'
              : result.code === 'PARTIAL_APPLY'
                ? 'Undo stopped after restoring some files. The conversation is unchanged.'
                : 'Undo could not restore files. Check permissions or try conversation-only undo.',
          );
      }
      const learnedLesson = prompt && ports.onUndo?.(owner, prompt.revision, target.id);
      return {restored: true, sessionId: next, draft, ...(learnedLesson ? {learnedLesson} : {})};
    },
    async redo(sessionId: string, signal?: AbortSignal): Promise<UndoRedoOutcome> {
      ports.assertIdle(sessionId);
      signal?.throwIfAborted();
      const snapshot = checkpoints.redoSnapshot(workspace, sessionId);
      if (!snapshot)
        return checkpoints.redoInvalidated(workspace, sessionId)
          ? filesChanged()
          : failure('NOTHING_TO_REDO', 'Nothing to redo. Redo is available until you start a new turn.');
      if (!redoPositionMatches(snapshot)) return failure('HISTORY_CHANGED', "Can't redo: the conversation changed.");
      if (!checkpoints.acceptsRedo(snapshot.changes))
        return failure('FILES_UNAVAILABLE', "Can't redo: the saved file changes are no longer available.");
      ports.validateSelection(lookup(snapshot.sourceSessionId).selection);
      let staged = false;
      let restored = false;
      const persist = () => {
        if (signal?.aborted || !redoPositionMatches(snapshot)) return false;
        ports.validateSelection(lookup(snapshot.sourceSessionId).selection);
        staged = checkpoints.stageRedo(workspace, sessionId, snapshot.id);
        return staged;
      };
      const publish = () => {
        try {
          db.transaction(() => {
            checkpoints.recordRewind(snapshot.checkpointId, sessionId, snapshot.sourceSessionId, 'redo');
            checkpoints.dropRedo(snapshot.id);
          }).immediate();
          restored = true;
        } catch (error) {
          checkpoints.abandonRestore(snapshot.id);
          throw error;
        }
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
              else if (output.code === 'PARTIAL_APPLY') checkpoints.abandonRestore(snapshot.id);
              else checkpoints.releaseRedo(snapshot.id);
            },
          },
          signal,
        );
        if (!restored) {
          if (['CHECKPOINT_CONFLICT', 'STALE_CONTENT', 'UNSAFE_PATH'].includes(result.code ?? ''))
            return filesChanged();
          return failure(
            result.code ?? 'RESTORE_FAILED',
            result.code === 'PARTIAL_APPLY'
              ? 'Redo stopped after restoring some files. The conversation is unchanged.'
              : 'Redo could not restore files. Check workspace permissions.',
          );
        }
      }
      return {restored: true, sessionId: snapshot.sourceSessionId};
    },
  };
}
