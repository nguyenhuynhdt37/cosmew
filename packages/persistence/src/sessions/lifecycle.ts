import {createHash} from 'node:crypto';
import {
  FutrynError,
  GLOBAL_WORKSPACE_ID,
  selectionSchema,
  type InheritedContinuation,
  type Message,
  type Selection,
  type SessionRecord,
} from '@cosmew/contracts';
import {recoverConversation, saveAttachments} from './execution-inbox';
import {
  addInstructionDirectory,
  appendContext,
  listInstructionDirectories,
  saveContextSnapshot,
  saveTask,
} from './mutations';
import {unlinkUnreferencedPlanFiles} from './plans';
import {getSession} from './queries';
import {toMessage} from './serialization';
import {invalidateSession, type SessionStoreContext} from './types';

function retagEmptyWorkspace(ctx: SessionStoreContext, id: string, from: string, to: string): boolean {
  const result = ctx.db
    .query(
      `UPDATE conversations SET workspace=? WHERE id=? AND workspace=?
       AND NOT EXISTS (SELECT 1 FROM messages WHERE conversation=conversations.id)`,
    )
    .run(to, id, from);
  if (result.changes > 0) invalidateSession(ctx, id);
  return result.changes > 0;
}

/** Danh tính workspace bất biến; khôi phục ở nơi khác không bao giờ gắn nhãn lại prompt cũ. */
export function bindWorkspace(ctx: SessionStoreContext, id: string, workspace: string): void {
  ctx.db.query('UPDATE conversations SET workspace=? WHERE id=? AND workspace IS NULL').run(workspace, id);
  invalidateSession(ctx, id);
}

/**
 * Cuộc trò chuyện độc lập dự án (ADR 0196) được cấp tool workspace trước tin nhắn đầu tiên sẽ chuyển thành
 * session dự án. Session đã có lịch sử giữ nguyên danh tính.
 */
export function promoteEmptyGlobalSession(ctx: SessionStoreContext, id: string, workspace: string): boolean {
  return retagEmptyWorkspace(ctx, id, GLOBAL_WORKSPACE_ID, workspace);
}

/** Session chỉ chat mới được tạo dưới workspace khởi chạy và gắn nhãn lại trước khi có tin nhắn. */
export function demoteEmptyToGlobal(ctx: SessionStoreContext, id: string, workspace: string): boolean {
  return retagEmptyWorkspace(ctx, id, workspace, GLOBAL_WORKSPACE_ID);
}

export function createSession(ctx: SessionStoreContext, selection: Selection): string {
  try {
    const id = crypto.randomUUID();
    ctx.db
      .query('INSERT INTO conversations(id,selection) VALUES(?,?)')
      .run(id, JSON.stringify(selectionSchema.parse(selection)));
    if (ctx.historyWorkspace) bindWorkspace(ctx, id, ctx.historyWorkspace);
    else invalidateSession(ctx, id);
    ctx.shared.listRevision++;
    return id;
  } catch {
    throw new FutrynError('STORAGE');
  }
}

export function updateSelection(ctx: SessionStoreContext, id: string, selection: Selection): void {
  const parsed = selectionSchema.safeParse(selection);
  if (!parsed.success) throw new FutrynError('INVALID_INPUT');
  try {
    ctx.db
      .transaction(() => {
        const exists = ctx.db.query('SELECT 1 FROM conversations WHERE id=?').get(id);
        if (!exists) throw new FutrynError('NOT_FOUND');
        ctx.journal.abandonDead(id);
        if (
          ctx.db.query("SELECT 1 FROM execution_turns WHERE conversation=? AND state IN ('pending','running')").get(id)
        )
          throw new FutrynError('POLICY');
        ctx.db.query('UPDATE conversations SET selection=? WHERE id=?').run(JSON.stringify(parsed.data), id);
      })
      .immediate();
    invalidateSession(ctx, id);
  } catch (error) {
    if (error instanceof FutrynError) throw error;
    throw new FutrynError('STORAGE');
  }
}

