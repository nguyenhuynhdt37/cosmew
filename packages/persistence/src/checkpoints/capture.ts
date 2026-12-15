import type {Database} from 'bun:sqlite';
import {
  FutrynError,
  type CheckpointFile,
  type CheckpointRecord,
  type CheckpointView,
  type Message,
} from '@cosmew/contracts';
import {
  MAX_CHECKPOINTS,
  MAX_CHECKPOINT_BYTES,
  MAX_SESSION_BYTES,
  getCheckpointRecord,
  hasCheckpointSecret,
  listCheckpointRecords,
  type CheckpointContext,
  type TurnCheckpoint,
} from './types';

function pruneCheckpoints(db: Database, sessionId: string): void {
  const rows = db
    .query('SELECT id,length(CAST(data AS BLOB)) AS bytes FROM turn_checkpoints WHERE session_id=? ORDER BY rowid DESC')
    .all(sessionId) as {id: string; bytes: number}[];
  let bytes = 0;
  let pruned = false;
  rows.forEach((row, index) => {
    bytes += row.bytes;
    if (index >= MAX_CHECKPOINTS || bytes > MAX_SESSION_BYTES) {
      db.query('DELETE FROM turn_checkpoints WHERE id=?').run(row.id);
      pruned = true;
    }
  });
  if (pruned) {
    const first = db
      .query('SELECT id,data FROM turn_checkpoints WHERE session_id=? ORDER BY rowid LIMIT 1')
      .get(sessionId) as {id: string; data: string} | null;
    if (first)
      db.query('UPDATE turn_checkpoints SET data=? WHERE id=?').run(
        JSON.stringify({...JSON.parse(first.data), sessionDiffIncomplete: true}),
        first.id,
      );
  }
}

function writeAndPruneCheckpoint(db: Database, sessionId: string, write: () => unknown): void {
  db.transaction(() => {
    write();
    pruneCheckpoints(db, sessionId);
  }).immediate();
}

export function beginCheckpoint(
  ctx: CheckpointContext,
  sessionId: string,
  workspace: string,
  prompt: string,
  messages: Message[],
  startRevision?: number,
): string {
  const id = crypto.randomUUID();
  const record: TurnCheckpoint & {sessionDiffBaselineVersion: 1} = {
    ...(startRevision === undefined ? {} : {startRevision, completed: false}),
    sessionDiffBaselineVersion: 1,
    id,
    sessionId,
    workspace,
    createdAt: new Date().toISOString(),
    conversationIndex: messages.length,
    prompt: ctx.redact(prompt).slice(0, 2000),
    promptId: id,
    text: ctx.redact(prompt).slice(0, 2000),
    fileChanges: [],
    messages: messages.map(({role, content, toolCalls, toolCallId, toolName, reasoning, providerReplay}) => ({
      role,
      content,
      ...(toolCalls ? {toolCalls} : {}),
      ...(toolCallId ? {toolCallId, toolName} : {}),
      ...(reasoning ? {reasoning} : {}),
      ...(providerReplay ? {providerReplay} : {}),
    })),
    changes: [],
    files: 0,
    restorable: true,
  };
  let data = JSON.stringify(record);
  // Only signatures/ciphertext bypass text redaction. Do not mutate them or let a plaintext
  // duplicate in the replay envelope bypass the existing secret-bearing checkpoint guard.
  const visible = record.messages.map(({providerReplay: _replay, ...message}) => message);
  const plainData = !record.messages.some(message => message.providerReplay)
    ? data
    : JSON.stringify({...record, messages: visible});
  const replayHasSecret = record.messages.some(message =>
    message.providerReplay?.parts.some(part => part.type !== 'tool-call' && ctx.redact(part.text) !== part.text),
  );
  // Never keep secret-bearing checkpoint contents. Large histories are not copied unboundedly.
  if (
    hasCheckpointSecret(ctx.redact, visible) ||
    ctx.redact(plainData) !== plainData ||
    replayHasSecret ||
    Buffer.byteLength(data) > MAX_CHECKPOINT_BYTES
  ) {
    record.messages = [];
    record.restorable = false;
    data = JSON.stringify(record);
  }
  writeAndPruneCheckpoint(ctx.db, sessionId, () =>
    ctx.db
      .query('INSERT INTO turn_checkpoints(id,session_id,workspace,data) VALUES(?,?,?,?)')
      .run(id, sessionId, workspace, data),
  );
  return id;
}

