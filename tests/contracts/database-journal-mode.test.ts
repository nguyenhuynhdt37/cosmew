import {afterEach, expect, test} from 'bun:test';
import {Database} from 'bun:sqlite';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openPrivateDatabase} from '@cosmew/persistence';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, {recursive: true, force: true});
});

test('a new database uses WAL', () => {
  const root = mkdtempSync(join(tmpdir(), 'cosmew-wal-'));
  roots.push(root);
  const db = openPrivateDatabase(root);
  expect((db.query('PRAGMA journal_mode').get() as {journal_mode: string}).journal_mode).toBe('wal');
  expect(db.query('PRAGMA user_version').get()).toEqual({user_version: 17});
  expect(db.query('SELECT * FROM account_verifications').all()).toEqual([]);
  db.close();
});

// An older Cosmew still running on the same state keeps an idle rollback-journal connection open;
// the new build must start promptly (WAL when it can switch, the current mode otherwise), never STORAGE.
test('an older process holding the database open in rollback-journal mode does not block startup', () => {
  const root = mkdtempSync(join(tmpdir(), 'cosmew-wal-'));
  roots.push(root);
  const path = join(root, 'provider-auth.sqlite');
  openPrivateDatabase(root).close();
  const legacy = new Database(path);
  legacy.exec('PRAGMA journal_mode=DELETE;');
  try {
    const started = performance.now();
    const db = openPrivateDatabase(root);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(['delete', 'wal']).toContain((db.query('PRAGMA journal_mode').get() as {journal_mode: string}).journal_mode);
    // The legacy connection keeps working against the same database.
    expect((legacy.query('SELECT count(*) AS n FROM settings').get() as {n: number}).n).toBeGreaterThanOrEqual(0);
    db.close();
  } finally {
    legacy.close();
  }
});

for (const previous of [13, 14, 15])
  test(`schema ${previous} upgrades to verification storage while preserving existing data`, () => {
    const root = mkdtempSync(join(tmpdir(), 'cosmew-schema-'));
    roots.push(root);
    const raw = new Database(join(root, 'provider-auth.sqlite'));
    raw.exec(`CREATE TABLE conversations (id TEXT PRIMARY KEY, selection TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0, title TEXT, workspace TEXT);
      INSERT INTO conversations(id, selection) VALUES ('fixture', '{}');
      PRAGMA user_version=${previous};`);
    if (previous >= 14) {
      raw.exec(`CREATE TABLE team_tasks (id TEXT PRIMARY KEY, session_id TEXT, updated_at TEXT);
        INSERT INTO team_tasks VALUES ('task-fixture', 'fixture', 'fixture-time');`);
    }
    if (previous === 15) raw.exec('CREATE INDEX fixture_team_task_index ON team_tasks(session_id)');
    raw.close();
    const db = openPrivateDatabase(root);
    expect(db.query('PRAGMA user_version').get()).toEqual({user_version: 17});
    expect(db.query('SELECT * FROM account_verifications').all()).toEqual([]);
    expect(db.query('SELECT id FROM conversations').all()).toEqual([{id: 'fixture'}]);
    if (previous >= 14) expect(db.query('SELECT id FROM team_tasks').all()).toEqual([{id: 'task-fixture'}]);
    if (previous === 15)
      expect(db.query("SELECT name FROM sqlite_schema WHERE name = 'fixture_team_task_index'").get()).toEqual({
        name: 'fixture_team_task_index',
      });
    db.close();
  });

test('a schema newer than every known additive version is still refused', () => {
  const root = mkdtempSync(join(tmpdir(), 'cosmew-schema-'));
  roots.push(root);
  openPrivateDatabase(root).close();
  const raw = new Database(join(root, 'provider-auth.sqlite'));
  raw.exec('PRAGMA user_version=18;');
  raw.close();
  expect(() => openPrivateDatabase(root)).toThrow('Database user_version 18 exceeds the supported maximum of 17.');
  const unchanged = new Database(join(root, 'provider-auth.sqlite'), {readonly: true});
  try {
    expect(unchanged.query('PRAGMA user_version').get()).toEqual({user_version: 18});
  } finally {
    unchanged.close();
  }
});
