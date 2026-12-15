import {afterEach, describe, expect, spyOn, test} from 'bun:test';
import {Database} from 'bun:sqlite';
import {chmodSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import type {StoredMessage, TurnReceipt} from '@cosmew/contracts';
import {
  MAX_TOOL_AUDIT_ROWS,
  SqliteConversations,
  SqliteToolOutputArchive,
  ToolAuditStore,
  openPrivateDatabase,
} from '@cosmew/persistence';
import {ExecutionJournal} from '../../packages/persistence/src/journal/main';

const roots: string[] = [];
function makeRoot(prefix = 'cosmew-phase2-sqlite-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, {recursive: true, force: true});
});

const V17_CORE_INDEXES = [
  'idx_execution_turns_conv_rev',
  'idx_execution_turns_conv_state',
  'idx_bg_task_history_conv_updated',
  'idx_tool_audit_at',
] as const;

const V17_ARCHIVE_INDEXES = ['idx_tool_output_archive_created', 'idx_tool_output_archive_session'] as const;

const V17_INDEXES = [...V17_CORE_INDEXES, ...V17_ARCHIVE_INDEXES] as const;

function makeReceipt(requestId: string, accountId: string, modelId = 'model-1'): TurnReceipt {
  return {
    requestId,
    accountId,
    modelId,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    outcome: 'pending',
    usage: null,
    context: null,
  };
}

function recordCompleteTurn(
  store: SqliteConversations,
  sessionId: string,
  accountId: string,
  userText: string,
  assistantText: string,
): void {
  const turnId = crypto.randomUUID();
  const receipt = makeReceipt(turnId, accountId);
  const rev = store.beginExecution(sessionId, {role: 'user', content: userText}, receipt);
  const stepId = crypto.randomUUID();
  store.recordExecution(sessionId, turnId, {type: 'model.requested', stepId, protocol: 2});
  store.recordExecution(sessionId, turnId, {type: 'assistant.text', text: assistantText});
  store.recordExecution(sessionId, turnId, {type: 'model.completed', stepId});
  store.complete(
    sessionId,
    rev,
    {role: 'assistant', content: assistantText},
    {
      ...receipt,
      finishedAt: new Date().toISOString(),
      outcome: 'completed',
      stopReason: 'completed',
    },
  );
}

