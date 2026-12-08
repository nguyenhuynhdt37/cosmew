import {afterEach, expect, test} from 'bun:test';
import {mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {defaultAppearance, emptySettings, inheritedContinuationSchema, type StoredMessage} from '@cosmew/contracts';
import {openPrivateDatabase, SqliteConversations, SqliteSettings} from '@cosmew/persistence';
import {
  groupEvents,
  reconstructConversation,
  validateTurn,
  type EventRow,
  type TurnRow,
} from '../../packages/persistence/src/journal-reconstruction';
import {computeWorkspaceGitDiff} from '@cosmew/workspace';
import {FileAppearanceStore} from '../../apps/cli/src/bootstrap/user-settings';
import {testSummary} from '../../packages/tools/src/exec/test-summary';

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

test('FileAppearanceStore loads legacy settings.json with verification keys silently and preserves other settings', () => {
  const stateDir = tempDir('cosmew-legacy-appearance-');
  const legacySessionId = crypto.randomUUID();
  writeFileSync(
    join(stateDir, 'settings.json'),
    JSON.stringify(
      {
        theme: 'github-dark',
        themeMode: 'dark',
        syntaxHighlighting: false,
        editorMode: 'vim',
        verbose: true,
        verification: {mode: 'strict', maxCorrectionRounds: 2},
        sessionVerificationModes: {[legacySessionId]: 'adaptive'},
      },
      null,
      2,
    ),
    {mode: 0o600},
  );

  const store = new FileAppearanceStore({stateDirectory: stateDir});
  expect(store.notices()).toEqual([]);
  expect(store.read()).toMatchObject({
    theme: 'github-dark',
    mode: 'dark',
    syntaxHighlighting: false,
  });
  expect(store.readEditorMode()).toBe('vim');
  expect(store.readPreferences().verbose).toBe(true);

  store.writeEditorMode('normal');
  expect(store.notices()).toEqual([]);
  expect(store.readEditorMode()).toBe('normal');
  expect(store.read().theme).toBe('github-dark');
});

test('SqliteSettings strips legacy sessionVerificationModes without throwing STORAGE', () => {
  const stateDir = tempDir('cosmew-legacy-sqlite-settings-');
  const db = openPrivateDatabase(stateDir);
  cleanups.push(() => db.close());

  const sessionA = crypto.randomUUID();
  const sessionB = crypto.randomUUID();
  const legacyPayload = {
    ...emptySettings(),
    appearance: {...defaultAppearance(), theme: 'nord', mode: 'dark' as const},
    trustedWorkspaces: ['/workspace/legacy-project'],
    sessionModes: {[sessionA]: 'plan' as const},
    sessionVerificationModes: {[sessionA]: 'strict', [sessionB]: 'adaptive'},
  };
  db.query('INSERT INTO settings(id, data) VALUES(1, ?)').run(JSON.stringify(legacyPayload));

  const settings = new SqliteSettings(db);
  const parsed = settings.read();
  expect(parsed.appearance).toMatchObject({theme: 'nord', mode: 'dark'});
  expect(parsed.trustedWorkspaces).toEqual(['/workspace/legacy-project']);
  expect(parsed.sessionModes).toEqual({[sessionA]: 'plan'});
  expect('sessionVerificationModes' in (parsed as Record<string, unknown>)).toBe(false);

  // Subsequent writes persist cleanly under the current strict schema.
  settings.update(draft => {
    draft.trustedWorkspaces = ['/workspace/legacy-project', '/workspace/new-project'];
  });
  const storedRaw = db.query('SELECT data FROM settings WHERE id=1').get() as {data: string};
  expect(JSON.parse(storedRaw.data)).not.toHaveProperty('sessionVerificationModes');
  expect(settings.read().trustedWorkspaces).toEqual(['/workspace/legacy-project', '/workspace/new-project']);
});

test('SQLite journal replays legacy verification events, tool.result.verification, and inheritedContinuation.verification cleanly', () => {
  const stateDir = tempDir('cosmew-legacy-journal-');
  const db = openPrivateDatabase(stateDir);
  cleanups.push(() => db.close());

  const store = new SqliteConversations(db);
  const selection = {accountId: crypto.randomUUID(), modelId: 'legacy-model'};
  const convId = store.create(selection);
  const turnId = crypto.randomUUID();
  const step1 = crypto.randomUUID();
  const step2 = crypto.randomUUID();
  const execId = crypto.randomUUID();
  const at = '2026-12-01T10:00:00.000Z';

  // Revision 1: legacy forked tool message whose inheritedContinuation carries a removed `verification` key.
  const legacyInheritedParts = {
    toolCallId: 'inherited-call-1',
    toolName: 'exec_command',
    inheritedContinuation: {
      kind: 'tool-result',
      at,
      result: {
        callId: 'inherited-call-1',
        name: 'exec_command',
        status: 'ok',
        exitCode: 0,
        verification: {rootCommand: true, probe: {kind: 'command', ok: true}},
      },
    },
  };
  db.query(
    "INSERT INTO messages(conversation, revision, role, content, state, parts) VALUES(?, 1, 'tool', 'Exit code: 0\nOutput:\nlegacy prior pass', 'committed', ?)",
  ).run(convId, JSON.stringify(legacyInheritedParts));
  db.query('UPDATE conversations SET revision=2 WHERE id=?').run(convId);

  // Revision 2: completed journaled turn with all 5 legacy verification events both before and after turn.finished,
  // plus a tool.result event carrying the removed `verification` field.
  db.query(
    "INSERT INTO execution_turns(conversation, id, user_revision, end_revision, state, owner_pid, owner) VALUES(?, ?, 2, 2, 'completed', ?, 'legacy-owner')",
  ).run(convId, turnId, process.pid);

  const rawEvents: Record<string, unknown>[] = [
    {type: 'user.accepted', message: {role: 'user', content: 'Fix the cart tests.'}},
    {type: 'verification.started', turnId, mode: 'strict', generation: 1},
    {type: 'model.requested', stepId: step1, protocol: 2},
    {type: 'verification.workspace', coverage: 'complete', digest: 'abc123'},
    {type: 'tool.call', call: {id: 'call-1', name: 'exec_command', input: {cmd: 'bun test'}}},
    {type: 'tool.intent', callId: 'call-1', executionId: execId, capability: 'process.execute'},
    {type: 'verification.qaProbe', tool: 'verify_http', status: 'ok'},
    {
      type: 'tool.result',
      result: {
        callId: 'call-1',
        name: 'exec_command',
        status: 'ok',
        exitCode: 0,
        content: 'Exit code: 0\nOutput:\n2 pass\n0 fail',
        verification: {rootCommand: true, readPaths: ['src/cart.ts'], probe: {kind: 'command'}},
      },
    },
    {type: 'verification.updated', generation: 2, continuing: false, status: 'pass'},
    {type: 'verification.completed', verdict: {status: 'pass', mode: 'strict'}},
    {type: 'model.requested', stepId: step2, protocol: 2},
    {type: 'assistant.text', text: 'All cart tests now pass.'},
    {type: 'model.completed', stepId: step2},
    {type: 'model.finished', stepId: step2, outcome: 'completed', inputTokens: 20, outputTokens: 8},
    {type: 'turn.finished', state: 'completed'},
    // Passive legacy verification events recorded after turn.finished must also be ignored cleanly.
    {type: 'verification.started', turnId, mode: 'strict', generation: 3},
    {type: 'verification.workspace', coverage: 'complete', digest: 'def456'},
    {type: 'verification.qaProbe', tool: 'verify_terminal', status: 'ok'},
    {type: 'verification.updated', generation: 3, continuing: false, status: 'pass'},
    {type: 'verification.completed', verdict: {status: 'pass', mode: 'strict', postFinish: true}},
  ];

  for (const [index, payload] of rawEvents.entries()) {
    db.query('INSERT INTO conversation_events(conversation, seq, turn_id, at, data) VALUES(?, ?, ?, ?, ?)').run(
      convId,
      index + 1,
      turnId,
      at,
      JSON.stringify(payload),
    );
  }

  // 1. Full SQLite recovery via SqliteConversations.recover() & get() must succeed without STORAGE errors.
  const recovered = store.recover(convId);
  expect(recovered.turns).toHaveLength(1);
  expect(recovered.turns[0]?.events).toHaveLength(rawEvents.length);
  expect(recovered.messages.map(message => message.role)).toEqual(['tool', 'user', 'assistant', 'tool', 'assistant']);
  expect(recovered.messages[0]).toMatchObject({
    role: 'tool',
    toolCallId: 'inherited-call-1',
    content: 'Exit code: 0\nOutput:\nlegacy prior pass',
  });
  expect(recovered.messages[1]).toEqual({role: 'user', content: 'Fix the cart tests.'});
  expect(recovered.messages[2]?.toolCalls?.map(call => call.id)).toEqual(['call-1']);
  expect(recovered.messages[3]).toMatchObject({
    role: 'tool',
    toolCallId: 'call-1',
    toolName: 'exec_command',
    content: 'Exit code: 0\nOutput:\n2 pass\n0 fail',
  });
  expect(recovered.messages[4]).toEqual({role: 'assistant', content: 'All cart tests now pass.'});

  const journalToolResult = recovered.turns[0]!.events.find(event => event.data.type === 'tool.result');
  expect(journalToolResult?.data.type).toBe('tool.result');
  if (journalToolResult?.data.type === 'tool.result') {
    expect('verification' in (journalToolResult.data.result as Record<string, unknown>)).toBe(false);
  }

  const inheritedSource = recovered.messageSources?.find(source => 'inherited' in source);
  expect(inheritedSource && 'inherited' in inheritedSource && inheritedSource.inherited.kind).toBe('tool-result');
  if (inheritedSource && 'inherited' in inheritedSource && inheritedSource.inherited.kind === 'tool-result') {
    expect('verification' in (inheritedSource.inherited.result as Record<string, unknown>)).toBe(false);
  }

  // store.get() decodes the legacy messages table directly, including inheritedContinuation without throwing STORAGE.
  const stored = store.get(convId);
  expect(stored?.messages).toHaveLength(1);
  expect(stored?.messages[0]).toMatchObject({
    revision: 1,
    state: 'committed',
    role: 'tool',
    toolCallId: 'inherited-call-1',
    toolName: 'exec_command',
    content: 'Exit code: 0\nOutput:\nlegacy prior pass',
  });

  // 2. Direct pure journal validation & reconstruction (groupEvents + validateTurn + reconstructConversation).
  const turnRows: TurnRow[] = [
    {id: turnId, user_revision: 2, end_revision: 2, state: 'completed', owner_pid: process.pid, owner: 'legacy-owner'},
  ];
  const eventRows: EventRow[] = rawEvents.map((payload, index) => ({
    seq: index + 1,
    turn_id: turnId,
    at,
    data: JSON.stringify(payload),
  }));
  const turns = groupEvents(turnRows, eventRows);
  expect(() => validateTurn(turns[0]!, turnRows[0]!, new Map())).not.toThrow();

  const legacyMessages: StoredMessage[] = [
    {
      revision: 1,
      state: 'committed',
      role: 'tool',
      toolCallId: 'inherited-call-1',
      toolName: 'exec_command',
      content: 'Exit code: 0\nOutput:\nlegacy prior pass',
      inheritedContinuation: inheritedContinuationSchema.parse(legacyInheritedParts.inheritedContinuation),
    },
  ];
  const reconstructed = reconstructConversation(turnRows, turns, legacyMessages);
  expect(reconstructed.messages).toEqual(recovered.messages);
});

// Retained non-verification cross-platform coverage (originally in r01-cross-platform.test.ts).
test.each(['bun.exe test', String.raw`C:\Users\dev\.bun\bin\bun.exe test`])(
  'reads Bun counts for %s without a runner banner',
  command => {
    expect(testSummary(' 2 pass\r\n 0 fail\r\n', command)).toEqual({runner: 'bun', passed: 2, failed: 0, skipped: 0});
  },
);

test('session diffs pass slash-separated paths to policy and filter protected resolved targets', () => {
  const root = mkdtempSync(join(tmpdir(), 'cosmew-diff-'));
  try {
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'src', 'app.ts'), 'after\n');
    mkdirSync(join(root, '.cosmew'));
    writeFileSync(join(root, '.cosmew', 'state.json'), '{}');
    symlinkSync(join(root, '.cosmew'), join(root, 'alias'), 'junction');
    const checked: string[] = [];
    const report = computeWorkspaceGitDiff(root, {
      base: 'session',
      sessionFiles: [
        {path: 'src/app.ts', before: 'before\n'},
        {path: 'alias/state.json', before: null},
      ],
      canRead: path => {
        checked.push(path);
        return path === 'src/app.ts' || path === 'alias/state.json';
      },
    });
    expect(checked.some(path => path.includes('\\'))).toBe(false);
    expect(checked).not.toContain('.cosmew/state.json');
    expect(report.files.map(file => file.path)).toEqual(['src/app.ts']);
    expect(report.files[0]?.lines.map(line => line.content)).toEqual(['before', 'after']);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});
