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

// A newer Cosmew build migrated this state to schema 14 (team_tasks) or 15 (indexes only). Both are
// additive, so this build must open them without failing and must never downgrade user_version.
for (const newer of [14, 15])
  test(`an additive schema ${newer} database opens and keeps its version`, () => {
    const root = mkdtempSync(join(tmpdir(), 'cosmew-schema-'));
    roots.push(root);
    openPrivateDatabase(root).close();
    const raw = new Database(join(root, 'provider-auth.sqlite'));
    raw.exec(`CREATE TABLE IF NOT EXISTS team_tasks (id TEXT PRIMARY KEY, session_id TEXT, updated_at TEXT);
      PRAGMA user_version=${newer};`);
    raw.close();
    const db = openPrivateDatabase(root);
    expect((db.query('PRAGMA user_version').get() as {user_version: number}).user_version).toBe(newer);
    db.close();
  });

test('a schema newer than every known additive version is still refused', () => {
  const root = mkdtempSync(join(tmpdir(), 'cosmew-schema-'));
  roots.push(root);
  openPrivateDatabase(root).close();
  const raw = new Database(join(root, 'provider-auth.sqlite'));
  raw.exec('PRAGMA user_version=16;');
  raw.close();
  expect(() => openPrivateDatabase(root)).toThrow('Database user_version 16 exceeds the supported maximum of 15.');
  const unchanged = new Database(join(root, 'provider-auth.sqlite'), {readonly: true});
  try {
    expect(unchanged.query('PRAGMA user_version').get()).toEqual({user_version: 16});
  } finally {
    unchanged.close();
  }
});
