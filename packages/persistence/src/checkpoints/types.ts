import type {Database} from 'bun:sqlite';
import type {CheckpointFile, CheckpointRecord} from '@cosmew/contracts';

export const MAX_CHECKPOINT_BYTES = 16 * 1024 * 1024;
export const MAX_SESSION_BYTES = 64 * 1024 * 1024;
export const MAX_CHECKPOINTS = 100;

export type TurnCheckpoint = CheckpointRecord & {
  startRevision?: number;
  completed?: boolean;
  untrackedEffects?: boolean;
};

export interface RedoSnapshot {
  id: string;
  checkpointId: string;
  sourceSessionId: string;
  sourceRevision: number;
  targetSessionId: string;
  targetRevision: number;
  changes: CheckpointFile[];
}

export type RedoPayload = Pick<RedoSnapshot, 'checkpointId' | 'sourceSessionId' | 'sourceRevision' | 'changes'> & {
  targetRevision?: number;
  ownerPid?: number;
};

export type RedoRow = {
  id: string;
  target_session_id: string | null;
  state: string;
  data: string;
  owner_pid: number | null;
};

export interface CheckpointContext {
  readonly db: Database;
  readonly redact: (text: string) => string;
}

export function hasCheckpointSecret(redact: (text: string) => string, value: unknown): boolean {
  if (typeof value === 'string') return redact(value) !== value;
  if (Array.isArray(value)) return value.some(item => hasCheckpointSecret(redact, item));
  return !!value && typeof value === 'object' && Object.values(value).some(item => hasCheckpointSecret(redact, item));
}

export function getCheckpointRecord(db: Database, id: string): TurnCheckpoint | undefined {
  const row = db.query('SELECT data FROM turn_checkpoints WHERE id=?').get(id) as {data: string} | null;
  return row ? (JSON.parse(row.data) as TurnCheckpoint) : undefined;
}

export function listCheckpointRecords(db: Database, sessionId: string, workspace: string): TurnCheckpoint[] {
  return (
    db
      .query('SELECT data FROM turn_checkpoints WHERE session_id=? AND workspace=? ORDER BY rowid')
      .all(sessionId, workspace) as {data: string}[]
  ).map(row => JSON.parse(row.data) as TurnCheckpoint);
}
