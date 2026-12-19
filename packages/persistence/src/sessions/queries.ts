import type {Database} from 'bun:sqlite';
import {
  FutrynError,
  GLOBAL_WORKSPACE_ID,
  selectionSchema,
  sessionScopeFromWorkspace,
  turnReceiptSchema,
  usageBreakdownSchema,
  usageSchema,
  type PromptHistoryEntry,
  type PromptHistoryScope,
  type RecoveredConversation,
  type SessionInterventionStats,
  type SessionRecord,
  type SessionSummary,
  type UsageBreakdown,
} from '@cosmew/contracts';
import type {JournalCacheEntry} from '../journal/recovery';
import {isProcessAlive} from '../journal/revisions';
import {loadAttachments, withAttachments} from './execution-inbox';
import {cloneSessionRecord, decodeRow, setBoundedCache} from './serialization';
import {
  MAX_SESSION_CACHE_ENTRIES,
  dbVersion,
  invalidateSession,
  retainMediaFor,
  type SessionStoreContext,
  type StoredRow,
} from './types';

/** Đọc danh tính mà không kích hoạt phục hồi hội thoại hay nạp lịch sử của nó. */
export function getSessionWorkspace(db: Database, id: string): string | null | undefined {
  const row = db.query('SELECT workspace FROM conversations WHERE id=?').get(id) as {
    workspace: string | null;
  } | null;
  return row?.workspace;
}

/** Thống kê số lần người dùng tự tay từ chối tool, hủy lượt hoặc sửa/quay lui trong một phiên (không dùng git). */
export function getSessionInterventionStats(db: Database, id: string): SessionInterventionStats {
  try {
    const row = db
      .query(
        `
      WITH RECURSIVE
        lineage(session_id) AS (
          SELECT ?
          UNION
          SELECT r.session_id
          FROM rewind_events r
          JOIN lineage l ON r.target_session_id = l.session_id
          WHERE r.scope NOT IN ('redo', 'summarize')
            AND r.session_id <> r.target_session_id
        ),
        session_tree(session_id) AS (
          SELECT session_id FROM lineage
          UNION
          SELECT s.id
          FROM subagent_sessions s
          JOIN session_tree t ON s.parent_conversation = t.session_id
        )
      SELECT
        (SELECT COUNT(*) FROM tool_audit
          WHERE conversation IN (SELECT session_id FROM session_tree)
            AND phase='decided' AND decision='deny' AND reason='user') AS rejected,
        (SELECT COUNT(*) FROM execution_turns
          WHERE conversation IN (SELECT session_id FROM lineage)
            AND state='cancelled') AS cancelled,
        (SELECT COUNT(*) FROM rewind_events
          WHERE target_session_id IN (SELECT session_id FROM lineage)
            AND scope NOT IN ('redo', 'summarize'))
        + (SELECT COUNT(*) FROM input_retractions
          WHERE conversation IN (SELECT session_id FROM lineage)
            AND COALESCE(reason, 'user') <> 'move-to-inbox') AS reverted
    `,
      )
      .get(id) as {rejected: number; cancelled: number; reverted: number} | null;
    return {
      rejected: row?.rejected ?? 0,
      cancelled: row?.cancelled ?? 0,
      reverted: row?.reverted ?? 0,
    };
  } catch {
    throw new FutrynError('STORAGE');
  }
}

export function queryPromptHistory(
  ctx: SessionStoreContext,
  input: {
    scope: PromptHistoryScope;
    sessionId?: string;
    workspace: string;
    limit?: number;
  },
): PromptHistoryEntry[] {
  const limit = Math.max(1, Math.min(200, Math.floor(input.limit ?? 100)));
  const predicate =
    input.scope === 'session' ? 'h.conversation=?' : input.scope === 'project' ? 'h.workspace=?' : '1=1';
  const args = input.scope === 'session' ? [input.sessionId ?? ''] : input.scope === 'project' ? [input.workspace] : [];
  const rows = ctx.db
    .query(
      `SELECT h.conversation AS sessionId,h.id,h.content,h.at AS timestamp
    FROM prompt_history h WHERE h.conversation NOT IN (SELECT id FROM subagent_sessions)
    AND NOT EXISTS (SELECT 1 FROM input_retractions r WHERE r.conversation=h.conversation AND r.id=h.id)
    AND ${predicate} ORDER BY h.at DESC,h.rowid DESC LIMIT ?`,
    )
    .all(...args, limit) as PromptHistoryEntry[];
  return rows.map(r => ({...r, id: `${r.sessionId}:${r.id}`, content: ctx.redact(r.content).slice(0, 16000)}));
}

function recoverOrphan(ctx: SessionStoreContext, id: string): void {
  try {
    const messages = ctx.db
      .query('SELECT revision,role,content,state,parts FROM messages WHERE conversation=? ORDER BY revision')
      .all(id) as StoredRow[];
    ctx.journal.recover(id, messages.map(decodeRow));
  } catch {
    // Journal bị hỏng không được chặn thao tác liệt kê session.
  }
}

