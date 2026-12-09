import type {Database} from 'bun:sqlite';
import {FutrynError} from '@cosmew/contracts';

/** One audit line from the tool dispatcher. Targets are workspace-relative; no file contents. */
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
}

export const MAX_TOOL_AUDIT_ROWS = 20_000;

/** Append-only tool audit trail (ADR 0017). Writes are synchronous so intent is durable before a prompt. */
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
            'INSERT INTO tool_audit (at, call_id, tool, target, phase, decision, reason, outcome, code, scope_hash) VALUES (?,?,?,?,?,?,?,?,?,?)',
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
          );
        // COUNT(*) uses SQLite's table-count fast path; prune oldest rows by rowid only past retention.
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
        'SELECT at, call_id, tool, target, phase, decision, reason, outcome, code, scope_hash FROM tool_audit ORDER BY rowid DESC LIMIT ?',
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
    }));
  }
}