describe('Phase 2C — SQLite Persistence (Schema v17, Concurrency, WAL Safety, Indexes & Pruning)', () => {
  test('new database starts at schema v17 with WAL, synchronous=NORMAL, and v17 indexes', () => {
    const root = makeRoot();
    const db = openPrivateDatabase(root);
    try {
      expect(db.query('PRAGMA user_version').get()).toEqual({user_version: 17});
      expect((db.query('PRAGMA journal_mode').get() as {journal_mode: string}).journal_mode).toBe('wal');
      expect((db.query('PRAGMA synchronous').get() as {synchronous: number}).synchronous).toBe(1);

      const coreIndexes = new Set(
        (db.query("SELECT name FROM sqlite_master WHERE type='index'").all() as {name: string}[]).map(row => row.name),
      );
      for (const indexName of V17_CORE_INDEXES) {
        expect(coreIndexes.has(indexName)).toBe(true);
      }
      // Auxiliary tool_output_archive table stays lazily initialized by SqliteToolOutputArchive.
      expect(
        db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='tool_output_archive'").get(),
      ).toBeNull();
      new SqliteToolOutputArchive(db);
      const allIndexes = new Set(
        (db.query("SELECT name FROM sqlite_master WHERE type='index'").all() as {name: string}[]).map(row => row.name),
      );
      for (const indexName of V17_INDEXES) {
        expect(allIndexes.has(indexName)).toBe(true);
      }
    } finally {
      db.close();
    }
  });

  test('migration v16 -> v17 creates all missing indexes (including archive indexes) and preserves existing data', () => {
    const root = makeRoot();
    const path = join(root, 'provider-auth.sqlite');
    // Seed a database with tool_output_archive and downgrade it to schema v16 without the v17 indexes.
    const initial = openPrivateDatabase(root);
    const store = new SqliteConversations(initial);
    const archive = new SqliteToolOutputArchive(initial);
    const selection = {accountId: crypto.randomUUID(), modelId: 'model-1'};
    const sessionId = store.create(selection);
    recordCompleteTurn(store, sessionId, selection.accountId, 'legacy user prompt', 'legacy assistant reply');
    const outputId = archive.put(
      {workspace: '/ws', session: sessionId},
      {
        content: 'archived evidence',
        source: {tool: 'read', kind: 'read', target: 'README.md', truncated: false},
        permissionContext: 'epoch',
        sourceTruncated: false,
      },
    );
    new ToolAuditStore(initial).append({
      at: '2026-12-01T00:00:00.000Z',
      callId: 'call-v16',
      tool: 'read',
      target: 'README.md',
      phase: 'completed',
      outcome: 'ok',
    });
    initial.close();

    const raw = new Database(path, {strict: true});
    for (const indexName of V17_INDEXES) raw.exec(`DROP INDEX IF EXISTS ${indexName};`);
    raw.exec('PRAGMA user_version=16;');
    raw.close();

    const migrated = openPrivateDatabase(root);
    try {
      expect(migrated.query('PRAGMA user_version').get()).toEqual({user_version: 17});
      const indexes = new Set(
        (migrated.query("SELECT name FROM sqlite_master WHERE type='index'").all() as {name: string}[]).map(
          row => row.name,
        ),
      );
      for (const indexName of V17_INDEXES) {
        expect(indexes.has(indexName)).toBe(true);
      }
      const reopenedStore = new SqliteConversations(migrated);
      const record = reopenedStore.get(sessionId);
      expect(record?.messages.map(m => m.content)).toEqual(['legacy user prompt', 'legacy assistant reply']);
      expect(new SqliteToolOutputArchive(migrated).get({workspace: '/ws', session: sessionId}, outputId)?.content).toBe(
        'archived evidence',
      );
      expect(new ToolAuditStore(migrated).recent(10).map(e => e.callId)).toEqual(['call-v16']);
    } finally {
      migrated.close();
    }
  });

  test('schema newer than v17 is refused without modifying user_version', () => {
    const root = makeRoot();
    openPrivateDatabase(root).close();
    const raw = new Database(join(root, 'provider-auth.sqlite'));
    raw.exec('PRAGMA user_version=18;');
    raw.close();

    expect(() => openPrivateDatabase(root)).toThrow('Database user_version 18 exceeds the supported maximum of 17.');
    const check = new Database(join(root, 'provider-auth.sqlite'), {readonly: true});
    try {
      expect(check.query('PRAGMA user_version').get()).toEqual({user_version: 18});
    } finally {
      check.close();
    }
  });

  test('reopening a v17 database acquires no write lock and skips prompt_history pruning', () => {
    const root = makeRoot();
    const db1 = openPrivateDatabase(root);
    try {
      const store = new SqliteConversations(db1);
      const sessionId = store.create({accountId: crypto.randomUUID(), modelId: 'model-1'});
      // Insert 5010 rows directly so any startup DELETE FROM prompt_history would immediately trim them.
      db1.transaction(() => {
        const insert = db1.query(
          'INSERT INTO prompt_history(conversation, id, workspace, at, content) VALUES(?,?,?,?,?)',
        );
        for (let i = 0; i < 5010; i++) {
          insert.run(sessionId, `seed-${i}`, '/ws', `2026-12-01T00:00:${String(i % 60).padStart(2, '0')}Z`, `p-${i}`);
        }
      })();

      // Hold an active IMMEDIATE write transaction on db1.
      db1.exec("BEGIN IMMEDIATE; INSERT INTO conversations(id, selection) VALUES ('writer-lock', '{}');");
      let db2: Database | undefined;
      try {
        const started = performance.now();
        db2 = openPrivateDatabase(root);
        expect(performance.now() - started).toBeLessThan(500);
        expect(db2.query('PRAGMA user_version').get()).toEqual({user_version: 17});
        expect((db2.query('SELECT COUNT(*) AS count FROM prompt_history').get() as {count: number}).count).toBe(5010);
      } finally {
        db2?.close();
        db1.exec('ROLLBACK;');
      }
    } finally {
      db1.close();
    }
  });

  test('keeps synchronous=FULL when rollback-journal lock prevents switching to WAL', () => {
    const root = makeRoot();
    const path = join(root, 'provider-auth.sqlite');
    openPrivateDatabase(root).close();

    const legacy = new Database(path, {strict: true});
    legacy.exec('PRAGMA journal_mode=DELETE;');
    // Hold a shared read lock in DELETE journal mode so PRAGMA journal_mode=WAL cannot switch modes.
    legacy.exec('BEGIN DEFERRED; SELECT count(*) FROM settings;');
    try {
      const db = openPrivateDatabase(root);
      try {
        const mode = (db.query('PRAGMA journal_mode').get() as {journal_mode: string}).journal_mode.toLowerCase();
        const sync = (db.query('PRAGMA synchronous').get() as {synchronous: number}).synchronous;
        expect(mode).toBe('delete');
        expect(sync).toBe(2); // FULL
      } finally {
        db.close();
      }
    } finally {
      legacy.exec('COMMIT;');
      legacy.close();
    }
  });

  test('ExecutionJournal.recover() and SqliteConversations.get()/recover() take no write lock when no dead owner exists', () => {
    const root = makeRoot();
    const db1 = openPrivateDatabase(root);
    const db2 = openPrivateDatabase(root);
    try {
      const store1 = new SqliteConversations(db1);
      const selection = {accountId: crypto.randomUUID(), modelId: 'model-1'};
      const sessionId = store1.create(selection);
      recordCompleteTurn(store1, sessionId, selection.accountId, 'question 1', 'answer 1');

      // Use a tiny busy_timeout on db2 so any attempt to acquire a write lock fails immediately.
      db2.exec('PRAGMA busy_timeout=10;');
      const store2 = new SqliteConversations(db2);
      const journal2 = new ExecutionJournal(db2, text => text);

      // Hold an active IMMEDIATE write lock on db1 while db2 performs cold reads.
      db1.exec("BEGIN IMMEDIATE; INSERT INTO conversations(id, selection) VALUES ('active-writer', '{}');");
      try {
        const journalRecovered = journal2.recover(sessionId, []);
        expect(journalRecovered.messages.map(m => m.content)).toEqual(['question 1', 'answer 1']);

        const storeRecovered = store2.recover(sessionId);
        expect(storeRecovered.messages.map(m => m.content)).toEqual(['question 1', 'answer 1']);

        const record = store2.get(sessionId);
        expect(record?.messages.map(m => m.content)).toEqual(['question 1', 'answer 1']);
        expect(record?.turns).toHaveLength(1);
      } finally {
        db1.exec('ROLLBACK;');
      }
    } finally {
      db2.close();
      db1.close();
    }
  });

  test('ExecutionJournal.recover() opens a write transaction and re-verifies only when a dead foreign owner is found', () => {
    const root = makeRoot();
    const db1 = openPrivateDatabase(root);
    const db2 = openPrivateDatabase(root);
    try {
      const store1 = new SqliteConversations(db1);
      const selection = {accountId: crypto.randomUUID(), modelId: 'model-1'};
      const sessionId = store1.create(selection);
      const turnId = crypto.randomUUID();
      const receipt = makeReceipt(turnId, selection.accountId);
      store1.beginExecution(sessionId, {role: 'user', content: 'in-flight work'}, receipt);
      const stepId = crypto.randomUUID();
      store1.recordExecution(sessionId, turnId, {type: 'model.requested', stepId, protocol: 2});
      store1.recordExecution(sessionId, turnId, {type: 'assistant.text', text: 'partial output'});

      // Simulate a crashed foreign process owning this running turn.
      db1
        .query('UPDATE execution_turns SET owner=?, owner_pid=? WHERE conversation=? AND id=?')
        .run('dead-foreign-owner', 999999, sessionId, turnId);

      const store2 = new SqliteConversations(db2);
      const first = store2.get(sessionId);
      expect(first?.lastState).toBe('interrupted');
      expect(first?.recovery?.turns[0]?.state).toBe('interrupted');
      expect(first?.turns?.[0]?.outcome).toBe('interrupted');
      expect(first?.turns?.[0]?.errorCode).toBe('PROCESS_EXIT');

      // A second reader sees the already-abandoned turn cleanly without duplicating turn.finished events.
      const store1Fresh = new SqliteConversations(db1);
      const second = store1Fresh.recover(sessionId);
      const finishEvents = second.turns[0]!.events.filter(e => e.data.type === 'turn.finished');
      expect(finishEvents).toHaveLength(1);
    } finally {
      db2.close();
      db1.close();
    }
  });

  test('SqliteConversations.get() reads all tables atomically in one deferred transaction without torn reads or stale cache', () => {
    const root = makeRoot();
    const db1 = openPrivateDatabase(root);
    const db2 = openPrivateDatabase(root);
    try {
      const store1 = new SqliteConversations(db1);
      const selection = {accountId: crypto.randomUUID(), modelId: 'model-1'};
      const sessionId = store1.create(selection);
      recordCompleteTurn(store1, sessionId, selection.accountId, 'turn-1 prompt', 'turn-1 reply');

      const store2 = new SqliteConversations(db2);
      const originalQuery = db2.query.bind(db2);
      let injected = false;
      const querySpy = spyOn(db2, 'query').mockImplementation(((sql: string) => {
        // Right before get() reads turn_receipts, commit turn-2 from connection 1.
        // Without a single deferred read transaction, get() would observe turn-1 messages
        // alongside turn-2 receipts (torn read) and freeze the newer data_version in cache.
        if (!injected && /FROM turn_receipts/i.test(sql)) {
          injected = true;
          recordCompleteTurn(store1, sessionId, selection.accountId, 'turn-2 prompt', 'turn-2 reply');
        }
        return originalQuery(sql);
      }) as typeof db2.query);

      try {
        const snapshot = store2.get(sessionId);
        expect(injected).toBe(true);
        expect(snapshot?.revision).toBe(2);
        expect(snapshot?.messages.map(m => m.content)).toEqual(['turn-1 prompt', 'turn-1 reply']);
        expect(snapshot?.turns).toHaveLength(1);
        expect(snapshot?.recovery?.turns).toHaveLength(1);
      } finally {
        querySpy.mockRestore();
      }

      // Because sessionCache recorded the snapshot's data_version inside the read transaction,
      // the very next get() must invalidate and observe turn-2 immediately.
      const fresh = store2.get(sessionId);
      expect(fresh?.revision).toBe(4);
      expect(fresh?.messages.map(m => m.content)).toEqual([
        'turn-1 prompt',
        'turn-1 reply',
        'turn-2 prompt',
        'turn-2 reply',
      ]);
      expect(fresh?.turns).toHaveLength(2);
      expect(fresh?.recovery?.turns).toHaveLength(2);

      // Verify nested get() inside fork()'s immediate write transaction works cleanly.
      const forked = store2.fork(sessionId, selection);
      expect(forked.id).not.toBe(sessionId);
      expect(forked.messages.map(m => m.content)).toEqual([
        'turn-1 prompt',
        'turn-1 reply',
        'turn-2 prompt',
        'turn-2 reply',
      ]);
    } finally {
      db2.close();
      db1.close();
    }
  });

  test('ToolAuditStore prunes oldest entries once past retention limit', () => {
    const root = makeRoot();
    const db = openPrivateDatabase(root);
    try {
      expect(MAX_TOOL_AUDIT_ROWS).toBe(20_000);
      const audit = new ToolAuditStore(db, 40);

      for (let i = 0; i < 40; i++) {
        audit.append({
          at: `2026-12-09T00:00:${String(i).padStart(2, '0')}.000Z`,
          callId: `call-${i}`,
          tool: 'read',
          target: `file-${i}.ts`,
          phase: 'completed',
          outcome: 'ok',
        });
      }
      expect((db.query('SELECT COUNT(*) AS count FROM tool_audit').get() as {count: number}).count).toBe(40);

      for (let i = 40; i < 65; i++) {
        audit.append({
          at: `2026-12-09T00:01:${String(i - 40).padStart(2, '0')}.000Z`,
          callId: `call-${i}`,
          tool: 'read',
          target: `file-${i}.ts`,
          phase: 'completed',
          outcome: 'ok',
        });
      }
      expect((db.query('SELECT COUNT(*) AS count FROM tool_audit').get() as {count: number}).count).toBe(40);
      const kept = audit.recent(100);
      expect(kept).toHaveLength(40);
      expect(kept[0]?.callId).toBe('call-64');
      expect(kept.at(-1)?.callId).toBe('call-25');
    } finally {
      db.close();
    }
  });

  test('recordPrompt() skips DELETE below 5000 rows and prunes to 5000 when exceeded', () => {
    const root = makeRoot();
    const db = openPrivateDatabase(root);
    try {
      const store = new SqliteConversations(db, text => text, '/workspace');
      const sessionId = store.create({accountId: crypto.randomUUID(), modelId: 'model-1'});

      const querySpy = spyOn(db, 'query');
      store.append(sessionId, {role: 'user', content: 'first prompt'}, 'committed');
      const deleteCalls = querySpy.mock.calls.filter(([sql]) => /DELETE FROM prompt_history/i.test(String(sql)));
      expect(deleteCalls).toHaveLength(0);
      querySpy.mockRestore();

      // Fill prompt_history up to exactly 5000 rows (1 already inserted above + 4999 seeded).
      db.transaction(() => {
        const insert = db.query(
          'INSERT INTO prompt_history(conversation, id, workspace, at, content) VALUES(?,?,?,?,?)',
        );
        for (let i = 0; i < 4999; i++) {
          const ts = new Date(Date.UTC(2026, 0, 1, 0, 0, 0) + i * 1000).toISOString();
          insert.run(sessionId, `bulk-${i}`, '/workspace', ts, `bulk prompt ${i}`);
        }
      })();
      expect((db.query('SELECT COUNT(*) AS count FROM prompt_history').get() as {count: number}).count).toBe(5000);

      // Adding row 5001 triggers pruning back down to 5000 and keeps the newest entry.
      store.append(sessionId, {role: 'user', content: 'newest prompt 5001'}, 'committed');
      expect((db.query('SELECT COUNT(*) AS count FROM prompt_history').get() as {count: number}).count).toBe(5000);
      const recent = store.promptHistory({scope: 'session', sessionId, workspace: '/workspace', limit: 5});
      expect(recent[0]?.content).toBe('newest prompt 5001');
      // Oldest seeded row (bulk-0) was pruned.
      expect(db.query("SELECT 1 FROM prompt_history WHERE id='bulk-0'").get()).toBeNull();
    } finally {
      db.close();
    }
  });

  test('legacySignature() detects middle-list edits, reasoning edits, and inheritedContinuation changes', () => {
    const root = makeRoot();
    const db = openPrivateDatabase(root);
    try {
      const store = new SqliteConversations(db);
      const sessionId = store.create({accountId: crypto.randomUUID(), modelId: 'model-1'});
      const journal = new ExecutionJournal(db, text => text);

      const base: StoredMessage[] = [
        {role: 'user', content: 'alpha', revision: 1, state: 'committed', inheritedContinuation: {kind: 'user'}},
        {role: 'assistant', content: 'reply', reasoning: 'think-a', revision: 2, state: 'committed'},
        {role: 'user', content: 'tail', revision: 3, state: 'committed'},
      ];
      const r1 = journal.recover(sessionId, base);
      expect(r1.messages[0]?.content).toBe('alpha');
      expect(r1.messages[1]?.reasoning).toBe('think-a');

      // Same length, same last item, same content.length on first message ("alpha" -> "omega").
      const editedContent: StoredMessage[] = [{...base[0]!, content: 'omega'}, base[1]!, base[2]!];
      const r2 = journal.recover(sessionId, editedContent);
      expect(r2.messages[0]?.content).toBe('omega');

      // Same visible messages, but inheritedContinuation metadata changed.
      const editedContinuation: StoredMessage[] = [
        {...editedContent[0]!, inheritedContinuation: {kind: 'user', supersededBy: 3}},
        editedContent[1]!,
        editedContent[2]!,
      ];
      const r3 = journal.recover(sessionId, editedContinuation);
      expect(r3.messageSources?.[0]).toEqual({index: 0, inherited: {kind: 'user', supersededBy: 3}});

      // Same content length and last item, but assistant reasoning changed in the middle.
      const editedReasoning: StoredMessage[] = [
        editedContinuation[0]!,
        {...editedContinuation[1]!, reasoning: 'think-b'},
        editedContinuation[2]!,
      ];
      const r4 = journal.recover(sessionId, editedReasoning);
      expect(r4.messages[1]?.reasoning).toBe('think-b');
    } finally {
      db.close();
    }
  });

  test('projectedSessions() / list() reflects interrupted state immediately on the first read after recoverOrphan()', () => {
    const root = makeRoot();
    const db = openPrivateDatabase(root);
    try {
      const writer = new SqliteConversations(db);
      const selection = {accountId: crypto.randomUUID(), modelId: 'model-1'};
      const sessionId = writer.create(selection);
      const turnId = crypto.randomUUID();
      writer.beginExecution(
        sessionId,
        {role: 'user', content: 'orphaned turn'},
        makeReceipt(turnId, selection.accountId),
      );
      writer.recordExecution(sessionId, turnId, {type: 'model.requested', stepId: crypto.randomUUID(), protocol: 2});

      // Mark the running turn as owned by a dead foreign process.
      db.query('UPDATE execution_turns SET owner=?, owner_pid=? WHERE conversation=? AND id=?').run(
        'dead-foreign-process',
        999999,
        sessionId,
        turnId,
      );

      // Fresh store calling list() for the very first time must immediately report 'interrupted', not stale 'pending'.
      const reader = new SqliteConversations(db);
      const firstList = reader.list();
      const summary = firstList.find(item => item.id === sessionId);
      expect(summary).toBeDefined();
      expect(summary?.lastState).toBe('interrupted');

      const msgRow = db
        .query('SELECT state FROM messages WHERE conversation=? ORDER BY revision DESC LIMIT 1')
        .get(sessionId) as {state: string};
      expect(msgRow.state).toBe('interrupted');
    } finally {
      db.close();
    }
  });

  test('savePlanProposal() persists idempotently and skips POSIX mode checks on win32', () => {
    const root = makeRoot();
    const db = openPrivateDatabase(root);
    try {
      const store = new SqliteConversations(db);
      const sessionId = store.create({accountId: crypto.randomUUID(), modelId: 'model-1'});
      const proposal = {
        id: crypto.randomUUID(),
        sessionId,
        title: 'Persistence hardening plan',
        plan: '# Plan\n\n1. Verify WAL safety.\n',
        status: 'proposed' as const,
        createdAt: new Date().toISOString(),
        revision: 1,
      };
      const saved = store.savePlanProposal(sessionId, proposal);
      expect(saved.path).toBeDefined();
      expect(store.loadPlanProposal(sessionId)?.path).toBe(saved.path);
      // Saving the exact same revision/content again succeeds via the existing-file verification path.
      const savedAgain = store.savePlanProposal(sessionId, proposal);
      expect(savedAgain.path).toBe(saved.path);

      // Verify POSIX mode guard is bypassed when platform is win32 (simulated).
      chmodSync(dirname(saved.path!), 0o755);
      chmodSync(saved.path!, 0o644);
      const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
      try {
        if (process.platform !== 'win32') {
          expect(() => store.savePlanProposal(sessionId, proposal)).toThrow();
        }
        Object.defineProperty(process, 'platform', {value: 'win32', configurable: true});
        const savedOnWin32 = store.savePlanProposal(sessionId, proposal);
        expect(savedOnWin32.path).toBe(saved.path);
      } finally {
        Object.defineProperty(process, 'platform', originalPlatform);
        chmodSync(dirname(saved.path!), 0o700);
        chmodSync(saved.path!, 0o600);
      }
    } finally {
      db.close();
    }
  });
});
