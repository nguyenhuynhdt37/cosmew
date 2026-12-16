import type {Database} from 'bun:sqlite';
import {FutrynError, type CheckpointFile, type CheckpointRecord} from '@cosmew/contracts';
import {isProcessAlive} from '../journal/revisions';
import {
  MAX_CHECKPOINTS,
  MAX_CHECKPOINT_BYTES,
  MAX_SESSION_BYTES,
  getCheckpointRecord,
  hasCheckpointSecret,
  listCheckpointRecords,
  type CheckpointContext,
  type RedoPayload,
  type RedoRow,
  type RedoSnapshot,
  type TurnCheckpoint,
} from './types';

function redoHead(db: Database, workspace: string): RedoRow | null {
  return db
    .query(
      "SELECT id,target_session_id,state,data,json_extract(data,'$.ownerPid') AS owner_pid FROM redo_snapshots WHERE workspace=? ORDER BY rowid DESC LIMIT 1",
    )
    .get(workspace) as RedoRow | null;
}

function assertNoLiveTurn(db: Database, workspace: string): void {
  const rows = db
    .query(
      `SELECT DISTINCT t.owner_pid FROM execution_turns t JOIN conversations c ON c.id=t.conversation
     WHERE c.workspace=? AND t.state IN ('pending','running')`,
    )
    .all(workspace) as {owner_pid: number}[];
  if (rows.some(row => isProcessAlive(row.owner_pid))) throw new FutrynError('POLICY');
}

function clearSnapshotRows(db: Database, workspace: string): void {
  db.query('DELETE FROM redo_snapshots WHERE workspace=?').run(workspace);
}

/** Nhánh fork chỉ kế thừa các checkpoint trước turn đã tạo ra nó. */
export function findUndoTarget(
  db: Database,
  sessionId: string,
  workspace: string,
  completedLegacy: (record: TurnCheckpoint) => boolean,
): TurnCheckpoint | undefined {
  const branches: TurnCheckpoint[][] = [];
  const seen = new Set<string>();
  let before: string | undefined;
  while (!seen.has(sessionId)) {
    seen.add(sessionId);
    const records = listCheckpointRecords(db, sessionId, workspace);
    const cutoff = before ? records.findIndex(record => record.id === before) : records.length;
    const lastAtRevision = new Map(records.map(record => [record.startRevision, record.id]));
    branches.push(
      records.slice(0, Math.max(0, cutoff)).map(record => {
        if (
          record.completed !== false ||
          record.startRevision === undefined ||
          lastAtRevision.get(record.startRevision) !== record.id
        )
          return record;
        const completed = db
          .query("SELECT 1 FROM execution_turns WHERE conversation=? AND user_revision=? AND state='completed'")
          .get(record.sessionId, record.startRevision + 1);
        return completed ? {...record, completed: true} : record;
      }),
    );
    const fork = db
      .query(
        'SELECT checkpoint_id FROM rewind_events WHERE target_session_id=? AND scope LIKE ? ORDER BY position DESC LIMIT 1',
      )
      .get(sessionId, 'undo:%') as {checkpoint_id: string} | null;
    const anchor = fork && getCheckpointRecord(db, fork.checkpoint_id);
    if (!anchor || anchor.workspace !== workspace) break;
    sessionId = anchor.sessionId;
    before = anchor.id;
  }
  const candidates = branches.reverse().flat();
  const index = candidates.findLastIndex(record => record.completed ?? completedLegacy(record));
  if (index < 0) return undefined;
  const target = candidates[index]!;
  const untrackedEffects =
    target.untrackedEffects ||
    candidates.slice(index + 1).some(record => record.files > 0 || !record.restorable || record.untrackedEffects);
  return {...target, untrackedEffects};
}

export function acceptsRedoChanges(ctx: CheckpointContext, changes: CheckpointFile[]): boolean {
  return (
    changes.every(change => !change.unrestorable && change.before !== undefined) &&
    !hasCheckpointSecret(ctx.redact, changes) &&
    Buffer.byteLength(JSON.stringify(changes)) <= MAX_CHECKPOINT_BYTES - 1024
  );
}

/** Các tiến trình dùng chung cơ sở dữ liệu workspace riêng tư này phải chờ quá trình khôi phục đang chạy xong. */
export function assertNoLiveRestore(db: Database, workspace: string): void {
  const head = redoHead(db, workspace);
  if (
    (head?.state === 'undoing' || head?.state === 'redoing') &&
    head.owner_pid !== null &&
    isProcessAlive(head.owner_pid)
  )
    throw new FutrynError('POLICY');
}

export function clearRedoSnapshots(db: Database, workspace: string): void {
  db.transaction(() => {
    assertNoLiveRestore(db, workspace);
    db.query('DELETE FROM redo_snapshots WHERE workspace=?').run(workspace);
  }).immediate();
}

export function invalidateRedoSnapshots(db: Database, workspace: string): void {
  db.transaction(() => {
    assertNoLiveRestore(db, workspace);
    const head = redoHead(db, workspace);
    if (!head || head.state === 'invalidated') return;
    if (head.state !== 'ready') {
      clearSnapshotRows(db, workspace);
      return;
    }
    db.query("UPDATE redo_snapshots SET state='invalidated',data='{}' WHERE id=?").run(head.id);
    db.query('DELETE FROM redo_snapshots WHERE workspace=? AND id<>?').run(workspace, head.id);
  }).immediate();
}

