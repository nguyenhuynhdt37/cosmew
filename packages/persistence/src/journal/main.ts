import type {Database, Statement} from 'bun:sqlite';
import {
  FutrynError,
  activeTaskCheckpointSchema,
  contextSnapshotSchema,
  executionEventDataSchema,
  type ActiveTaskCheckpoint,
  type ContextSnapshot,
  type ExecutionEventData,
  type Message,
  type RecoveredConversation,
  type StoredMessage,
  type TurnState,
} from '@cosmew/contracts';
import type {TurnRow} from './reconstruction';
import {
  recoverInCurrentTransaction,
  recoverJournal,
  setJournalCache,
  type JournalCacheEntry,
  type JournalInTransactionRecovery,
} from './recovery';
import {
  JOURNAL_OWNER,
  bumpSharedRevision,
  getSharedDbRevisions,
  isProcessAlive,
  type SharedDbRevisions,
} from './revisions';

/** SQLite nắm giữ bằng chứng thực thi theo thứ tự. Việc đọc không bao giờ gọi tool hay khôi phục grant. */
export class ExecutionJournal {
  private readonly cache = new Map<string, JournalCacheEntry>();
  private readonly shared: SharedDbRevisions;
  private readonly insertText: Statement<{seq: number}, [string, string, string, string, string]>;
  constructor(
    private readonly db: Database,
    private readonly redact: (value: string) => string,
  ) {
    this.shared = getSharedDbRevisions(db);
    // Một câu lệnh SQLite duy nhất đảm nhiệm khóa, kiểm tra chủ sở hữu, số thứ tự và chèn bản ghi.
    this.insertText = db.query(`INSERT INTO conversation_events (conversation,seq,turn_id,at,data)
      SELECT ?1, (SELECT COALESCE(MAX(seq),0)+1 FROM conversation_events WHERE conversation=?1), ?2, ?3, ?4
      WHERE EXISTS (SELECT 1 FROM execution_turns
        WHERE conversation=?1 AND id=?2 AND owner=?5 AND state IN ('pending','running'))
      RETURNING seq`);
  }
  private bumpRevision(id: string): void {
    bumpSharedRevision(this.shared, id);
  }
  invalidate(id: string): void {
    this.cache.delete(id);
    this.bumpRevision(id);
  }
  hasLiveForeignOwner(id: string): boolean {
    return this.cache.get(id)?.hasLiveForeignOwner ?? false;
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
  /** Không thể chiếm quyền của chủ sở hữu đang sống, kể cả bởi một client khác trong cùng tiến trình. */
  claim(id: string, turnId: string, revision: number, user: Message, carried: string[] = []): void {
    this.abandonDead(id);
    if (this.db.query("SELECT 1 FROM execution_turns WHERE conversation=? AND state IN ('pending','running')").get(id))
      throw new FutrynError('POLICY');
    // Đầu vào chuyển tiếp phải vẫn đang chờ; ID cũ hoặc trùng sẽ khiến cùng một chỉ thị được gửi hai lần.
    if (carried.length) {
      const pending = new Set((this.recover(id, []).pendingInput ?? []).map(p => p.steerId));
      if (new Set(carried).size !== carried.length || carried.some(c => !pending.has(c)))
        throw new FutrynError('POLICY');
    }
    this.db
      .query("INSERT INTO execution_turns VALUES(?,?,?,NULL,'pending',?,?)")
      .run(id, turnId, revision, process.pid, JOURNAL_OWNER);
    this.append(id, turnId, {type: 'user.accepted', message: user, ...(carried.length ? {carried} : {})});
    this.bumpRevision(id);
  }
  record(id: string, turnId: string, event: ExecutionEventData): number {
    try {
      if (event.type === 'assistant.text') {
        if (typeof event.text !== 'string') throw new FutrynError('STORAGE');
        const data = JSON.stringify({type: event.type, text: this.redact(event.text)});
        const row = this.insertText.get(id, turnId, new Date().toISOString(), data, JOURNAL_OWNER);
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
          if (!row || row.owner !== JOURNAL_OWNER || !['pending', 'running'].includes(row.state))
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
    // Thao tác host nhàn rỗi tường minh chỉ gắn vào turn cuối để duy trì thứ tự.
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
    if (!row) return; // Các store cũ v1-v3 và tùy chỉnh vẫn đọc được.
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
      if (row.owner !== JOURNAL_OWNER && !isProcessAlive(row.owner_pid)) {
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
    setJournalCache(this.cache, id, entry);
  }
  /**
   * Lượt khôi phục chỉ đọc thiết kế để chạy trong deferred read transaction của caller.
   * Không bao giờ lấy write lock; trả về `{needsAbandon: true}` nếu cần dọn chủ sở hữu ngoài
   * đã chết trong một immediate write transaction riêng trước.
   */
  recoverInCurrentTransaction(id: string, legacy: StoredMessage[]): JournalInTransactionRecovery {
    return recoverInCurrentTransaction(this.db, this.shared, this.cache, id, legacy);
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
   * Tái dựng hội thoại từ bằng chứng bền vững: tin nhắn cũ cộng mọi turn đã ghi nhật ký,
   * được kiểm tra và tái tạo (xem reconstruction.ts). Nhật ký hỏng sẽ thất bại với lỗi
   * STORAGE thay vì suy đoán. Việc đọc không bao giờ gọi tool hay khôi phục grant.
   */
  recover(id: string, legacy: StoredMessage[]): RecoveredConversation {
    return recoverJournal({
      db: this.db,
      shared: this.shared,
      cache: this.cache,
      id,
      legacy,
      abandonDead: targetId => this.abandonDead(targetId),
    });
  }
}
