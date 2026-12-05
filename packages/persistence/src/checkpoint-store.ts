import type {Database} from 'bun:sqlite';
import {
  FutrynError,
  readOptimizationFlags,
  type CheckpointFile,
  type CheckpointRecord,
  type CheckpointView,
  type Message,
} from '@cosmew/contracts';
import {isProcessAlive} from './event-store';

const MAX_CHECKPOINT_BYTES = 16 * 1024 * 1024;
const MAX_SESSION_BYTES = 64 * 1024 * 1024;
const MAX_CHECKPOINTS = 100;

type TurnCheckpoint = CheckpointRecord & {
  startRevision?: number;
  completed?: boolean;
  untrackedEffects?: boolean;
};

export interface RedoSnapshot {
  id: string;
  checkpointId: string;
  sourceSessionId: string;
  sourceRevision: number;
  targetSessionId: string;
  targetRevision: number;
  changes: CheckpointFile[];
}

type RedoPayload = Pick<RedoSnapshot, 'checkpointId' | 'sourceSessionId' | 'sourceRevision' | 'changes'> & {
  targetRevision?: number;
  ownerPid?: number;
};

type RedoRow = {id: string; target_session_id: string | null; state: string; data: string; owner_pid: number | null};
/** Turn checkpoint metadata and preimages; durable writes belong exclusively to persistence. */
export class CheckpointStore {
  constructor(
    private readonly db: Database,
    private readonly redact: (text: string) => string = text => text,
  ) {}
  begin(sessionId: string, workspace: string, prompt: string, messages: Message[], startRevision?: number): string {
    const id = crypto.randomUUID();
    const record: TurnCheckpoint & {sessionDiffBaselineVersion: 1} = {
      ...(startRevision === undefined ? {} : {startRevision, completed: false}),
      sessionDiffBaselineVersion: 1,
      id,
      sessionId,
      workspace,
      createdAt: new Date().toISOString(),
      conversationIndex: messages.length,
      prompt: this.redact(prompt).slice(0, 2000),
      promptId: id,
      text: this.redact(prompt).slice(0, 2000),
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
    const runtime = readOptimizationFlags().runtime;
    let data = JSON.stringify(record);
    // Only signatures/ciphertext bypass text redaction. Do not mutate them or let a plaintext
    // duplicate in the replay envelope bypass the existing secret-bearing checkpoint guard.
    const visible = record.messages.map(({providerReplay: _replay, ...message}) => message);
    const plainData =
      runtime && !record.messages.some(message => message.providerReplay)
        ? data
        : JSON.stringify({...record, messages: visible});
    const replayHasSecret = record.messages.some(message =>
      message.providerReplay?.parts.some(part => part.type !== 'tool-call' && this.redact(part.text) !== part.text),
    );
    // Never keep secret-bearing checkpoint contents. Large histories are not copied unboundedly.
    if (
      this.hasSecret(visible) ||
      this.redact(plainData) !== plainData ||
      replayHasSecret ||
      Buffer.byteLength(data) > MAX_CHECKPOINT_BYTES
    ) {
      record.messages = [];
      record.restorable = false;
      if (runtime) data = JSON.stringify(record);
    }
    this.writeAndPrune(sessionId, () =>
      this.db
        .query('INSERT INTO turn_checkpoints(id,session_id,workspace,data) VALUES(?,?,?,?)')
        .run(id, sessionId, workspace, runtime ? data : JSON.stringify(record)),
    );
    return id;
  }
  recordRewind(checkpointId: string, sessionId: string, targetSessionId: string, scope: string): void {
    this.db
      .query('INSERT INTO rewind_events(checkpoint_id,session_id,target_session_id,scope,at) VALUES(?,?,?,?,?)')
      .run(checkpointId, sessionId, targetSessionId, scope, new Date().toISOString());
  }
  private hasSecret(value: unknown): boolean {
    if (typeof value === 'string') return this.redact(value) !== value;
    if (Array.isArray(value)) return value.some(item => this.hasSecret(item));
    return !!value && typeof value === 'object' && Object.values(value).some(item => this.hasSecret(item));
  }
  private writeAndPrune(sessionId: string, write: () => unknown): void {
    const update = () => {
      write();
      this.prune(sessionId);
    };
    if (readOptimizationFlags().runtime) this.db.transaction(update).immediate();
    else update();
  }

  private prune(sessionId: string): void {
    const rows = this.db
      .query(
        'SELECT id,length(CAST(data AS BLOB)) AS bytes FROM turn_checkpoints WHERE session_id=? ORDER BY rowid DESC',
      )
      .all(sessionId) as {id: string; bytes: number}[];
    let bytes = 0;
    let pruned = false;
    rows.forEach((row, index) => {
      bytes += row.bytes;
      if (index >= MAX_CHECKPOINTS || bytes > MAX_SESSION_BYTES) {
        this.db.query('DELETE FROM turn_checkpoints WHERE id=?').run(row.id);
        pruned = true;
      }
    });
    if (pruned) {
      const first = this.db
        .query('SELECT id,data FROM turn_checkpoints WHERE session_id=? ORDER BY rowid LIMIT 1')
        .get(sessionId) as {id: string; data: string} | null;
      if (first)
        this.db
          .query('UPDATE turn_checkpoints SET data=? WHERE id=?')
          .run(JSON.stringify({...JSON.parse(first.data), sessionDiffIncomplete: true}), first.id);
    }
  }
  get(id: string): TurnCheckpoint | undefined {
    const row = this.db.query('SELECT data FROM turn_checkpoints WHERE id=?').get(id) as {data: string} | null;
    return row ? (JSON.parse(row.data) as TurnCheckpoint) : undefined;
  }
  list(sessionId: string, workspace: string): CheckpointView[] {
    if (readOptimizationFlags().runtime) {
      // SQLite projects the existing JSON rows, keeping private preimages and transcripts out of JS.
      const rows = this.db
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
    return this.records(sessionId, workspace).map(
      ({id, sessionId, createdAt, conversationIndex, prompt, promptId, text, fileChanges, files, restorable}) => ({
        id,
        sessionId,
        createdAt,
        conversationIndex,
        prompt,
        promptId,
        text,
        fileChanges,
        files,
        restorable,
      }),
    );
  }
  private records(sessionId: string, workspace: string): TurnCheckpoint[] {
    return (
      this.db
        .query('SELECT data FROM turn_checkpoints WHERE session_id=? AND workspace=? ORDER BY rowid')
        .all(sessionId, workspace) as {data: string}[]
    ).map(row => JSON.parse(row.data) as TurnCheckpoint);
  }
  /** Earliest retained preimages; omitted checkpoints fail closed rather than silently changing the base. */
  sessionDiffBaseline(
    sessionId: string,
    workspace: string,
  ): {files: {path: string; before: string | null}[]; reason?: string} {
    const records = this.records(sessionId, workspace);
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
    for (const record of records)
      for (const change of record.changes)
        if (!files.has(change.path)) files.set(change.path, {path: change.path, before: change.before});
    return {files: [...files.values()]};
  }
  workspaceDiffSnapshot(
    sessionId: string,
    workspace: string,
  ): {files: {path: string; before: string | null}[]; reason?: string} | undefined {
    const row = this.db
      .query(
        "SELECT json_extract(data, '$.workspaceDiffSnapshot') AS snap FROM turn_checkpoints WHERE session_id=? AND workspace=? AND json_type(data, '$.workspaceDiffSnapshot') IS NOT NULL ORDER BY rowid LIMIT 1",
      )
      .get(sessionId, workspace) as {snap: string | null} | null;
    if (!row?.snap) return undefined;
    const snapshot = JSON.parse(row.snap) as {files: {path: string; before: string | null}[]; reason?: string};
    return this.hasSecret(snapshot) ? {files: [], reason: 'Workspace baseline is unavailable or redacted.'} : snapshot;
  }
  saveWorkspaceDiffSnapshot(
    id: string,
    snapshot: {files: {path: string; before: string | null}[]; reason?: string},
  ): void {
    const record = this.get(id);
    if (!record) throw new FutrynError('STORAGE');
    const data = JSON.stringify({...record, workspaceDiffSnapshot: snapshot});
    const safe =
      this.hasSecret(snapshot) || Buffer.byteLength(data) > MAX_CHECKPOINT_BYTES
        ? JSON.stringify({
            ...record,
            workspaceDiffSnapshot: {files: [], reason: 'Workspace baseline is unavailable or redacted.'},
          })
        : readOptimizationFlags().runtime
          ? data
          : JSON.stringify({...record, workspaceDiffSnapshot: snapshot});
    this.writeAndPrune(record.sessionId, () =>
      this.db.query('UPDATE turn_checkpoints SET data=? WHERE id=?').run(safe, id),
    );
  }
  /** Persist the expected post-state before the patch writes anything. A crash never loses the preimage. */
  capture(id: string, changes: CheckpointFile[]): void {
    const record = this.get(id);
    if (!record) throw new FutrynError('STORAGE');
    for (const change of changes) {
      const previous = record.changes.find(c => c.path === change.path);
      if (previous) {
        if (previous.root !== change.root) record.untrackedEffects = true;
        previous.afterHash = change.afterHash;
        previous.afterMode = change.afterMode;
        previous.additions += change.additions;
        previous.deletions += change.deletions;
      } else record.changes.push(change);
    }
    record.files = record.changes.length;
    record.fileChanges = record.changes.map(({path, additions, deletions}) => ({
      path: this.redact(path),
      additions,
      deletions,
    }));
    if (!record.restorable) record.untrackedEffects = true;
    const saved = record as CheckpointRecord & {
      workspaceDiffSnapshot?: {files: {path: string; before: string | null}[]; reason?: string};
    };
    if (saved.workspaceDiffSnapshot && this.hasSecret(saved.workspaceDiffSnapshot))
      saved.workspaceDiffSnapshot = {files: [], reason: 'Workspace baseline is unavailable or redacted.'};
    const runtime = readOptimizationFlags().runtime;
    let data = JSON.stringify(record);
    // Only signatures/ciphertext bypass text redaction. Do not mutate them or let a plaintext
    // duplicate in the replay envelope bypass the existing secret-bearing checkpoint guard.
    const visible = record.messages.map(({providerReplay: _replay, ...message}) => message);
    const plainData =
      runtime && !record.messages.some(message => message.providerReplay)
        ? data
        : JSON.stringify({...record, messages: visible});
    const replayHasSecret = record.messages.some(message =>
      message.providerReplay?.parts.some(part => part.type !== 'tool-call' && this.redact(part.text) !== part.text),
    );
    if (
      record.changes.some(c => this.hasSecret(c)) ||
      this.redact(plainData) !== plainData ||
      replayHasSecret ||
      Buffer.byteLength(data) > MAX_CHECKPOINT_BYTES
    ) {
      record.restorable = false;
      record.changes = [];
      if (runtime) data = JSON.stringify(record);
    }
    this.writeAndPrune(record.sessionId, () =>
      this.db.query('UPDATE turn_checkpoints SET data=? WHERE id=?').run(runtime ? data : JSON.stringify(record), id),
    );
  }
  complete(id: string): void {
    this.mark(id, 'completed');
  }
  markUntrackedEffects(id: string): void {
    this.mark(id, 'untrackedEffects');
  }
  private mark(id: string, field: 'completed' | 'untrackedEffects'): void {
    this.db.query("UPDATE turn_checkpoints SET data=json_set(data, ?, json('true')) WHERE id=?").run('$.' + field, id);
  }

  /** A fork inherits only checkpoints before the turn that created it. */
  undoTarget(
    sessionId: string,
    workspace: string,
    completedLegacy: (record: TurnCheckpoint) => boolean,
  ): TurnCheckpoint | undefined {
    const branches: TurnCheckpoint[][] = [];
    const seen = new Set<string>();
    let before: string | undefined;
    while (!seen.has(sessionId)) {
      seen.add(sessionId);
      const records = this.records(sessionId, workspace);
      const cutoff = before ? records.findIndex(record => record.id === before) : records.length;
      const lastAtRevision = new Map(records.map(record => [record.startRevision, record.id]));
      branches.push(
        records.slice(0, Math.max(0, cutoff)).map(record => {
          if (
            record.completed !== false ||
            record.startRevision === undefined ||
            lastAtRevision.get(record.startRevision) !== record.id
          )
            return record;
          const completed = this.db
            .query("SELECT 1 FROM execution_turns WHERE conversation=? AND user_revision=? AND state='completed'")
            .get(record.sessionId, record.startRevision + 1);
          return completed ? {...record, completed: true} : record;
        }),
      );
      const fork = this.db
        .query(
          'SELECT checkpoint_id FROM rewind_events WHERE target_session_id=? AND scope LIKE ? ORDER BY position DESC LIMIT 1',
        )
        .get(sessionId, 'undo:%') as {checkpoint_id: string} | null;
      const anchor = fork && this.get(fork.checkpoint_id);
      if (!anchor || anchor.workspace !== workspace) break;
      sessionId = anchor.sessionId;
      before = anchor.id;
    }
    const candidates = branches.reverse().flat();
    const index = candidates.findLastIndex(record => record.completed ?? completedLegacy(record));
    if (index < 0) return undefined;
    const target = candidates[index]!;
    const untrackedEffects =
      target.untrackedEffects ||
      candidates.slice(index + 1).some(record => record.files > 0 || !record.restorable || record.untrackedEffects);
    return {...target, untrackedEffects};
  }

  acceptsRedo(changes: CheckpointFile[]): boolean {
    return !this.hasSecret(changes) && Buffer.byteLength(JSON.stringify(changes)) <= MAX_CHECKPOINT_BYTES - 1024;
  }

  /** Binaries sharing this private workspace database must wait for in-flight restores. */
  assertNoLiveRestore(workspace: string): void {
    const head = this.redoHead(workspace);
    if (
      (head?.state === 'undoing' || head?.state === 'redoing') &&
      head.owner_pid !== null &&
      isProcessAlive(head.owner_pid)
    )
      throw new FutrynError('POLICY');
  }
  private assertNoLiveTurn(workspace: string): void {
    const rows = this.db
      .query(
        `SELECT DISTINCT t.owner_pid FROM execution_turns t JOIN conversations c ON c.id=t.conversation
       WHERE c.workspace=? AND t.state IN ('pending','running')`,
      )
      .all(workspace) as {owner_pid: number}[];
    if (rows.some(row => isProcessAlive(row.owner_pid))) throw new FutrynError('POLICY');
  }
  clearRedo(workspace: string): void {
    this.db
      .transaction(() => {
        this.assertNoLiveRestore(workspace);
        this.db.query('DELETE FROM redo_snapshots WHERE workspace=?').run(workspace);
      })
      .immediate();
  }
  private clearSnapshotRows(workspace: string): void {
    this.db.query('DELETE FROM redo_snapshots WHERE workspace=?').run(workspace);
  }
  invalidateRedo(workspace: string): void {
    this.db
      .transaction(() => {
        this.assertNoLiveRestore(workspace);
        const head = this.redoHead(workspace);
        if (!head || head.state === 'invalidated') return;
        if (head.state !== 'ready') {
          this.clearSnapshotRows(workspace);
          return;
        }
        this.db.query("UPDATE redo_snapshots SET state='invalidated',data='{}' WHERE id=?").run(head.id);
        this.db.query('DELETE FROM redo_snapshots WHERE workspace=? AND id<>?').run(workspace, head.id);
      })
      .immediate();
  }
  redoInvalidated(workspace: string, sessionId: string): boolean {
    const head = this.redoHead(workspace);
    return head?.state === 'invalidated' && head.target_session_id === sessionId;
  }
  private redoHead(workspace: string): RedoRow | null {
    return this.db
      .query(
        "SELECT id,target_session_id,state,data,json_extract(data,'$.ownerPid') AS owner_pid FROM redo_snapshots WHERE workspace=? ORDER BY rowid DESC LIMIT 1",
      )
      .get(workspace) as RedoRow | null;
  }
  redoSnapshot(workspace: string, sessionId: string): RedoSnapshot | undefined {
    const row = this.redoHead(workspace);
    if (row?.state !== 'ready' || row.target_session_id !== sessionId) return;
    const data = JSON.parse(row.data) as RedoPayload;
    return {...data, targetRevision: data.targetRevision!, id: row.id, targetSessionId: sessionId};
  }

  /** Persist inverse preimages before any file is restored. Incomplete intents are never replayable. */
  stageUndo(workspace: string, payload: RedoPayload): string {
    if (!this.acceptsRedo(payload.changes)) throw new FutrynError('STORAGE');
    const data = JSON.stringify({...payload, ownerPid: process.pid});
    if (Buffer.byteLength(data) > MAX_CHECKPOINT_BYTES) throw new FutrynError('STORAGE');
    const id = crypto.randomUUID();
    this.db
      .transaction(() => {
        this.assertNoLiveRestore(workspace);
        this.assertNoLiveTurn(workspace);
        const head = this.redoHead(workspace);
        if (head?.state !== 'ready' || head.target_session_id !== payload.sourceSessionId)
          this.clearSnapshotRows(workspace);
        this.db
          .query("INSERT INTO redo_snapshots (id,workspace,state,data) VALUES (?,?,'undoing',?)")
          .run(id, workspace, data);
        const rows = this.db
          .query(
            'SELECT id,length(CAST(data AS BLOB)) AS bytes FROM redo_snapshots WHERE workspace=? ORDER BY rowid DESC',
          )
          .all(workspace) as {id: string; bytes: number}[];
        let bytes = 0;
        rows.forEach((row, index) => {
          bytes += row.bytes;
          if (index >= MAX_CHECKPOINTS || bytes > MAX_SESSION_BYTES) this.dropRedo(row.id);
        });
      })
      .immediate();
    return id;
  }
  publishUndo(id: string, sessionId: string, revision: number): void {
    const {changes} = this.db
      .query(
        "UPDATE redo_snapshots SET state='ready',target_session_id=?,data=json_set(json_remove(data,'$.ownerPid'),'$.targetRevision',?) WHERE id=? AND state='undoing'",
      )
      .run(sessionId, revision, id);
    if (changes !== 1) throw new FutrynError('STORAGE');
  }
  stageRedo(workspace: string, sessionId: string, id: string): boolean {
    return this.db
      .transaction(() => {
        this.assertNoLiveTurn(workspace);
        const head = this.redoHead(workspace);
        if (head?.id !== id || head.state !== 'ready' || head.target_session_id !== sessionId) return false;
        this.db
          .query("UPDATE redo_snapshots SET state='redoing',data=json_set(data,'$.ownerPid',?) WHERE id=?")
          .run(process.pid, id);
        return true;
      })
      .immediate();
  }
  dropRedo(id: string): void {
    this.db.query('DELETE FROM redo_snapshots WHERE id=?').run(id);
  }
  abandonRestore(id: string): void {
    this.db.query("UPDATE redo_snapshots SET data='{}' WHERE id=? AND state IN ('undoing','redoing')").run(id);
  }
  releaseRedo(id: string): void {
    this.db
      .query(
        "UPDATE redo_snapshots SET state='ready',data=json_remove(data,'$.ownerPid') WHERE id=? AND state='redoing'",
      )
      .run(id);
  }

  /** Undo this checkpoint and every later turn of the same session, comparing the latest poststate. */
  restoration(id: string, sessionId: string, workspace: string): CheckpointRecord {
    const records = this.records(sessionId, workspace);
    const index = records.findIndex(r => r.id === id);
    if (index < 0) throw new FutrynError('NOT_FOUND');
    const target = records[index]!;
    const changes = new Map<string, CheckpointFile>();
    for (const record of records.slice(index)) {
      if (!record.restorable) throw new FutrynError('POLICY');
      for (const change of record.changes) {
        const previous = changes.get(change.path);
        if (previous) {
          previous.afterHash = change.afterHash;
          previous.afterMode = change.afterMode;
        } else changes.set(change.path, {...change});
      }
    }
    return {...target, changes: [...changes.values()], files: changes.size};
  }
}
