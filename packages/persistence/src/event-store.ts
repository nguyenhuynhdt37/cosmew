import {createHash} from 'node:crypto';
import type {Database, Statement} from 'bun:sqlite';
import {
  FutrynError,
  activeTaskCheckpointSchema,
  contextSnapshotSchema,
  executionEventDataSchema,
  turnStateSchema,
  type ActiveTaskCheckpoint,
  type ContextSnapshot,
  type ConversationEvent,
  type DurableTurn,
  type ExecutionEventData,
  type Message,
  type RecoveredConversation,
  type StoredMessage,
  type TurnState,
} from '@cosmew/contracts';
import {groupEvents, reconstructConversation, type EventRow, type TurnRow} from './journal-reconstruction';
const owner = crypto.randomUUID();
const MAX_JOURNAL_CACHE_ENTRIES = 64;
export interface SharedDbRevisions {
  revisions: Map<string, number>;
  listRevision: number;
}
const sharedDbRevisions = new WeakMap<Database, SharedDbRevisions>();
export function getSharedDbRevisions(db: Database): SharedDbRevisions {
  let state = sharedDbRevisions.get(db);
  if (!state) {
    state = {revisions: new Map(), listRevision: 0};
    sharedDbRevisions.set(db, state);
  }
  return state;
}
export const isProcessAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as {code?: string}).code !== 'ESRCH';
  }
};

export interface JournalCacheEntry {
  lastSeq: number;
  rows: TurnRow[];
  turns: DurableTurn[];
  legacySignature: string;
  recovered: RecoveredConversation;
  dbVersion: string;
  hasLiveForeignOwner: boolean;
}

