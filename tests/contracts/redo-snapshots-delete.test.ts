import {afterEach, expect, test} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CheckpointStore, openPrivateDatabase, SqliteConversations} from '@cosmew/persistence';

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup.splice(0).reverse()) fn();
});

function setup() {
  const home = mkdtempSync(join(tmpdir(), 'cosmew-redo-delete-'));
  const db = openPrivateDatabase(home);
  cleanup.push(() => {
    db.close();
    rmSync(home, {recursive: true, force: true});
  });
  return {
    db,
    conversations: new SqliteConversations(db),
    checkpoints: new CheckpointStore(db),
  };
}

const selection = {accountId: crypto.randomUUID(), modelId: 'fixture'};

test('deleting a conversation removes redo_snapshots referencing target_session_id without foreign key failure', () => {
  const {db, conversations, checkpoints} = setup();
  const workspace = '/test';
  const sourceId = conversations.create(selection);
  const targetId = conversations.create(selection);
  conversations.bindWorkspace(sourceId, workspace);
  conversations.bindWorkspace(targetId, workspace);
  const checkpointId = checkpoints.begin(sourceId, workspace, 'undo me', [{role: 'user', content: 'undo me'}]);
  const redoId = checkpoints.stageUndo(workspace, {
    checkpointId,
    sourceSessionId: sourceId,
    sourceRevision: 1,
    changes: [],
  });
  checkpoints.publishUndo(redoId, targetId, 1);

  expect(db.query('SELECT target_session_id, state FROM redo_snapshots WHERE id=?').get(redoId)).toEqual({
    target_session_id: targetId,
    state: 'ready',
  });

  expect(conversations.delete(targetId)).toBe(true);
  expect(db.query('SELECT count(*) AS n FROM redo_snapshots WHERE target_session_id=?').get(targetId)).toEqual({n: 0});
  expect(conversations.get(targetId)).toBeUndefined();
  expect(conversations.get(sourceId)).toBeDefined();
});

test('deleting a parent conversation removes invalidated and child redo_snapshots', () => {
  const {db, conversations, checkpoints} = setup();
  const workspace = '/test';
  const parentId = conversations.create(selection);
  const childId = conversations.create(selection);
  conversations.bindWorkspace(parentId, workspace);
  conversations.bindWorkspace(childId, workspace);
  conversations.saveSubagentSession({
    id: childId,
    parentConversationId: parentId,
    parentTurnId: null,
    callId: 'call-1',
    depth: 1,
    agentType: 'worker',
    description: 'child task',
    prompt: 'do child task',
    forkContext: false,
    background: false,
    status: 'completed',
    createdAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
  });
  const checkpointId = checkpoints.begin(parentId, workspace, 'parent turn', [{role: 'user', content: 'parent turn'}]);
  const redoId = checkpoints.stageUndo(workspace, {
    checkpointId,
    sourceSessionId: parentId,
    sourceRevision: 1,
    changes: [],
  });
  checkpoints.publishUndo(redoId, childId, 1);
  checkpoints.invalidateRedo(workspace);

  expect(db.query('SELECT target_session_id, state FROM redo_snapshots WHERE id=?').get(redoId)).toEqual({
    target_session_id: childId,
    state: 'invalidated',
  });

  expect(conversations.delete(parentId)).toBe(true);
  expect(db.query('SELECT count(*) AS n FROM redo_snapshots WHERE target_session_id=?').get(childId)).toEqual({n: 0});
  expect(conversations.get(childId)).toBeUndefined();
  expect(conversations.get(parentId)).toBeUndefined();
});
