import {expect, test} from 'bun:test';
import {Database} from 'bun:sqlite';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CosmewError} from '@cosmew/contracts';
import {openPrivateDatabase, SqliteConversations, ToolAuditStore} from '@cosmew/persistence';
import {
  CosmewIpcHost,
  RemoteCosmewClient,
  decodeWireValue,
  encodeWireValue,
  type RemoteBackendMessage,
  type RemoteClientMessage,
  type RemoteStateSnapshot,
} from '@cosmew/sdk';
import {SessionGrants} from '@cosmew/security';
import {DEFAULT_SANDBOX_CONFIG, ToolDispatcher} from '@cosmew/tools';
import {WorkspaceRoot} from '@cosmew/workspace';
import {dialogFixture} from '../../apps/tui/src/testing/dialog-fixture';

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'cosmew-interventions-'));
}

function createMemoryIpcPair() {
  const toHost = new Set<(message: RemoteClientMessage) => void>();
  const toClient = new Set<(message: RemoteBackendMessage) => void>();
  const onExit = new Set<(event: {exitCode: number | null; signalCode: string | null; reason: string}) => void>();
  return {
    hostTransport: {
      send: (message: RemoteBackendMessage) => {
        for (const listener of toClient) listener(message);
      },
      onMessage(listener: (message: RemoteClientMessage) => void) {
        toHost.add(listener);
        return () => toHost.delete(listener);
      },
    },
    clientTransport: {
      send: (message: RemoteClientMessage) => {
        for (const listener of toHost) listener(message);
      },
      onMessage(listener: (message: RemoteBackendMessage) => void) {
        toClient.add(listener);
        return () => toClient.delete(listener);
      },
      onExit(listener: (event: {exitCode: number | null; signalCode: string | null; reason: string}) => void) {
        onExit.add(listener);
        return () => onExit.delete(listener);
      },
      close() {
        toHost.clear();
        toClient.clear();
      },
    },
  };
}

