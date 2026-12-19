import type {Database} from 'bun:sqlite';
import {
  FutrynError,
  attachmentSchema,
  isSyntheticSystemNotification,
  messageSchema,
  type Attachment,
  type ExecutionEventData,
  type Message,
  type RecoveredConversation,
  type RetractQueuedOptions,
  type TurnReceipt,
} from '@cosmew/contracts';
import type {JournalCacheEntry} from '../journal/recovery';
import {appendMessage, recordPrompt} from './mutations';
import {cloneRecoveredConversation, decodeRow, setBoundedCache} from './serialization';
import {
  MAX_SESSION_ATTACHMENT_BYTES,
  MAX_SESSION_CACHE_ENTRIES,
  dbVersion,
  invalidateSession,
  retainMediaFor,
  type SessionStoreContext,
  type StoredRow,
} from './types';

/** Tin nhắn tool được khôi phục lại tệp đa phương tiện đã lưu theo call id; không thay đổi gì khác. */
export function loadAttachments(db: Database, id: string): Map<string, Attachment[]> {
  const rows = db.query('SELECT call_id, data FROM tool_attachments WHERE conversation=?').all(id) as {
    call_id: string;
    data: string;
  }[];
  return new Map(rows.map(row => [row.call_id, attachmentSchema.array().parse(JSON.parse(row.data))]));
}

export function withAttachments<T extends Message>(
  db: Database,
  id: string,
  messages: T[],
  byCall = loadAttachments(db, id),
): T[] {
  if (!byCall.size) return messages;
  return messages.map(m =>
    m.role === 'tool' && m.toolCallId && byCall.has(m.toolCallId) ? {...m, attachments: byCall.get(m.toolCallId)} : m,
  );
}

/**
 * Tệp đa phương tiện của một kết quả tool (ADR 0041). Giới hạn theo hội thoại: khi tổng dung lượng vượt
 * `MAX_SESSION_ATTACHMENT_BYTES`, các kết quả cũ nhất mất phần media (vẫn giữ văn bản).
 */
export function saveAttachments(ctx: SessionStoreContext, id: string, callId: string, attachments: Attachment[]): void {
  try {
    const data = JSON.stringify(attachmentSchema.array().max(8).parse(attachments));
    const bytes = attachments.reduce((sum, a) => sum + Math.floor((a.data.length * 3) / 4), 0);
    ctx.db
      .transaction(() => {
        ctx.db
          .query('INSERT OR REPLACE INTO tool_attachments(conversation,call_id,bytes,data) VALUES(?,?,?,?)')
          .run(id, callId, bytes, data);
        const rows = ctx.db
          .query('SELECT position, bytes FROM tool_attachments WHERE conversation=? ORDER BY position DESC')
          .all(id) as {position: number; bytes: number}[];
        let total = 0;
        for (const row of rows) {
          total += row.bytes;
          if (total > MAX_SESSION_ATTACHMENT_BYTES)
            ctx.db.query('DELETE FROM tool_attachments WHERE position=?').run(row.position);
        }
      })
      .immediate();
    invalidateSession(ctx, id);
  } catch {
    throw new FutrynError('STORAGE');
  }
}

/** Hộp thư bền vững, chỉ được tiêu thụ bởi transaction chấp nhận người dùng của beginExecution. */
export function enqueueNextTurn(ctx: SessionStoreContext, id: string, content: string): {id: string; content: string} {
  try {
    const message = messageSchema.parse({role: 'user', content: ctx.redact(content.trim())});
    if (!message.content.trim()) throw new FutrynError('INVALID_INPUT');
    const input = {id: crypto.randomUUID(), content: message.content};
    ctx.db.query('INSERT INTO next_turn_input(conversation,id,content) VALUES(?,?,?)').run(id, input.id, input.content);
    invalidateSession(ctx, id);
    return input;
  } catch (error) {
    if (error instanceof FutrynError) throw error;
    throw new FutrynError('STORAGE');
  }
}

export function listNextTurn(db: Database, id: string): readonly {id: string; content: string}[] {
  try {
    return db.query('SELECT id,content FROM next_turn_input WHERE conversation=? ORDER BY position').all(id) as {
      id: string;
      content: string;
    }[];
  } catch {
    throw new FutrynError('STORAGE');
  }
}

/** Chuyển giao nguyên tử cho send-now: khi gặp sự cố chỉ thấy steering cũ hoặc bản thay thế trong inbox. */
export function moveQueuedInputToInbox(
  ctx: SessionStoreContext,
  id: string,
  live: readonly {steerId: string; content: string}[],
): void {
  ctx.db
    .transaction(() => {
      const items = retractQueuedInput(ctx, id, live, {includeSynthetic: true, retractionReason: 'move-to-inbox'});
      for (const item of items) enqueueNextTurn(ctx, id, item.content);
    })
    .immediate();
}

