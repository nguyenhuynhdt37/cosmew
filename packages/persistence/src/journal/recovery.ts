import type {Database} from 'bun:sqlite';
import {
  FutrynError,
  activeTaskCheckpointSchema,
  contextSnapshotSchema,
  executionEventDataSchema,
  turnStateSchema,
  type ConversationEvent,
  type DurableTurn,
  type RecoveredConversation,
  type StoredMessage,
} from '@cosmew/contracts';
import {groupEvents, reconstructConversation, type EventRow, type TurnRow} from './reconstruction';
import {
  JOURNAL_OWNER,
  cloneRecovered,
  isProcessAlive,
  legacySignature,
  readDbVersion,
  type SharedDbRevisions,
} from './revisions';

const MAX_JOURNAL_CACHE_ENTRIES = 64;

export interface JournalCacheEntry {
  lastSeq: number;
  rows: TurnRow[];
  turns: DurableTurn[];
  legacySignature: string;
  recovered: RecoveredConversation;
  dbVersion: string;
  hasLiveForeignOwner: boolean;
}

export interface JournalReadResult {
  recovered: RecoveredConversation;
  rows: TurnRow[];
  turns: DurableTurn[];
  lastSeq: number;
  hasLiveForeignOwner: boolean;
  dbVersion: string;
}

export type JournalInTransactionRecovery =
  | {needsAbandon: true}
  | {
      needsAbandon: false;
      recovered: RecoveredConversation;
      hasLiveForeignOwner: boolean;
      cacheEntry?: JournalCacheEntry;
    };

export function hasDeadForeignOwner(rows: readonly TurnRow[]): boolean {
  return rows.some(
    row =>
      (row.state === 'pending' || row.state === 'running') &&
      row.owner !== JOURNAL_OWNER &&
      !isProcessAlive(row.owner_pid),
  );
}