test('openPrivateDatabase migrates legacy v17 schema, upgrades 3-column index to covering index, and uses read-only fast path', () => {
  const dir = tempDir();
  try {
    const dbPath = join(dir, 'provider-auth.sqlite');
    const legacy = new Database(dbPath);
    legacy.exec(`
      CREATE TABLE settings (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);
      CREATE TABLE conversations (id TEXT PRIMARY KEY, selection TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0, workspace TEXT, title TEXT);
      CREATE TABLE messages (conversation TEXT NOT NULL REFERENCES conversations(id), revision INTEGER NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, state TEXT NOT NULL, parts TEXT, created_at TEXT, PRIMARY KEY(conversation,revision));
      CREATE TABLE turn_receipts (conversation TEXT NOT NULL REFERENCES conversations(id), revision INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(conversation,revision));
      CREATE TABLE tool_audit (at TEXT NOT NULL, call_id TEXT NOT NULL, tool TEXT NOT NULL, target TEXT, phase TEXT NOT NULL, decision TEXT, reason TEXT, outcome TEXT, code TEXT, scope_hash TEXT);
      CREATE TABLE input_retractions (conversation TEXT NOT NULL REFERENCES conversations(id), id TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY(conversation,id));
      INSERT INTO conversations(id, selection) VALUES ('s-legacy', '{"accountId":"a","modelId":"m"}');
      INSERT INTO tool_audit VALUES ('2026-01-01T00:00:00.000Z', 'c0', 'edit', 'a.ts', 'decided', 'deny', 'user', NULL, NULL, NULL);
      INSERT INTO input_retractions VALUES ('s-legacy', 'r0', '2026-01-01T00:00:01.000Z');
      PRAGMA user_version = 17;
    `);
    legacy.close();

    const db = openPrivateDatabase(dir);
    try {
      expect(db.query('PRAGMA user_version').get()).toEqual({user_version: 17});
      const auditCols = db.query('PRAGMA table_info(tool_audit)').all() as {name: string}[];
      const retractCols = db.query('PRAGMA table_info(input_retractions)').all() as {name: string}[];
      expect(auditCols.some(c => c.name === 'conversation')).toBe(true);
      expect(retractCols.some(c => c.name === 'reason')).toBe(true);
      const idxRow = db
        .query("SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_tool_audit_conv'")
        .get() as {sql: string};
      expect(idxRow.sql).toContain('(conversation, phase, decision, reason)');
      expect(db.query('SELECT call_id, conversation FROM tool_audit WHERE call_id=?').get('c0')).toEqual({
        call_id: 'c0',
        conversation: null,
      });
      expect(db.query('SELECT id, reason FROM input_retractions WHERE id=?').get('r0')).toEqual({
        id: 'r0',
        reason: null,
      });

      // Fast-path: opening again must succeed read-only even while another connection holds BEGIN IMMEDIATE.
      db.exec('BEGIN IMMEDIATE');
      const reader = openPrivateDatabase(dir);
      reader.close();
      db.exec('ROLLBACK');

      // Downgrade index to older 3-column variant and verify reopen upgrades it to covering 4-column index.
      db.exec(
        'DROP INDEX idx_tool_audit_conv; CREATE INDEX idx_tool_audit_conv ON tool_audit(conversation, phase, decision);',
      );
    } finally {
      db.close();
    }

    const upgraded = openPrivateDatabase(dir);
    try {
      const idxRow = upgraded
        .query("SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_tool_audit_conv'")
        .get() as {sql: string};
      expect(idxRow.sql).toContain('(conversation, phase, decision, reason)');
    } finally {
      upgraded.close();
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('interventionStats excludes redo/summarize/move-to-inbox, preserves undo lineage, and rolls up subagent denials only', () => {
  const dir = tempDir();
  const db = openPrivateDatabase(dir);
  let conversations!: SqliteConversations;
  try {
    conversations = new SqliteConversations(db);
    const audit = new ToolAuditStore(db);
    const selection = {accountId: crypto.randomUUID(), modelId: 'gpt-4.1'};
    const s1 = conversations.create(selection);
    const s2 = conversations.create(selection);
    const s3 = conversations.create(selection);
    const sibling = conversations.create(selection);
    const child1 = conversations.create(selection);
    const child2 = conversations.create(selection);

    // Subagent tree: s1 -> child1 -> child2
    const insertSubagent = db.query(
      `INSERT INTO subagent_sessions(id,parent_conversation,call_id,depth,agent_type,description,prompt,status,created_at)
       VALUES(?,?,?,?,?,?,?,?,?)`,
    );
    insertSubagent.run(child1, s1, 'sub-1', 1, 'explore', 'd1', 'p1', 'completed', '2026-01-01T00:00:00Z');
    insertSubagent.run(child2, child1, 'sub-2', 2, 'explore', 'd2', 'p2', 'completed', '2026-01-01T00:00:01Z');

    // User rejections in s1, nested subagent child2, and s3; non-user & sibling denials ignored.
    const recordDeny = (conversation: string, callId: string, reason: string) =>
      audit.append({
        at: '2026-01-01T00:00:02Z',
        callId,
        tool: 'edit',
        target: 'a.ts',
        phase: 'decided',
        decision: 'deny',
        reason,
        conversation,
      });
    recordDeny(s1, 'c1', 'user');
    recordDeny(child2, 'c2', 'user');
    recordDeny(s3, 'c3', 'user');
    recordDeny(s1, 'c4', 'policy-rule');
    recordDeny(s1, 'c5', 'prompt-unavailable');
    recordDeny(sibling, 'c6', 'user');

    // ToolAuditStore.recent() surfaces conversation when present and omits it when null.
    audit.append({at: '2026-01-01T00:00:03Z', callId: 'c-null', tool: 'read', target: null, phase: 'requested'});
    const recent = audit.recent(2);
    expect(recent[0]?.callId).toBe('c-null');
    expect('conversation' in recent[0]!).toBe(false);
    expect(recent[1]?.conversation).toBe(sibling);

    // Retractions: 1 user retract + 1 legacy (reason=NULL) counted; moveQueuedInputToInbox excluded.
    conversations.enqueueNextTurn(s1, 'user retract me');
    expect(conversations.retractQueuedInput(s1)).toHaveLength(1);
    conversations.enqueueNextTurn(s2, 'internal move');
    conversations.moveQueuedInputToInbox(s2, []);
    db.query('INSERT INTO input_retractions(conversation,id,at) VALUES(?,?,?)').run(
      s3,
      'legacy-r',
      '2026-01-01T00:02:00Z',
    );

    // Cancelled turns: 1 in s1, 1 in child1 (must NOT double-count into parent), 1 completed in s2.
    const insertTurn = db.query(
      'INSERT INTO execution_turns(conversation,id,user_revision,end_revision,state,owner_pid,owner) VALUES(?,?,?,?,?,?,?)',
    );
    insertTurn.run(s1, 't1', 1, 2, 'cancelled', 1, 'test');
    insertTurn.run(child1, 'tc1', 1, 2, 'cancelled', 1, 'test');
    insertTurn.run(s2, 't2', 1, 2, 'completed', 1, 'test');

    // Undo lineage: s1 -> s2 -> s3; plus ignored redo, summarize, and unrelated sibling fork s1 -> sibling.
    const insertRewind = db.query(
      'INSERT INTO rewind_events(checkpoint_id,session_id,target_session_id,scope,at) VALUES(?,?,?,?,?)',
    );
    insertRewind.run('cp1', s1, s2, 'undo:both', '2026-01-01T00:01:00Z');
    insertRewind.run('cp2', s2, s3, 'undo:conversation', '2026-01-01T00:01:01Z');
    insertRewind.run('cp-code', s1, s1, 'code', '2026-01-01T00:01:02Z');
    insertRewind.run('cp-redo', s2, s1, 'redo', '2026-01-01T00:01:03Z');
    insertRewind.run('cp-sum', s1, s3, 'summarize', '2026-01-01T00:01:04Z');
    insertRewind.run('cp-sib', s1, sibling, 'undo:both', '2026-01-01T00:01:05Z');

    // s3 inherits s1 + s2 lineage: rejected = c1(s1) + c2(child2) + c3(s3) = 3; cancelled = t1(s1) = 1;
    // reverted = cp1 + cp2 + cp-code (3) + user-retract(s1) + legacy-r(s3) (2) = 5.
    expect(conversations.interventionStats(s3)).toEqual({rejected: 3, cancelled: 1, reverted: 5});
    // Missing session returns zeros cleanly.
    expect(conversations.interventionStats('missing-session-id')).toEqual({rejected: 0, cancelled: 0, reverted: 0});
  } finally {
    db.close();
    rmSync(dir, {recursive: true, force: true});
  }

  // Closed DB surfaces normalized CosmewError('STORAGE').
  expect(() => conversations.interventionStats('any')).toThrow(CosmewError);
});

test('ToolDispatcher + LocalCosmewClient distinguishes user denials from policy, plan, no-tty, expired, revoked, and cached network denials', async () => {
  const dir = tempDir();
  const db = openPrivateDatabase(dir);
  try {
    const conversations = new SqliteConversations(db);
    const auditStore = new ToolAuditStore(db);
    const selection = {accountId: crypto.randomUUID(), modelId: 'gpt-4.1'};
    const sessionId = conversations.create(selection);

    const {client} = dialogFixture({
      startSession: () => ({id: sessionId, selection, messages: []}),
      getSessionInterventions: id => conversations.interventionStats(id),
    });
    client.createSession();

    const dispatcher = new ToolDispatcher({
      workspace: new WorkspaceRoot(dir),
      grants: new SessionGrants(),
      sandbox: () => ({
        ...DEFAULT_SANDBOX_CONFIG,
        enabled: false,
        readOnly: false,
        permissionMode: client.permissionMode(),
      }),
      sessionId: () => sessionId,
      approve: (request, signal, onPromptUnavailable, onDenialReason) =>
        client.requestPermission(
          {
            capability: request.capability,
            action: request.tool,
            target: request.target,
            reason: request.reason,
          },
          signal,
          onPromptUnavailable,
          onDenialReason,
        ),
      redact: text => text,
      audit: entry => auditStore.append(entry),
    });

    // 1. Headless / no-TTY refusal -> prompt-unavailable (NOT counted as user rejection).
    client.setPromptsAvailable(false);
    const noTty = await dispatcher.invoke({id: 'c-notty', name: 'write', input: {path: 'a.txt', content: '1'}});
    expect(noTty.status).toBe('denied');
    expect(client.sessionInterventions()).toEqual({rejected: 0, cancelled: 0, reverted: 0});
    expect(auditStore.recent(5).some(e => e.callId === 'c-notty' && e.reason === 'prompt-unavailable')).toBe(true);

    // 2. Policy deny rule -> policy-rule (NOT counted).
    client.setPromptsAvailable(true);
    client.addPermissionRule('deny', 'Edit(blocked.txt)');
    const policyDenied = await dispatcher.invoke({
      id: 'c-policy',
      name: 'write',
      input: {path: 'blocked.txt', content: '2'},
    });
    expect(policyDenied.status).toBe('denied');
    expect(client.sessionInterventions().rejected).toBe(0);

    // 3. Pending prompt revoked by tightening policy/mode -> approval-revoked (NOT counted).
    const revokedCall = dispatcher.invoke({id: 'c-revoked', name: 'write', input: {path: 'r.txt', content: '3'}});
    await Promise.resolve();
    expect(client.listPendingPermissions()).toHaveLength(1);
    client.setPermissionMode('plan');
    expect((await revokedCall).status).toBe('denied');
    expect(client.sessionInterventions().rejected).toBe(0);
    expect(auditStore.recent(5).some(e => e.callId === 'c-revoked' && e.reason === 'approval-revoked')).toBe(true);
    client.setPermissionMode('default');

    // 4. Genuine user denial via resolvePermission -> counted (+1).
    const userCall = dispatcher.invoke({id: 'c-user', name: 'write', input: {path: 'u.txt', content: '4'}});
    await Promise.resolve();
    const pending = client.listPendingPermissions()[0]!;
    client.resolvePermission(pending.approvalId, pending.scopeHash, 'deny');
    expect((await userCall).status).toBe('denied');
    expect(client.sessionInterventions()).toEqual({rejected: 1, cancelled: 0, reverted: 0});

    // 5. authorizeNetwork: user denies once -> first caller gets user denial (undefined reason),
    //    concurrent second caller and cached retry report non-user reason so user is not double-counted.
    const reasons: (string | undefined)[] = [];
    const net1 = client.authorizeNetwork('example.test', 443, undefined, r => {
      reasons[0] = r;
    });
    const net2 = client.authorizeNetwork('example.test', 443, undefined, r => {
      reasons[1] = r;
    });
    await Promise.resolve();
    const netPending = client.listPendingPermissions().find(p => p.capability === 'network.connect')!;
    client.resolvePermission(netPending.approvalId, netPending.scopeHash, 'deny');
    expect(await Promise.all([net1, net2])).toEqual([false, false]);
    expect(reasons[0]).toBeUndefined();
    expect(reasons[1]).toBe('policy-rule');

    let cachedReason: string | undefined;
    expect(
      await client.authorizeNetwork('example.test', 443, undefined, r => {
        cachedReason = r;
      }),
    ).toBe(false);
    expect(cachedReason).toBe('policy-rule');

    // 6. Expired prompt -> expired (NOT counted).
    let expiredReason: string | undefined;
    const expiredPromise = client.requestPermission(
      {capability: 'fs.write', action: 'write', target: 'exp.txt', reason: 'write'},
      undefined,
      undefined,
      r => {
        expiredReason = r;
      },
    );
    await Promise.resolve();
    const expPending = client.listPendingPermissions().find(p => p.target === 'exp.txt')!;
    expPending.expiresAt = new Date(Date.now() - 1_000).toISOString();
    client.listPermissions();
    expect(await expiredPromise).toBe('deny');
    expect(expiredReason).toBe('expired');

    // 7. Defensive fallback when getSessionInterventions throws (e.g. deleted session / workspace mismatch).
    const throwing = dialogFixture({
      startSession: () => ({id: sessionId, selection, messages: []}),
      getSessionInterventions: () => {
        throw new CosmewError('POLICY');
      },
    });
    throwing.client.createSession();
    expect(throwing.client.sessionInterventions()).toEqual({rejected: 0, cancelled: 0, reverted: 0});
  } finally {
    db.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('RemoteCosmewClient syncs sessionInterventions after user denial and defaults missing legacy snapshot fields', async () => {
  const dir = tempDir();
  const db = openPrivateDatabase(dir);
  try {
    const conversations = new SqliteConversations(db);
    const auditStore = new ToolAuditStore(db);
    const selection = {accountId: crypto.randomUUID(), modelId: 'gpt-4.1'};
    const sessionId = conversations.create(selection);

    const {client} = dialogFixture({
      startSession: () => ({id: sessionId, selection, messages: []}),
      getSessionInterventions: id => conversations.interventionStats(id),
    });
    client.createSession();

    const dispatcher = new ToolDispatcher({
      workspace: new WorkspaceRoot(dir),
      grants: new SessionGrants(),
      sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, enabled: false, readOnly: false, permissionMode: 'default'}),
      sessionId: () => sessionId,
      approve: (request, signal, onPromptUnavailable, onDenialReason) =>
        client.requestPermission(
          {capability: request.capability, action: request.tool, target: request.target, reason: request.reason},
          signal,
          onPromptUnavailable,
          onDenialReason,
        ),
      redact: text => text,
      audit: entry => auditStore.append(entry),
    });

    const ipc = createMemoryIpcPair();
    const host = new CosmewIpcHost(client, ipc.hostTransport);
    const remote = await RemoteCosmewClient.connect(ipc.clientTransport);
    try {
      expect(remote.sessionInterventions()).toEqual({rejected: 0, cancelled: 0, reverted: 0});

      const snapshotUpdated = new Promise<void>(resolve => {
        const off = remote.onSnapshotChanged(fields => {
          if (fields.has('sessionInterventions') && remote.sessionInterventions().rejected === 1) {
            off();
            resolve();
          }
        });
      });

      const pendingCall = dispatcher.invoke({id: 'c-remote', name: 'write', input: {path: 'x.txt', content: 'hi'}});
      await Promise.resolve();
      const pending = client.listPendingPermissions()[0]!;
      await remote.call('resolvePermission', pending.approvalId, pending.scopeHash, 'deny');
      expect((await pendingCall).status).toBe('denied');
      await snapshotUpdated;
      expect(remote.sessionInterventions()).toEqual({rejected: 1, cancelled: 0, reverted: 0});
    } finally {
      remote.detach();
      await host.dispose();
    }

    // Legacy host snapshot omitting sessionInterventions must normalize to zeros on RemoteCosmewClient.
    const ipc2 = createMemoryIpcPair();
    const host2 = new CosmewIpcHost(client, {
      send(message) {
        if (message.type === 'hello-ack') {
          const snapshot = {...(decodeWireValue(message.state) as RemoteStateSnapshot)};
          delete snapshot.sessionInterventions;
          ipc2.hostTransport.send({...message, state: encodeWireValue(snapshot)});
          return;
        }
        ipc2.hostTransport.send(message);
      },
      onMessage: listener => ipc2.hostTransport.onMessage(listener),
    });
    const remote2 = await RemoteCosmewClient.connect(ipc2.clientTransport);
    try {
      expect(remote2.sessionInterventions()).toEqual({rejected: 0, cancelled: 0, reverted: 0});
    } finally {
      remote2.detach();
      await host2.dispose();
    }
  } finally {
    db.close();
    rmSync(dir, {recursive: true, force: true});
  }
});
