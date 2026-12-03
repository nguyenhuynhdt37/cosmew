import type {Database} from 'bun:sqlite';
import {FutrynError, type BackgroundTask} from '@cosmew/contracts';

/** Snapshots only: this store has no execution, recovery or process control capability. */
export interface BackgroundTaskHistory {
  save(sessionId: string, task: BackgroundTask): void;
  list(sessionId: string): BackgroundTask[];
}

const MAX_HISTORY_CACHE_ENTRIES = 16;

export class SqliteBackgroundTaskHistory implements BackgroundTaskHistory {
  private readonly listCache = new Map<string, {dbVersion: string; value: BackgroundTask[]}>();
  constructor(
    private readonly db: Database,
    private readonly redact: (text: string) => string,
  ) {}

  private dbVersion(): string {
    const dataVersion = (this.db.query('PRAGMA data_version').get() as {data_version: number}).data_version;
    const totalChanges = (this.db.query('SELECT total_changes() AS n').get() as {n: number}).n;
    return `${dataVersion}:${totalChanges}`;
  }

  save(sessionId: string, task: BackgroundTask): void {
    if (task.kind !== 'shell') return;
    // Redact the complete fields before truncation so a boundary cannot expose a partial secret.
    const snapshot: BackgroundTask = {
      id: task.id,
      kind: 'shell',
      description: this.redact(task.description).slice(0, 1024),
      status: task.status,
      startedAt: task.startedAt,
      outputTail: this.redact(task.outputTail).slice(-8192),
      ...(task.tty ? {tty: true} : {}),
      ...(task.exitCode === undefined ? {} : {exitCode: task.exitCode}),
    };
    try {
      this.db.transaction(() => {
        this.db
          .query(
            `INSERT INTO background_task_history(conversation,id,updated_at,data) VALUES(?,?,?,?)
          ON CONFLICT(conversation,id) DO UPDATE SET updated_at=excluded.updated_at,data=excluded.data`,
          )
          .run(sessionId, snapshot.id, new Date().toISOString(), JSON.stringify(snapshot));
        this.db
          .query(
            `DELETE FROM background_task_history WHERE conversation=? AND rowid IN (
          SELECT rowid FROM background_task_history WHERE conversation=? ORDER BY updated_at DESC,rowid DESC LIMIT -1 OFFSET 200)`,
          )
          .run(sessionId, sessionId);
        // COUNT(*) uses SQLite's table-count fast path. Avoid walking/sorting the
        // entire recent index on every update while the table is already bounded.
        // Recount inside this transaction: concurrent stores or failed writes must
        // not make a cached counter silently skip retention.
        const {count} = this.db.query('SELECT COUNT(*) AS count FROM background_task_history').get() as {count: number};
        if (count > 5000)
          this.db.exec(`DELETE FROM background_task_history WHERE rowid IN (
          SELECT rowid FROM background_task_history ORDER BY updated_at DESC,rowid DESC LIMIT -1 OFFSET 5000)`);
      })();
      this.listCache.delete(sessionId);
    } catch {
      this.listCache.delete(sessionId);
      throw new FutrynError('STORAGE');
    }
  }

  list(sessionId: string): BackgroundTask[] {
    try {
      const version = this.dbVersion();
      const cached = this.listCache.get(sessionId);
      if (cached && cached.dbVersion === version) {
        return cached.value.map(task => ({...task}));
      }
      const rows = this.db
        .query(
          `SELECT data FROM background_task_history WHERE conversation=?
        ORDER BY updated_at DESC,rowid DESC LIMIT 200`,
        )
        .all(sessionId) as {data: string}[];
      const parsed = rows.map(row => JSON.parse(row.data) as BackgroundTask);
      if (this.listCache.has(sessionId)) this.listCache.delete(sessionId);
      else if (this.listCache.size >= MAX_HISTORY_CACHE_ENTRIES) {
        const oldest = this.listCache.keys().next().value;
        if (oldest !== undefined) this.listCache.delete(oldest);
      }
      this.listCache.set(sessionId, {dbVersion: version, value: parsed});
      return parsed.map(task => ({...task}));
    } catch {
      throw new FutrynError('STORAGE');
    }
  }
}
