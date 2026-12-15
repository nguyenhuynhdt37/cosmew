import type {Database} from 'bun:sqlite';
import {randomUUID} from 'node:crypto';
import {
  readOptimizationFlags,
  type ArchivedToolOutput,
  type OutputArchiveScope,
  type ToolOutputArchive,
} from '@cosmew/contracts';

const ARTIFACT_BYTES = 1024 * 1024;
const SESSION_BYTES = 8 * ARTIFACT_BYTES;
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
/** Auxiliary, disposable evidence table: no conversation schema/recovery migration. */
export class SqliteToolOutputArchive implements ToolOutputArchive {
  constructor(
    private readonly db: Database,
    private readonly now: () => number = Date.now,
  ) {
    db.exec(`CREATE TABLE IF NOT EXISTS tool_output_archive (
      id TEXT PRIMARY KEY, workspace TEXT NOT NULL, session TEXT NOT NULL,
      data TEXT NOT NULL, bytes INTEGER NOT NULL, created INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS tool_output_archive_scope ON tool_output_archive(workspace,session,created);
    CREATE INDEX IF NOT EXISTS idx_tool_output_archive_created ON tool_output_archive(created);
    CREATE INDEX IF NOT EXISTS idx_tool_output_archive_session ON tool_output_archive(session);`);
  }
  put(scope: OutputArchiveScope, output: Omit<ArchivedToolOutput, 'outputId'>): string {
    const clipped = Buffer.byteLength(output.content) > ARTIFACT_BYTES;
    const enabled = readOptimizationFlags().outputFolding;
    let content = output.content;
    if (clipped) {
      const bytes = Buffer.from(content).subarray(0, ARTIFACT_BYTES);
      content = enabled
        ? new TextDecoder().decode(bytes, {stream: true})
        : new TextDecoder().decode(bytes).replace(/\ufffd$/, '');
    }
    const sourceTruncated = output.sourceTruncated || clipped;
    const id = randomUUID();
    this.db
      .transaction(() => {
        this.db.query('DELETE FROM tool_output_archive WHERE created < ?').run(this.now() - RETENTION_MS);
        this.db.query('INSERT INTO tool_output_archive VALUES (?,?,?,?,?,?)').run(
          id,
          scope.workspace,
          scope.session,
          JSON.stringify({
            ...output,
            content,
            ...(enabled && sourceTruncated ? {source: {...output.source, truncated: true}} : {}),
            sourceTruncated,
          }),
          Buffer.byteLength(content),
          this.now(),
        );
        const rows = this.db
          .query(
            'SELECT id,bytes FROM tool_output_archive WHERE workspace=? AND session=? ORDER BY created DESC,rowid DESC',
          )
          .all(scope.workspace, scope.session) as {id: string; bytes: number}[];
        let used = 0;
        for (const row of rows) {
          used += row.bytes;
          if (used > SESSION_BYTES) this.db.query('DELETE FROM tool_output_archive WHERE id=?').run(row.id);
        }
        // A global cap prevents abandoned sessions growing this disposable cache without bound.
        this.db.exec(
          'DELETE FROM tool_output_archive WHERE id IN (SELECT id FROM tool_output_archive ORDER BY created DESC,rowid DESC LIMIT -1 OFFSET 1024)',
        );
      })
      .immediate();
    return id;
  }
  private allowedSessions(scope: OutputArchiveScope): string[] {
    const unique = new Set<string>();
    if (scope.session) unique.add(scope.session);
    for (const inherited of scope.inheritedSessions ?? []) {
      if (inherited) unique.add(inherited);
    }
    return [...unique];
  }
  get(scope: OutputArchiveScope, outputId: string): ArchivedToolOutput | undefined {
    const sessions = this.allowedSessions(scope);
    if (!sessions.length) return undefined;
    const minCreated = this.now() - RETENTION_MS;
    const row =
      sessions.length === 1
        ? (this.db
            .query('SELECT data FROM tool_output_archive WHERE id=? AND workspace=? AND session=? AND created>=?')
            .get(outputId, scope.workspace, sessions[0]!, minCreated) as {data: string} | null)
        : (this.db
            .query(
              `SELECT data FROM tool_output_archive WHERE id=? AND workspace=? AND session IN (${sessions.map(() => '?').join(',')}) AND created>=?`,
            )
            .get(outputId, scope.workspace, ...sessions, minCreated) as {data: string} | null);
    return row ? {...JSON.parse(row.data), outputId} : undefined;
  }

  has(scope: OutputArchiveScope, outputId: string, permissionContext: string): boolean {
    const sessions = this.allowedSessions(scope);
    if (!sessions.length) return false;
    const minCreated = this.now() - RETENTION_MS;
    if (sessions.length === 1) {
      return !!this.db
        .query(
          "SELECT 1 FROM tool_output_archive WHERE id=? AND workspace=? AND session=? AND created>=? AND json_extract(data, '$.permissionContext')=?",
        )
        .get(outputId, scope.workspace, sessions[0]!, minCreated, permissionContext);
    }
    return !!this.db
      .query(
        `SELECT 1 FROM tool_output_archive WHERE id=? AND workspace=? AND session IN (${sessions.map(() => '?').join(',')}) AND created>=? AND json_extract(data, '$.permissionContext')=?`,
      )
      .get(outputId, scope.workspace, ...sessions, minCreated, permissionContext);
  }
}