/** Tuần tự hoá cùng beginExecution; các id đang chạy thuộc quyền sở hữu độc quyền của Conversation. */
export function retractQueuedInput(
  ctx: SessionStoreContext,
  id: string,
  live: readonly {steerId: string; content: string}[] = [],
  options: RetractQueuedOptions & {
    claimedIds?: readonly string[];
    retractionReason?: 'user' | 'move-to-inbox';
  } = {},
): {steerId: string; content: string}[] {
  return ctx.db
    .transaction(() => {
      const recovered = recoverConversation(ctx, id);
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
        ...listNextTurn(ctx.db, id).map(p => ({steerId: p.id, content: p.content})),
      ];
      const retracted = new Set(
        (ctx.db.query('SELECT id FROM input_retractions WHERE conversation=?').all(id) as {id: string}[]).map(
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
      const retractionReason = options.retractionReason ?? 'user';
      for (const item of unique)
        ctx.db
          .query('INSERT OR IGNORE INTO input_retractions(conversation,id,at,reason) VALUES(?,?,?,?)')
          .run(id, item.steerId, new Date().toISOString(), retractionReason);
      for (const item of unique)
        ctx.db.query('DELETE FROM next_turn_input WHERE conversation=? AND id=?').run(id, item.steerId);
      if (unique.length) invalidateSession(ctx, id);
      return unique.map(p => ({...p, content: ctx.redact(p.content)}));
    })
    .immediate();
}

export function beginExecution(
  ctx: SessionStoreContext,
  id: string,
  user: Message,
  receipt: TurnReceipt,
  carried: string[] = [],
  queuedInputId?: string,
): number {
  try {
    if (user.role !== 'user' || user.toolCalls || user.toolCallId) throw new FutrynError('INVALID_INPUT');
    return ctx.db
      .transaction(() => {
        const current = ctx.db.query('SELECT revision FROM conversations WHERE id=?').get(id) as {
          revision: number;
        } | null;
        if (!current) throw new FutrynError('STORAGE');
        if (queuedInputId) {
          // Kiểm tra hợp lệ session, thứ tự FIFO và đúng nội dung đã redact trước khi xác nhận bất kỳ mục nào.
          const pending = listNextTurn(ctx.db, id)[0];
          if (!pending || pending.id !== queuedInputId || pending.content !== ctx.redact(user.content))
            throw new FutrynError('POLICY');
        }
        ctx.journal.claim(
          id,
          receipt.requestId,
          current.revision + 1,
          {...user, content: ctx.redact(user.content)},
          carried,
        );
        const revision = appendMessage(ctx, id, {...user, content: ctx.redact(user.content)}, 'pending', receipt);
        if (queuedInputId)
          ctx.db.query('DELETE FROM next_turn_input WHERE conversation=? AND id=?').run(id, queuedInputId);
        return revision;
      })
      .immediate();
  } catch (e) {
    if (e instanceof FutrynError) throw e;
    throw new FutrynError('STORAGE');
  }
}

export function recordExecution(
  ctx: SessionStoreContext,
  id: string,
  turnId: string,
  event: ExecutionEventData,
): number {
  try {
    if (event.type !== 'user.steered') return ctx.journal.record(id, turnId, event);
    return ctx.db
      .transaction(() => {
        const seq = ctx.journal.record(id, turnId, event);
        recordPrompt(ctx, id, event.steerId, event.message.content);
        return seq;
      })
      .immediate();
  } finally {
    invalidateSession(ctx, id);
  }
}

export function supersedeRequirement(ctx: SessionStoreContext, id: string, requirementId: string, byId: string): void {
  ctx.journal.supersede(id, requirementId, byId);
  invalidateSession(ctx, id);
}

export function recoverConversation(ctx: SessionStoreContext, id: string): RecoveredConversation {
  try {
    const cached = ctx.recoverCache.get(id);
    const versionBefore = dbVersion(ctx, id);
    if (cached && !cached.hasLiveForeignOwner && cached.dbVersion === versionBefore) {
      return cloneRecoveredConversation(cached.value);
    }

    const readAll = ():
      | {kind: 'needsAbandon'}
      | {
          kind: 'ok';
          recovery: RecoveredConversation;
          journalEntry?: JournalCacheEntry;
          version: string;
          hasLiveForeignOwner: boolean;
          hasMedia: boolean;
        } => {
      const messages = (
        ctx.db
          .query('SELECT revision,role,content,state,parts FROM messages WHERE conversation=? ORDER BY revision')
          .all(id) as StoredRow[]
      ).map(decodeRow);
      const journalPass = ctx.journal.recoverInCurrentTransaction(id, messages);
      if (journalPass.needsAbandon) return {kind: 'needsAbandon'};
      const media = loadAttachments(ctx.db, id);
      const recovery = journalPass.recovered.messages
        ? {...journalPass.recovered, messages: withAttachments(ctx.db, id, journalPass.recovered.messages, media)}
        : journalPass.recovered;
      const version = dbVersion(ctx, id);
      return {
        kind: 'ok',
        recovery,
        journalEntry: journalPass.cacheEntry,
        version,
        hasLiveForeignOwner: journalPass.hasLiveForeignOwner,
        hasMedia: recovery.messages.some(message => message.attachments?.length),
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

    if (!inTxn) {
      if (outcome.hasMedia) retainMediaFor(ctx, id);
      if (outcome.journalEntry) {
        ctx.journal.commitCacheEntry(id, {...outcome.journalEntry, dbVersion: outcome.version});
      }
      setBoundedCache(
        ctx.recoverCache,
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
    ctx.recoverCache.delete(id);
    throw new FutrynError('STORAGE');
  }
}
