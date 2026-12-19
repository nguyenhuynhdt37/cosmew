import type {Database} from 'bun:sqlite';
import {FutrynError} from '@cosmew/contracts';

/** Một dòng audit từ tool dispatcher. Đường dẫn đích tương đối theo workspace; không lưu nội dung tệp. */
export interface ToolAuditEntry {
  at: string;
  callId: string;
  tool: string;
  target: string | null;
  phase: string;
  decision?: string;
  reason?: string;
  outcome?: string;
  code?: string;
  scopeHash?: string;
  conversation?: string | null;
}

export const MAX_TOOL_AUDIT_ROWS = 20_000;

/** Nhật ký audit tool chỉ nối thêm (ADR 0017). Ghi đồng bộ để ý định bền vững trước khi hiện prompt. */
export class ToolAuditStore {
  private readonly maxRows: number;

  constructor(
    private readonly db: Database,
    maxRows = MAX_TOOL_AUDIT_ROWS,
  ) {
    this.maxRows = Number.isFinite(maxRows) && maxRows >= 1 ? Math.floor(maxRows) : MAX_TOOL_AUDIT_ROWS;
  }

  append(entry: ToolAuditEntry): void {
    try {
      this.db.transaction(() => {
        this.db
          .query(
            'INSERT INTO tool_audit (at, call_id, tool, target, phase, decision, reason, outcome, code, scope_hash, conversation) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
          )
          .run(
            entry.at,
            entry.callId,
            entry.tool.slice(0, 100),
            entry.target?.slice(0, 1024) ?? null,
            entry.phase,
            entry.decision ?? null,
            entry.reason?.slice(0, 100) ?? null,
            entry.outcome ?? null,
            entry.code?.slice(0, 64) ?? null,
            entry.scopeHash ?? null,
            entry.conversation ?? null,
          );
        // COUNT(*) dùng đường nhanh đếm bảng của SQLite; chỉ xoá các dòng cũ nhất theo rowid khi vượt ngưỡng lưu.
        const {count} = this.db.query('SELECT COUNT(*) AS count FROM tool_audit').get() as {count: number};
        if (count > this.maxRows) {
          const cutoff = this.db
            .query('SELECT rowid FROM tool_audit ORDER BY rowid DESC LIMIT 1 OFFSET ?')
            .get(this.maxRows) as {rowid: number} | null;
          if (cutoff) this.db.query('DELETE FROM tool_audit WHERE rowid <= ?').run(cutoff.rowid);
        }
      })();
    } catch {
      throw new FutrynError('STORAGE');
    }
  }

  recent(limit = 100): ToolAuditEntry[] {
    const rows = this.db
      .query(
        'SELECT at, call_id, tool, target, phase, decision, reason, outcome, code, scope_hash, conversation FROM tool_audit ORDER BY rowid DESC LIMIT ?',
      )
      .all(limit) as Record<string, string | null>[];
    return rows.map(row => ({
      at: row.at!,
      callId: row.call_id!,
      tool: row.tool!,
      target: row.target ?? null,
      phase: row.phase!,
      decision: row.decision ?? undefined,
      reason: row.reason ?? undefined,
      outcome: row.outcome ?? undefined,
      code: row.code ?? undefined,
      ...(row.scope_hash ? {scopeHash: row.scope_hash} : {}),
      ...(row.conversation ? {conversation: row.conversation} : {}),
    }));
  }
}