export function setJournalCache(cache: Map<string, JournalCacheEntry>, id: string, entry: JournalCacheEntry): void {
  if (cache.has(id)) cache.delete(id);
  else if (cache.size >= MAX_JOURNAL_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(id, entry);
}

export function readOnlyRecover(
  db: Database,
  shared: SharedDbRevisions,
  id: string,
  legacy: StoredMessage[],
  cached: JournalCacheEntry | undefined,
): {needsAbandon: true} | {needsAbandon: false; result: JournalReadResult} {
  const rows = db
    .query('SELECT * FROM execution_turns WHERE conversation=? ORDER BY user_revision')
    .all(id) as TurnRow[];

  if (hasDeadForeignOwner(rows)) return {needsAbandon: true};

  let turns: DurableTurn[];
  let lastSeq: number;
  const canExtend =
    cached !== undefined &&
    rows.length >= cached.rows.length &&
    cached.rows.every((prev, i) => rows[i]!.id === prev.id && rows[i]!.user_revision === prev.user_revision);

  if (canExtend) {
    const stats = db
      .query('SELECT COUNT(*) AS count, COALESCE(MAX(seq),0) AS maxSeq FROM conversation_events WHERE conversation=?')
      .get(id) as {count: number; maxSeq: number};
    if (stats.count >= cached.lastSeq && stats.maxSeq === stats.count) {
      const delta =
        stats.maxSeq > cached.lastSeq
          ? (db
              .query('SELECT seq,turn_id,at,data FROM conversation_events WHERE conversation=? AND seq>? ORDER BY seq')
              .all(id, cached.lastSeq) as EventRow[])
          : [];
      if (delta.length === stats.maxSeq - cached.lastSeq) {
        turns = rows.map((row, index) => ({
          id: row.id,
          userRevision: row.user_revision,
          state: turnStateSchema.parse(row.state),
          events: index < cached.turns.length ? [...cached.turns[index]!.events] : [],
        }));
        const byId = new Map(turns.map(turn => [turn.id, turn]));
        let expectedSeq = cached.lastSeq + 1;
        for (const record of delta) {
          const turn = byId.get(record.turn_id);
          if (record.seq !== expectedSeq++ || !turn) throw new FutrynError('STORAGE');
          const event: ConversationEvent = {
            seq: record.seq,
            turnId: record.turn_id,
            at: record.at,
            data: executionEventDataSchema.parse(JSON.parse(record.data)),
          };
          turn.events.push(event);
        }
        lastSeq = stats.maxSeq;
      } else {
        const records = db
          .query('SELECT seq,turn_id,at,data FROM conversation_events WHERE conversation=? ORDER BY seq')
          .all(id) as EventRow[];
        turns = groupEvents(rows, records);
        lastSeq = records.at(-1)?.seq ?? 0;
      }
    } else {
      const records = db
        .query('SELECT seq,turn_id,at,data FROM conversation_events WHERE conversation=? ORDER BY seq')
        .all(id) as EventRow[];
      turns = groupEvents(rows, records);
      lastSeq = records.at(-1)?.seq ?? 0;
    }
  } else {
    const records = db
      .query('SELECT seq,turn_id,at,data FROM conversation_events WHERE conversation=? ORDER BY seq')
      .all(id) as EventRow[];
    turns = groupEvents(rows, records);
    lastSeq = records.at(-1)?.seq ?? 0;
  }

  const {messages, pendingInput, messageSources} = reconstructConversation(
    rows,
    turns,
    legacy,
    new Set(
      (db.query('SELECT id FROM input_retractions WHERE conversation=?').all(id) as {id: string}[]).map(row => row.id),
    ),
  );
  const saved = db.query('SELECT task,context FROM conversation_checkpoints WHERE conversation=?').get(id) as {
    task: string | null;
    context: string | null;
  } | null;

  const recovered: RecoveredConversation = {
    messages,
    turns,
    ...(messageSources.length ? {messageSources} : {}),
    ...(pendingInput.size ? {pendingInput: [...pendingInput].map(([steerId, message]) => ({steerId, message}))} : {}),
    ...(saved?.task ? {task: activeTaskCheckpointSchema.parse(JSON.parse(saved.task))} : {}),
    ...(saved?.context ? {compaction: contextSnapshotSchema.parse(JSON.parse(saved.context))} : {}),
  };
  const hasLiveForeignOwner = rows.some(
    row => (row.state === 'pending' || row.state === 'running') && row.owner !== JOURNAL_OWNER,
  );
  return {
    needsAbandon: false,
    result: {recovered, rows, turns, lastSeq, hasLiveForeignOwner, dbVersion: readDbVersion(db, shared, id)},
  };
}

/**
 * Lượt khôi phục chỉ đọc thiết kế để chạy trong deferred read transaction của caller.
 * Không bao giờ lấy write lock; trả về `{needsAbandon: true}` nếu cần dọn chủ sở hữu ngoài
 * đã chết trong một immediate write transaction riêng trước.
 */
export function recoverInCurrentTransaction(
  db: Database,
  shared: SharedDbRevisions,
  cache: Map<string, JournalCacheEntry>,
  id: string,
  legacy: StoredMessage[],
): JournalInTransactionRecovery {
  try {
    const sig = legacySignature(legacy);
    const cached = cache.get(id);
    const version = readDbVersion(db, shared, id);
    if (cached && !cached.hasLiveForeignOwner && cached.dbVersion === version && cached.legacySignature === sig) {
      return {needsAbandon: false, recovered: cloneRecovered(cached.recovered), hasLiveForeignOwner: false};
    }
    const pass = readOnlyRecover(db, shared, id, legacy, cached);
    if (pass.needsAbandon) return {needsAbandon: true};
    return {
      needsAbandon: false,
      recovered: pass.result.recovered,
      hasLiveForeignOwner: pass.result.hasLiveForeignOwner,
      cacheEntry: {
        lastSeq: pass.result.lastSeq,
        rows: pass.result.rows,
        turns: pass.result.turns,
        legacySignature: sig,
        recovered: pass.result.recovered,
        dbVersion: pass.result.dbVersion,
        hasLiveForeignOwner: pass.result.hasLiveForeignOwner,
      },
    };
  } catch {
    cache.delete(id);
    throw new FutrynError('STORAGE');
  }
}

export function recoverJournal(params: {
  db: Database;
  shared: SharedDbRevisions;
  cache: Map<string, JournalCacheEntry>;
  id: string;
  legacy: StoredMessage[];
  abandonDead: (id: string) => boolean;
}): RecoveredConversation {
  const {db, shared, cache, id, legacy, abandonDead} = params;
  try {
    const sig = legacySignature(legacy);
    const cached = cache.get(id);
    const versionBefore = readDbVersion(db, shared, id);
    if (cached && !cached.hasLiveForeignOwner && cached.dbVersion === versionBefore && cached.legacySignature === sig) {
      return cloneRecovered(cached.recovered);
    }

    if (db.inTransaction) {
      let pass = readOnlyRecover(db, shared, id, legacy, cached);
      if (pass.needsAbandon) {
        abandonDead(id);
        pass = readOnlyRecover(db, shared, id, legacy, undefined);
        if (pass.needsAbandon) throw new FutrynError('STORAGE');
      }
      return cloneRecovered(pass.result.recovered);
    }

    // Đọc trước: deferred read transaction không lấy write lock khi không có chủ sở hữu ngoài đã chết.
    const readPass = db.transaction(() => readOnlyRecover(db, shared, id, legacy, cached))();
    const result = readPass.needsAbandon
      ? db
          .transaction(() => {
            // Kiểm tra lại bên trong write transaction trước khi hủy bỏ bất kỳ turn ngoài nào.
            abandonDead(id);
            const after = readOnlyRecover(db, shared, id, legacy, undefined);
            if (after.needsAbandon) throw new FutrynError('STORAGE');
            return after.result;
          })
          .immediate()
      : readPass.result;

    setJournalCache(cache, id, {
      lastSeq: result.lastSeq,
      rows: result.rows,
      turns: result.turns,
      legacySignature: sig,
      recovered: result.recovered,
      dbVersion: result.dbVersion,
      hasLiveForeignOwner: result.hasLiveForeignOwner,
    });
    return cloneRecovered(result.recovered);
  } catch {
    cache.delete(id);
    throw new FutrynError('STORAGE');
  }
}
