import type {Database} from 'bun:sqlite';
import {
  FutrynError,
  combineUsage,
  inheritedContinuationSchema,
  messageSchema,
  turnReceiptSchema,
  usageSchema,
  type ActiveTaskCheckpoint,
  type ContextSnapshot,
  type InheritedContinuation,
  type Message,
  type TurnReceipt,
  type Usage,
} from '@cosmew/contracts';
import {encodeParts} from './serialization';
import {MAX_SESSION_INSTRUCTION_DIRECTORIES, cleanValue, invalidateSession, type SessionStoreContext} from './types';

export function recordPrompt(ctx: SessionStoreContext, sessionId: string, id: string, content: string): void {
  const owner = ctx.db.query('SELECT workspace FROM conversations WHERE id=?').get(sessionId) as {
    workspace: string | null;
  } | null;
  ctx.db
    .query('INSERT OR IGNORE INTO prompt_history(conversation,id,workspace,at,content) VALUES(?,?,?,?,?)')
    .run(
      sessionId,
      id,
      ctx.historyWorkspace ?? owner?.workspace ?? null,
      new Date().toISOString(),
      ctx.redact(content).slice(0, 16000),
    );
  // COUNT(*) dùng đường nhanh đếm bảng của SQLite; tránh duyệt/sắp xếp prompt_history khi chưa vượt ngưỡng.
  const {count} = ctx.db.query('SELECT COUNT(*) AS count FROM prompt_history').get() as {count: number};
  if (count > 5000)
    ctx.db
      .query(
        'DELETE FROM prompt_history WHERE rowid IN (SELECT rowid FROM prompt_history ORDER BY at DESC,rowid DESC LIMIT -1 OFFSET 5000)',
      )
      .run();
}

export function writeReceipt(ctx: SessionStoreContext, id: string, revision: number, receipt: TurnReceipt): void {
  const result = ctx.db
    .query('UPDATE turn_receipts SET data=? WHERE conversation=? AND revision=?')
    .run(JSON.stringify(turnReceiptSchema.parse(cleanValue(ctx, receipt))), id, revision);
  if (result.changes !== 1) throw new FutrynError('STORAGE');
}

export function appendMessage(
  ctx: SessionStoreContext,
  id: string,
  message: Message,
  state: 'pending' | 'committed',
  receipt?: TurnReceipt,
  includeHistory = true,
): number {
  try {
    return ctx.db
      .transaction(() => {
        const original = messageSchema.parse(message);
        const {providerReplay, ...visible} = original;
        const clean = cleanValue(ctx, visible) as Omit<Message, 'providerReplay'>;
        // Chữ ký mờ và byte mã hoá phải giữ nguyên tuyệt đối. Văn bản thuần và đầu vào tool chuẩn hoá
        // vẫn tuân theo redact bình thường; sửa văn bản đã ký sẽ làm hỏng toàn bộ phong bì.
        const safe =
          providerReplay &&
          JSON.stringify(clean) === JSON.stringify(visible) &&
          providerReplay.parts.every(part => part.type === 'tool-call' || ctx.redact(part.text) === part.text);
        message = messageSchema.parse({...clean, ...(safe ? {providerReplay} : {})});
        const row = ctx.db
          .query('UPDATE conversations SET revision=revision+1 WHERE id=? RETURNING revision')
          .get(id) as {revision: number} | null;
        if (!row) throw new FutrynError('STORAGE');
        ctx.db
          .query(
            'INSERT INTO messages (conversation, revision, role, content, state, parts, created_at) VALUES(?,?,?,?,?,?,?)',
          )
          .run(id, row.revision, message.role, message.content, state, encodeParts(message), new Date().toISOString());
        if (includeHistory && message.role === 'user')
          recordPrompt(ctx, id, `message:${row.revision}`, message.content);
        if (receipt)
          ctx.db
            .query('INSERT INTO turn_receipts VALUES(?,?,?)')
            .run(id, row.revision, JSON.stringify(turnReceiptSchema.parse(cleanValue(ctx, receipt))));
        return row.revision;
      })
      .immediate();
  } catch {
    throw new FutrynError('STORAGE');
  } finally {
    invalidateSession(ctx, id);
  }
}

export function appendContext(
  ctx: SessionStoreContext,
  id: string,
  message: Message,
  source?: InheritedContinuation,
): number {
  return ctx.db
    .transaction(() => {
      const revision = appendMessage(ctx, id, message, 'committed', undefined, false);
      ctx.db.query('UPDATE messages SET created_at=NULL WHERE conversation=? AND revision=?').run(id, revision);
      if (source)
        ctx.db
          .query(
            "UPDATE messages SET parts=json_set(COALESCE(parts,'{}'),'$.inheritedContinuation',json(?)) WHERE conversation=? AND revision=?",
          )
          .run(JSON.stringify(inheritedContinuationSchema.parse(cleanValue(ctx, source))), id, revision);
      ctx.db.query('DELETE FROM prompt_history WHERE conversation=? AND id=?').run(id, `message:${revision}`);
      invalidateSession(ctx, id);
      return revision;
    })
    .immediate();
}

