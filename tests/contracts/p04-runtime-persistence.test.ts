import {expect, spyOn, test} from 'bun:test';
import {Database} from 'bun:sqlite';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CheckpointStore, openPrivateDatabase, SqliteConversations} from '@cosmew/persistence';
import {selection} from '../../apps/tui/src/core/features/picker/test-fixture';

function withRuntime<T>(enabled: boolean, run: () => T): T {
  const key = 'COSMEW_OPT_RUNTIME';
  const previous = process.env[key];
  process.env[key] = enabled ? 'on' : 'off';
  try {
    return run();
  } finally {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
}

test('session summaries preserve ordering, title and state with one SELECT for 40 sessions', () => {
  using db = new Database(':memory:');
  db.exec(`
    CREATE TABLE conversations(id TEXT PRIMARY KEY, selection TEXT, revision INTEGER, title TEXT, workspace TEXT);
    CREATE TABLE messages(conversation TEXT, revision INTEGER, role TEXT, content TEXT, state TEXT, parts TEXT,
                          PRIMARY KEY(conversation,revision));
    CREATE TABLE subagent_sessions(id TEXT);
    CREATE TABLE conversation_events(conversation TEXT,seq INTEGER,turn_id TEXT,at TEXT,data TEXT);
    CREATE TABLE execution_turns(conversation TEXT,id TEXT,owner TEXT,state TEXT,owner_pid INTEGER,user_revision INTEGER);
  `);
  const store = new SqliteConversations(db);
  for (let i = 0; i < 40; i++) {
    const id = String(i);
    db.run('INSERT INTO conversations VALUES(?,?,2,?,?)', [
      id,
      JSON.stringify(selection),
      i % 2 ? 'Title' : null,
      '/test',
    ]);
    db.run("INSERT INTO messages VALUES(?,1,'user',?,'committed',NULL)", [id, '  first\n  prompt ' + id]);
    db.run("INSERT INTO messages VALUES(?,2,'assistant',?,'pending',NULL)", [id, '  last\t message ' + id]);
  }
  const query = spyOn(db, 'query');
  try {
    const legacy = withRuntime(false, () => store.list('/test'));
    expect(query).toHaveBeenCalledTimes(41);
    query.mockClear();
    expect(withRuntime(true, () => store.list('/test'))).toEqual(legacy);
    expect(query).toHaveBeenCalledTimes(1);
    query.mockClear();
    expect(store.listWithVerification('/test')).toEqual(legacy);
    expect(query).toHaveBeenCalledTimes(2);
  } finally {
    query.mockRestore();
  }
});

test('checkpoint capture keeps the durable preimage and serializes a replay-free record once', () => {
  using db = new Database(':memory:');
  db.exec('CREATE TABLE turn_checkpoints(id TEXT PRIMARY KEY,session_id TEXT,workspace TEXT,data TEXT)');
  const store = new CheckpointStore(db, text => text.replaceAll('TEST_SECRET', '[REDACTED]'));
  const id = store.begin('session', '/test', 'prompt', [{role: 'user', content: 'hello'}]);
  const change = {
    path: 'file.ts',
    before: 'original',
    beforeMode: 0o644,
    afterHash: 'postwrite',
    afterMode: 0o644,
    additions: 1,
    deletions: 1,
  };
  const stringify = spyOn(JSON, 'stringify');
  try {
    withRuntime(false, () => store.capture(id, [change]));
    expect(stringify).toHaveBeenCalledTimes(3);
    stringify.mockClear();
    withRuntime(true, () => store.capture(id, [{...change, before: 'old input', afterHash: 'second'}]));
    expect(stringify).toHaveBeenCalledTimes(1);
  } finally {
    stringify.mockRestore();
  }
  expect(new CheckpointStore(db).get(id)?.changes).toEqual([
    {...change, afterHash: 'second', additions: 2, deletions: 2},
  ]);
  withRuntime(true, () => store.capture(id, [{...change, path: 'other.ts', before: 'TEST_SECRET'}]));
  expect(store.get(id)).toMatchObject({restorable: false, changes: []});
  expect(db.query('SELECT data FROM turn_checkpoints').values()[0]?.[0]).not.toContain('TEST_SECRET');
});

test('checkpoint listings only parse the projected view and observe writes from another store', () => {
  using db = new Database(':memory:');
  db.exec('CREATE TABLE turn_checkpoints(id TEXT PRIMARY KEY,session_id TEXT,workspace TEXT,data TEXT)');
  const writer = new CheckpointStore(db);
  const reader = new CheckpointStore(db);
  const id = writer.begin('session', '/test', 'prompt', [{role: 'user', content: 'x'.repeat(1_000_000)}]);
  const legacy = withRuntime(false, () => reader.list('session', '/test'));
  const parse = spyOn(JSON, 'parse');
  try {
    expect(withRuntime(true, () => reader.list('session', '/test'))).toEqual(legacy);
    expect(parse.mock.calls.every(([value]) => value.length < 1024)).toBe(true);
  } finally {
    parse.mockRestore();
  }
  writer.capture(id, [
    {
      path: 'file.ts',
      before: '',
      beforeMode: 0o644,
      afterHash: 'after',
      afterMode: 0o644,
      additions: 1,
      deletions: 0,
    },
  ]);
  expect(withRuntime(true, () => reader.list('session', '/test'))[0]?.fileChanges).toEqual([
    {path: 'file.ts', additions: 1, deletions: 0},
  ]);
});

test('media-bearing session projections evict together and rehydrate attachment bytes from SQLite', () => {
  const root = mkdtempSync(join(tmpdir(), 'p04-media-cache-'));
  try {
    using db = openPrivateDatabase(root);
    const store = new SqliteConversations(db);
    const attachment = {mime: 'image/png' as const, name: 'fixture.png', data: 'YXNzZXQ='};
    const ids = [store.create(selection), store.create(selection)];
    for (const id of ids) {
      store.append(
        id,
        {
          role: 'tool',
          toolName: 'read',
          toolCallId: 'call',
          content: 'fixture',
        },
        'committed',
      );
      store.saveAttachments(id, 'call', [attachment]);
    }
    for (const enabled of [false, true]) {
      const reader = new SqliteConversations(db);
      const query = spyOn(db, 'query');
      try {
        withRuntime(enabled, () => {
          expect(reader.get(ids[0]!)?.messages[0]?.attachments).toEqual([attachment]);
          expect(reader.get(ids[1]!)?.messages[0]?.attachments).toEqual([attachment]);
          query.mockClear();
          expect(reader.get(ids[0]!)?.messages[0]?.attachments).toEqual([attachment]);
          expect(query.mock.calls.filter(([sql]) => sql.includes('FROM tool_attachments'))).toHaveLength(
            enabled ? 1 : 0,
          );
        });
      } finally {
        query.mockRestore();
      }
    }
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('a pruning failure rolls back the checkpoint write and preserves the earliest preimage', () => {
  using db = new Database(':memory:');
  db.exec('CREATE TABLE turn_checkpoints(id TEXT PRIMARY KEY,session_id TEXT,workspace TEXT,data TEXT)');
  const writer = new CheckpointStore(db);
  const first = writer.begin('session', '/test', 'first', [{role: 'user', content: 'retained'}]);
  for (let i = 1; i < 100; i++) writer.begin('session', '/test', 'prompt ' + i, []);
  db.exec(`
    CREATE TRIGGER deny_checkpoint_delete BEFORE DELETE ON turn_checkpoints
    BEGIN SELECT RAISE(ABORT, 'fixture prune rejected'); END;
  `);
  expect(() => withRuntime(true, () => writer.begin('session', '/test', 'failed write', []))).toThrow(
    'fixture prune rejected',
  );
  expect(writer.list('session', '/test')).toHaveLength(100);
  expect(writer.get(first)).toMatchObject({messages: [{role: 'user', content: 'retained'}], restorable: true});
});