export function isRedoInvalidated(db: Database, workspace: string, sessionId: string): boolean {
  const head = redoHead(db, workspace);
  return head?.state === 'invalidated' && head.target_session_id === sessionId;
}

export function readRedoSnapshot(db: Database, workspace: string, sessionId: string): RedoSnapshot | undefined {
  const row = redoHead(db, workspace);
  if (row?.state !== 'ready' || row.target_session_id !== sessionId) return;
  const data = JSON.parse(row.data) as RedoPayload;
  return {...data, targetRevision: data.targetRevision!, id: row.id, targetSessionId: sessionId};
}

/** Lưu bền vững các preimage nghịch đảo trước khi khôi phục bất kỳ tệp nào. Ý định dở dang không bao giờ được phát lại. */
export function stageUndoSnapshot(ctx: CheckpointContext, workspace: string, payload: RedoPayload): string {
  if (!acceptsRedoChanges(ctx, payload.changes)) throw new FutrynError('STORAGE');
  const data = JSON.stringify({...payload, ownerPid: process.pid});
  if (Buffer.byteLength(data) > MAX_CHECKPOINT_BYTES) throw new FutrynError('STORAGE');
  const id = crypto.randomUUID();
  ctx.db
    .transaction(() => {
      assertNoLiveRestore(ctx.db, workspace);
      assertNoLiveTurn(ctx.db, workspace);
      const head = redoHead(ctx.db, workspace);
      if (head?.state !== 'ready' || head.target_session_id !== payload.sourceSessionId)
        clearSnapshotRows(ctx.db, workspace);
      ctx.db
        .query("INSERT INTO redo_snapshots (id,workspace,state,data) VALUES (?,?,'undoing',?)")
        .run(id, workspace, data);
      const rows = ctx.db
        .query(
          'SELECT id,length(CAST(data AS BLOB)) AS bytes FROM redo_snapshots WHERE workspace=? ORDER BY rowid DESC',
        )
        .all(workspace) as {id: string; bytes: number}[];
      let bytes = 0;
      rows.forEach((row, index) => {
        bytes += row.bytes;
        if (index >= MAX_CHECKPOINTS || bytes > MAX_SESSION_BYTES) dropRedoSnapshot(ctx.db, row.id);
      });
    })
    .immediate();
  return id;
}

export function publishUndoSnapshot(db: Database, id: string, sessionId: string, revision: number): void {
  const {changes} = db
    .query(
      "UPDATE redo_snapshots SET state='ready',target_session_id=?,data=json_set(json_remove(data,'$.ownerPid'),'$.targetRevision',?) WHERE id=? AND state='undoing'",
    )
    .run(sessionId, revision, id);
  if (changes !== 1) throw new FutrynError('STORAGE');
}

export function stageRedoSnapshot(db: Database, workspace: string, sessionId: string, id: string): boolean {
  return db
    .transaction(() => {
      assertNoLiveTurn(db, workspace);
      const head = redoHead(db, workspace);
      if (head?.id !== id || head.state !== 'ready' || head.target_session_id !== sessionId) return false;
      db.query("UPDATE redo_snapshots SET state='redoing',data=json_set(data,'$.ownerPid',?) WHERE id=?").run(
        process.pid,
        id,
      );
      return true;
    })
    .immediate();
}

export function dropRedoSnapshot(db: Database, id: string): void {
  db.query('DELETE FROM redo_snapshots WHERE id=?').run(id);
}

export function abandonRestoreSnapshot(db: Database, id: string): void {
  db.query("UPDATE redo_snapshots SET data='{}' WHERE id=? AND state IN ('undoing','redoing')").run(id);
}

export function releaseRedoSnapshot(db: Database, id: string): void {
  db.query(
    "UPDATE redo_snapshots SET state='ready',data=json_remove(data,'$.ownerPid') WHERE id=? AND state='redoing'",
  ).run(id);
}

/** Hoàn tác checkpoint này và mọi turn sau đó của cùng session, đối chiếu với trạng thái hậu mới nhất. */
export function buildRestoration(db: Database, id: string, sessionId: string, workspace: string): CheckpointRecord {
  const records = listCheckpointRecords(db, sessionId, workspace);
  const index = records.findIndex(r => r.id === id);
  if (index < 0) throw new FutrynError('NOT_FOUND');
  const target = records[index]!;
  const changes = new Map<string, CheckpointFile>();
  for (const record of records.slice(index)) {
    if (!record.restorable) throw new FutrynError('POLICY');
    for (const change of record.changes) {
      const previous = changes.get(change.path);
      if (previous) {
        if (change.unrestorable) {
          previous.unrestorable = change.unrestorable;
          delete previous.before;
        }
        previous.afterHash = change.afterHash;
        previous.afterMode = change.afterMode;
      } else changes.set(change.path, {...change});
    }
  }
  return {...target, changes: [...changes.values()], files: changes.size};
}