export function recordRewindEvent(
  db: Database,
  checkpointId: string,
  sessionId: string,
  targetSessionId: string,
  scope: string,
): void {
  db.query('INSERT INTO rewind_events(checkpoint_id,session_id,target_session_id,scope,at) VALUES(?,?,?,?,?)').run(
    checkpointId,
    sessionId,
    targetSessionId,
    scope,
    new Date().toISOString(),
  );
}

export function listCheckpointViews(db: Database, sessionId: string, workspace: string): CheckpointView[] {
  // SQLite projects the existing JSON rows, keeping private preimages and transcripts out of JS.
  const rows = db
    .query(
      `
      SELECT json_object(
        'id', data -> '$.id', 'sessionId', data -> '$.sessionId',
        'createdAt', data -> '$.createdAt', 'conversationIndex', data -> '$.conversationIndex',
        'prompt', data -> '$.prompt', 'promptId', data -> '$.promptId', 'text', data -> '$.text',
        'fileChanges', data -> '$.fileChanges', 'files', data -> '$.files',
        'restorable', data -> '$.restorable'
      ) AS view FROM turn_checkpoints WHERE session_id=? AND workspace=? ORDER BY rowid
    `,
    )
    .all(sessionId, workspace) as {view: string}[];
  return rows.map(row => JSON.parse(row.view) as CheckpointView);
}

/** Earliest retained preimages; omitted checkpoints fail closed rather than silently changing the base. */
export function computeSessionDiffBaseline(
  db: Database,
  sessionId: string,
  workspace: string,
): {files: {path: string; before: string | null}[]; reason?: string} {
  const records = listCheckpointRecords(db, sessionId, workspace);
  if (
    records.some(
      record => (record as CheckpointRecord & {sessionDiffBaselineVersion?: number}).sessionDiffBaselineVersion !== 1,
    )
  )
    return {files: [], reason: 'Legacy session checkpoint baseline completeness is unknown.'};
  if (records.some(record => (record as CheckpointRecord & {sessionDiffIncomplete?: boolean}).sessionDiffIncomplete))
    return {files: [], reason: 'Session diff baseline exceeded checkpoint retention.'};
  if (records.some(record => !record.restorable))
    return {files: [], reason: 'Session checkpoint baseline is unavailable or redacted.'};
  const files = new Map<string, {path: string; before: string | null}>();
  const omitted = new Set<string>();
  for (const record of records) {
    for (const change of record.changes) {
      if (change.unrestorable || change.before === undefined) {
        omitted.add(change.path);
        files.delete(change.path);
      } else if (!omitted.has(change.path) && !files.has(change.path)) {
        files.set(change.path, {path: change.path, before: change.before});
      }
    }
  }
  return {files: [...files.values()]};
}

export function readWorkspaceDiffSnapshot(
  ctx: CheckpointContext,
  sessionId: string,
  workspace: string,
): {files: {path: string; before: string | null}[]; reason?: string} | undefined {
  const row = ctx.db
    .query(
      "SELECT json_extract(data, '$.workspaceDiffSnapshot') AS snap FROM turn_checkpoints WHERE session_id=? AND workspace=? AND json_type(data, '$.workspaceDiffSnapshot') IS NOT NULL ORDER BY rowid LIMIT 1",
    )
    .get(sessionId, workspace) as {snap: string | null} | null;
  if (!row?.snap) return undefined;
  const snapshot = JSON.parse(row.snap) as {files: {path: string; before: string | null}[]; reason?: string};
  return hasCheckpointSecret(ctx.redact, snapshot)
    ? {files: [], reason: 'Workspace baseline is unavailable or redacted.'}
    : snapshot;
}

