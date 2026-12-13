import {expect, test} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {GLOBAL_WORKSPACE_ID, isSessionInScope} from '@cosmew/contracts';
import {openPrivateDatabase, SqliteConversations} from '@cosmew/persistence';
import {selection} from '../../apps/tui/src/core/features/picker/test-fixture';

function withStore(run: (store: SqliteConversations) => void) {
  const root = mkdtempSync(join(tmpdir(), 'session-projects-'));
  const db = openPrivateDatabase(root);
  try {
    run(new SqliteConversations(db));
  } finally {
    db.close();
    rmSync(root, {recursive: true, force: true});
  }
}

test('list() stays project-scoped by default and exposes workspace identity across projects on request', () => {
  withStore(store => {
    const here = store.create(selection);
    const there = store.create(selection);
    const general = store.create(selection);
    const legacy = store.create(selection);
    store.bindWorkspace(here, '/work/here');
    store.bindWorkspace(there, '/work/there');
    store.bindWorkspace(general, GLOBAL_WORKSPACE_ID);
    for (const id of [here, there, general, legacy]) store.append(id, {role: 'user', content: `hi ${id}`}, 'committed');

    expect(store.list('/work/here').map(s => s.id)).toEqual([here]);

    const all = store.list('/work/here', {includeOthers: true});
    const byId = new Map(all.map(s => [s.id, s]));
    expect(all).toHaveLength(4);
    expect(byId.get(here)).toMatchObject({scope: 'project', workspace: '/work/here'});
    expect(byId.get(there)).toMatchObject({scope: 'project', workspace: '/work/there'});
    expect(byId.get(general)?.scope).toBe('global');
    expect(byId.get(general)?.workspace).toBeUndefined();
    expect(byId.get(legacy)?.scope).toBe('unknown');

    // Scope helper used by ACP, web and SDK consumers keeps project-local semantics.
    expect(
      all
        .filter(s => isSessionInScope(s, '/work/here'))
        .map(s => s.id)
        .sort(),
    ).toEqual([general, here].sort());
  });
});

test('a global chat is idempotently owned and an empty one is promoted to the project once tools exist', () => {
  withStore(store => {
    const empty = store.create(selection);
    const used = store.create(selection);
    store.bindWorkspace(empty, GLOBAL_WORKSPACE_ID);
    store.bindWorkspace(used, GLOBAL_WORKSPACE_ID);
    store.append(used, {role: 'user', content: 'chatting'}, 'committed');

    expect(store.promoteEmptyGlobalSession(used, '/work/here')).toBe(false);
    expect(store.workspace(used)).toBe(GLOBAL_WORKSPACE_ID);
    expect(store.promoteEmptyGlobalSession(empty, '/work/here')).toBe(true);
    expect(store.workspace(empty)).toBe('/work/here');
    // A project session never changes owner, and bindWorkspace cannot relabel a global chat either.
    expect(store.promoteEmptyGlobalSession(empty, '/work/other')).toBe(false);
    store.bindWorkspace(used, '/work/other');
    expect(store.workspace(used)).toBe(GLOBAL_WORKSPACE_ID);
  });
});

test('the current project and General chats outrank other projects inside the row limit', () => {
  withStore(store => {
    const mine = store.create(selection);
    store.bindWorkspace(mine, '/work/here');
    store.append(mine, {role: 'user', content: 'oldest'}, 'committed');
    for (let i = 0; i < 205; i++) {
      const id = store.create(selection);
      store.bindWorkspace(id, '/work/busy');
      store.append(id, {role: 'user', content: `busy ${i}`}, 'committed');
    }
    const ids = store.list('/work/here', {includeOthers: true}).map(s => s.id);
    expect(ids).toHaveLength(200);
    expect(ids).toContain(mine);
    expect(store.list('/work/here').map(s => s.id)).toEqual([mine]);
  });
});
