import type {Database} from 'bun:sqlite';
import {
  FutrynError,
  type CheckpointRecord,
  type LessonLearnedEvent,
  type Message,
  type Selection,
  type SessionRecord,
  type UndoPreview,
  type UndoRedoOutcome,
} from '@cosmew/contracts';
import type {CheckpointStore, RedoSnapshot, SqliteConversations} from '@cosmew/persistence';
import type {CheckpointRestore, ToolDispatcher} from '@cosmew/tools';

export interface HistoryPorts {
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

export const failure = (code: string, message: string): UndoRedoOutcome => ({restored: false, code, message});
export const nothingToUndo = () => failure('NOTHING_TO_UNDO', 'Nothing to undo yet.');
export const filesChanged = () => failure('FILES_CHANGED', "Can't redo: files changed since the undo.");

export function storedHistory(session: SessionRecord) {
  return session.messages.filter(message => message.state === 'committed');
}

export function matchesPrompt(message: Message | undefined, checkpoint: CheckpointRecord): boolean {
  return message?.role === 'user' && message.content.startsWith(checkpoint.prompt);
}

export function lookupSession(conversations: SqliteConversations, sessionId: string): SessionRecord {
  const record = conversations.get(sessionId);
  if (!record) throw new FutrynError('NOT_FOUND');
  return record;
}

export function stillAtRevision(conversations: SqliteConversations, record: SessionRecord): boolean {
  return conversations.get(record.id)?.revision === record.revision;
}

export function redoPositionMatches(conversations: SqliteConversations, snapshot: RedoSnapshot): boolean {
  return (
    conversations.get(snapshot.sourceSessionId)?.revision === snapshot.sourceRevision &&
    conversations.get(snapshot.targetSessionId)?.revision === snapshot.targetRevision
  );
}

export function findUndoCandidate(ports: HistoryPorts, sessionId: string) {
  const {workspace, checkpoints, conversations} = ports;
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
  const turn = owner?.recovery?.turns.find(entry => entry.userRevision === message?.revision);
  const untrackedEffects = turn?.events.some(
    ({data}) =>
      data.type === 'tool.result' &&
      data.result.status !== 'denied' &&
      (/^(?:exec_command|write_stdin|agent|agent_message)$/.test(data.result.name) ||
        data.result.name.startsWith('mcp__')),
  );
  return {...target, untrackedEffects};
}

export type UndoCandidate = NonNullable<ReturnType<typeof findUndoCandidate>>;

export function buildUndoPreview(ports: HistoryPorts, target: UndoCandidate): UndoPreview {
  let restorable: string[] | undefined;
  if (!target.untrackedEffects && target.restorable) {
    if (!target.changes.length) restorable = [];
    else if (ports.filesEnabled()) {
      restorable = ports
        .dispatcher()
        .previewCheckpointRestore(target.changes, inverse => ports.checkpoints.acceptsRedo(inverse));
    }
  }
  return {
    checkpointId: target.id,
    files: restorable ?? target.fileChanges.map(file => file.path),
    canRestoreFiles: restorable !== undefined,
  };
}