interface JournalReadResult {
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

function hasDeadForeignOwner(rows: readonly TurnRow[]): boolean {
  return rows.some(
    row =>
      (row.state === 'pending' || row.state === 'running') && row.owner !== owner && !isProcessAlive(row.owner_pid),
  );
}

function legacySignature(legacy: StoredMessage[]): string {
  if (!legacy.length) return '0';
  const hash = createHash('sha256');
  hash.update(String(legacy.length));
  for (const message of legacy) {
    hash.update('\0');
    hash.update(String(message.revision));
    hash.update('\x1f');
    hash.update(message.role);
    hash.update('\x1f');
    hash.update(message.state);
    hash.update('\x1f');
    hash.update(String(message.content.length));
    hash.update('\x1f');
    hash.update(message.content);
    if (message.toolCallId !== undefined) {
      hash.update('\x1ftcid=');
      hash.update(message.toolCallId);
    }
    if (message.toolName !== undefined) {
      hash.update('\x1ftn=');
      hash.update(message.toolName);
    }
    if (message.toolCalls?.length) {
      hash.update('\x1ftcs=');
      hash.update(String(message.toolCalls.length));
      hash.update(':');
      hash.update(JSON.stringify(message.toolCalls));
    }
    if (message.reasoning !== undefined) {
      hash.update('\x1frs=');
      hash.update(String(message.reasoning.length));
      hash.update(':');
      hash.update(message.reasoning);
    }
    if (message.providerReplay !== undefined) {
      hash.update('\x1fpr=');
      hash.update(String(message.providerReplay.parts.length));
      hash.update(':');
      hash.update(JSON.stringify(message.providerReplay));
    }
    if (message.attachments?.length) {
      hash.update('\x1fatt=');
      hash.update(String(message.attachments.length));
      hash.update(':');
      hash.update(JSON.stringify(message.attachments));
    }
    if (message.inheritedContinuation !== undefined) {
      hash.update('\x1fic=');
      hash.update(JSON.stringify(message.inheritedContinuation));
    }
  }
  const last = legacy[legacy.length - 1]!;
  return `${legacy.length}:${last.revision}:${last.state}:${hash.digest('hex').slice(0, 16)}`;
}

function cloneRecovered(recovered: RecoveredConversation): RecoveredConversation {
  return {
    messages: [...recovered.messages],
    ...(recovered.messageSources ? {messageSources: structuredClone(recovered.messageSources)} : {}),
    turns: recovered.turns.map(turn => ({...turn, events: [...turn.events]})),
    ...(recovered.pendingInput ? {pendingInput: [...recovered.pendingInput]} : {}),
    ...(recovered.task ? {task: structuredClone(recovered.task)} : {}),
    ...(recovered.compaction
      ? {
          compaction: {
            ...recovered.compaction,
            retainedUserRequests: [...recovered.compaction.retainedUserRequests],
            ...(recovered.compaction.ledger ? {ledger: {...recovered.compaction.ledger}} : {}),
          },
        }
      : {}),
  };
}

/** SQLite owns ordered execution evidence. Reading it never invokes a tool or restores a grant. */
export class ExecutionJournal {
  private readonly cache = new Map<string, JournalCacheEntry>();
  private readonly shared: SharedDbRevisions;
  private readonly insertText: Statement<{seq: number}, [string, string, string, string, string]>;
  constructor(
    private readonly db: Database,
    private readonly redact: (value: string) => string,
  ) {
    this.shared = getSharedDbRevisions(db);
    // One SQLite statement owns the lock, owner check, sequence and insert.
    this.insertText = db.query(`INSERT INTO conversation_events (conversation,seq,turn_id,at,data)
      SELECT ?1, (SELECT COALESCE(MAX(seq),0)+1 FROM conversation_events WHERE conversation=?1), ?2, ?3, ?4
      WHERE EXISTS (SELECT 1 FROM execution_turns
        WHERE conversation=?1 AND id=?2 AND owner=?5 AND state IN ('pending','running'))
      RETURNING seq`);
  }
  private bumpRevision(id: string): void {
    this.shared.revisions.set(id, (this.shared.revisions.get(id) ?? 0) + 1);
  }
  invalidate(id: string): void {
    this.cache.delete(id);
    this.bumpRevision(id);
  }
  hasLiveForeignOwner(id: string): boolean {
    return this.cache.get(id)?.hasLiveForeignOwner ?? false;
  }
  private dbVersion(id: string): string {
    const dataVersion = (this.db.query('PRAGMA data_version').get() as {data_version: number}).data_version;
    return `${dataVersion}:${this.shared.revisions.get(id) ?? 0}`;
  }
  private setCache(id: string, entry: JournalCacheEntry): void {
    if (this.cache.has(id)) this.cache.delete(id);
    else if (this.cache.size >= MAX_JOURNAL_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(id, entry);
  }
  private clean(value: unknown): unknown {
    if (typeof value === 'string') return this.redact(value);
    if (Array.isArray(value)) return value.map(v => this.clean(v));
    if (value && typeof value === 'object')
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.clean(v)]));
    return value;
  }
  private append(id: string, turnId: string, event: ExecutionEventData): number {
    const data = executionEventDataSchema.parse(this.clean(event));
    const seq = (
      this.db.query('SELECT COALESCE(MAX(seq),0)+1 AS n FROM conversation_events WHERE conversation=?').get(id) as {
        n: number;
      }
    ).n;
    this.db
      .query('INSERT INTO conversation_events VALUES(?,?,?,?,?)')
      .run(id, seq, turnId, new Date().toISOString(), JSON.stringify(data));
    return seq;
  }
  /** A live owner cannot be stolen, even by another client in the same process. */
  claim(id: string, turnId: string, revision: number, user: Message, carried: string[] = []): void {
    this.abandonDead(id);
    if (this.db.query("SELECT 1 FROM execution_turns WHERE conversation=? AND state IN ('pending','running')").get(id))
      throw new FutrynError('POLICY');
    // Carried input must still be pending; a stale or duplicate id would deliver an instruction twice.
    if (carried.length) {
      const pending = new Set((this.recover(id, []).pendingInput ?? []).map(p => p.steerId));
      if (new Set(carried).size !== carried.length || carried.some(c => !pending.has(c)))
        throw new FutrynError('POLICY');
    }
    this.db
      .query("INSERT INTO execution_turns VALUES(?,?,?,NULL,'pending',?,?)")
      .run(id, turnId, revision, process.pid, owner);
    this.append(id, turnId, {type: 'user.accepted', message: user, ...(carried.length ? {carried} : {})});
    this.bumpRevision(id);
  }
  record(id: string, turnId: string, event: ExecutionEventData): number {
    try {
      if (event.type === 'assistant.text') {
        if (typeof event.text !== 'string') throw new FutrynError('STORAGE');
        const data = JSON.stringify({type: event.type, text: this.redact(event.text)});
        const row = this.insertText.get(id, turnId, new Date().toISOString(), data, owner);
        if (!row) throw new FutrynError('STORAGE');
        this.bumpRevision(id);
        return row.seq;
      }
      const seq = this.db
        .transaction(() => {
          if (
            event.type === 'user.accepted' ||
            event.type === 'turn.finished' ||
            event.type === 'requirement.superseded'
          )
            throw new FutrynError('STORAGE');
          if (
            event.type === 'user.steered' &&
            (event.message.role !== 'user' || event.message.toolCalls?.length || event.message.toolCallId)
          )
            throw new FutrynError('STORAGE');
          const row = this.db
            .query('SELECT * FROM execution_turns WHERE conversation=? AND id=?')
            .get(id, turnId) as TurnRow | null;
          if (!row || row.owner !== owner || !['pending', 'running'].includes(row.state))
            throw new FutrynError('STORAGE');
          if (event.type === 'model.requested')
            this.db.query("UPDATE execution_turns SET state='running' WHERE conversation=? AND id=?").run(id, turnId);
          return this.append(id, turnId, event);
        })
        .immediate();
      this.bumpRevision(id);
      return seq;
    } catch (e) {
      if (e instanceof FutrynError) throw e;
      throw new FutrynError('STORAGE');
    }
  }
  supersede(id: string, requirementId: string, byId: string): void {
    // An explicit idle host operation attaches to the last turn for ordering only.
    this.db
      .transaction(() => {
        this.abandonDead(id);
        const row = this.db
          .query('SELECT id,state FROM execution_turns WHERE conversation=? ORDER BY user_revision DESC LIMIT 1')
          .get(id) as Pick<TurnRow, 'id' | 'state'> | null;
        if (!row || row.state === 'pending' || row.state === 'running') throw new FutrynError('POLICY');
        const delivered = new Set(
          this.recover(id, []).messageSources?.flatMap(source => ('seq' in source ? [source.seq] : [])),
        );
        const find = (requirement: string) => {
          const match = /^user:([1-9][0-9]*)$/.exec(requirement);
          if (!match) throw new FutrynError('INVALID_INPUT');
          const seq = Number(match[1]);
          const record = this.db
            .query('SELECT data FROM conversation_events WHERE conversation=? AND seq=?')
            .get(id, seq) as {data: string} | null;
          const event = record && executionEventDataSchema.parse(JSON.parse(record.data));
          if (!delivered.has(seq) || (event?.type !== 'user.accepted' && event?.type !== 'user.steered'))
            throw new FutrynError('NOT_FOUND');
          return seq;
        };
        if (find(requirementId) >= find(byId)) throw new FutrynError('INVALID_INPUT');
        this.append(id, row.id, {type: 'requirement.superseded', id: requirementId, byId});
      })
      .immediate();
    this.bumpRevision(id);
  }
  finish(id: string, revision: number, state: TurnState, errorCode?: string): void {
    const row = this.db
      .query('SELECT * FROM execution_turns WHERE conversation=? AND user_revision=?')
      .get(id, revision) as TurnRow | null;
    if (!row) return; // v1-v3 and custom legacy stores remain readable.
    if (
      !['pending', 'running'].includes(row.state) ||
      !['completed', 'failed', 'cancelled', 'interrupted'].includes(state)
    )
      throw new FutrynError('STORAGE');
    const current = (this.db.query('SELECT revision FROM conversations WHERE id=?').get(id) as {revision: number})
      .revision;
    this.db
      .query('UPDATE execution_turns SET state=?,end_revision=? WHERE conversation=? AND id=?')
      .run(state, current, id, row.id);
    this.append(id, row.id, {type: 'turn.finished', state, ...(errorCode ? {errorCode} : {})});
    this.bumpRevision(id);
  }
  abandonDead(id: string): boolean {
    const rows = this.db
      .query("SELECT * FROM execution_turns WHERE conversation=? AND state IN ('pending','running')")
      .all(id) as TurnRow[];
    let abandoned = false;
    for (const row of rows)
      if (row.owner !== owner && !isProcessAlive(row.owner_pid)) {
        this.finish(id, row.user_revision, 'interrupted', 'PROCESS_EXIT');
        this.db
          .query("UPDATE messages SET state='interrupted' WHERE conversation=? AND revision=? AND state='pending'")
          .run(id, row.user_revision);
        const receipt = this.db
          .query('SELECT data FROM turn_receipts WHERE conversation=? AND revision=?')
          .get(id, row.user_revision) as {data: string} | null;
        if (receipt) {
          const data = JSON.parse(receipt.data);
          data.outcome = 'interrupted';
          data.finishedAt = new Date().toISOString();
          data.stopReason = 'failed';
          data.errorCode = 'PROCESS_EXIT';
          this.db
            .query('UPDATE turn_receipts SET data=? WHERE conversation=? AND revision=?')
            .run(JSON.stringify(data), id, row.user_revision);
        }
        this.bumpRevision(id);
        abandoned = true;
      }
    return abandoned;
  }
  abandonDeadTransaction(id: string): boolean {
    if (this.db.inTransaction) return this.abandonDead(id);
    return this.db.transaction(() => this.abandonDead(id)).immediate();
  }
  commitCacheEntry(id: string, entry: JournalCacheEntry): void {
    this.setCache(id, entry);
  }
  private readOnlyRecover(
    id: string,
    legacy: StoredMessage[],
    cached: JournalCacheEntry | undefined,
  ): {needsAbandon: true} | {needsAbandon: false; result: JournalReadResult} {
    const rows = this.db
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
      const stats = this.db
        .query('SELECT COUNT(*) AS count, COALESCE(MAX(seq),0) AS maxSeq FROM conversation_events WHERE conversation=?')
        .get(id) as {count: number; maxSeq: number};
      if (stats.count >= cached.lastSeq && stats.maxSeq === stats.count) {
        const delta =
          stats.maxSeq > cached.lastSeq
            ? (this.db
                .query(
                  'SELECT seq,turn_id,at,data FROM conversation_events WHERE conversation=? AND seq>? ORDER BY seq',
                )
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
          const records = this.db
            .query('SELECT seq,turn_id,at,data FROM conversation_events WHERE conversation=? ORDER BY seq')
            .all(id) as EventRow[];
          turns = groupEvents(rows, records);
          lastSeq = records.at(-1)?.seq ?? 0;
        }
      } else {
        const records = this.db
          .query('SELECT seq,turn_id,at,data FROM conversation_events WHERE conversation=? ORDER BY seq')
          .all(id) as EventRow[];
        turns = groupEvents(rows, records);
        lastSeq = records.at(-1)?.seq ?? 0;
      }
    } else {
      const records = this.db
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
        (this.db.query('SELECT id FROM input_retractions WHERE conversation=?').all(id) as {id: string}[]).map(
          row => row.id,
        ),
      ),
    );
    const saved = this.db.query('SELECT task,context FROM conversation_checkpoints WHERE conversation=?').get(id) as {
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
      row => (row.state === 'pending' || row.state === 'running') && row.owner !== owner,
    );
    return {
      needsAbandon: false,
      result: {recovered, rows, turns, lastSeq, hasLiveForeignOwner, dbVersion: this.dbVersion(id)},
    };
  }
  /**
   * Read-only recovery pass intended to run inside the caller's deferred read transaction.
   * Never acquires a write lock; returns `{needsAbandon: true}` if a dead foreign owner must be
   * cleaned up in a separate immediate write transaction first.
   */
  recoverInCurrentTransaction(id: string, legacy: StoredMessage[]): JournalInTransactionRecovery {
    try {
      const sig = legacySignature(legacy);
      const cached = this.cache.get(id);
      const version = this.dbVersion(id);
      if (cached && !cached.hasLiveForeignOwner && cached.dbVersion === version && cached.legacySignature === sig) {
        return {needsAbandon: false, recovered: cloneRecovered(cached.recovered), hasLiveForeignOwner: false};
      }
      const pass = this.readOnlyRecover(id, legacy, cached);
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
      this.cache.delete(id);
      throw new FutrynError('STORAGE');
    }
  }
  task(id: string, task: ActiveTaskCheckpoint): void {
    const data = activeTaskCheckpointSchema.parse(this.clean(task));
    this.db
      .query(
        'INSERT INTO conversation_checkpoints(conversation,task) VALUES(?,?) ON CONFLICT(conversation) DO UPDATE SET task=excluded.task',
      )
      .run(id, JSON.stringify(data));
    this.bumpRevision(id);
  }
  snapshot(id: string, snapshot: ContextSnapshot): void {
    const data = contextSnapshotSchema.parse(this.clean(snapshot));
    this.db
      .query(
        'INSERT INTO conversation_checkpoints(conversation,context) VALUES(?,?) ON CONFLICT(conversation) DO UPDATE SET context=excluded.context',
      )
      .run(id, JSON.stringify(data));
    this.bumpRevision(id);
  }
  /**
   * Rebuild the conversation from durable evidence: legacy messages plus every journaled turn,
   * validated and reconstructed (see journal-reconstruction.ts). A corrupt journal fails with
   * STORAGE instead of guessing. Reading never invokes a tool or restores a grant.
   */
  recover(id: string, legacy: StoredMessage[]): RecoveredConversation {
    try {
      const sig = legacySignature(legacy);
      const cached = this.cache.get(id);
      const versionBefore = this.dbVersion(id);
      if (
        cached &&
        !cached.hasLiveForeignOwner &&
        cached.dbVersion === versionBefore &&
        cached.legacySignature === sig
      ) {
        return cloneRecovered(cached.recovered);
      }

      if (this.db.inTransaction) {
        let pass = this.readOnlyRecover(id, legacy, cached);
        if (pass.needsAbandon) {
          this.abandonDead(id);
          pass = this.readOnlyRecover(id, legacy, undefined);
          if (pass.needsAbandon) throw new FutrynError('STORAGE');
        }
        return cloneRecovered(pass.result.recovered);
      }

      // Read-first: deferred read transaction takes no write lock when no dead foreign owner exists.
      const readPass = this.db.transaction(() => this.readOnlyRecover(id, legacy, cached))();
      const result = readPass.needsAbandon
        ? this.db
            .transaction(() => {
              // Re-verify inside the write transaction before abandoning any foreign turn.
              this.abandonDead(id);
              const after = this.readOnlyRecover(id, legacy, undefined);
              if (after.needsAbandon) throw new FutrynError('STORAGE');
              return after.result;
            })
            .immediate()
        : readPass.result;

      this.setCache(id, {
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
      this.cache.delete(id);
      throw new FutrynError('STORAGE');
    }
  }
}
