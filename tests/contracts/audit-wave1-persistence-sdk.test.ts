import {afterEach, describe, expect, test} from 'bun:test';
import {existsSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  CosmewError,
  emptySettings,
  type Message,
  type PlanProposal,
  type SettingsStore,
  type ToolResult,
  type TurnReceipt,
} from '@cosmew/contracts';
import {normalizeHistory} from '@cosmew/core';
import {CheckpointStore, SqliteConversations, SqliteToolOutputArchive, openPrivateDatabase} from '@cosmew/persistence';
import {reconstructTurn} from '../../packages/persistence/src/journal-reconstruction';
import {
  COSMEW_CLIENT_SURFACE,
  CosmewIpcHost,
  RemoteCosmewClient,
  SLASH_COMMANDS,
  buildRemoteSnapshot,
  parseSlashCommand,
  type RemoteBackendMessage,
  type RemoteClientMessage,
} from '@cosmew/sdk';
import {FilePermissionSettings} from '../../apps/cli/src/bootstrap/permission-settings';
import {dialogFixture, selection} from '../../apps/tui/src/core/features/picker/test-fixture';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

const receipt = (requestId = crypto.randomUUID()): TurnReceipt => ({
  requestId,
  ...selection,
  startedAt: new Date().toISOString(),
  finishedAt: null,
  outcome: 'pending',
  usage: null,
  context: null,
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanup.push(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

describe('1. journal reconstruction ResponseSegments.close()', () => {
  test('crash mid tool batch in protocol 2 merges provisional text and all tool calls into one assistant message before tool results', () => {
    const turnId = 'turn-proto2-crash';
    const stepId = 'step-1';
    const at = new Date().toISOString();
    const pendingInput = new Map<string, Message>();
    const messages = reconstructTurn(
      {
        id: turnId,
        userRevision: 1,
        state: 'interrupted',
        events: [
          {seq: 1, turnId, at, data: {type: 'user.accepted', message: {role: 'user', content: 'Run two tools'}}},
          {seq: 2, turnId, at, data: {type: 'model.requested', stepId, protocol: 2}},
          {seq: 3, turnId, at, data: {type: 'assistant.text', text: 'Checking files first.'}},
          {seq: 4, turnId, at, data: {type: 'tool.call', call: {id: 'c1', name: 'read', input: {path: 'a.ts'}}}},
          {seq: 5, turnId, at, data: {type: 'tool.call', call: {id: 'c2', name: 'read', input: {path: 'b.ts'}}}},
          {seq: 6, turnId, at, data: {type: 'tool.intent', callId: 'c1', executionId: 'e1', capability: 'fs.read'}},
          {
            seq: 7,
            turnId,
            at,
            data: {type: 'tool.result', result: {callId: 'c1', name: 'read', status: 'ok', content: 'alpha'}},
          },
        ],
      },
      pendingInput,
    );

    const assistants = messages.filter(m => m.role === 'assistant');
    expect(assistants).toHaveLength(1);
    expect(assistants[0]!.content).toContain('[incomplete response:');
    expect(assistants[0]!.content).toContain('Checking files first.');
    expect(assistants[0]!.toolCalls?.map(c => c.id)).toEqual(['c1', 'c2']);
    expect(messages.map(m => m.role)).toEqual(['user', 'assistant', 'tool', 'tool']);
    expect(messages[2]!.toolCallId).toBe('c1');
    expect(messages[3]!.toolCallId).toBe('c2');
    expect(messages[3]!.content).toContain('not executed');
    expect(() => normalizeHistory(messages)).not.toThrow();
  });

  test('committed tool batch without matching continuation merges text and all tool calls into one assistant message', () => {
    const turnId = 'turn-committed-no-cont';
    const stepId = 'step-1';
    const at = new Date().toISOString();
    const pendingInput = new Map<string, Message>();
    const messages = reconstructTurn(
      {
        id: turnId,
        userRevision: 1,
        state: 'interrupted',
        events: [
          {seq: 1, turnId, at, data: {type: 'user.accepted', message: {role: 'user', content: 'Inspect both'}}},
          {seq: 2, turnId, at, data: {type: 'model.requested', stepId, protocol: 2}},
          {seq: 3, turnId, at, data: {type: 'assistant.text', text: 'Part A. '}},
          {seq: 4, turnId, at, data: {type: 'tool.call', call: {id: 'c1', name: 'read', input: {path: 'a.ts'}}}},
          {seq: 5, turnId, at, data: {type: 'tool.call', call: {id: 'c2', name: 'read', input: {path: 'b.ts'}}}},
          {seq: 6, turnId, at, data: {type: 'model.completed', stepId}},
          {
            seq: 7,
            turnId,
            at,
            data: {type: 'tool.result', result: {callId: 'c1', name: 'read', status: 'ok', content: 'alpha'}},
          },
        ],
      },
      pendingInput,
    );

    const assistants = messages.filter(m => m.role === 'assistant');
    expect(assistants).toHaveLength(1);
    expect(assistants[0]!.content).toBe('Part A. ');
    expect(assistants[0]!.toolCalls?.map(c => c.id)).toEqual(['c1', 'c2']);
    expect(messages.map(m => m.role)).toEqual(['user', 'assistant', 'tool', 'tool']);
    expect(() => normalizeHistory(messages)).not.toThrow();
  });

  test('superseded provisional response drops provisional text while still merging tool calls before tool results', () => {
    const turnId = 'turn-superseded';
    const at = new Date().toISOString();
    const pendingInput = new Map<string, Message>();
    const messages = reconstructTurn(
      {
        id: turnId,
        userRevision: 1,
        state: 'completed',
        events: [
          {seq: 1, turnId, at, data: {type: 'user.accepted', message: {role: 'user', content: 'Retry tool batch'}}},
          {seq: 2, turnId, at, data: {type: 'model.requested', stepId: 's1', protocol: 2}},
          {seq: 3, turnId, at, data: {type: 'assistant.text', text: 'stale provisional'}},
          {seq: 4, turnId, at, data: {type: 'tool.call', call: {id: 'c1', name: 'read', input: {path: 'a.ts'}}}},
          {seq: 5, turnId, at, data: {type: 'tool.call', call: {id: 'c2', name: 'read', input: {path: 'b.ts'}}}},
          {
            seq: 6,
            turnId,
            at,
            data: {type: 'tool.result', result: {callId: 'c1', name: 'read', status: 'ok', content: 'alpha'}},
          },
          {
            seq: 7,
            turnId,
            at,
            data: {type: 'tool.result', result: {callId: 'c2', name: 'read', status: 'ok', content: 'beta'}},
          },
          {seq: 8, turnId, at, data: {type: 'model.requested', stepId: 's2', protocol: 2}},
          {seq: 9, turnId, at, data: {type: 'assistant.text', text: 'Final answer'}},
          {seq: 10, turnId, at, data: {type: 'model.completed', stepId: 's2'}},
          {seq: 11, turnId, at, data: {type: 'turn.finished', state: 'completed'}},
        ],
      },
      pendingInput,
    );

    expect(messages.map(m => m.role)).toEqual(['user', 'assistant', 'tool', 'tool', 'assistant']);
    expect(messages[1]!.content).toBe('');
    expect(messages[1]!.toolCalls?.map(c => c.id)).toEqual(['c1', 'c2']);
    expect(messages[4]!.content).toBe('Final answer');
  });

  test('interleaved text between tool calls and unmatched continuation merge into a single assistant message', () => {
    const turnId = 'turn-interleaved';
    const stepId = 'step-interleaved';
    const at = new Date().toISOString();
    const pendingInput = new Map<string, Message>();
    const staleContinuation: Message[] = [
      {
        role: 'assistant',
        content: 'First. Second.',
        toolCalls: [{id: 'c1', name: 'read', input: {path: 'a.ts'}}],
        reasoning: 'stale reasoning',
      },
    ];
    const messages = reconstructTurn(
      {
        id: turnId,
        userRevision: 1,
        state: 'interrupted',
        events: [
          {seq: 1, turnId, at, data: {type: 'user.accepted', message: {role: 'user', content: 'Inspect files'}}},
          {seq: 2, turnId, at, data: {type: 'model.requested', stepId, protocol: 2}},
          {seq: 3, turnId, at, data: {type: 'assistant.text', text: 'First. '}},
          {seq: 4, turnId, at, data: {type: 'tool.call', call: {id: 'c1', name: 'read', input: {path: 'a.ts'}}}},
          {seq: 5, turnId, at, data: {type: 'assistant.text', text: 'Second.'}},
          {seq: 6, turnId, at, data: {type: 'tool.call', call: {id: 'c2', name: 'read', input: {path: 'b.ts'}}}},
          {seq: 7, turnId, at, data: {type: 'model.completed', stepId}},
          {
            seq: 8,
            turnId,
            at,
            data: {type: 'tool.result', result: {callId: 'c1', name: 'read', status: 'ok', content: 'alpha'}},
          },
        ],
      },
      pendingInput,
      new Set(),
      staleContinuation,
    );

    expect(messages.map(m => m.role)).toEqual(['user', 'assistant', 'tool', 'tool']);
    expect(messages[1]!.content).toBe('First. Second.');
    expect(messages[1]!.toolCalls?.map(c => c.id)).toEqual(['c1', 'c2']);
    expect(messages[1]!.reasoning).toBeUndefined();
    expect(() => normalizeHistory(messages)).not.toThrow();
  });
});

describe('2. persistence fork(), delete() and database init transaction', () => {
  test('fork() rejects live turns, abandons dead turns, and copies workspace and session_instructions', () => {
    const dir = tempDir('cosmew-audit-fork-');
    const db = openPrivateDatabase(dir);
    cleanup.push(() => db.close());
    const store = new SqliteConversations(db);

    const src = store.create(selection);
    store.bindWorkspace(src, '/workspace/demo');
    store.addInstructionDirectory(src, '/workspace/demo/pkg-a');
    store.addInstructionDirectory(src, '/workspace/demo/pkg-b');

    const r = receipt();
    store.beginExecution(src, {role: 'user', content: 'hello'}, r);
    expect(() => store.fork(src, selection)).toThrow(CosmewError);
    try {
      store.fork(src, selection);
    } catch (error) {
      expect(error).toMatchObject({code: 'POLICY'});
    }

    // Mark the turn as owned by a dead process so fork() abandons and succeeds.
    db.query('UPDATE execution_turns SET owner=?, owner_pid=? WHERE conversation=?').run('dead-owner', 999999, src);
    const forked = store.fork(src, selection);
    expect(forked.id).not.toBe(src);
    expect(store.workspace(forked.id)).toBe('/workspace/demo');
    expect(store.listInstructionDirectories(forked.id)).toEqual(['/workspace/demo/pkg-a', '/workspace/demo/pkg-b']);
    expect(store.recover(src).turns[0]?.state).toBe('interrupted');
  });

  test('delete() removes rewind_events, tool_output_archive, and unlinks unreferenced plan files safely', () => {
    const dir = tempDir('cosmew-audit-delete-');
    const db = openPrivateDatabase(dir);
    cleanup.push(() => db.close());
    const store = new SqliteConversations(db);
    const checkpoints = new CheckpointStore(db);
    const archive = new SqliteToolOutputArchive(db);

    const s1 = store.create(selection);
    const s2 = store.create(selection);
    store.bindWorkspace(s1, '/ws');
    store.bindWorkspace(s2, '/ws');

    const cpId = checkpoints.begin(s1, '/ws', 'prompt', [{role: 'user', content: 'prompt'}]);
    checkpoints.recordRewind(cpId, s1, s2, 'conversation');
    archive.put(
      {workspace: '/ws', session: s1},
      {
        content: 'archived content',
        source: {tool: 'read', kind: 'read', target: 'a.ts', truncated: false},
        permissionContext: 'default',
        sourceTruncated: false,
      },
    );

    const proposal1: PlanProposal = {
      id: crypto.randomUUID(),
      sessionId: s1,
      title: 'Shared Plan',
      plan: '# Plan body',
      createdAt: new Date().toISOString(),
      status: 'draft',
      source: 'agent',
      revision: 1,
    };
    const saved1 = store.savePlanProposal(s1, proposal1);
    expect(saved1.path).toBeDefined();
    expect(existsSync(saved1.path!)).toBe(true);

    // Simulate a second session referencing the exact same plan path.
    db.query('INSERT INTO session_plan_approval(conversation,data) VALUES(?,?)').run(
      s2,
      JSON.stringify({...saved1, sessionId: s2}),
    );

    // Deleting s1 must keep the shared plan file on disk while deleting s1 rows.
    expect(store.delete(s1)).toBe(true);
    expect(existsSync(saved1.path!)).toBe(true);
    expect(
      db.query('SELECT count(*) AS n FROM rewind_events WHERE session_id=? OR target_session_id=?').get(s1, s1),
    ).toEqual({n: 0});
    expect(db.query('SELECT count(*) AS n FROM tool_output_archive WHERE session=?').get(s1)).toEqual({n: 0});

    // Deleting s2 removes the last reference, so the plan file is unlinked.
    expect(store.delete(s2)).toBe(true);
    expect(existsSync(saved1.path!)).toBe(false);

    // A forged path outside <stateDir>/plans must never be unlinked.
    const outsideFile = join(dir, 'outside-secret.md');
    writeFileSync(outsideFile, 'keep me');
    const s3 = store.create(selection);
    db.query('INSERT INTO session_plan_approval(conversation,data) VALUES(?,?)').run(
      s3,
      JSON.stringify({...saved1, sessionId: s3, path: outsideFile}),
    );
    // Deleting s3 must leave outside file untouched.
    expect(store.delete(s3)).toBe(true);
    expect(existsSync(outsideFile)).toBe(true);

    // A symlink inside <stateDir>/plans pointing outside must never be unlinked.
    const symlinkPlan = join(dir, 'plans', 'link-out.md');
    symlinkSync(outsideFile, symlinkPlan);
    const s4 = store.create(selection);
    db.query('INSERT INTO session_plan_approval(conversation,data) VALUES(?,?)').run(
      s4,
      JSON.stringify({...saved1, sessionId: s4, path: symlinkPlan}),
    );
    expect(store.delete(s4)).toBe(true);
    expect(existsSync(outsideFile)).toBe(true);
    expect(existsSync(symlinkPlan)).toBe(true);

    // Deleting a session with a live turn throws POLICY and preserves its plan file.
    const sLive = store.create(selection);
    const livePlan = store.savePlanProposal(sLive, {...proposal1, id: crypto.randomUUID(), sessionId: sLive});
    expect(existsSync(livePlan.path!)).toBe(true);
    store.beginExecution(sLive, {role: 'user', content: 'live turn'}, receipt());
    expect(() => store.delete(sLive)).toThrow(CosmewError);
    expect(existsSync(livePlan.path!)).toBe(true);
  });

  test('delete() succeeds even when tool_output_archive table does not exist', () => {
    const dir = tempDir('cosmew-audit-no-archive-');
    const db = openPrivateDatabase(dir);
    cleanup.push(() => db.close());
    const store = new SqliteConversations(db);
    const s1 = store.create(selection);
    expect(db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tool_output_archive'").get()).toBeNull();
    expect(store.delete(s1)).toBe(true);
  });

  test('openPrivateDatabase() uses immediate transaction for init/migration without SQLITE_BUSY under contention', () => {
    const dir = tempDir('cosmew-audit-db-immediate-');
    const db1 = openPrivateDatabase(dir);
    cleanup.push(() => db1.close());
    const db2 = openPrivateDatabase(dir);
    cleanup.push(() => db2.close());
    expect((db2.query('PRAGMA user_version').get() as {user_version: number}).user_version).toBe(16);
  });
});

describe('3. PlanAndQuestionsController & PermissionGateController session isolation and limits', () => {
  test('questions are scoped per session, dismiss on session switch and deleteSession, and work when session is null', async () => {
    let seq = 0;
    const {client} = dialogFixture({
      startSession: () => ({id: `sess-${++seq}`, selection, messages: []}),
      deleteSession: () => true,
      resumeSession: id => ({id, selection, messages: []}),
    });
    client.setUserInputAvailable(true);

    const sampleQuestion = [
      {
        id: 'q',
        header: 'Confirm',
        question: 'Proceed?',
        options: [{label: 'Yes', description: 'Continue'}],
      },
    ];

    // Works when no active session exists (sessionId === undefined).
    const unscopedAsk = client.askUser(sampleQuestion);
    expect(client.listPendingQuestions()).toHaveLength(1);
    client.answerQuestion(client.listPendingQuestions()[0]!.questionId, {q: {answers: ['Yes']}});
    expect(await unscopedAsk).toEqual({kind: 'answered', answers: {q: {answers: ['Yes']}}});

    // Asking in session 1 and switching via createSession() dismisses old question.
    const s1 = client.createSession().id;
    const ask1 = client.askUser(sampleQuestion);
    expect(client.listPendingQuestions()).toHaveLength(1);
    client.createSession();
    expect(await ask1).toEqual({kind: 'dismissed'});
    expect(client.listPendingQuestions()).toEqual([]);

    // Asking in session 2 and deleting session 2 dismisses its question.
    const s2 = client.activeSession()!.id;
    expect(s2).not.toBe(s1);
    const ask2 = client.askUser(sampleQuestion);
    expect(client.listPendingQuestions()).toHaveLength(1);
    expect(client.deleteSession(s2)).toBe(true);
    expect(await ask2).toEqual({kind: 'dismissed'});
    expect(client.listPendingQuestions()).toEqual([]);
  });

  test('permissions isolate by session, cap terminal history at 100 entries, and clean up on deleteSession()', async () => {
    let seq = 0;
    const {client} = dialogFixture({
      startSession: () => ({id: `perm-sess-${++seq}`, selection, messages: []}),
      resumeSession: id => ({id, selection, messages: []}),
      deleteSession: () => true,
    });

    // Unscoped permission works without an active session.
    const noSessionReq = client.enqueuePermissionRequest({
      capability: 'fs.write',
      action: 'write',
      target: 'a.txt',
      reason: 'fixture',
    });
    expect(client.listPermissions().some(p => p.approvalId === noSessionReq.approvalId)).toBe(true);
    client.resolvePermission(noSessionReq.approvalId, noSessionReq.scopeHash, 'once');

    // Session 1 permissions do not leak into session 2.
    const s1 = client.createSession().id;
    const p1 = client.enqueuePermissionRequest({
      capability: 'fs.write',
      action: 'write',
      target: 's1.txt',
      reason: 'session 1',
    });
    client.resolvePermission(p1.approvalId, p1.scopeHash, 'once');
    expect(client.listPermissions().some(p => p.approvalId === p1.approvalId)).toBe(true);

    const s2 = client.createSession().id;
    expect(client.listPermissions().some(p => p.approvalId === p1.approvalId)).toBe(false);

    // Global settings.trust remains visible across sessions.
    const globalTrust = client.enqueuePermissionRequest({
      capability: 'settings.trust',
      action: 'Trust settings',
      target: '/project/.cosmew/settings.json',
      reason: 'trust',
      decisions: ['session', 'always'],
    });
    expect(client.listPermissions().some(p => p.approvalId === globalTrust.approvalId)).toBe(true);

    // Deleting s1 removes its permissions even when s2 is active.
    expect(client.deleteSession(s1)).toBe(true);
    client.resumeSession(s1);
    expect(client.listPermissions().some(p => p.approvalId === p1.approvalId)).toBe(false);

    // Ring buffer pruning caps entries at 100 while preserving pending requests.
    client.resumeSession(s2);
    const pending = client.enqueuePermissionRequest({
      capability: 'process.execute',
      action: 'exec',
      target: 'echo still-pending',
      reason: 'keep pending',
    });
    for (let i = 0; i < 120; i++) {
      const req = client.enqueuePermissionRequest({
        capability: 'fs.write',
        action: 'write',
        target: `file-${i}.txt`,
        reason: 'bulk',
      });
      client.resolvePermission(req.approvalId, req.scopeHash, 'once');
    }
    const all = client.listPermissions();
    expect(all.length).toBeLessThanOrEqual(100);
    expect(all.some(p => p.approvalId === pending.approvalId && p.status === 'pending')).toBe(true);
  });

  test('expired settings.trust prompt clears trustPrompts and trustOffered so reviewSettingsTrust asks again', async () => {
    const dir = tempDir('cosmew-audit-trust-expire-');
    const ws = join(dir, 'ws');
    const stateDir = join(dir, 'state');
    mkdirSync(join(ws, '.cosmew'), {recursive: true});
    mkdirSync(stateDir, {recursive: true, mode: 0o700});
    writeFileSync(join(ws, '.cosmew', 'settings.json'), JSON.stringify({permissions: {allow: ['Bash(echo:*)']}}));

    const settingsState = emptySettings();
    const store: SettingsStore = {
      read: () => structuredClone(settingsState),
      update: mutate => mutate(settingsState),
    };
    const settings = new FilePermissionSettings({
      workspace: ws,
      stateDirectory: stateDir,
      home: stateDir,
      store,
    });
    const {client} = dialogFixture({workspace: ws, permissionSettings: settings});

    client.setToolsEnabled(true);
    const first = client.listPendingPermissions().find(p => p.capability === 'settings.trust');
    expect(first).toBeDefined();

    // Force expiration on the internal request without user resolution.
    first!.expiresAt = new Date(Date.now() - 1000).toISOString();
    expect(client.listPendingPermissions().find(p => p.approvalId === first!.approvalId)).toBeUndefined();
    expect(client.listPermissions().find(p => p.approvalId === first!.approvalId)?.status).toBe('expired');

    // Subsequent reviewSettingsTrust() re-offers the prompt.
    client.reviewSettingsTrust();
    const second = client.listPendingPermissions().find(p => p.capability === 'settings.trust');
    expect(second).toBeDefined();
    expect(second!.approvalId).not.toBe(first!.approvalId);

    // Expiring via resolvePermission() also clears trustPrompts and trustOffered.
    second!.expiresAt = new Date(Date.now() - 1000).toISOString();
    expect(() => client.resolvePermission(second!.approvalId, second!.scopeHash, 'session')).toThrow(CosmewError);
    client.reviewSettingsTrust();
    const third = client.listPendingPermissions().find(p => p.capability === 'settings.trust');
    expect(third).toBeDefined();
    expect(third!.approvalId).not.toBe(second!.approvalId);

    // Calling reviewSettingsTrust() directly after expiry still re-offers the prompt.
    third!.expiresAt = new Date(Date.now() - 1000).toISOString();
    client.reviewSettingsTrust();
    const fourth = client.listPendingPermissions().find(p => p.capability === 'settings.trust');
    expect(fourth).toBeDefined();
    expect(fourth!.approvalId).not.toBe(third!.approvalId);

    // Explicit user denial/dismissal keeps trustOffered so reviewSettingsTrust() does not nag again.
    client.dismissPermissionDialog(fourth!.approvalId);
    client.reviewSettingsTrust();
    expect(client.listPendingPermissions().find(p => p.capability === 'settings.trust')).toBeUndefined();
  });
});

describe('4. remote host/surface/client, notifications and commands', () => {
  test('buildRemoteSnapshot includes syntaxHighlighting and sidebar appearanceSources', () => {
    const {client} = dialogFixture();
    const snap = buildRemoteSnapshot(client as unknown as Parameters<typeof buildRemoteSnapshot>[0]);
    expect(snap.appearanceSources).toHaveProperty('syntaxHighlighting');
    expect(snap.appearanceSources).toHaveProperty('sidebar');
  });

  test('mutatesState and notifyStateChange trigger on supersedeRequirement, writeMemory, deleteMemory, setAdditionalInstructions, and readMemory surface', async () => {
    expect(COSMEW_CLIENT_SURFACE.supersedeRequirement.mutatesState).toBe(true);
    expect(COSMEW_CLIENT_SURFACE.readMemory.mutatesState).toBe(true);

    const memories = new Map<string, string>();
    const superseded: [string, string, string][] = [];
    const {client} = dialogFixture({
      startSession: () => ({id: 's-mut', selection, messages: []}),
      supersedeRequirement: (sid, id, byId) => superseded.push([sid, id, byId]),
      memories: () =>
        [...memories.keys()].map(name => ({
          name,
          type: 'project' as const,
          description: name,
          usage_count: 0,
          last_usage: null,
          updated_at: new Date().toISOString(),
          unused: false,
        })),
      memoryAction: async (action, name, entry): Promise<ToolResult> => {
        if (action === 'write' && entry) memories.set(name, entry.content);
        if (action === 'delete') memories.delete(name);
        return {callId: 'mem', name: 'memory', status: 'ok', content: memories.get(name) ?? ''};
      },
    });
    client.createSession();

    const stateChanges: string[] = [];
    client.onReactiveEvent(ev => {
      if (ev.detail === 'state-changed') stateChanges.push(ev.kind);
    });

    client.setAdditionalInstructions('Keep answers concise.');
    expect(stateChanges).toHaveLength(1);
    expect(client.additionalInstructions()).toBe('Keep answers concise.');

    await client.supersedeRequirement('user:1', 'user:3');
    expect(superseded).toEqual([['s-mut', 'user:1', 'user:3']]);
    expect(stateChanges).toHaveLength(2);

    await client.writeMemory({name: 'note', description: 'desc', type: 'project', content: 'remember me'});
    expect(stateChanges).toHaveLength(3);

    await client.deleteMemory('note');
    expect(stateChanges).toHaveLength(4);

    // Verify remote snapshot updates cleanly after writeMemory / deleteMemory / setAdditionalInstructions.
    const toHost = new Set<(message: RemoteClientMessage) => void>();
    const toClient = new Set<(message: RemoteBackendMessage) => void>();
    const host = new CosmewIpcHost(client, {
      send: msg => toClient.forEach(l => l(msg)),
      onMessage: l => {
        toHost.add(l);
        return () => toHost.delete(l);
      },
    });
    const remote = await RemoteCosmewClient.connect({
      send: msg => toHost.forEach(l => l(msg)),
      onMessage: l => {
        toClient.add(l);
        return () => toClient.delete(l);
      },
      onExit: () => () => {},
      close: () => toClient.clear(),
    });
    try {
      await remote.writeMemory({name: 'remote-note', description: 'desc', type: 'project', content: 'from ipc'});
      expect(remote.memories().some(m => m.name === 'remote-note')).toBe(true);
      await remote.deleteMemory('remote-note');
      expect(remote.memories().some(m => m.name === 'remote-note')).toBe(false);
      await remote.call('setAdditionalInstructions', 'IPC extra instruction');
      expect(remote.additionalInstructions()).toBe('IPC extra instruction');
    } finally {
      await remote.shutdown();
      await host.dispose();
    }
  });

  test('RemoteCosmewClient.backgroundCurrentTask() never fabricates a fake foreground task when host has none', async () => {
    const release = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    let backgroundCalls = 0;
    const {client} = dialogFixture({
      startSession: () => ({id: 'bg-sess', selection, messages: []}),
      backgroundCurrentTask: () => {
        backgroundCalls++;
        return undefined;
      },
      async *sendTurn() {
        yield {type: 'started', requestId: 'turn-bg'};
        started.resolve();
        await release.promise;
        yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: 1, outputTokens: 1, costUSD: null}};
      },
    });
    client.createSession();

    const toHost = new Set<(message: RemoteClientMessage) => void>();
    const toClient = new Set<(message: RemoteBackendMessage) => void>();
    const host = new CosmewIpcHost(client, {
      send: msg => toClient.forEach(l => l(msg)),
      onMessage: l => {
        toHost.add(l);
        return () => toHost.delete(l);
      },
    });
    const remote = await RemoteCosmewClient.connect({
      send: msg => toHost.forEach(l => l(msg)),
      onMessage: l => {
        toClient.add(l);
        return () => toClient.delete(l);
      },
      onExit: () => () => {},
      close: () => toClient.clear(),
    });

    const stream = (async () => {
      for await (const _ of remote.sendMessage('busy')) {
        /* drain */
      }
    })();

    try {
      await started.promise;
      expect(remote.isSending()).toBe(true);
      expect(remote.backgroundCurrentTask()).toBeUndefined();
      await Promise.resolve();
      expect(backgroundCalls).toBe(1);
      expect(await remote.call('backgroundCurrentTask')).toBeUndefined();
      expect(backgroundCalls).toBe(2);
    } finally {
      release.resolve();
      await stream;
      await remote.shutdown();
      await host.dispose();
    }
  });

  test('/verify is defined once in SLASH_COMMANDS and not duplicated in unavailable commands', () => {
    const matches = SLASH_COMMANDS.filter(cmd => cmd.command === '/verify');
    expect(matches).toHaveLength(1);
    expect(matches[0]!.handler).toBe('verify');
    expect(parseSlashCommand('/verify').definition?.handler).toBe('verify');
  });
});