/** Chiếu bản tóm tắt cho bộ chọn trực tiếp từ SQLite mà không dựng toàn bộ tin nhắn lịch sử. */
export function projectedSessions(
  ctx: SessionStoreContext,
  workspace?: string,
  includeOthers = false,
): SessionSummary[] {
  try {
    const scoped = workspace !== undefined && !includeOthers;
    // Với `includeOthers`, dự án hiện tại và các cuộc chat toàn cục được xếp đầu trong giới hạn dòng để
    // dự án lân cận hoạt động nhiều không đẩy chúng khỏi bộ chọn.
    const rankOwn = workspace !== undefined && includeOthers;
    const rows = ctx.db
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
      // Thao tác liệt kê cũng phát hiện các turn bên ngoài bị bỏ dở thông qua recover().
      const orphan = row.liveOwner != null && row.liveOwner !== process.pid && !isProcessAlive(row.liveOwner);
      let lastState = row.lastState;
      if (orphan) {
        recoverOrphan(ctx, id);
        const refreshed = ctx.db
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

/** Đọc các nguồn tính hạn mức mà không nạp bản ghi hội thoại, tệp đính kèm hay journal phục hồi. */
export function listQuotaSources(
  db: Database,
  workspace: string,
): Pick<UsageBreakdown, 'accountId' | 'providerId' | 'modelId' | 'quota'>[] {
  try {
    const rows = db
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

export function getSession(ctx: SessionStoreContext, id: string): SessionRecord | undefined {
  try {
    const cached = ctx.sessionCache.get(id);
    const versionBefore = dbVersion(ctx, id);
    if (cached && !cached.hasLiveForeignOwner && cached.dbVersion === versionBefore) {
      return cloneSessionRecord(cached.value);
    }

    const readAll = ():
      | {kind: 'missing'}
      | {kind: 'needsAbandon'}
      | {
          kind: 'ok';
          record: SessionRecord;
          recovery: RecoveredConversation;
          journalEntry?: JournalCacheEntry;
          version: string;
          hasLiveForeignOwner: boolean;
          hasMedia: boolean;
        } => {
      const row = ctx.db.query('SELECT id, selection, revision, title FROM conversations WHERE id=?').get(id) as {
        id: string;
        selection: string;
        revision: number;
        title: string | null;
      } | null;
      if (!row) return {kind: 'missing'};
      const selection = selectionSchema.parse(JSON.parse(row.selection));
      const messages = (
        ctx.db
          .query(
            'SELECT revision, role, content, state, parts FROM messages WHERE conversation=? ORDER BY revision ASC',
          )
          .all(row.id) as StoredRow[]
      ).map(decodeRow);
      const journalPass = ctx.journal.recoverInCurrentTransaction(id, messages);
      if (journalPass.needsAbandon) return {kind: 'needsAbandon'};
      const rawRecovery = journalPass.recovered;
      const media = loadAttachments(ctx.db, id);
      const recovery = rawRecovery.messages
        ? {...rawRecovery, messages: withAttachments(ctx.db, id, rawRecovery.messages, media)}
        : rawRecovery;
      const extraUsage = ctx.db.query('SELECT data FROM session_usage WHERE conversation=?').get(id) as {
        data: string;
      } | null;
      const withMedia = withAttachments(ctx.db, id, messages, media).map(
        ({inheritedContinuation: _source, ...message}) => message,
      );
      const firstUser = messages.find(m => m.role === 'user')?.content ?? '';
      const lastMsg = messages.at(-1);
      const turns = (
        ctx.db.query('SELECT data FROM turn_receipts WHERE conversation=? ORDER BY revision').all(id) as {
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
      const version = dbVersion(ctx, id);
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

    const inTxn = ctx.db.inTransaction;
    let outcome = inTxn ? readAll() : ctx.db.transaction(readAll)();
    if (outcome.kind === 'needsAbandon') {
      if (inTxn) {
        ctx.journal.abandonDead(id);
        outcome = readAll();
        if (outcome.kind === 'needsAbandon') throw new FutrynError('STORAGE');
      } else {
        ctx.journal.abandonDeadTransaction(id);
        outcome = ctx.db.transaction(readAll)();
        if (outcome.kind === 'needsAbandon') {
          outcome = ctx.db
            .transaction(() => {
              ctx.journal.abandonDead(id);
              return readAll();
            })
            .immediate();
          if (outcome.kind === 'needsAbandon') throw new FutrynError('STORAGE');
        }
      }
    }
    if (outcome.kind === 'missing') {
      invalidateSession(ctx, id);
      return undefined;
    }
    if (!inTxn) {
      if (outcome.hasMedia) retainMediaFor(ctx, id);
      if (outcome.journalEntry) {
        ctx.journal.commitCacheEntry(id, {...outcome.journalEntry, dbVersion: outcome.version});
      }
      setBoundedCache(
        ctx.recoverCache,
        id,
        {dbVersion: outcome.version, hasLiveForeignOwner: outcome.hasLiveForeignOwner, value: outcome.recovery},
        MAX_SESSION_CACHE_ENTRIES,
      );
      setBoundedCache(
        ctx.sessionCache,
        id,
        {dbVersion: outcome.version, hasLiveForeignOwner: outcome.hasLiveForeignOwner, value: outcome.record},
        MAX_SESSION_CACHE_ENTRIES,
      );
    }
    return cloneSessionRecord(outcome.record);
  } catch {
    invalidateSession(ctx, id);
    throw new FutrynError('STORAGE');
  }
}