/** Ngữ cảnh sao chép hoặc tổng hợp không phải lượt gửi prompt mới và không được vào lịch sử prompt. */
export function copyContextPrefix(
  ctx: SessionStoreContext,
  id: string,
  fromId: string,
  prefix: readonly Message[],
): number {
  return ctx.db
    .transaction(() => {
      const recovery = recoverConversation(ctx, fromId);
      const events = recovery.turns.flatMap(turn => turn.events);
      const bySeq = new Map(events.map(event => [event.seq, event]));
      const sources = new Map(recovery.messageSources?.map(source => [source.index, source]));
      const userRevisions = new Map<string, number>();
      const inheritedByIndex = new Map<number, InheritedContinuation>();
      let matched = 0;
      // Chỉ các lần khớp trong tiền tố mới đóng góp metadata (call id có thể lặp lại ở các turn sau).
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
        revision = appendContext(ctx, id, message, eligible ? source : {kind: 'user'});
      }
      return revision;
    })
    .immediate();
}

export function forkSession(ctx: SessionStoreContext, id: string, selection: Selection): SessionRecord {
  try {
    return ctx.db
      .transaction(() => {
        const row = ctx.db.query('SELECT workspace FROM conversations WHERE id=?').get(id) as {
          workspace: string | null;
        } | null;
        if (!row) throw new FutrynError('NOT_FOUND');
        ctx.journal.abandonDead(id);
        if (
          ctx.db.query("SELECT 1 FROM execution_turns WHERE conversation=? AND state IN ('pending','running')").get(id)
        )
          throw new FutrynError('POLICY');
        const source = getSession(ctx, id);
        if (!source) throw new FutrynError('NOT_FOUND');
        const next = createSession(ctx, selection);
        if (row.workspace !== null) {
          ctx.db.query('UPDATE conversations SET workspace=? WHERE id=?').run(row.workspace, next);
          invalidateSession(ctx, next);
        }
        for (const directory of listInstructionDirectories(ctx.db, id)) {
          addInstructionDirectory(ctx.db, next, directory);
        }
        const messages = source.recovery?.messages ?? source.messages.map(toMessage);
        copyContextPrefix(ctx, next, id, messages);
        for (const message of messages) {
          if (message.attachments?.length && message.toolCallId)
            saveAttachments(ctx, next, message.toolCallId, message.attachments);
        }
        if (source.recovery?.task)
          saveTask(ctx, next, {
            ...source.recovery.task,
            verifiedActions: source.recovery.task.verifiedActions.filter(a => !a.status.startsWith('verified:')),
            state: 'unfinished',
            pending: ['Revalidate prior artifact evidence in this workspace before making changes.'],
          });
        if (source.recovery?.compaction) {
          const compaction = source.recovery.compaction;
          const copied = recoverConversation(ctx, next).messages;
          if (compaction.throughRevision >= 0 && compaction.throughRevision <= copied.length) {
            const prefix = copied.slice(0, compaction.throughRevision);
            const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
            const durableHash = hash(prefix.map(({attachments: _attachments, ...durable}) => durable));
            const legacyHash = hash(prefix);
            if (compaction.sourceHash === durableHash || compaction.sourceHash === legacyHash)
              saveContextSnapshot(ctx, next, {...compaction, sourceHash: durableHash});
          }
        }
        return getSession(ctx, next)!;
      })
      .immediate();
  } catch (error) {
    if (error instanceof FutrynError) throw error;
    throw new FutrynError('STORAGE');
  }
}

export function renameSession(ctx: SessionStoreContext, id: string, title: string): boolean {
  try {
    const cleaned = ctx
      .redact(title)
      .replace(/[\x00-\x1f\x7f]+/g, ' ')
      .trim()
      .slice(0, 200);
    const updated = ctx.db.query('UPDATE conversations SET title=? WHERE id=?').run(cleaned || null, id).changes === 1;
    if (updated) invalidateSession(ctx, id);
    return updated;
  } catch {
    throw new FutrynError('STORAGE');
  }
}