export function completeTurn(
  ctx: SessionStoreContext,
  id: string,
  revision: number,
  message: Message,
  receipt?: TurnReceipt,
  intermediate: Message[] = [],
): void {
  try {
    ctx.db
      .transaction(() => {
        const row = ctx.db.query('SELECT revision FROM conversations WHERE id=?').get(id) as {
          revision: number;
        } | null;
        if (row?.revision !== revision) throw new FutrynError('STORAGE');
        const result = ctx.db
          .query("UPDATE messages SET state='committed' WHERE conversation=? AND revision=? AND state='pending'")
          .run(id, revision);
        if (result.changes !== 1) throw new FutrynError('STORAGE');
        // Các vòng tool của turn này được commit cùng câu trả lời cuối, không bao giờ commit riêng lẻ.
        for (const step of intermediate) appendContext(ctx, id, messageSchema.parse(step));
        appendMessage(ctx, id, messageSchema.parse(message), 'committed');
        if (receipt) writeReceipt(ctx, id, revision, receipt);
        ctx.journal.finish(id, revision, 'completed');
      })
      .immediate();
    invalidateSession(ctx, id);
  } catch {
    throw new FutrynError('STORAGE');
  }
}

/** Gộp vào biên nhận agent khi có; ngược lại giữ riêng hạch toán của session. */
export function addUsage(ctx: SessionStoreContext, id: string, usage: Usage): void {
  try {
    ctx.db
      .transaction(() => {
        const rows = ctx.db
          .query('SELECT revision,data FROM turn_receipts WHERE conversation=? ORDER BY revision DESC')
          .all(id) as {revision: number; data: string}[];
        for (const row of rows) {
          const receipt = turnReceiptSchema.parse(JSON.parse(row.data));
          if (receipt.kind === 'user-shell') continue;
          receipt.usage = combineUsage(receipt.usage, usage);
          writeReceipt(ctx, id, row.revision, receipt);
          return;
        }
        const previous = ctx.db.query('SELECT data FROM session_usage WHERE conversation=?').get(id) as {
          data: string;
        } | null;
        const total = combineUsage(previous ? usageSchema.parse(JSON.parse(previous.data)) : null, usage);
        ctx.db
          .query(
            'INSERT INTO session_usage(conversation,data) VALUES(?,?) ON CONFLICT(conversation) DO UPDATE SET data=excluded.data',
          )
          .run(id, JSON.stringify(usageSchema.parse(cleanValue(ctx, total))));
      })
      .immediate();
  } catch {
    throw new FutrynError('STORAGE');
  } finally {
    invalidateSession(ctx, id);
  }
}

export function observeTurn(ctx: SessionStoreContext, id: string, revision: number, receipt: TurnReceipt): void {
  try {
    writeReceipt(ctx, id, revision, receipt);
    invalidateSession(ctx, id);
  } catch {
    throw new FutrynError('STORAGE');
  }
}

export function interruptTurn(
  ctx: SessionStoreContext,
  id: string,
  revision: number,
  receipt?: TurnReceipt,
  appliedSteps: Message[] = [],
): void {
  try {
    ctx.db
      .transaction(() => {
        const state = appliedSteps.length ? 'committed' : 'interrupted';
        const updated = ctx.db
          .query("UPDATE messages SET state=? WHERE conversation=? AND revision=? AND state='pending'")
          .run(state, id, revision);
        if (appliedSteps.length && updated.changes !== 1) throw new FutrynError('STORAGE');
        // Biên nhận có tác dụng phụ được giữ lại qua các lần tiếp nối bị gián đoạn; chúng là bằng chứng, không phải tác vụ chạy lại.
        for (const step of appliedSteps) appendContext(ctx, id, messageSchema.parse(step));
        if (receipt) writeReceipt(ctx, id, revision, receipt);
        ctx.journal.finish(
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
    invalidateSession(ctx, id);
  } catch {
    throw new FutrynError('STORAGE');
  }
}

/** Ghi nhớ thư mục chứa AGENTS.md lồng nhau cho session này (ADR 0041); tối đa 64 mỗi session. */
export function addInstructionDirectory(db: Database, id: string, directory: string): void {
  try {
    db.transaction(() => {
      const count = (
        db.query('SELECT COUNT(*) AS n FROM session_instructions WHERE conversation=?').get(id) as {
          n: number;
        }
      ).n;
      if (count >= MAX_SESSION_INSTRUCTION_DIRECTORIES) return;
      db.query('INSERT OR IGNORE INTO session_instructions(conversation,directory) VALUES(?,?)').run(id, directory);
    }).immediate();
  } catch {
    throw new FutrynError('STORAGE');
  }
}

export function listInstructionDirectories(db: Database, id: string): string[] {
  try {
    return (
      db.query('SELECT directory FROM session_instructions WHERE conversation=? ORDER BY directory').all(id) as {
        directory: string;
      }[]
    ).map(row => row.directory);
  } catch {
    throw new FutrynError('STORAGE');
  }
}

export function saveTask(ctx: SessionStoreContext, id: string, task: ActiveTaskCheckpoint): void {
  ctx.journal.task(id, task);
  invalidateSession(ctx, id);
}

export function saveContextSnapshot(ctx: SessionStoreContext, id: string, snapshot: ContextSnapshot): void {
  ctx.journal.snapshot(id, snapshot);
  invalidateSession(ctx, id);
}
