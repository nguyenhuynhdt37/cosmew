import {createHash} from 'node:crypto';
import {
  constants,
  closeSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import type {Database} from 'bun:sqlite';
import {
  FutrynError,
  GLOBAL_WORKSPACE_ID,
  sessionScopeFromWorkspace,
  attachmentSchema,
  combineUsage,
  isSyntheticSystemNotification,
  usageSchema,
  usageBreakdownSchema,
  planStateSchema,
  planProposalSchema,
  type PlanProposal,
  type RetractQueuedOptions,
  type PromptHistoryScope,
  type PromptHistoryEntry,
  type Attachment,
  type PlanState,
  turnReceiptSchema,
  type TurnReceipt,
  type UsageBreakdown,
  messageSchema,
  selectionSchema,
  subagentSessionRecordSchema,
  type ConversationStore,
  type Message,
  type Selection,
  type SessionRecord,
  type SessionSummary,
  type StoredMessage,
  type SubagentSessionRecord,
  type SubagentStatus,
} from '@cosmew/contracts';

import {inheritedContinuationSchema, type InheritedContinuation} from '@cosmew/contracts';
import {
  ExecutionJournal,
  getSharedDbRevisions,
  isProcessAlive,
  type JournalCacheEntry,
  type SharedDbRevisions,
} from './event-store';

/** Media kept per conversation (ADR 0041); older results lose their media first. */
export const MAX_SESSION_ATTACHMENT_BYTES = 64 * 1024 * 1024;
/** Nested AGENTS.md directories remembered per session (matches the workspace loader bound). */
export const MAX_SESSION_INSTRUCTION_DIRECTORIES = 64;
const MAX_SESSION_CACHE_ENTRIES = 64;

function slugifyPlanTitle(title: string | undefined): string | undefined {
  if (!title) return undefined;
  const slug = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return slug.length >= 2 ? slug : undefined;
}

function cloneRecoveredConversation(
  recovered: import('@cosmew/contracts').RecoveredConversation,
): import('@cosmew/contracts').RecoveredConversation {
  return {
    messages: [...recovered.messages],
    ...(recovered.messageSources
      ? {
          messageSources: recovered.messageSources.map(source =>
            'seq' in source
              ? {index: source.index, seq: source.seq}
              : {index: source.index, inherited: structuredClone(source.inherited)},
          ),
        }
      : {}),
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

function cloneSessionRecord(record: SessionRecord): SessionRecord {
  return {
    ...record,
    selection: {...record.selection},
    messages: [...record.messages],
    ...(record.turns ? {turns: [...record.turns]} : {}),
    ...(record.additionalUsage ? {additionalUsage: {...record.additionalUsage}} : {}),
    ...(record.recovery ? {recovery: cloneRecoveredConversation(record.recovery)} : {}),
  };
}

function cloneSubagentSessionRecord(record: SubagentSessionRecord): SubagentSessionRecord {
  return {
    ...record,
    ...(record.selection ? {selection: {...record.selection}} : {}),
  };
}

function setBoundedCache<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  if (map.has(key)) map.delete(key);
  else if (map.size >= limit) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

type StoredRow = {
  revision: number;
  role: Message['role'];
  content: string;
  state: StoredMessage['state'];
  parts: string | null;
};

/** Tool fields live in the `parts` JSON column; plain text messages store NULL. */
function encodeParts(message: Message): string | null {
  const parts = {
    toolCalls: message.toolCalls,
    toolCallId: message.toolCallId,
    toolName: message.toolName,
    reasoning: message.reasoning,
    providerReplay: message.providerReplay,
  };
  return message.toolCalls || message.toolCallId || message.reasoning || message.providerReplay
    ? JSON.stringify(parts)
    : null;
}

function decodeRow(row: StoredRow): StoredMessage {
  if (
    !Number.isSafeInteger(row.revision) ||
    row.revision < 1 ||
    !['pending', 'committed', 'interrupted'].includes(row.state)
  )
    throw new FutrynError('STORAGE');
  const {inheritedContinuation: inherited, ...parts} = row.parts ? JSON.parse(row.parts) : {};
  const inheritedContinuation = inherited === undefined ? undefined : inheritedContinuationSchema.parse(inherited);
  if (
    Object.keys(parts).some(
      key => !['toolCalls', 'toolCallId', 'toolName', 'reasoning', 'providerReplay'].includes(key),
    )
  )
    throw new FutrynError('STORAGE');
  const message = messageSchema.parse({role: row.role, content: row.content, ...parts});
  return {
    ...message,
    revision: row.revision,
    state: row.state,
    ...(inheritedContinuation ? {inheritedContinuation} : {}),
  };
}

function toMessage(stored: StoredMessage): Message {
  const {revision: _revision, state: _state, inheritedContinuation: _source, ...message} = stored;
  return message;
}

export class SqliteConversations implements ConversationStore {
  private readonly journal: ExecutionJournal;
  private cachedMediaSession?: string;
  private readonly shared: SharedDbRevisions;
  private readonly recoverCache = new Map<
    string,
    {dbVersion: string; hasLiveForeignOwner: boolean; value: import('@cosmew/contracts').RecoveredConversation}
  >();
  private readonly sessionCache = new Map<
    string,
    {dbVersion: string; hasLiveForeignOwner: boolean; value: SessionRecord}
  >();
  private readonly subagentSessionCache = new Map<
    string,
    {dbVersion: string; value: SubagentSessionRecord | undefined}
  >();
  private readonly subagentListCache = new Map<
    string,
    {dbVersion: string; hasRunning: boolean; value: SubagentSessionRecord[]}
  >();
  constructor(
    private readonly db: Database,
    private readonly redact: (value: string) => string = value => value,
    private readonly historyWorkspace?: string,
  ) {
    this.shared = getSharedDbRevisions(db);
    this.journal = new ExecutionJournal(db, redact);
  }
  private dbVersion(id: string): string {
    const dataVersion = (this.db.query('PRAGMA data_version').get() as {data_version: number}).data_version;
    return `${dataVersion}:${this.shared.revisions.get(id) ?? 0}`;
  }
  private subagentListVersion(): string {
    const dataVersion = (this.db.query('PRAGMA data_version').get() as {data_version: number}).data_version;
    return `${dataVersion}:${this.shared.listRevision}`;
  }
  private invalidate(id: string): void {
    this.shared.revisions.set(id, (this.shared.revisions.get(id) ?? 0) + 1);
    this.recoverCache.delete(id);
    this.sessionCache.delete(id);
    this.subagentSessionCache.delete(id);
    this.subagentListCache.delete(id);
  }
  private retainMediaFor(id: string): void {
    // A media-heavy conversation can use the full durable media allowance. Keep one such
    // conversation in the read caches and let older records reload their original bytes from SQLite.
    const previous = this.cachedMediaSession;
    if (previous !== undefined && previous !== id) {
      this.sessionCache.delete(previous);
      this.recoverCache.delete(previous);
    }
    this.cachedMediaSession = id;
  }

  private clean(value: unknown): unknown {
    if (typeof value === 'string') return this.redact(value);
    if (Array.isArray(value)) return value.map(v => this.clean(v));
    if (value && typeof value === 'object')
      return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, this.clean(v)]));
    return value;
  }
  /** A durable inbox, consumed only by beginExecution's user-acceptance transaction. */
  enqueueNextTurn(id: string, content: string): {id: string; content: string} {
    try {
      const message = messageSchema.parse({role: 'user', content: this.redact(content.trim())});
      if (!message.content.trim()) throw new FutrynError('INVALID_INPUT');
      const input = {id: crypto.randomUUID(), content: message.content};
      this.db
        .query('INSERT INTO next_turn_input(conversation,id,content) VALUES(?,?,?)')
        .run(id, input.id, input.content);
      this.invalidate(id);
      return input;
    } catch (error) {
      if (error instanceof FutrynError) throw error;
      throw new FutrynError('STORAGE');
    }
  }
  listNextTurn(id: string): readonly {id: string; content: string}[] {
    try {
      return this.db.query('SELECT id,content FROM next_turn_input WHERE conversation=? ORDER BY position').all(id) as {
        id: string;
        content: string;
      }[];
    } catch {
      throw new FutrynError('STORAGE');
    }
  }
  /** Atomic transfer for send-now: a crash sees either the old steering or its inbox replacement. */
  moveQueuedInputToInbox(id: string, live: readonly {steerId: string; content: string}[]): void {
    this.db
      .transaction(() => {
        const items = this.retractQueuedInput(id, live, {includeSynthetic: true});
        for (const item of items) this.enqueueNextTurn(id, item.content);
      })
      .immediate();
  }

  /** Linearizes with beginExecution; live ids are exclusively owned by Conversation. */
  retractQueuedInput(
    id: string,
    live: readonly {steerId: string; content: string}[] = [],
    options: RetractQueuedOptions & {claimedIds?: readonly string[]} = {},
  ): {steerId: string; content: string}[] {
    return this.db
      .transaction(() => {
        const recovered = this.recover(id);
        const pending = (recovered.pendingInput ?? []).map(p => ({steerId: p.steerId, content: p.message.content}));
        const eligible = new Set<string>();
        for (const turn of recovered.turns) {
          const waiting = new Set<string>();
          let requests = 0;
          for (const {data} of turn.events) {
            if (data.type === 'user.steered') waiting.add(data.steerId);
            if (data.type === 'model.requested' && requests++ > 0) waiting.clear();
          }
          if (turn.state === 'running' || turn.state === 'pending') for (const key of waiting) eligible.add(key);
        }
        const items = [
          ...pending,
          ...live.filter(p => eligible.has(p.steerId)),
          ...this.listNextTurn(id).map(p => ({steerId: p.id, content: p.content})),
        ];
        const retracted = new Set(
          (this.db.query('SELECT id FROM input_retractions WHERE conversation=?').all(id) as {id: string}[]).map(
            p => p.id,
          ),
        );
        const all = [...new Map(items.map(p => [p.steerId, p])).values()].filter(p => !retracted.has(p.steerId));
        const candidates = options.includeSynthetic ? all : all.filter(p => !isSyntheticSystemNotification(p.content));
        const claimed = new Set(options.claimedIds ?? []);
        const unique = candidates.filter(
          p =>
            !claimed.has(p.steerId) &&
            (!p.content.startsWith('!') ||
              (options.includeShell !== false && (!options.shellOnlyWhenAlone || candidates.length === 1))),
        );
        for (const item of unique)
          this.db
            .query('INSERT OR IGNORE INTO input_retractions VALUES(?,?,?)')
            .run(id, item.steerId, new Date().toISOString());
        for (const item of unique)
          this.db.query('DELETE FROM next_turn_input WHERE conversation=? AND id=?').run(id, item.steerId);
        if (unique.length) this.invalidate(id);
        return unique.map(p => ({...p, content: this.redact(p.content)}));
      })
      .immediate();
  }
  beginExecution(
    id: string,
    user: Message,
    receipt: TurnReceipt,
    carried: string[] = [],
    queuedInputId?: string,
  ): number {
    try {
      if (user.role !== 'user' || user.toolCalls || user.toolCallId) throw new FutrynError('INVALID_INPUT');
      return this.db
        .transaction(() => {
          const current = this.db.query('SELECT revision FROM conversations WHERE id=?').get(id) as {
            revision: number;
          } | null;
          if (!current) throw new FutrynError('STORAGE');
          if (queuedInputId) {
            // Validate session, FIFO ordering and exact redacted content before acknowledging anything.
            const pending = this.listNextTurn(id)[0];
            if (!pending || pending.id !== queuedInputId || pending.content !== this.redact(user.content))
              throw new FutrynError('POLICY');
          }
          this.journal.claim(
            id,
            receipt.requestId,
            current.revision + 1,
            {...user, content: this.redact(user.content)},
            carried,
          );
          const revision = this.append(id, {...user, content: this.redact(user.content)}, 'pending', receipt);
          if (queuedInputId)
            this.db.query('DELETE FROM next_turn_input WHERE conversation=? AND id=?').run(id, queuedInputId);
          return revision;
        })
        .immediate();
    } catch (e) {
      if (e instanceof FutrynError) throw e;
      throw new FutrynError('STORAGE');
    }
  }
  recordExecution(id: string, turnId: string, event: import('@cosmew/contracts').ExecutionEventData): number {
    try {
      if (event.type !== 'user.steered') return this.journal.record(id, turnId, event);
      return this.db
        .transaction(() => {
          const seq = this.journal.record(id, turnId, event);
          this.recordPrompt(id, event.steerId, event.message.content);
          return seq;
        })
        .immediate();
    } finally {
      this.invalidate(id);
    }
  }
  supersedeRequirement(id: string, requirementId: string, byId: string): void {
    this.journal.supersede(id, requirementId, byId);
    this.invalidate(id);
  }

  recover(id: string): import('@cosmew/contracts').RecoveredConversation {
    try {
      const cached = this.recoverCache.get(id);
      const versionBefore = this.dbVersion(id);
      if (cached && !cached.hasLiveForeignOwner && cached.dbVersion === versionBefore) {
        return cloneRecoveredConversation(cached.value);
      }

      const readAll = ():
        | {kind: 'needsAbandon'}
        | {
            kind: 'ok';
            recovery: import('@cosmew/contracts').RecoveredConversation;
            journalEntry?: JournalCacheEntry;
            version: string;
            hasLiveForeignOwner: boolean;
            hasMedia: boolean;
          } => {
        const messages = (
          this.db
            .query('SELECT revision,role,content,state,parts FROM messages WHERE conversation=? ORDER BY revision')
            .all(id) as StoredRow[]
        ).map(decodeRow);
        const journalPass = this.journal.recoverInCurrentTransaction(id, messages);
        if (journalPass.needsAbandon) return {kind: 'needsAbandon'};
        const media = this.loadAttachments(id);
        const recovery = journalPass.recovered.messages
          ? {...journalPass.recovered, messages: this.withAttachments(id, journalPass.recovered.messages, media)}
          : journalPass.recovered;
        const version = this.dbVersion(id);
        return {
          kind: 'ok',
          recovery,
          journalEntry: journalPass.cacheEntry,
          version,
          hasLiveForeignOwner: journalPass.hasLiveForeignOwner,
          hasMedia: recovery.messages.some(message => message.attachments?.length),
        };
      };

      const inTxn = this.db.inTransaction;
      let outcome = inTxn ? readAll() : this.db.transaction(readAll)();
      if (outcome.kind === 'needsAbandon') {
        if (inTxn) {
          this.journal.abandonDead(id);
          outcome = readAll();
          if (outcome.kind === 'needsAbandon') throw new FutrynError('STORAGE');
        } else {
          this.journal.abandonDeadTransaction(id);
          outcome = this.db.transaction(readAll)();
          if (outcome.kind === 'needsAbandon') {
            outcome = this.db
              .transaction(() => {
                this.journal.abandonDead(id);
                return readAll();
              })
              .immediate();
            if (outcome.kind === 'needsAbandon') throw new FutrynError('STORAGE');
          }
        }
      }

      if (!inTxn) {
        if (outcome.hasMedia) this.retainMediaFor(id);
        if (outcome.journalEntry) {
          this.journal.commitCacheEntry(id, {...outcome.journalEntry, dbVersion: outcome.version});
        }
        setBoundedCache(
          this.recoverCache,
          id,
          {
            dbVersion: outcome.version,
            hasLiveForeignOwner: outcome.hasLiveForeignOwner,
            value: outcome.recovery,
          },
          MAX_SESSION_CACHE_ENTRIES,
        );
      }
      return cloneRecoveredConversation(outcome.recovery);
    } catch {
      this.recoverCache.delete(id);
      throw new FutrynError('STORAGE');
    }
  }
  /**
   * Media of one tool result (ADR 0041). Bounded per conversation: when the total passes
   * `MAX_SESSION_ATTACHMENT_BYTES` the oldest results lose their media (their text stays).
   */
  saveAttachments(id: string, callId: string, attachments: Attachment[]): void {
    try {
      const data = JSON.stringify(attachmentSchema.array().max(8).parse(attachments));
      const bytes = attachments.reduce((sum, a) => sum + Math.floor((a.data.length * 3) / 4), 0);
      this.db
        .transaction(() => {
          this.db
            .query('INSERT OR REPLACE INTO tool_attachments(conversation,call_id,bytes,data) VALUES(?,?,?,?)')
            .run(id, callId, bytes, data);
          const rows = this.db
            .query('SELECT position, bytes FROM tool_attachments WHERE conversation=? ORDER BY position DESC')
            .all(id) as {position: number; bytes: number}[];
          let total = 0;
          for (const row of rows) {
            total += row.bytes;
            if (total > MAX_SESSION_ATTACHMENT_BYTES)
              this.db.query('DELETE FROM tool_attachments WHERE position=?').run(row.position);
          }
        })
        .immediate();
      this.invalidate(id);
    } catch {
      throw new FutrynError('STORAGE');
    }
  }
  savePlanProposal(id: string, proposal: PlanProposal): PlanProposal {
    let createdPath: string | undefined;
    try {
      const parsed = planProposalSchema.parse(this.clean(proposal));
      if (parsed.sessionId !== id) throw new FutrynError('STORAGE');
      // The durable store chooses the path: callers can never target arbitrary files.
      const database = this.db.query('PRAGMA database_list').get() as {file: string};
      if (database.file) {
        const directory = join(dirname(database.file), 'plans');
        mkdirSync(directory, {recursive: true, mode: 0o700});
        const stat = lstatSync(directory);
        if (
          stat.isSymbolicLink() ||
          !stat.isDirectory() ||
          (process.platform !== 'win32' && stat.mode & 0o077) ||
          (process.getuid && stat.uid !== process.getuid())
        )
          throw new FutrynError('STORAGE');
        parsed.revision ??= 1;
        const slug = slugifyPlanTitle(parsed.title);
        const stem = slug ? `${slug}-${parsed.id.slice(0, 8)}` : parsed.id;
        const path = join(directory, `${stem}-${parsed.revision}.md`);
        let fd: number;
        let created = false;
        try {
          fd = openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
          created = true;
          createdPath = path;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
          // Open first, then inspect and read that same inode; never follow a swapped symlink.
          fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        }
        try {
          if (created) {
            writeFileSync(fd, parsed.plan);
            fsyncSync(fd);
          } else {
            const existing = fstatSync(fd);
            const expected = Buffer.from(parsed.plan, 'utf8');
            if (
              !existing.isFile() ||
              (process.platform !== 'win32' && existing.mode & 0o077) ||
              (process.getuid && existing.uid !== process.getuid()) ||
              existing.size !== expected.length
            )
              throw new FutrynError('STORAGE');
            // One extra byte detects growth after fstat, without allocating from an untrusted file size.
            const bytes = Buffer.alloc(expected.length + 1);
            const count = readSync(fd, bytes, 0, bytes.length, 0);
            if (count !== expected.length || !bytes.subarray(0, count).equals(expected))
              throw new FutrynError('STORAGE');
          }
        } finally {
          closeSync(fd);
        }
        // Make the newly created directory entry durable before SQLite publishes its path.
        const directoryFd = openSync(directory, constants.O_RDONLY | constants.O_NOFOLLOW);
        try {
          fsyncSync(directoryFd);
        } finally {
          closeSync(directoryFd);
        }
        parsed.path = this.redact(path);
      }
      this.db
        .query(
          'INSERT INTO session_plan_approval(conversation,data) VALUES(?,?) ON CONFLICT(conversation) DO UPDATE SET data=excluded.data',
        )
        .run(id, JSON.stringify(parsed));
      this.invalidate(id);
      return parsed;
    } catch {
      if (createdPath) {
        try {
          unlinkSync(createdPath);
        } catch {
          /* no authority from an orphan */
        }
      }
      throw new FutrynError('STORAGE');
    }
  }
  loadPlanProposal(id: string): PlanProposal | null {
    try {
      const row = this.db.query('SELECT data FROM session_plan_approval WHERE conversation=?').get(id) as {
        data: string;
      } | null;
      return row ? planProposalSchema.parse(JSON.parse(row.data)) : null;
    } catch {
      throw new FutrynError('STORAGE');
    }
  }
  savePlan(id: string, plan: PlanState): void {
    try {
      this.db
        .query(
          'INSERT INTO session_plan(conversation,data) VALUES(?,?) ON CONFLICT(conversation) DO UPDATE SET data=excluded.data',
        )
        .run(id, JSON.stringify(planStateSchema.parse(plan)));
      this.invalidate(id);
    } catch {
      throw new FutrynError('STORAGE');
    }
  }
  loadPlan(id: string): PlanState | null {
    try {
      const row = this.db.query('SELECT data FROM session_plan WHERE conversation=?').get(id) as {data: string} | null;
      return row ? planStateSchema.parse(JSON.parse(row.data)) : null;
    } catch {
      throw new FutrynError('STORAGE');
    }
  }
  saveSubagentSession(record: SubagentSessionRecord): void {
    try {
      const parsed = subagentSessionRecordSchema.parse(this.clean(record));
      this.db
        .query(
          `INSERT INTO subagent_sessions(
            id, parent_conversation, parent_turn_id, call_id, depth,
            agent_type, description, prompt, fork_context, background,
            status, created_at, finished_at, error_code, isolation
          ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET
            status=excluded.status,
            finished_at=excluded.finished_at,
            error_code=excluded.error_code`,
        )
        .run(
          parsed.id,
          parsed.parentConversationId,
          parsed.parentTurnId,
          parsed.callId,
          parsed.depth,
          parsed.agentType,
          parsed.description,
          parsed.prompt,
          parsed.forkContext ? 1 : 0,
          parsed.background ? 1 : 0,
          parsed.status,
          parsed.createdAt,
          parsed.finishedAt,
          parsed.errorCode ?? null,
          parsed.isolation ?? null,
        );
      this.shared.listRevision++;
      this.shared.revisions.set(parsed.id, (this.shared.revisions.get(parsed.id) ?? 0) + 1);
      this.subagentSessionCache.delete(parsed.id);
      this.subagentListCache.delete(parsed.parentConversationId);
    } catch {
      throw new FutrynError('STORAGE');
    }
  }
  updateSubagentSession(
    id: string,
    patch: {status: SubagentStatus; finishedAt?: string | null; errorCode?: string | null},
  ): void {
    try {
      const sets = ['status=?'];
      const params: (string | null)[] = [patch.status];
      if ('finishedAt' in patch && patch.finishedAt !== undefined) {
        sets.push('finished_at=?');
        params.push(patch.finishedAt);
      }
      if (patch.errorCode !== undefined) {
        sets.push('error_code=?');
        params.push(patch.errorCode ? this.redact(patch.errorCode).slice(0, 64) : null);
      } else if (patch.status === 'running' || patch.status === 'completed') {
        sets.push('error_code=NULL');
      }
      params.push(id);
      this.db.query(`UPDATE subagent_sessions SET ${sets.join(', ')} WHERE id=?`).run(...params);
      this.shared.listRevision++;
      this.shared.revisions.set(id, (this.shared.revisions.get(id) ?? 0) + 1);
      this.subagentSessionCache.delete(id);
      this.subagentListCache.clear();
    } catch {
      throw new FutrynError('STORAGE');
    }
  }
  getSubagentSession(id: string): SubagentSessionRecord | undefined {
    try {
      const version = this.dbVersion(id);
      const cached = this.subagentSessionCache.get(id);
      if (cached && cached.dbVersion === version) {
        return cached.value ? cloneSubagentSessionRecord(cached.value) : undefined;
      }
      const row = this.db
        .query(
          `SELECT s.*, c.selection FROM subagent_sessions s
           JOIN conversations c ON c.id = s.id
           WHERE s.id = ?`,
        )
        .get(id) as {
        id: string;
        parent_conversation: string;
        parent_turn_id: string | null;
        call_id: string;
        depth: number;
        agent_type: string;
        description: string;
        prompt: string;
        fork_context: number;
        background: number;
        status: string;
        created_at: string;
        finished_at: string | null;
        error_code: string | null;
        isolation: string | null;
        selection: string;
      } | null;
      if (!row) {
        setBoundedCache(
          this.subagentSessionCache,
          id,
          {dbVersion: version, value: undefined},
          MAX_SESSION_CACHE_ENTRIES,
        );
        return undefined;
      }
      let status = row.status as SubagentStatus;
      let finishedAt = row.finished_at;
      let errorCode = row.error_code ?? undefined;
      if (status === 'running') {
        const recovered = this.recover(id);
        const lastTurn = recovered.turns.at(-1);
        if (lastTurn && !['pending', 'running'].includes(lastTurn.state)) {
          status =
            lastTurn.state === 'completed'
              ? 'completed'
              : lastTurn.state === 'cancelled'
                ? 'cancelled'
                : lastTurn.state === 'interrupted'
                  ? 'interrupted'
                  : 'failed';
          finishedAt ??= new Date().toISOString();
          if (status === 'interrupted' && !errorCode) errorCode = 'PROCESS_EXIT';
          this.updateSubagentSession(id, {status, finishedAt, ...(errorCode ? {errorCode} : {})});
        }
      }
      const parsed = subagentSessionRecordSchema.parse({
        id: row.id,
        parentConversationId: row.parent_conversation,
        parentTurnId: row.parent_turn_id,
        callId: row.call_id,
        depth: row.depth,
        agentType: row.agent_type,
        description: row.description,
        prompt: row.prompt,
        selection: selectionSchema.parse(JSON.parse(row.selection)),
        forkContext: row.fork_context !== 0,
        background: row.background !== 0,
        ...(row.isolation === 'worktree' ? {isolation: 'worktree' as const} : {}),
        status,
        createdAt: row.created_at,
        finishedAt,
        ...(errorCode ? {errorCode} : {}),
      });
      if (parsed.status !== 'running') {
        setBoundedCache(
          this.subagentSessionCache,
          id,
          {dbVersion: this.dbVersion(id), value: parsed},
          MAX_SESSION_CACHE_ENTRIES,
        );
      }
      return cloneSubagentSessionRecord(parsed);
    } catch {
      throw new FutrynError('STORAGE');
    }
  }
  listSubagentSessions(parentConversationId: string): SubagentSessionRecord[] {
    try {
      const version = this.subagentListVersion();
      const cached = this.subagentListCache.get(parentConversationId);
      if (cached && cached.dbVersion === version && !cached.hasRunning) {
        return cached.value.map(cloneSubagentSessionRecord);
      }
      const rows = this.db
        .query('SELECT id FROM subagent_sessions WHERE parent_conversation=? ORDER BY rowid ASC')
        .all(parentConversationId) as {id: string}[];
      const records = rows
        .map(row => this.getSubagentSession(row.id))
        .filter((item): item is SubagentSessionRecord => item !== undefined);
      setBoundedCache(
        this.subagentListCache,
        parentConversationId,
        {
          dbVersion: this.subagentListVersion(),
          hasRunning: records.some(r => r.status === 'running'),
          value: records,
        },
        MAX_SESSION_CACHE_ENTRIES,
      );
      return records.map(cloneSubagentSessionRecord);
    } catch {
      throw new FutrynError('STORAGE');
    }
  }
  /** Remember a nested AGENTS.md directory for this session (ADR 0041); at most 64 per session. */
  addInstructionDirectory(id: string, directory: string): void {
    try {
      this.db
        .transaction(() => {
          const count = (
            this.db.query('SELECT COUNT(*) AS n FROM session_instructions WHERE conversation=?').get(id) as {n: number}
          ).n;
          if (count >= MAX_SESSION_INSTRUCTION_DIRECTORIES) return;
          this.db
            .query('INSERT OR IGNORE INTO session_instructions(conversation,directory) VALUES(?,?)')
            .run(id, directory);
        })
        .immediate();
    } catch {
      throw new FutrynError('STORAGE');
    }
  }
  listInstructionDirectories(id: string): string[] {
    try {
      return (
        this.db.query('SELECT directory FROM session_instructions WHERE conversation=? ORDER BY directory').all(id) as {
          directory: string;
        }[]
      ).map(row => row.directory);
    } catch {
      throw new FutrynError('STORAGE');
    }
  }
  /** Tool messages regain their stored media by call id; nothing else changes. */
  private loadAttachments(id: string): Map<string, Attachment[]> {
    const rows = this.db.query('SELECT call_id, data FROM tool_attachments WHERE conversation=?').all(id) as {
      call_id: string;
      data: string;
    }[];
    return new Map(rows.map(row => [row.call_id, attachmentSchema.array().parse(JSON.parse(row.data))]));
  }

  private withAttachments<T extends Message>(id: string, messages: T[], byCall = this.loadAttachments(id)): T[] {
    if (!byCall.size) return messages;
    return messages.map(m =>
      m.role === 'tool' && m.toolCallId && byCall.has(m.toolCallId) ? {...m, attachments: byCall.get(m.toolCallId)} : m,
    );
  }
  saveTask(id: string, task: import('@cosmew/contracts').ActiveTaskCheckpoint): void {
    this.journal.task(id, task);
    this.invalidate(id);
  }
  saveContextSnapshot(id: string, snapshot: import('@cosmew/contracts').ContextSnapshot): void {
    this.journal.snapshot(id, snapshot);
    this.invalidate(id);
  }
  create(selection: Selection): string {
    try {
      const id = crypto.randomUUID();
      this.db
        .query('INSERT INTO conversations(id,selection) VALUES(?,?)')
        .run(id, JSON.stringify(selectionSchema.parse(selection)));
      if (this.historyWorkspace) this.bindWorkspace(id, this.historyWorkspace);
      else this.invalidate(id);
      this.shared.listRevision++;
      return id;
    } catch {
      throw new FutrynError('STORAGE');
    }
  }
  updateSelection(id: string, selection: Selection): void {
    const parsed = selectionSchema.safeParse(selection);
    if (!parsed.success) throw new FutrynError('INVALID_INPUT');
    try {
      this.db
        .transaction(() => {
          const exists = this.db.query('SELECT 1 FROM conversations WHERE id=?').get(id);
          if (!exists) throw new FutrynError('NOT_FOUND');
          this.journal.abandonDead(id);
          if (
            this.db
              .query("SELECT 1 FROM execution_turns WHERE conversation=? AND state IN ('pending','running')")
              .get(id)
          )
            throw new FutrynError('POLICY');
          this.db.query('UPDATE conversations SET selection=? WHERE id=?').run(JSON.stringify(parsed.data), id);
        })
        .immediate();
      this.invalidate(id);
    } catch (error) {
      if (error instanceof FutrynError) throw error;
      throw new FutrynError('STORAGE');
    }
  }
  fork(id: string, selection: Selection): SessionRecord {
    try {
      return this.db
        .transaction(() => {
          const row = this.db.query('SELECT workspace FROM conversations WHERE id=?').get(id) as {
            workspace: string | null;
          } | null;
          if (!row) throw new FutrynError('NOT_FOUND');
          this.journal.abandonDead(id);
          if (
            this.db
              .query("SELECT 1 FROM execution_turns WHERE conversation=? AND state IN ('pending','running')")
              .get(id)
          )
            throw new FutrynError('POLICY');
          const source = this.get(id);
          if (!source) throw new FutrynError('NOT_FOUND');
          const next = this.create(selection);
          if (row.workspace !== null) {
            this.db.query('UPDATE conversations SET workspace=? WHERE id=?').run(row.workspace, next);
            this.invalidate(next);
          }
          for (const directory of this.listInstructionDirectories(id)) {
            this.addInstructionDirectory(next, directory);
          }
          const messages = source.recovery?.messages ?? source.messages.map(toMessage);
          this.copyContextPrefix(next, id, messages);
          for (const message of messages) {
            if (message.attachments?.length && message.toolCallId)
              this.saveAttachments(next, message.toolCallId, message.attachments);
          }
          if (source.recovery?.task)
            this.saveTask(next, {
              ...source.recovery.task,
              verifiedActions: source.recovery.task.verifiedActions.filter(a => !a.status.startsWith('verified:')),
              state: 'unfinished',
              pending: ['Revalidate prior artifact evidence in this workspace before making changes.'],
            });
          if (source.recovery?.compaction) {
            const compaction = source.recovery.compaction;
            const copied = this.recover(next).messages;
            if (compaction.throughRevision >= 0 && compaction.throughRevision <= copied.length) {
              const prefix = copied.slice(0, compaction.throughRevision);
              const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
              const durableHash = hash(prefix.map(({attachments: _attachments, ...durable}) => durable));
              const legacyHash = hash(prefix);
              if (compaction.sourceHash === durableHash || compaction.sourceHash === legacyHash)
                this.saveContextSnapshot(next, {...compaction, sourceHash: durableHash});
            }
          }
          return this.get(next)!;
        })
        .immediate();
    } catch (error) {
      if (error instanceof FutrynError) throw error;
      throw new FutrynError('STORAGE');
    }
  }
  /** Copied/synthetic context is not a new prompt submission and must not enter prompt history. */
  copyContextPrefix(id: string, fromId: string, prefix: readonly Message[]): number {
    return this.db
      .transaction(() => {
        const recovery = this.recover(fromId);
        const events = recovery.turns.flatMap(turn => turn.events);
        const bySeq = new Map(events.map(event => [event.seq, event]));
        const sources = new Map(recovery.messageSources?.map(source => [source.index, source]));
        const userRevisions = new Map<string, number>();
        const inheritedByIndex = new Map<number, InheritedContinuation>();
        let matched = 0;
        // Only matching prefix occurrences can contribute metadata (call ids can repeat in later turns).
        for (; matched < prefix.length; matched++) {
          const copy = prefix[matched]!;
          const original = recovery.messages[matched];
          if (
            !original ||
            copy.role !== original.role ||
            copy.content !== original.content ||
            copy.toolCallId !== original.toolCallId ||
            JSON.stringify(copy.toolCalls) !== JSON.stringify(original.toolCalls)
          )
            break;
          const source = sources.get(matched);
          if (!source) continue;
          if ('inherited' in source) {
            inheritedByIndex.set(matched, source.inherited);
            continue;
          }
          const event = bySeq.get(source.seq);
          if (event?.data.type === 'user.accepted' || event?.data.type === 'user.steered') {
            userRevisions.set(`user:${event.seq}`, matched + 1);
            inheritedByIndex.set(matched, {kind: 'user'});
          } else if (event?.data.type === 'tool.result') {
            const {
              content: _content,
              attachments: _attachments,
              evidenceOutputId: _archive,
              ...result
            } = event.data.result;
            inheritedByIndex.set(matched, {kind: 'tool-result', at: event.at, result});
          }
        }
        for (const {data} of events) {
          if (data.type !== 'requirement.superseded') continue;
          const oldRevision = userRevisions.get(data.id);
          const newRevision = userRevisions.get(data.byId);
          if (oldRevision && newRevision)
            inheritedByIndex.set(oldRevision - 1, {kind: 'user', supersededBy: newRevision});
        }
        let revision = 0;
        for (const [index, message] of prefix.entries()) {
          const source = inheritedByIndex.get(index);
          const eligible = source?.kind !== 'user' || !source.supersededBy || source.supersededBy <= matched;
          revision = this.appendContext(id, message, eligible ? source : {kind: 'user'});
        }
        return revision;
      })
      .immediate();
  }

  appendContext(id: string, message: Message, source?: InheritedContinuation): number {
    return this.db
      .transaction(() => {
        const revision = this.append(id, message, 'committed', undefined, false);
        this.db.query('UPDATE messages SET created_at=NULL WHERE conversation=? AND revision=?').run(id, revision);
        if (source)
          this.db
            .query(
              "UPDATE messages SET parts=json_set(COALESCE(parts,'{}'),'$.inheritedContinuation',json(?)) WHERE conversation=? AND revision=?",
            )
            .run(JSON.stringify(inheritedContinuationSchema.parse(this.clean(source))), id, revision);
        this.db.query('DELETE FROM prompt_history WHERE conversation=? AND id=?').run(id, `message:${revision}`);
        this.invalidate(id);
        return revision;
      })
      .immediate();
  }
  append(
    id: string,
    message: Message,
    state: 'pending' | 'committed',
    receipt?: TurnReceipt,
    includeHistory = true,
  ): number {
    try {
      return this.db
        .transaction(() => {
          const original = messageSchema.parse(message);
          const {providerReplay, ...visible} = original;
          const clean = this.clean(visible) as Omit<Message, 'providerReplay'>;
          // Opaque signatures/encrypted bytes must stay exact. Plaintext and canonical tool inputs
          // still obey normal redaction; altering signed plaintext invalidates the whole envelope.
          const safe =
            providerReplay &&
            JSON.stringify(clean) === JSON.stringify(visible) &&
            providerReplay.parts.every(part => part.type === 'tool-call' || this.redact(part.text) === part.text);
          message = messageSchema.parse({...clean, ...(safe ? {providerReplay} : {})});
          const row = this.db
            .query('UPDATE conversations SET revision=revision+1 WHERE id=? RETURNING revision')
            .get(id) as {revision: number} | null;
          if (!row) throw new FutrynError('STORAGE');
          this.db
            .query(
              'INSERT INTO messages (conversation, revision, role, content, state, parts, created_at) VALUES(?,?,?,?,?,?,?)',
            )
            .run(
              id,
              row.revision,
              message.role,
              message.content,
              state,
              encodeParts(message),
              new Date().toISOString(),
            );
          if (includeHistory && message.role === 'user')
            this.recordPrompt(id, `message:${row.revision}`, message.content);
          if (receipt)
            this.db
              .query('INSERT INTO turn_receipts VALUES(?,?,?)')
              .run(id, row.revision, JSON.stringify(turnReceiptSchema.parse(this.clean(receipt))));
          return row.revision;
        })
        .immediate();
    } catch {
      throw new FutrynError('STORAGE');
    } finally {
      this.invalidate(id);
    }
  }
  complete(id: string, revision: number, message: Message, receipt?: TurnReceipt, intermediate: Message[] = []): void {
    try {
      this.db
        .transaction(() => {
          const row = this.db.query('SELECT revision FROM conversations WHERE id=?').get(id) as {
            revision: number;
          } | null;
          if (row?.revision !== revision) throw new FutrynError('STORAGE');
          const result = this.db
            .query("UPDATE messages SET state='committed' WHERE conversation=? AND revision=? AND state='pending'")
            .run(id, revision);
          if (result.changes !== 1) throw new FutrynError('STORAGE');
          // Tool rounds of this turn are committed together with the final answer, never on their own.
          for (const step of intermediate) this.appendContext(id, messageSchema.parse(step));
          this.append(id, messageSchema.parse(message), 'committed');
          if (receipt) this.writeReceipt(id, revision, receipt);
          this.journal.finish(id, revision, 'completed');
        })
        .immediate();
      this.invalidate(id);
    } catch {
      throw new FutrynError('STORAGE');
    }
  }
  private writeReceipt(id: string, revision: number, receipt: TurnReceipt): void {
    const result = this.db
      .query('UPDATE turn_receipts SET data=? WHERE conversation=? AND revision=?')
      .run(JSON.stringify(turnReceiptSchema.parse(this.clean(receipt))), id, revision);
    if (result.changes !== 1) throw new FutrynError('STORAGE');
  }
  /** Fold into an agent receipt when available; otherwise retain separate session billing. */
  addUsage(id: string, usage: import('@cosmew/contracts').Usage): void {
    try {
      this.db
        .transaction(() => {
          const rows = this.db
            .query('SELECT revision,data FROM turn_receipts WHERE conversation=? ORDER BY revision DESC')
            .all(id) as {revision: number; data: string}[];
          for (const row of rows) {
            const receipt = turnReceiptSchema.parse(JSON.parse(row.data));
            if (receipt.kind === 'user-shell') continue;
            receipt.usage = combineUsage(receipt.usage, usage);
            this.writeReceipt(id, row.revision, receipt);
            return;
          }
          const previous = this.db.query('SELECT data FROM session_usage WHERE conversation=?').get(id) as {
            data: string;
          } | null;
          const total = combineUsage(previous ? usageSchema.parse(JSON.parse(previous.data)) : null, usage);
          this.db
            .query(
              'INSERT INTO session_usage(conversation,data) VALUES(?,?) ON CONFLICT(conversation) DO UPDATE SET data=excluded.data',
            )
            .run(id, JSON.stringify(usageSchema.parse(this.clean(total))));
        })
        .immediate();
    } catch {
      throw new FutrynError('STORAGE');
    } finally {
      this.invalidate(id);
    }
  }
  observeTurn(id: string, revision: number, receipt: TurnReceipt): void {
    try {
      this.writeReceipt(id, revision, receipt);
      this.invalidate(id);
    } catch {
      throw new FutrynError('STORAGE');
    }
  }
  interrupt(id: string, revision: number, receipt?: TurnReceipt, appliedSteps: Message[] = []): void {
    try {
      this.db
        .transaction(() => {
          const state = appliedSteps.length ? 'committed' : 'interrupted';
          const updated = this.db
            .query("UPDATE messages SET state=? WHERE conversation=? AND revision=? AND state='pending'")
            .run(state, id, revision);
          if (appliedSteps.length && updated.changes !== 1) throw new FutrynError('STORAGE');
          // Mutating receipts survive interrupted continuations; they are evidence, never replay jobs.
          for (const step of appliedSteps) this.appendContext(id, messageSchema.parse(step));
          if (receipt) this.writeReceipt(id, revision, receipt);
          this.journal.finish(
            id,
            revision,
            receipt?.outcome === 'cancelled'
              ? 'cancelled'
              : receipt?.outcome === 'interrupted'
                ? 'interrupted'
                : 'failed',
            receipt?.errorCode,
          );
        })
        .immediate();
      this.invalidate(id);
    } catch {
      throw new FutrynError('STORAGE');
    }
  }
  /** Immutable workspace identity; resuming elsewhere never relabels old prompts. */
  bindWorkspace(id: string, workspace: string): void {
    this.db.query('UPDATE conversations SET workspace=? WHERE id=? AND workspace IS NULL').run(workspace, id);
    this.invalidate(id);
  }
  /**
   * A project-independent chat (ADR 0196) that gained workspace tools before its first message becomes a
   * project session. A session with history keeps its identity.
   */
  promoteEmptyGlobalSession(id: string, workspace: string): boolean {
    return this.retagEmptyWorkspace(id, GLOBAL_WORKSPACE_ID, workspace);
  }
  /** A new chat-only session is created under the launch workspace and retagged before it has any message. */
  demoteEmptyToGlobal(id: string, workspace: string): boolean {
    return this.retagEmptyWorkspace(id, workspace, GLOBAL_WORKSPACE_ID);
  }
  private retagEmptyWorkspace(id: string, from: string, to: string): boolean {
    const result = this.db
      .query(
        `UPDATE conversations SET workspace=? WHERE id=? AND workspace=?
         AND NOT EXISTS (SELECT 1 FROM messages WHERE conversation=conversations.id)`,
      )
      .run(to, id, from);
    if (result.changes > 0) this.invalidate(id);
    return result.changes > 0;
  }
  /** Read identity without triggering conversation recovery or loading its history. */
  workspace(id: string): string | null | undefined {
    const row = this.db.query('SELECT workspace FROM conversations WHERE id=?').get(id) as {
      workspace: string | null;
    } | null;
    return row?.workspace;
  }
  private recordPrompt(sessionId: string, id: string, content: string): void {
    const owner = this.db.query('SELECT workspace FROM conversations WHERE id=?').get(sessionId) as {
      workspace: string | null;
    } | null;
    this.db
      .query('INSERT OR IGNORE INTO prompt_history(conversation,id,workspace,at,content) VALUES(?,?,?,?,?)')
      .run(
        sessionId,
        id,
        this.historyWorkspace ?? owner?.workspace ?? null,
        new Date().toISOString(),
        this.redact(content).slice(0, 16000),
      );
    // COUNT(*) uses SQLite's table-count fast path; avoid walking/sorting prompt_history until over cap.
    const {count} = this.db.query('SELECT COUNT(*) AS count FROM prompt_history').get() as {count: number};
    if (count > 5000)
      this.db
        .query(
          'DELETE FROM prompt_history WHERE rowid IN (SELECT rowid FROM prompt_history ORDER BY at DESC,rowid DESC LIMIT -1 OFFSET 5000)',
        )
        .run();
  }
  promptHistory(input: {
    scope: PromptHistoryScope;
    sessionId?: string;
    workspace: string;
    limit?: number;
  }): PromptHistoryEntry[] {
    const limit = Math.max(1, Math.min(200, Math.floor(input.limit ?? 100)));
    const predicate =
      input.scope === 'session' ? 'h.conversation=?' : input.scope === 'project' ? 'h.workspace=?' : '1=1';
    const args =
      input.scope === 'session' ? [input.sessionId ?? ''] : input.scope === 'project' ? [input.workspace] : [];
    const rows = this.db
      .query(
        `SELECT h.conversation AS sessionId,h.id,h.content,h.at AS timestamp
      FROM prompt_history h WHERE h.conversation NOT IN (SELECT id FROM subagent_sessions)
      AND NOT EXISTS (SELECT 1 FROM input_retractions r WHERE r.conversation=h.conversation AND r.id=h.id)
      AND ${predicate} ORDER BY h.at DESC,h.rowid DESC LIMIT ?`,
      )
      .all(...args, limit) as PromptHistoryEntry[];
    return rows.map(r => ({...r, id: `${r.sessionId}:${r.id}`, content: this.redact(r.content).slice(0, 16000)}));
  }
  /** Project picker summaries directly from SQLite without materializing historical messages. */
  private projectedSessions(workspace?: string, includeOthers = false): SessionSummary[] {
    try {
      const scoped = workspace !== undefined && !includeOthers;
      // With `includeOthers`, the current project and global chats are ranked first inside the row limit so a
      // busy neighbour project cannot push them out of the picker.
      const rankOwn = workspace !== undefined && includeOthers;
      const rows = this.db
        .query(
          `
        WITH recent AS (
          SELECT id, selection, revision, title, workspace, rowid AS sessionOrder,
            COALESCE((SELECT MAX(m.rowid) FROM messages m WHERE m.conversation=conversations.id),0) AS messageOrder
          FROM conversations
          WHERE id NOT IN (SELECT id FROM subagent_sessions) ${scoped ? 'AND workspace=?' : ''}
          ORDER BY ${rankOwn ? '(workspace=? OR workspace=?) DESC, ' : ''}messageOrder DESC, sessionOrder DESC LIMIT 200
        )
        SELECT recent.*,
          (SELECT count(*) FROM messages WHERE conversation=recent.id AND state='committed') AS messageCount,
          (SELECT content FROM messages WHERE conversation=recent.id AND role='user' ORDER BY revision LIMIT 1) AS firstUser,
          last.content AS lastContent, last.state AS lastState,
          (SELECT owner_pid FROM execution_turns WHERE conversation=recent.id
            AND state IN ('pending','running') ORDER BY user_revision DESC LIMIT 1) AS liveOwner,
          (SELECT MIN(e.at) FROM conversation_events e WHERE e.conversation=recent.id AND e.turn_id=(
            SELECT id FROM execution_turns WHERE conversation=recent.id
            AND state IN ('pending','running') ORDER BY user_revision DESC LIMIT 1)) AS turnStartedAt
        FROM recent LEFT JOIN messages last ON last.rowid=(
          SELECT rowid FROM messages WHERE conversation=recent.id ORDER BY revision DESC LIMIT 1
        )
        ORDER BY recent.messageOrder DESC, recent.sessionOrder DESC
      `,
        )
        .all(...(scoped ? [workspace] : rankOwn ? [workspace, GLOBAL_WORKSPACE_ID] : [])) as {
        id: string;
        workspace: string | null;
        turnStartedAt: string | null;
        selection: string;
        revision: number;
        title: string | null;
        messageCount: number;
        firstUser: string | null;
        lastContent: string | null;
        lastState: SessionSummary['lastState'] | null;
        liveOwner: number | null;
      }[];
      return rows.map(row => {
        const {id, revision, messageCount} = row;
        // Listing also detects abandoned foreign turns through recover().
        const orphan = row.liveOwner != null && row.liveOwner !== process.pid && !isProcessAlive(row.liveOwner);
        let lastState = row.lastState;
        if (orphan) {
          this.recoverOrphan(id);
          const refreshed = this.db
            .query('SELECT state FROM messages WHERE conversation=? ORDER BY revision DESC LIMIT 1')
            .get(id) as {state: SessionSummary['lastState']} | null;
          lastState = refreshed?.state ?? lastState;
        }
        const scope = sessionScopeFromWorkspace(row.workspace);
        const running = row.liveOwner != null && !orphan;
        return {
          id,
          revision,
          messageCount,
          ...(scope === 'project'
            ? {workspace: row.workspace!, ...(workspace === undefined ? {} : {local: row.workspace === workspace})}
            : {}),
          scope,
          activity: {
            state: running ? ('running' as const) : ('idle' as const),
            ...(running && row.turnStartedAt ? {startedAt: row.turnStartedAt} : {}),
            shellTasks: 0,
            agentTasks: 0,
          },
          title:
            row.title?.trim() || row.firstUser?.replace(/\s+/g, ' ').trim().slice(0, 60) || `Session ${id.slice(0, 8)}`,
          selection: selectionSchema.parse(JSON.parse(row.selection)),
          lastState: lastState ?? 'idle',
          preview:
            row.lastContent === null ? 'No messages yet' : row.lastContent.replace(/\s+/g, ' ').trim().slice(0, 80),
        };
      });
    } catch {
      throw new FutrynError('STORAGE');
    }
  }

  private recoverOrphan(id: string): void {
    try {
      const messages = this.db
        .query('SELECT revision,role,content,state,parts FROM messages WHERE conversation=? ORDER BY revision')
        .all(id) as StoredRow[];
      this.journal.recover(id, messages.map(decodeRow));
    } catch {
      // A corrupt journal cannot block session listing.
    }
  }

  /** `includeOthers` keeps sessions of other projects (labelled by `workspace`/`scope`) for grouped history. */
  list(workspace?: string, options: {includeOthers?: boolean} = {}): SessionSummary[] {
    return this.projectedSessions(workspace, options.includeOthers === true);
  }
  /** Read quota-bearing sources without loading transcripts, attachments, or recovery journals. */
  listQuotaSources(workspace: string): Pick<UsageBreakdown, 'accountId' | 'providerId' | 'modelId' | 'quota'>[] {
    try {
      const rows = this.db
        .query(
          `
        WITH receipts AS (
          SELECT r.data, '$.usage.breakdown' AS path
          FROM conversations c JOIN turn_receipts r ON r.conversation = c.id
          WHERE c.workspace IN (?1, ?2) AND c.id NOT IN (SELECT id FROM subagent_sessions)
          UNION ALL
          SELECT u.data, '$.breakdown'
          FROM conversations c JOIN session_usage u ON u.conversation = c.id
          WHERE c.workspace IN (?1, ?2) AND c.id NOT IN (SELECT id FROM subagent_sessions)
        )
        SELECT source.value AS data
        FROM receipts, json_each(receipts.data, receipts.path) AS source
        WHERE source.type = 'object' AND json_type(source.value, '$.quota') = 'array'
          AND json_type(source.value, '$.accountId') = 'text'
      `,
        )
        .all(workspace, GLOBAL_WORKSPACE_ID) as {data: string}[];
      return rows.flatMap(row => {
        const parsed = usageBreakdownSchema.safeParse(JSON.parse(row.data));
        if (!parsed.success) return [];
        const {accountId, providerId, modelId, quota} = parsed.data;
        return [{accountId, providerId, modelId, quota}];
      });
    } catch {
      throw new FutrynError('STORAGE');
    }
  }
  rename(id: string, title: string): boolean {
    try {
      const cleaned = this.redact(title)
        .replace(/[\x00-\x1f\x7f]+/g, ' ')
        .trim()
        .slice(0, 200);
      const updated =
        this.db.query('UPDATE conversations SET title=? WHERE id=?').run(cleaned || null, id).changes === 1;
      if (updated) this.invalidate(id);
      return updated;
    } catch {
      throw new FutrynError('STORAGE');
    }
  }
  get(id: string): SessionRecord | undefined {
    try {
      const cached = this.sessionCache.get(id);
      const versionBefore = this.dbVersion(id);
      if (cached && !cached.hasLiveForeignOwner && cached.dbVersion === versionBefore) {
        return cloneSessionRecord(cached.value);
      }

      const readAll = ():
        | {kind: 'missing'}
        | {kind: 'needsAbandon'}
        | {
            kind: 'ok';
            record: SessionRecord;
            recovery: import('@cosmew/contracts').RecoveredConversation;
            journalEntry?: JournalCacheEntry;
            version: string;
            hasLiveForeignOwner: boolean;
            hasMedia: boolean;
          } => {
        const row = this.db.query('SELECT id, selection, revision, title FROM conversations WHERE id=?').get(id) as {
          id: string;
          selection: string;
          revision: number;
          title: string | null;
        } | null;
        if (!row) return {kind: 'missing'};
        const selection = selectionSchema.parse(JSON.parse(row.selection));
        const messages = (
          this.db
            .query(
              'SELECT revision, role, content, state, parts FROM messages WHERE conversation=? ORDER BY revision ASC',
            )
            .all(row.id) as StoredRow[]
        ).map(decodeRow);
        const journalPass = this.journal.recoverInCurrentTransaction(id, messages);
        if (journalPass.needsAbandon) return {kind: 'needsAbandon'};
        const rawRecovery = journalPass.recovered;
        const media = this.loadAttachments(id);
        const recovery = rawRecovery.messages
          ? {...rawRecovery, messages: this.withAttachments(id, rawRecovery.messages, media)}
          : rawRecovery;
        const extraUsage = this.db.query('SELECT data FROM session_usage WHERE conversation=?').get(id) as {
          data: string;
        } | null;
        const withMedia = this.withAttachments(id, messages, media).map(
          ({inheritedContinuation: _source, ...message}) => message,
        );
        const firstUser = messages.find(m => m.role === 'user')?.content ?? '';
        const lastMsg = messages.at(-1);
        const turns = (
          this.db.query('SELECT data FROM turn_receipts WHERE conversation=? ORDER BY revision').all(id) as {
            data: string;
          }[]
        ).map(receiptRow => turnReceiptSchema.parse(JSON.parse(receiptRow.data)));
        const record: SessionRecord = {
          id: row.id,
          title:
            row.title?.trim() || firstUser.replace(/\s+/g, ' ').trim().slice(0, 60) || `Session ${row.id.slice(0, 8)}`,
          selection,
          revision: row.revision,
          messageCount: messages.filter(m => m.state === 'committed').length,
          lastState: lastMsg?.state ?? 'idle',
          preview: lastMsg ? lastMsg.content.replace(/\s+/g, ' ').trim().slice(0, 80) : 'No messages yet',
          messages: withMedia,
          ...(extraUsage ? {additionalUsage: usageSchema.parse(JSON.parse(extraUsage.data))} : {}),
          recovery,
          turns,
        };
        const version = this.dbVersion(id);
        return {
          kind: 'ok',
          record,
          recovery,
          journalEntry: journalPass.cacheEntry,
          version,
          hasLiveForeignOwner: journalPass.hasLiveForeignOwner,
          hasMedia: media.size > 0,
        };
      };

      const inTxn = this.db.inTransaction;
      let outcome = inTxn ? readAll() : this.db.transaction(readAll)();
      if (outcome.kind === 'needsAbandon') {
        if (inTxn) {
          this.journal.abandonDead(id);
          outcome = readAll();
          if (outcome.kind === 'needsAbandon') throw new FutrynError('STORAGE');
        } else {
          this.journal.abandonDeadTransaction(id);
          outcome = this.db.transaction(readAll)();
          if (outcome.kind === 'needsAbandon') {
            outcome = this.db
              .transaction(() => {
                this.journal.abandonDead(id);
                return readAll();
              })
              .immediate();
            if (outcome.kind === 'needsAbandon') throw new FutrynError('STORAGE');
          }
        }
      }
      if (outcome.kind === 'missing') {
        this.invalidate(id);
        return undefined;
      }
      if (!inTxn) {
        if (outcome.hasMedia) this.retainMediaFor(id);
        if (outcome.journalEntry) {
          this.journal.commitCacheEntry(id, {...outcome.journalEntry, dbVersion: outcome.version});
        }
        setBoundedCache(
          this.recoverCache,
          id,
          {dbVersion: outcome.version, hasLiveForeignOwner: outcome.hasLiveForeignOwner, value: outcome.recovery},
          MAX_SESSION_CACHE_ENTRIES,
        );
        setBoundedCache(
          this.sessionCache,
          id,
          {dbVersion: outcome.version, hasLiveForeignOwner: outcome.hasLiveForeignOwner, value: outcome.record},
          MAX_SESSION_CACHE_ENTRIES,
        );
      }
      return cloneSessionRecord(outcome.record);
    } catch {
      this.invalidate(id);
      throw new FutrynError('STORAGE');
    }
  }
  private unlinkUnreferencedPlanFiles(paths: readonly string[]): void {
    try {
      const database = this.db.query('PRAGMA database_list').get() as {file: string} | null;
      if (!database?.file) return;
      const plansDir = resolve(dirname(database.file), 'plans');
      const dirStat = lstatSync(plansDir, {throwIfNoEntry: false});
      if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return;
      if (process.getuid && dirStat.uid !== process.getuid()) return;
      for (const planPath of paths) {
        try {
          const target = resolve(planPath);
          if (dirname(target) !== plansDir || !target.endsWith('.md')) continue;
          const fileStat = lstatSync(target, {throwIfNoEntry: false});
          if (!fileStat || fileStat.isSymbolicLink() || !fileStat.isFile()) continue;
          unlinkSync(target);
        } catch {
          // Best-effort cleanup after commit; SQLite state is already removed.
        }
      }
    } catch {
      // Best-effort cleanup after commit.
    }
  }
  delete(id: string): boolean {
    try {
      const planPathsToDelete: string[] = [];
      const deleted = this.db
        .transaction(() => {
          const hasArchive = !!this.db
            .query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tool_output_archive'")
            .get();
          const candidatePaths = new Set<string>();
          const removeConversation = (targetId: string): boolean => {
            this.journal.abandonDead(targetId);
            if (
              this.db
                .query("SELECT 1 FROM execution_turns WHERE conversation=? AND state IN ('pending','running')")
                .get(targetId)
            )
              throw new FutrynError('POLICY');
            const children = this.db
              .query('SELECT id FROM subagent_sessions WHERE parent_conversation=?')
              .all(targetId) as {id: string}[];
            for (const child of children) removeConversation(child.id);
            const planRow = this.db
              .query('SELECT data FROM session_plan_approval WHERE conversation=?')
              .get(targetId) as {data: string} | null;
            if (planRow) {
              try {
                const parsed = JSON.parse(planRow.data) as {path?: unknown};
                if (typeof parsed.path === 'string' && parsed.path) candidatePaths.add(parsed.path);
              } catch {
                // Corrupt plan metadata should not block session deletion.
              }
            }
            this.db.query('DELETE FROM subagent_sessions WHERE id=? OR parent_conversation=?').run(targetId, targetId);
            this.db.query('DELETE FROM next_turn_input WHERE conversation=?').run(targetId);
            this.db.query('DELETE FROM prompt_history WHERE conversation=?').run(targetId);
            this.db.query('DELETE FROM background_task_history WHERE conversation=?').run(targetId);
            this.db.query('DELETE FROM turn_checkpoints WHERE session_id=?').run(targetId);
            this.db
              .query('DELETE FROM rewind_events WHERE session_id=? OR target_session_id=?')
              .run(targetId, targetId);
            this.db.query('DELETE FROM redo_snapshots WHERE target_session_id=?').run(targetId);
            this.db.query('DELETE FROM input_retractions WHERE conversation=?').run(targetId);
            this.db.query('DELETE FROM tool_attachments WHERE conversation=?').run(targetId);
            this.db.query('DELETE FROM session_instructions WHERE conversation=?').run(targetId);
            this.db.query('DELETE FROM session_plan WHERE conversation=?').run(targetId);
            this.db.query('DELETE FROM session_plan_approval WHERE conversation=?').run(targetId);
            this.db.query('DELETE FROM conversation_events WHERE conversation=?').run(targetId);
            this.db.query('DELETE FROM execution_turns WHERE conversation=?').run(targetId);
            this.db.query('DELETE FROM conversation_checkpoints WHERE conversation=?').run(targetId);
            this.db.query('DELETE FROM turn_receipts WHERE conversation=?').run(targetId);
            this.db.query('DELETE FROM messages WHERE conversation=?').run(targetId);
            if (hasArchive) this.db.query('DELETE FROM tool_output_archive WHERE session=?').run(targetId);
            const res = this.db.query('DELETE FROM conversations WHERE id=?').run(targetId);
            this.shared.listRevision++;
            this.invalidate(targetId);
            this.journal.invalidate(targetId);
            return res.changes > 0;
          };
          const ok = removeConversation(id);
          if (ok && candidatePaths.size) {
            for (const planPath of candidatePaths) {
              const stillReferenced = this.db
                .query(
                  "SELECT 1 FROM session_plan_approval WHERE json_valid(data) AND json_extract(data, '$.path')=? LIMIT 1",
                )
                .get(planPath);
              if (!stillReferenced) planPathsToDelete.push(planPath);
            }
          }
          return ok;
        })
        .immediate();
      if (deleted && planPathsToDelete.length) this.unlinkUnreferencedPlanFiles(planPathsToDelete);
      return deleted;
    } catch (e) {
      if (e instanceof FutrynError) throw e;
      throw new FutrynError('STORAGE');
    }
  }
}