export function deleteSession(ctx: SessionStoreContext, id: string): boolean {
  try {
    const planPathsToDelete: string[] = [];
    const deleted = ctx.db
      .transaction(() => {
        const hasArchive = !!ctx.db
          .query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tool_output_archive'")
          .get();
        const candidatePaths = new Set<string>();
        const removeConversation = (targetId: string): boolean => {
          ctx.journal.abandonDead(targetId);
          if (
            ctx.db
              .query("SELECT 1 FROM execution_turns WHERE conversation=? AND state IN ('pending','running')")
              .get(targetId)
          )
            throw new FutrynError('POLICY');
          const children = ctx.db
            .query('SELECT id FROM subagent_sessions WHERE parent_conversation=?')
            .all(targetId) as {id: string}[];
          for (const child of children) removeConversation(child.id);
          const planRow = ctx.db.query('SELECT data FROM session_plan_approval WHERE conversation=?').get(targetId) as {
            data: string;
          } | null;
          if (planRow) {
            try {
              const parsed = JSON.parse(planRow.data) as {path?: unknown};
              if (typeof parsed.path === 'string' && parsed.path) candidatePaths.add(parsed.path);
            } catch {
              // Metadata kế hoạch bị hỏng không được cản trở việc xoá session.
            }
          }
          ctx.db.query('DELETE FROM subagent_sessions WHERE id=? OR parent_conversation=?').run(targetId, targetId);
          ctx.db.query('DELETE FROM next_turn_input WHERE conversation=?').run(targetId);
          ctx.db.query('DELETE FROM prompt_history WHERE conversation=?').run(targetId);
          ctx.db.query('DELETE FROM background_task_history WHERE conversation=?').run(targetId);
          ctx.db.query('DELETE FROM turn_checkpoints WHERE session_id=?').run(targetId);
          ctx.db.query('DELETE FROM rewind_events WHERE session_id=? OR target_session_id=?').run(targetId, targetId);
          ctx.db.query('DELETE FROM redo_snapshots WHERE target_session_id=?').run(targetId);
          ctx.db.query('DELETE FROM input_retractions WHERE conversation=?').run(targetId);
          ctx.db.query('DELETE FROM tool_attachments WHERE conversation=?').run(targetId);
          ctx.db.query('DELETE FROM session_instructions WHERE conversation=?').run(targetId);
          ctx.db.query('DELETE FROM session_plan WHERE conversation=?').run(targetId);
          ctx.db.query('DELETE FROM session_plan_approval WHERE conversation=?').run(targetId);
          ctx.db.query('DELETE FROM conversation_events WHERE conversation=?').run(targetId);
          ctx.db.query('DELETE FROM execution_turns WHERE conversation=?').run(targetId);
          ctx.db.query('DELETE FROM conversation_checkpoints WHERE conversation=?').run(targetId);
          ctx.db.query('DELETE FROM turn_receipts WHERE conversation=?').run(targetId);
          ctx.db.query('DELETE FROM messages WHERE conversation=?').run(targetId);
          if (hasArchive) ctx.db.query('DELETE FROM tool_output_archive WHERE session=?').run(targetId);
          const res = ctx.db.query('DELETE FROM conversations WHERE id=?').run(targetId);
          ctx.shared.listRevision++;
          invalidateSession(ctx, targetId);
          ctx.journal.invalidate(targetId);
          return res.changes > 0;
        };
        const ok = removeConversation(id);
        if (ok && candidatePaths.size) {
          for (const planPath of candidatePaths) {
            const stillReferenced = ctx.db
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
    if (deleted && planPathsToDelete.length) unlinkUnreferencedPlanFiles(ctx.db, planPathsToDelete);
    return deleted;
  } catch (e) {
    if (e instanceof FutrynError) throw e;
    throw new FutrynError('STORAGE');
  }
}
