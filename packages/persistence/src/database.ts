import {CosmewError, FutrynError} from '@cosmew/contracts';
import {Database} from 'bun:sqlite';
import {chmodSync, closeSync, constants, lstatSync, mkdirSync, openSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {migrateRemovedCodexRuntime, migrateRemovedRuntimes} from './runtime-removal';

const CURRENT_SCHEMA_VERSION = 17;
const COVERING_TOOL_AUDIT_INDEX_COLUMNS = ['conversation', 'phase', 'decision', 'reason'] as const;

function hasCoveringToolAuditIndex(db: Database): boolean {
  const row = db.query("SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_tool_audit_conv'").get() as {
    sql: string | null;
  } | null;
  if (!row?.sql) return false;
  const match = /\bON\s+["'`[]?tool_audit["'`\]]?\s*\(([^)]+)\)/i.exec(row.sql);
  if (!match) return false;
  const columns = match[1]!.split(',').map(column =>
    column
      .trim()
      .replace(/^["'`[]+|["'`\]]+$/g, '')
      .toLowerCase(),
  );
  return (
    columns.length === COVERING_TOOL_AUDIT_INDEX_COLUMNS.length &&
    COVERING_TOOL_AUDIT_INDEX_COLUMNS.every((name, index) => columns[index] === name)
  );
}

export const databasesWithSettingsRevision = new WeakSet<Database>();

export function openPrivateDatabase(directory: string): Database {
  let opened: Database | undefined;
  try {
    const root = resolve(directory);
    mkdirSync(root, {recursive: true, mode: 0o700});
    const stat = lstatSync(root);
    if (stat.isSymbolicLink() || !stat.isDirectory() || (process.getuid && stat.uid !== process.getuid()))
      throw new CosmewError('STORAGE');
    if (process.platform !== 'win32' && stat.mode & 0o077) throw new FutrynError('STORAGE');
    const path = join(root, 'provider-auth.sqlite');
    for (const file of [path, path + '-journal', path + '-wal', path + '-shm']) {
      const entry = lstatSync(file, {throwIfNoEntry: false});
      if (entry && !entry.isFile()) throw new FutrynError('STORAGE');
    }
    const fd = openSync(path, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
    closeSync(fd);
    chmodSync(path, 0o600);
    const db = (opened = new Database(path, {strict: true}));
    db.exec('PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON;');
    const version = (db.query('PRAGMA user_version').get() as {user_version: number}).user_version;
    // Schema 14 (team_tasks) và 15 (ba chỉ mục) mang tính bổ sung và các đối tượng của chúng được giữ nguyên.
    if (version > CURRENT_SCHEMA_VERSION) {
      const error = new FutrynError('STORAGE');
      error.message = `Database user_version ${version} exceeds the supported maximum of ${CURRENT_SCHEMA_VERSION}.`;
      throw error;
    }
    // WAL đòi hỏi không có kết nối nào khác ở chế độ rollback-journal. Một bản Cosmew cũ vẫn đang chạy trên
    // trạng thái này sẽ giữ một kết nối mở: ở lại chế độ hiện tại (không chờ khóa) thay vì thất bại.
    db.exec('PRAGMA busy_timeout=0;');
    let journalMode = '';
    try {
      const modeRow = db.query('PRAGMA journal_mode=WAL').get() as {journal_mode?: string} | null;
      journalMode = (modeRow?.journal_mode ?? '').toLowerCase();
    } catch {
      // Đang bị kết nối khác khóa; chế độ journal hiện tại vẫn hợp lệ.
      try {
        const current = db.query('PRAGMA journal_mode').get() as {journal_mode?: string} | null;
        journalMode = (current?.journal_mode ?? '').toLowerCase();
      } catch {
        // Giữ synchronous=FULL khi không thể kiểm tra chế độ journal.
      }
    }
    db.exec('PRAGMA busy_timeout=3000;');
    // WAL kết hợp synchronous=NORMAL bảo đảm bền vững ACID khi gặp sự cố mà không cần fsync mỗi lần đẩy stream.
    // Với rollback journal, synchronous=NORMAL có nguy cơ hỏng cơ sở dữ liệu khi mất điện; giữ FULL.
    const synchronous = journalMode === 'wal' ? 'NORMAL' : 'FULL';
    db.exec(
      `PRAGMA synchronous=${synchronous}; PRAGMA cache_size=-32768; PRAGMA mmap_size=134217728; PRAGMA temp_store=MEMORY;`,
    );
    if (version < CURRENT_SCHEMA_VERSION) {
      db.transaction(() => {
        const currentVersion = (db.query('PRAGMA user_version').get() as {user_version: number}).user_version;
        if (currentVersion > CURRENT_SCHEMA_VERSION) {
          const error = new FutrynError('STORAGE');
          error.message = `Database user_version ${currentVersion} exceeds the supported maximum of ${CURRENT_SCHEMA_VERSION}.`;
          throw error;
        }
        if (currentVersion === CURRENT_SCHEMA_VERSION) return;
        db.exec(`CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, selection TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS messages (conversation TEXT NOT NULL REFERENCES conversations(id), revision INTEGER NOT NULL,
          role TEXT NOT NULL, content TEXT NOT NULL, state TEXT NOT NULL, PRIMARY KEY(conversation,revision));
        CREATE TABLE IF NOT EXISTS turn_receipts (conversation TEXT NOT NULL REFERENCES conversations(id), revision INTEGER NOT NULL,
          data TEXT NOT NULL, PRIMARY KEY(conversation,revision));`);
        db.exec(`CREATE TABLE IF NOT EXISTS settings_revision (
          id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL);
        INSERT OR IGNORE INTO settings_revision VALUES(1, 0);
        CREATE TRIGGER IF NOT EXISTS settings_revision_insert AFTER INSERT ON settings BEGIN
          UPDATE settings_revision SET revision=revision+1 WHERE id=1;
        END;
        CREATE TRIGGER IF NOT EXISTS settings_revision_update AFTER UPDATE ON settings
          WHEN OLD.data IS NOT NEW.data BEGIN
          UPDATE settings_revision SET revision=revision+1 WHERE id=1;
        END;
        CREATE TRIGGER IF NOT EXISTS settings_revision_delete AFTER DELETE ON settings BEGIN
          UPDATE settings_revision SET revision=revision+1 WHERE id=1;
        END;`);
        // v3 (ADR 0017): lưu tool call và kết quả tool dạng JSON cạnh văn bản tin nhắn.
        const columns = db.query('PRAGMA table_info(messages)').all() as {name: string}[];
        if (!columns.some(column => column.name === 'parts')) db.exec('ALTER TABLE messages ADD COLUMN parts TEXT');
        db.exec(`CREATE TABLE IF NOT EXISTS tool_audit (at TEXT NOT NULL, call_id TEXT NOT NULL, tool TEXT NOT NULL, target TEXT,
        phase TEXT NOT NULL, decision TEXT, reason TEXT, outcome TEXT, code TEXT, conversation TEXT);`);
        db.exec(`CREATE TABLE IF NOT EXISTS execution_turns (
        conversation TEXT NOT NULL REFERENCES conversations(id), id TEXT NOT NULL,
        user_revision INTEGER NOT NULL, end_revision INTEGER, state TEXT NOT NULL,
        owner_pid INTEGER NOT NULL, owner TEXT NOT NULL, PRIMARY KEY(conversation,id));
        CREATE TABLE IF NOT EXISTS conversation_events (
        conversation TEXT NOT NULL REFERENCES conversations(id), seq INTEGER NOT NULL,
        turn_id TEXT NOT NULL, at TEXT NOT NULL, data TEXT NOT NULL,
        PRIMARY KEY(conversation,seq), FOREIGN KEY(conversation,turn_id) REFERENCES execution_turns(conversation,id));
        CREATE TABLE IF NOT EXISTS conversation_checkpoints (
        conversation TEXT PRIMARY KEY REFERENCES conversations(id), task TEXT, context TEXT);`);
        const auditColumns = db.query('PRAGMA table_info(tool_audit)').all() as {name: string}[];
        if (!auditColumns.some(column => column.name === 'scope_hash'))
          db.exec('ALTER TABLE tool_audit ADD COLUMN scope_hash TEXT');
        if (!auditColumns.some(column => column.name === 'conversation'))
          db.exec('ALTER TABLE tool_audit ADD COLUMN conversation TEXT');
        db.exec(`CREATE TABLE IF NOT EXISTS next_turn_input (
        position INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation TEXT NOT NULL REFERENCES conversations(id), id TEXT NOT NULL UNIQUE, content TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS next_turn_input_session ON next_turn_input(conversation,position);`);
        // v6 (wave 1, ADR 0041/0042): media của tool tách riêng khỏi tin nhắn và nhật ký (do store giới hạn
        // theo từng hội thoại), các thư mục AGENTS.md lồng nhau phát hiện khi đọc, và kế hoạch.
        db.exec(`CREATE TABLE IF NOT EXISTS tool_attachments (
        position INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation TEXT NOT NULL REFERENCES conversations(id), call_id TEXT NOT NULL,
        bytes INTEGER NOT NULL, data TEXT NOT NULL, UNIQUE(conversation, call_id));
        CREATE TABLE IF NOT EXISTS session_instructions (
        conversation TEXT NOT NULL REFERENCES conversations(id), directory TEXT NOT NULL,
        PRIMARY KEY(conversation, directory));
        CREATE TABLE IF NOT EXISTS session_plan_approval (
          conversation TEXT PRIMARY KEY REFERENCES conversations(id), data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS session_plan (
        conversation TEXT PRIMARY KEY REFERENCES conversations(id), data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS subagent_sessions (
        id TEXT PRIMARY KEY REFERENCES conversations(id),
        parent_conversation TEXT NOT NULL REFERENCES conversations(id),
        parent_turn_id TEXT,
        call_id TEXT NOT NULL,
        depth INTEGER NOT NULL DEFAULT 1,
        agent_type TEXT NOT NULL,
        description TEXT NOT NULL,
        prompt TEXT NOT NULL,
        fork_context INTEGER NOT NULL DEFAULT 0,
        background INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        finished_at TEXT,
        error_code TEXT);
        CREATE INDEX IF NOT EXISTS subagent_sessions_parent ON subagent_sessions(parent_conversation, created_at);`);
        // S5c: cột bổ sung cho tiến trình con cô lập bằng worktree (không tăng phiên bản schema).
        const subagentColumns = db.query('PRAGMA table_info(subagent_sessions)').all() as {name: string}[];
        if (!subagentColumns.some(column => column.name === 'isolation'))
          db.exec('ALTER TABLE subagent_sessions ADD COLUMN isolation TEXT');
        // v7 (ADR 0045): gỡ các runtime gói chỉ-chat; đăng xuất các tài khoản tương ứng.
        if (currentVersion < 7) migrateRemovedRuntimes(db);
        // v8 (ADR 0049): gỡ runtime Codex app-server; xóa các tài khoản và lease của nó.
        if (currentVersion < 8) migrateRemovedCodexRuntime(db);
        // v9 (ADR 0069): biên nhận thu hồi đầu vào chỉ ghi nối thêm; không bao giờ viết lại bằng chứng thực thi.
        db.exec(`CREATE TABLE IF NOT EXISTS input_retractions (
        conversation TEXT NOT NULL REFERENCES conversations(id), id TEXT NOT NULL,
        at TEXT NOT NULL, reason TEXT, PRIMARY KEY(conversation,id));`);
        const retractionColumns = db.query('PRAGMA table_info(input_retractions)').all() as {name: string}[];
        if (!retractionColumns.some(column => column.name === 'reason'))
          db.exec('ALTER TABLE input_retractions ADD COLUMN reason TEXT');
        db.exec(
          `CREATE TABLE IF NOT EXISTS turn_checkpoints (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES conversations(id), workspace TEXT NOT NULL, data TEXT NOT NULL);`,
        );
        db.exec(
          `CREATE TABLE IF NOT EXISTS rewind_events (position INTEGER PRIMARY KEY AUTOINCREMENT, checkpoint_id TEXT NOT NULL, session_id TEXT NOT NULL, target_session_id TEXT NOT NULL, scope TEXT NOT NULL, at TEXT NOT NULL);`,
        );
        // ADR 0141: lịch sử bổ sung cho hoàn tác và làm lại một bước có trung gian.
        db.exec(`CREATE TABLE IF NOT EXISTS redo_snapshots (
        id TEXT PRIMARY KEY, workspace TEXT NOT NULL, target_session_id TEXT REFERENCES conversations(id),
        state TEXT NOT NULL CHECK(state IN ('undoing','ready','redoing','invalidated')), data TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS redo_snapshots_workspace ON redo_snapshots(workspace);
        CREATE INDEX IF NOT EXISTS rewind_events_target ON rewind_events(target_session_id,scope);`);
        db.exec(`CREATE TABLE IF NOT EXISTS session_goals (
        conversation TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
        data TEXT NOT NULL,
        updated_at TEXT NOT NULL);`);
        // v10 (ADR 0074): định danh workspace tường minh và thời điểm prompt; dữ liệu cũ không rõ giữ NULL.
        const conversationColumns = db.query('PRAGMA table_info(conversations)').all() as {name: string}[];
        if (!conversationColumns.some(c => c.name === 'workspace'))
          db.exec('ALTER TABLE conversations ADD COLUMN workspace TEXT');
        if (!columns.some(c => c.name === 'created_at')) db.exec('ALTER TABLE messages ADD COLUMN created_at TEXT');
        if (currentVersion < 10) {
          db.exec(`UPDATE conversations SET workspace=(SELECT workspace FROM turn_checkpoints WHERE session_id=conversations.id LIMIT 1) WHERE workspace IS NULL;
          UPDATE messages SET created_at=(SELECT json_extract(data,'$.startedAt') FROM turn_receipts r WHERE r.conversation=messages.conversation AND r.revision=messages.revision) WHERE role='user' AND created_at IS NULL;`);
        }
        db.exec(`CREATE TABLE IF NOT EXISTS prompt_history (
        conversation TEXT NOT NULL REFERENCES conversations(id), id TEXT NOT NULL,
        workspace TEXT, at TEXT NOT NULL, content TEXT NOT NULL,
        PRIMARY KEY(conversation,id));
        CREATE INDEX IF NOT EXISTS prompt_history_recent ON prompt_history(at DESC);
        CREATE INDEX IF NOT EXISTS turn_checkpoints_session ON turn_checkpoints(session_id, workspace);
        CREATE INDEX IF NOT EXISTS conversations_workspace ON conversations(workspace);
        CREATE INDEX IF NOT EXISTS prompt_history_workspace_recent ON prompt_history(workspace, at DESC);`);
        if (currentVersion < 10) {
          db.exec(`INSERT OR IGNORE INTO prompt_history(conversation,id,workspace,at,content)
          SELECT m.conversation, 'message:' || m.revision, c.workspace, m.created_at, substr(m.content,1,16000)
          FROM messages m JOIN conversations c ON c.id=m.conversation
          WHERE m.role='user' AND m.created_at IS NOT NULL;
          INSERT OR IGNORE INTO prompt_history(conversation,id,workspace,at,content)
          SELECT e.conversation,json_extract(e.data,'$.steerId'),c.workspace,e.at,substr(json_extract(e.data,'$.message.content'),1,16000)
          FROM conversation_events e JOIN conversations c ON c.id=e.conversation
          WHERE json_extract(e.data,'$.type')='user.steered';`);
        }
        db.exec(
          'DELETE FROM prompt_history WHERE rowid IN (SELECT rowid FROM prompt_history ORDER BY at DESC,rowid DESC LIMIT -1 OFFSET 5000)',
        );
        // v11 (ADR 0089): snapshot shell có thể kiểm tra; không bao giờ tái tạo phần thực thi.
        db.exec(`CREATE TABLE IF NOT EXISTS background_task_history (
        conversation TEXT NOT NULL REFERENCES conversations(id), id TEXT NOT NULL,
        updated_at TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(conversation,id));
        CREATE INDEX IF NOT EXISTS background_task_history_recent ON background_task_history(updated_at DESC);`);
        // v12: ghi nhận chi phí không kèm biên nhận agent không được phép tự tạo turn hội thoại.
        db.exec(`CREATE TABLE IF NOT EXISTS session_usage (
        conversation TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE, data TEXT NOT NULL);`);
        if (!conversationColumns.some(column => column.name === 'title'))
          db.exec('ALTER TABLE conversations ADD COLUMN title TEXT');
        // v16 (ADR 0163): biên nhận xác minh bền vững cho tài khoản và model.
        if (currentVersion < 16) {
          db.exec(`CREATE TABLE IF NOT EXISTS account_verifications (
          account_id TEXT NOT NULL, auth_generation INTEGER NOT NULL,
          provider_id TEXT NOT NULL, model_id TEXT NOT NULL, verified_at_ms INTEGER NOT NULL,
          PRIMARY KEY(account_id, auth_generation, provider_id, model_id));
          CREATE TRIGGER IF NOT EXISTS account_verifications_prune AFTER UPDATE OF data ON settings
          WHEN json_extract(OLD.data, '$.accounts') IS NOT json_extract(NEW.data, '$.accounts') BEGIN
            DELETE FROM account_verifications
            WHERE NOT EXISTS (
              SELECT 1 FROM json_each(NEW.data, '$.accounts') account
              WHERE account.value ->> 'id' = account_id
                AND account.value ->> 'providerId' = provider_id
                AND coalesce(account.value ->> 'authGeneration', 1) = auth_generation
                AND account.value ->> 'status' <> 'logged-out'
            );
          END;
          CREATE TRIGGER IF NOT EXISTS account_verifications_clear AFTER DELETE ON settings BEGIN
            DELETE FROM account_verifications;
          END;`);
        }
        // v17: các chỉ mục phụ cho khôi phục nhật ký, cắt gọn lưu trữ, lịch sử tác vụ và audit tool.
        if (currentVersion < 17) {
          db.exec(`CREATE INDEX IF NOT EXISTS idx_execution_turns_conv_rev ON execution_turns(conversation, user_revision);
          CREATE INDEX IF NOT EXISTS idx_execution_turns_conv_state ON execution_turns(conversation, state);
          CREATE INDEX IF NOT EXISTS idx_bg_task_history_conv_updated ON background_task_history(conversation, updated_at DESC);
          CREATE INDEX IF NOT EXISTS idx_tool_audit_at ON tool_audit(at);
          CREATE INDEX IF NOT EXISTS idx_tool_audit_conv ON tool_audit(conversation, phase, decision, reason);`);
          const hasArchive = !!db
            .query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tool_output_archive'")
            .get();
          if (hasArchive) {
            db.exec(`CREATE INDEX IF NOT EXISTS idx_tool_output_archive_created ON tool_output_archive(created);
            CREATE INDEX IF NOT EXISTS idx_tool_output_archive_session ON tool_output_archive(session);`);
          }
          db.exec('PRAGMA user_version=17;');
        }
      }).immediate();
    }
    // Guard tương thích ngược cho DB v17 cũ (giữ fast-path chỉ đọc khi đã có đủ cột và covering index).
    const toolAuditColumns = db.query('PRAGMA table_info(tool_audit)').all() as {name: string}[];
    const retractionColumns = db.query('PRAGMA table_info(input_retractions)').all() as {name: string}[];
    const hasToolAuditTable = toolAuditColumns.length > 0;
    const needsToolAuditConversation =
      hasToolAuditTable && !toolAuditColumns.some(column => column.name === 'conversation');
    const needsRetractionReason =
      retractionColumns.length > 0 && !retractionColumns.some(column => column.name === 'reason');
    const needsToolAuditIndex = hasToolAuditTable && !hasCoveringToolAuditIndex(db);
    if (needsToolAuditConversation || needsRetractionReason || needsToolAuditIndex) {
      db.transaction(() => {
        const latestToolAuditColumns = db.query('PRAGMA table_info(tool_audit)').all() as {name: string}[];
        if (
          latestToolAuditColumns.length > 0 &&
          !latestToolAuditColumns.some(column => column.name === 'conversation')
        ) {
          db.exec('ALTER TABLE tool_audit ADD COLUMN conversation TEXT');
        }
        const latestRetractionColumns = db.query('PRAGMA table_info(input_retractions)').all() as {name: string}[];
        if (latestRetractionColumns.length > 0 && !latestRetractionColumns.some(column => column.name === 'reason')) {
          db.exec('ALTER TABLE input_retractions ADD COLUMN reason TEXT');
        }
        if (latestToolAuditColumns.length > 0 && !hasCoveringToolAuditIndex(db)) {
          db.exec(`DROP INDEX IF EXISTS idx_tool_audit_conv;
          CREATE INDEX idx_tool_audit_conv ON tool_audit(conversation, phase, decision, reason);`);
        }
      }).immediate();
    }
    databasesWithSettingsRevision.add(db);
    return db;
  } catch (error) {
    opened?.close();
    throw error instanceof FutrynError ? error : new FutrynError('STORAGE');
  }
}