export function saveWorkspaceDiffSnapshot(
  ctx: CheckpointContext,
  id: string,
  snapshot: {files: {path: string; before: string | null}[]; reason?: string},
): void {
  const record = getCheckpointRecord(ctx.db, id);
  if (!record) throw new FutrynError('STORAGE');
  const data = JSON.stringify({...record, workspaceDiffSnapshot: snapshot});
  const safe =
    hasCheckpointSecret(ctx.redact, snapshot) || Buffer.byteLength(data) > MAX_CHECKPOINT_BYTES
      ? JSON.stringify({
          ...record,
          workspaceDiffSnapshot: {files: [], reason: 'Workspace baseline is unavailable or redacted.'},
        })
      : data;
  writeAndPruneCheckpoint(ctx.db, record.sessionId, () =>
    ctx.db.query('UPDATE turn_checkpoints SET data=? WHERE id=?').run(safe, id),
  );
}

/** Persist the expected post-state before the patch writes anything. A crash never loses the preimage. */
export function captureCheckpointChanges(ctx: CheckpointContext, id: string, changes: CheckpointFile[]): void {
  const record = getCheckpointRecord(ctx.db, id);
  if (!record) throw new FutrynError('STORAGE');
  for (const change of changes) {
    const previous = record.changes.find(c => c.path === change.path);
    if (previous) {
      if (previous.root !== change.root) record.untrackedEffects = true;
      if (change.unrestorable) {
        previous.unrestorable = change.unrestorable;
        delete previous.before;
      }
      previous.afterHash = change.afterHash;
      previous.afterMode = change.afterMode;
      previous.additions += change.additions;
      previous.deletions += change.deletions;
    } else record.changes.push(change);
  }
  record.files = record.changes.length;
  record.fileChanges = record.changes.map(({path, additions, deletions}) => ({
    path: ctx.redact(path),
    additions,
    deletions,
  }));
  if (!record.restorable) record.untrackedEffects = true;
  const saved = record as CheckpointRecord & {
    workspaceDiffSnapshot?: {files: {path: string; before: string | null}[]; reason?: string};
  };
  if (saved.workspaceDiffSnapshot && hasCheckpointSecret(ctx.redact, saved.workspaceDiffSnapshot))
    saved.workspaceDiffSnapshot = {files: [], reason: 'Workspace baseline is unavailable or redacted.'};
  let data = JSON.stringify(record);
  // Only signatures/ciphertext bypass text redaction. Do not mutate them or let a plaintext
  // duplicate in the replay envelope bypass the existing secret-bearing checkpoint guard.
  const visible = record.messages.map(({providerReplay: _replay, ...message}) => message);
  const plainData = !record.messages.some(message => message.providerReplay)
    ? data
    : JSON.stringify({...record, messages: visible});
  const replayHasSecret = record.messages.some(message =>
    message.providerReplay?.parts.some(part => part.type !== 'tool-call' && ctx.redact(part.text) !== part.text),
  );
  if (
    record.changes.some(c => hasCheckpointSecret(ctx.redact, c)) ||
    ctx.redact(plainData) !== plainData ||
    replayHasSecret ||
    Buffer.byteLength(data) > MAX_CHECKPOINT_BYTES
  ) {
    record.restorable = false;
    record.changes = [];
    data = JSON.stringify(record);
  }
  writeAndPruneCheckpoint(ctx.db, record.sessionId, () =>
    ctx.db.query('UPDATE turn_checkpoints SET data=? WHERE id=?').run(data, id),
  );
}

export function markCheckpointField(db: Database, id: string, field: 'completed' | 'untrackedEffects'): void {
  db.query("UPDATE turn_checkpoints SET data=json_set(data, ?, json('true')) WHERE id=?").run('$.' + field, id);
}
