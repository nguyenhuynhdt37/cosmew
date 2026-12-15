import {
  FutrynError,
  selectionSchema,
  subagentSessionRecordSchema,
  type SubagentSessionRecord,
  type SubagentStatus,
} from '@cosmew/contracts';
import {recoverConversation} from './execution-inbox';
import {cloneSubagentSessionRecord, setBoundedCache} from './serialization';
import {MAX_SESSION_CACHE_ENTRIES, cleanValue, dbVersion, subagentListVersion, type SessionStoreContext} from './types';

export function saveSubagentSession(ctx: SessionStoreContext, record: SubagentSessionRecord): void {
  try {
    const parsed = subagentSessionRecordSchema.parse(cleanValue(ctx, record));
    ctx.db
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
    ctx.shared.listRevision++;
    ctx.shared.revisions.set(parsed.id, (ctx.shared.revisions.get(parsed.id) ?? 0) + 1);
    ctx.subagentSessionCache.delete(parsed.id);
    ctx.subagentListCache.delete(parsed.parentConversationId);
  } catch {
    throw new FutrynError('STORAGE');
  }
}

export function updateSubagentSession(
  ctx: SessionStoreContext,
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
      params.push(patch.errorCode ? ctx.redact(patch.errorCode).slice(0, 64) : null);
    } else if (patch.status === 'running' || patch.status === 'completed') {
      sets.push('error_code=NULL');
    }
    params.push(id);
    ctx.db.query(`UPDATE subagent_sessions SET ${sets.join(', ')} WHERE id=?`).run(...params);
    ctx.shared.listRevision++;
    ctx.shared.revisions.set(id, (ctx.shared.revisions.get(id) ?? 0) + 1);
    ctx.subagentSessionCache.delete(id);
    ctx.subagentListCache.clear();
  } catch {
    throw new FutrynError('STORAGE');
  }
}

export function getSubagentSession(ctx: SessionStoreContext, id: string): SubagentSessionRecord | undefined {
  try {
    const version = dbVersion(ctx, id);
    const cached = ctx.subagentSessionCache.get(id);
    if (cached && cached.dbVersion === version) {
      return cached.value ? cloneSubagentSessionRecord(cached.value) : undefined;
    }
    const row = ctx.db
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
      setBoundedCache(ctx.subagentSessionCache, id, {dbVersion: version, value: undefined}, MAX_SESSION_CACHE_ENTRIES);
      return undefined;
    }
    let status = row.status as SubagentStatus;
    let finishedAt = row.finished_at;
    let errorCode = row.error_code ?? undefined;
    if (status === 'running') {
      const recovered = recoverConversation(ctx, id);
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
        updateSubagentSession(ctx, id, {status, finishedAt, ...(errorCode ? {errorCode} : {})});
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
        ctx.subagentSessionCache,
        id,
        {dbVersion: dbVersion(ctx, id), value: parsed},
        MAX_SESSION_CACHE_ENTRIES,
      );
    }
    return cloneSubagentSessionRecord(parsed);
  } catch {
    throw new FutrynError('STORAGE');
  }
}

export function listSubagentSessions(ctx: SessionStoreContext, parentConversationId: string): SubagentSessionRecord[] {
  try {
    const version = subagentListVersion(ctx);
    const cached = ctx.subagentListCache.get(parentConversationId);
    if (cached && cached.dbVersion === version && !cached.hasRunning) {
      return cached.value.map(cloneSubagentSessionRecord);
    }
    const rows = ctx.db
      .query('SELECT id FROM subagent_sessions WHERE parent_conversation=? ORDER BY rowid ASC')
      .all(parentConversationId) as {id: string}[];
    const records = rows
      .map(row => getSubagentSession(ctx, row.id))
      .filter((item): item is SubagentSessionRecord => item !== undefined);
    setBoundedCache(
      ctx.subagentListCache,
      parentConversationId,
      {
        dbVersion: subagentListVersion(ctx),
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
