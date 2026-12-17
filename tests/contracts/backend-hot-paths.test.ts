import {afterEach, describe, expect, spyOn, test} from 'bun:test';
import {mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  FutrynError,
  emptySettings,
  executionEventDataSchema,
  type CommandRuntime,
  type ModelEvent,
  type ModelPort,
  type SubagentSummaryView,
  type ToolPort,
} from '@cosmew/contracts';
import {Conversation} from '@cosmew/core';
import {AccountManager, ProviderRegistry} from '@cosmew/models';
import {
  SqliteBackgroundTaskHistory,
  SqliteConversations,
  SqliteSettings,
  openPrivateDatabase,
} from '@cosmew/persistence';
import {LocalCosmewClient} from '@cosmew/sdk';
import {BackgroundTasks} from '../../apps/cli/src/runtime/background-tasks';
import {FilePermissionSettings} from '../../apps/cli/src/permissions/main';
import {sandboxConfigFromSettings} from '../../apps/cli/src/permissions/sandbox-config';
import {memoryVault} from '../fixtures';

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    rmSync(dir, {recursive: true, force: true});
  }
});

function streamingModel(stream: ModelPort['stream']): ModelPort {
  return {
    stream,
    async generate() {
      throw new FutrynError('UNSUPPORTED');
    },
  };
}

describe('Backend hot paths', () => {
  describe('1. TurnRun coalesces consecutive assistant.text journal appends', () => {
    test('1,000 deltas write each fragment once, with one SQLite statement per batch', async () => {
      const dir = makeTempDir('cosmew-hotpath-coalesce-');
      const db = openPrivateDatabase(dir);
      let recordingText = false;
      let statements = 0;
      const query = db.query.bind(db);
      const instrumented = new WeakSet<object>();
      const querySpy = spyOn(db, 'query').mockImplementation(((sql: string) => {
        const statement = query(sql);
        if (/conversation_events|execution_turns/i.test(sql) && !instrumented.has(statement)) {
          instrumented.add(statement);
          for (const method of ['get', 'run'] as const) {
            const execute = statement[method].bind(statement);
            spyOn(statement, method).mockImplementation((...params) => {
              if (recordingText) statements++;
              return execute(...params);
            });
          }
        }
        return statement;
      }) as typeof db.query);
      void executionEventDataSchema.parse; // Zod initializes the method on first access.
      const parseEvent = executionEventDataSchema.parse.bind(executionEventDataSchema);
      let textParses = 0;
      const parse = spyOn(executionEventDataSchema, 'parse').mockImplementation((...args) => {
        if (recordingText) textParses++;
        return parseEvent(...args);
      });
      try {
        const store = new SqliteConversations(db);
        const record = store.recordExecution.bind(store);
        const appends: string[] = [];
        spyOn(store, 'recordExecution').mockImplementation((id, turn, event) => {
          if (event.type !== 'assistant.text') return record(id, turn, event);
          recordingText = true;
          appends.push(event.text);
          try {
            return record(id, turn, event);
          } finally {
            recordingText = false;
          }
        });

        const model = streamingModel(async function* () {
          for (let i = 0; i < 1000; i++) {
            yield {type: 'textDelta', text: `c${i};`};
            if (i % 100 === 99 && i < 999) await Bun.sleep(115);
          }
          yield {
            type: 'completed',
            finishReason: 'stop',
            usage: {inputTokens: 10, outputTokens: 1000, costUSD: null},
          };
        });

        const conv = new Conversation({accountId: crypto.randomUUID(), modelId: 'model-1'}, model, store);
        for await (const _event of conv.send('stream 1000 deltas')) {
          /* drain */
        }
        const expected = Array.from({length: 1000}, (_, i) => `c${i};`).join('');
        const {bytes} = db
          .query(
            `SELECT sum(length(CAST(data AS BLOB))) AS bytes FROM conversation_events
          WHERE json_extract(data,'$.type')='assistant.text'`,
          )
          .get() as {bytes: number};
        expect(appends.length).toBeGreaterThan(1);
        expect(appends.length).toBeLessThanOrEqual(5);
        expect(appends.join('')).toBe(expected);
        expect(bytes).toBe(Buffer.byteLength(expected) + appends.length * 35);
        expect(statements).toBe(appends.length);
        expect(textParses).toBe(0);
        expect(parse.mock.calls.some(([event]) => (event as {type: string}).type === 'model.completed')).toBe(true);
        expect(store.recover(conv.id).messages.find(m => m.role === 'assistant')?.content).toBe(expected);
      } finally {
        parse.mockRestore();
        querySpy.mockRestore();
        db.close();
      }
    });

    test('a burst flushes the journal before accepting more than one 32 Ki code-unit batch', async () => {
      const dir = makeTempDir('cosmew-hotpath-burst-');
      const db = openPrivateDatabase(dir);
      try {
        const store = new SqliteConversations(db);
        const record = spyOn(store, 'recordExecution');
        const fragment = 'answer. '.repeat(512);
        const model = streamingModel(async function* () {
          for (let i = 0; i < 8; i++) yield {type: 'textDelta', text: fragment};
          yield {
            type: 'completed',
            finishReason: 'stop',
            usage: {inputTokens: 5, outputTokens: 3, costUSD: null},
          };
        });
        const conv = new Conversation({accountId: crypto.randomUUID(), modelId: 'model-1'}, model, store);
        let seen = 0;
        for await (const event of conv.send('burst')) {
          if (event.type === 'textDelta' && ++seen === 8) {
            const journaled = record.mock.calls
              .map(([, , item]) => item)
              .filter(item => item.type === 'assistant.text')
              .map(item => item.text)
              .join('');
            expect(journaled).toBe(fragment.repeat(8));
          }
        }
        expect(seen).toBe(8);
        expect(store.get(conv.id)?.messages.at(-1)?.content).toBe(fragment.repeat(8));
      } finally {
        db.close();
      }
    });

    test('crash mid-stream still reconstructs flushed text on recovery', async () => {
      const dir = makeTempDir('cosmew-hotpath-crash-');
      const db = openPrivateDatabase(dir);
      try {
        const store = new SqliteConversations(db);
        const selection = {accountId: crypto.randomUUID(), modelId: 'model-1'};
        const abort = new AbortController();

        let flushedChunks = '';
        const model = streamingModel(async function* (_req, signal): AsyncIterable<ModelEvent> {
          for (let i = 0; i < 20; i++) {
            const chunk = `part-${i} `;
            flushedChunks += chunk;
            yield {type: 'textDelta', text: chunk};
          }
          // Wait past the 250 ms coalescing window so the batch is durably flushed to SQLite.
          await new Promise(resolve => setTimeout(resolve, 280));
          yield {type: 'textDelta', text: 'tail-after-flush'};
          // Simulate abrupt crash by pausing until aborted while leaving a dead-owner turn in SQLite.
          await new Promise<void>((_, reject) => {
            signal?.addEventListener('abort', () => reject(new FutrynError('CANCELLED')), {once: true});
          });
        });

        const conv = new Conversation(selection, model, store);
        const iter = conv.send('crash mid stream', abort.signal)[Symbol.asyncIterator]();
        // Read until we pass the 280 ms sleep and receive 'tail-after-flush'.
        for (;;) {
          const next = await iter.next();
          if (next.done) break;
          if (next.value.type === 'textDelta' && next.value.text === 'tail-after-flush') break;
        }

        // Simulate a dead process owning this turn in SQLite before reopening with a fresh store.
        db.query('UPDATE execution_turns SET owner=?, owner_pid=? WHERE conversation=?').run(
          'dead-process-owner',
          999999,
          conv.id,
        );

        const reopened = new SqliteConversations(db);
        const recovered = reopened.recover(conv.id);
        expect(recovered.turns[0]?.state).toBe('interrupted');
        const assistant = recovered.messages.find(m => m.role === 'assistant');
        expect(assistant?.content).toContain('[incomplete response:');
        expect(assistant?.content).toContain(flushedChunks);

        abort.abort();
        await iter.return?.().catch(() => undefined);
      } finally {
        db.close();
      }
    });

    test('cancellation flushes buffered deltas before interrupting the turn', async () => {
      const dir = makeTempDir('cosmew-hotpath-cancel-');
      const db = openPrivateDatabase(dir);
      try {
        const store = new SqliteConversations(db);
        const selection = {accountId: crypto.randomUUID(), modelId: 'model-1'};
        const abort = new AbortController();

        const model = streamingModel(async function* (_req, signal): AsyncIterable<ModelEvent> {
          for (let i = 0; i < 30; i++) {
            yield {type: 'textDelta', text: `k${i}-`};
          }
          // Abort immediately within the 250 ms window while deltas are still buffered.
          abort.abort();
          if (signal?.aborted) throw new FutrynError('CANCELLED');
        });

        const conv = new Conversation(selection, model, store);
        let caught: unknown;
        try {
          for await (const _event of conv.send('cancel quickly', abort.signal)) {
            /* drain */
          }
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(FutrynError);
        expect((caught as FutrynError).code).toBe('CANCELLED');

        const expected = Array.from({length: 30}, (_, i) => `k${i}-`).join('');
        const recovered = store.recover(conv.id);
        const assistant = recovered.messages.find(m => m.role === 'assistant');
        expect(assistant?.content).toContain(expected);
      } finally {
        db.close();
      }
    });

    test('buffered text flushes before tool dispatch preserves journal event ordering', async () => {
      const dir = makeTempDir('cosmew-hotpath-tool-order-');
      const db = openPrivateDatabase(dir);
      try {
        const store = new SqliteConversations(db);
        const selection = {accountId: crypto.randomUUID(), modelId: 'model-1'};
        let round = 0;

        const tools: ToolPort = {
          descriptors: () => [
            {
              name: 'read',
              description: 'Read a file',
              capability: 'fs.read',
              parallel: true,
              inputSchema: {type: 'object', properties: {path: {type: 'string'}}},
            },
          ],
          async invoke(call) {
            return {callId: call.id, name: call.name, status: 'ok', content: 'file contents'};
          },
        };

        const model = streamingModel(async function* (): AsyncIterable<ModelEvent> {
          round++;
          if (round === 1) {
            yield {type: 'textDelta', text: 'checking file '};
            yield {type: 'textDelta', text: 'now...'};
            yield {type: 'toolCallComplete', call: {id: 'call-1', name: 'read', input: {path: 'a.txt'}}};
            yield {
              type: 'completed',
              finishReason: 'tool-calls',
              usage: {inputTokens: 10, outputTokens: 10, costUSD: null},
            };
          } else {
            yield {type: 'textDelta', text: 'done.'};
            yield {
              type: 'completed',
              finishReason: 'stop',
              usage: {inputTokens: 20, outputTokens: 5, costUSD: null},
            };
          }
        });

        const conv = new Conversation(selection, model, store, undefined, tools);
        for await (const _event of conv.send('read a.txt')) {
          /* drain */
        }

        const recovered = store.recover(conv.id);
        const types = recovered.turns[0]!.events.map(e => e.data.type);
        const firstTextIdx = types.indexOf('assistant.text');
        const toolCallIdx = types.indexOf('tool.call');
        expect(firstTextIdx).toBeGreaterThan(-1);
        expect(toolCallIdx).toBeGreaterThan(firstTextIdx);
      } finally {
        db.close();
      }
    });
  });

  describe('2. SqliteConversations caches reconstructed sessions and invalidates on write', () => {
    test('repeated get() / recover() calls without new events perform zero journal reads, and reflect appends immediately', () => {
      const dir = makeTempDir('cosmew-hotpath-session-cache-');
      const db = openPrivateDatabase(dir);
      try {
        const store = new SqliteConversations(db);
        const selection = {accountId: crypto.randomUUID(), modelId: 'model-1'};
        const accountId = selection.accountId;
        const id = store.create(selection);
        const turnId = crypto.randomUUID();
        const rev = store.beginExecution(
          id,
          {role: 'user', content: 'hello'},
          {
            requestId: turnId,
            accountId,
            modelId: 'model-1',
            startedAt: new Date().toISOString(),
            finishedAt: null,
            outcome: 'pending',
            usage: null,
            context: null,
          },
        );
        const stepId = crypto.randomUUID();
        store.recordExecution(id, turnId, {type: 'model.requested', stepId, protocol: 2});
        store.recordExecution(id, turnId, {type: 'assistant.text', text: 'world'});
        store.recordExecution(id, turnId, {type: 'model.completed', stepId});
        store.recordExecution(id, turnId, {
          type: 'model.finished',
          stepId,
          outcome: 'completed',
          inputTokens: 5,
          outputTokens: 5,
        });
        store.complete(id, rev, {role: 'assistant', content: 'world'});

        // Warm the session and recovery caches.
        const initial = store.get(id);
        expect(initial?.recovery?.messages.map(m => m.content)).toEqual(['hello', 'world']);

        const querySpy = spyOn(db, 'query');
        for (let i = 0; i < 20; i++) {
          const hit = store.get(id);
          expect(hit?.recovery?.messages.length).toBe(2);
          const rec = store.recover(id);
          expect(rec.messages.length).toBe(2);
        }
        const journalQueries = querySpy.mock.calls.filter(([sql]) =>
          /conversation_events|execution_turns/.test(String(sql)),
        );
        expect(journalQueries.length).toBe(0);

        // Append a new turn and verify the next get() immediately reflects it without stale data.
        const turnId2 = crypto.randomUUID();
        const rev2 = store.beginExecution(
          id,
          {role: 'user', content: 'second'},
          {
            requestId: turnId2,
            accountId,
            modelId: 'model-1',
            startedAt: new Date().toISOString(),
            finishedAt: null,
            outcome: 'pending',
            usage: null,
            context: null,
          },
        );
        const stepId2 = crypto.randomUUID();
        store.recordExecution(id, turnId2, {type: 'model.requested', stepId: stepId2, protocol: 2});
        store.recordExecution(id, turnId2, {type: 'assistant.text', text: 'reply-2'});
        store.recordExecution(id, turnId2, {type: 'model.completed', stepId: stepId2});
        store.complete(id, rev2, {role: 'assistant', content: 'reply-2'});

        const updated = store.get(id);
        expect(updated?.recovery?.messages.map(m => m.content)).toEqual(['hello', 'world', 'second', 'reply-2']);

        // Compaction snapshot invalidation.
        store.saveContextSnapshot(id, {
          version: 1,
          throughRevision: 2,
          sourceHash: 'abc123',
          createdAt: new Date().toISOString(),
          strategy: 'model',
          summary: 'compacted summary',
          retainedUserRequests: ['second'],
        });
        expect(store.get(id)?.recovery?.compaction?.summary).toBe('compacted summary');

        // Session switch returns distinct session data.
        const id2 = store.create(selection);
        store.append(id2, {role: 'user', content: 'other session'}, 'committed');
        expect(store.get(id2)?.messages.map(m => m.content)).toEqual(['other session']);
      } finally {
        db.close();
      }
    });
  });

  describe('3. Underlying stores cache background task history and subagent listings by DB revision', () => {
    test('repeated history/subagent reads avoid SQLite queries, and direct writes or live transitions reflect immediately', () => {
      const dir = makeTempDir('cosmew-hotpath-bg-');
      const db = openPrivateDatabase(dir);
      try {
        const store = new SqliteConversations(db);
        const history = new SqliteBackgroundTaskHistory(db, text => text);
        const selection = {accountId: crypto.randomUUID(), modelId: 'model-1'};
        const sessionId = store.create(selection);

        history.save(sessionId, {
          id: 'shell-hist-1',
          kind: 'shell',
          description: 'npm test',
          status: 'done',
          exitCode: 0,
          startedAt: new Date().toISOString(),
          outputTail: 'ok',
        });

        let liveStatus: 'running' | 'done' = 'running';
        const runtime: CommandRuntime = {
          id: 'fixture',
          label: 'fixture',
          availability: () => ({ok: true}),
          async run() {
            throw new FutrynError('UNSUPPORTED');
          },
          backgroundTasks: () => [
            {
              id: 'shell-live-1',
              kind: 'shell',
              description: 'dev server',
              status: liveStatus,
              startedAt: new Date().toISOString(),
              outputTail: liveStatus === 'running' ? 'listening' : 'stopped',
            },
          ],
        };
        const tasks = new BackgroundTasks({
          runtime: () => runtime,
          history,
          currentSession: () => sessionId,
          redact: text => text,
          deliver: () => 'queued',
        });

        // Warm caches for both stores.
        expect(tasks.list(sessionId).map(t => t.id)).toEqual(['shell-hist-1']);
        expect(store.listSubagentSessions(sessionId)).toEqual([]);

        const querySpy = spyOn(db, 'query');
        for (let i = 0; i < 20; i++) {
          expect(tasks.list(sessionId).length).toBe(1);
          expect(store.listSubagentSessions(sessionId).length).toBe(0);
        }
        const tableQueries = querySpy.mock.calls.filter(([sql]) =>
          /background_task_history|subagent_sessions/.test(String(sql)),
        );
        expect(tableQueries.length).toBe(0);

        // Direct write to SqliteBackgroundTaskHistory (outside BackgroundTasks.accept) invalidates immediately.
        history.save(sessionId, {
          id: 'shell-hist-2',
          kind: 'shell',
          description: 'bun run build',
          status: 'done',
          exitCode: 0,
          startedAt: new Date().toISOString(),
          outputTail: 'built',
        });
        expect(tasks.list(sessionId).map(t => t.id)).toContain('shell-hist-2');

        // Direct write to subagent_sessions invalidates listSubagentSessions/getSubagentSession immediately.
        const childId = store.create(selection);
        store.saveSubagentSession({
          id: childId,
          parentConversationId: sessionId,
          parentTurnId: null,
          callId: 'call-1',
          depth: 1,
          agentType: 'explore',
          description: 'search files',
          prompt: 'search',
          selection,
          forkContext: false,
          background: false,
          status: 'completed',
          createdAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
        });
        expect(store.listSubagentSessions(sessionId).map(s => s.id)).toEqual([childId]);

        querySpy.mockClear();
        for (let i = 0; i < 10; i++) {
          expect(store.listSubagentSessions(sessionId)[0]?.status).toBe('completed');
          expect(store.getSubagentSession(childId)?.status).toBe('completed');
        }
        const cachedSubagentQueries = querySpy.mock.calls.filter(([sql]) => /subagent_sessions/.test(String(sql)));
        expect(cachedSubagentQueries.length).toBe(0);

        // CosmewClient reflects direct port state transitions without waiting for UI events.
        const liveSteps: SubagentSummaryView['steps'] = [{kind: 'text', text: 'step-1'}];
        const settingsState = emptySettings();
        const client = new LocalCosmewClient({
          workspace: '/tmp/ws',
          settings: {read: () => settingsState, update: fn => fn(settingsState)},
          listProviders: () => [],
          listProviderPresets: () => [],
          addProvider: () => {
            throw new FutrynError('UNSUPPORTED');
          },
          removeProvider: () => {},
          listIntegrations: () => [],
          listAccounts: () => [],
          getAccount: () => {
            throw new FutrynError('NOT_FOUND');
          },
          addAccount: async () => {
            throw new FutrynError('UNSUPPORTED');
          },
          reauthenticateAccount: async () => {
            throw new FutrynError('UNSUPPORTED');
          },
          useAccount: () => {
            throw new FutrynError('UNSUPPORTED');
          },
          renameAccount: () => {
            throw new FutrynError('UNSUPPORTED');
          },
          logoutAccount: async () => {},
          validateAccount: async () => ({models: 0, validation: 'catalog'}),
          discoverModels: async () => ({models: [], stale: false}),
          cachedModels: () => [],
          addManualModel: () => {
            throw new FutrynError('UNSUPPORTED');
          },
          selectModel: () => {
            throw new FutrynError('UNSUPPORTED');
          },
          resolveSelection: () => null,
          listSessions: () => [],
          getSession: () => undefined,
          startSession: () => ({id: sessionId, selection, messages: []}),
          resumeSession: () => ({id: sessionId, selection, messages: []}),
          deleteSession: () => true,
          async *sendTurn() {},
          loadCustomThemes: () => ({themes: [], errors: []}),
          saveCustomTheme: m => m,
          removeCustomTheme: () => false,
          listWorkspaceFiles: () => [],
          getWorkspaceDiff: () => ({
            workspace: '/tmp/ws',
            gitAvailable: false,
            state: 'error',
            message: '',
            files: [],
            totalAdditions: 0,
            totalDeletions: 0,
          }),
          sanitizeText: t => t,
          backgroundTasks: () => runtime.backgroundTasks!(),
          subagents: () => [
            {
              id: childId,
              parentConversationId: sessionId,
              parentTurnId: null,
              callId: 'call-1',
              depth: 1,
              agentType: 'explore',
              description: 'foreground child',
              selection,
              forkContext: false,
              status: 'running',
              background: false,
              toolCount: 0,
              usage: null,
              createdAt: new Date().toISOString(),
              finishedAt: null,
              steps: liveSteps,
              summary: '',
            },
          ],
        });
        client.setToolsEnabled(true);
        client.createSession();

        expect(client.backgroundTasks()[0]?.status).toBe('running');
        liveStatus = 'done';
        expect(client.backgroundTasks()[0]?.status).toBe('done');

        expect(client.subagents()[0]?.steps).toHaveLength(1);
        liveSteps.push({kind: 'text', text: 'step-2'});
        expect(client.subagents()[0]?.steps).toHaveLength(2);
      } finally {
        db.close();
      }
    });
  });

  describe('4. sandboxConfigFromSettings memoizes realpathSync per settings snapshot', () => {
    test('unchanged settings snapshot never re-runs realpathSync, and rule changes invalidate', () => {
      const workspace = makeTempDir('cosmew-hotpath-ws-');
      const stateDir = makeTempDir('cosmew-hotpath-state-');
      const extraDir = makeTempDir('cosmew-hotpath-extra-');
      const db = openPrivateDatabase(stateDir);
      try {
        const store = new SqliteSettings(db);
        const permSettings = new FilePermissionSettings({
          workspace,
          stateDirectory: stateDir,
          store,
          home: stateDir,
        });
        permSettings.addRule('local', 'deny', 'Read(.env)');
        permSettings.addRule('local', 'deny', 'Edit(secrets/**)');
        permSettings.addAdditionalDirectory(extraDir);

        // Prime once so realpathSync runs for the initial snapshot.
        const first = sandboxConfigFromSettings(permSettings.snapshot(), 'default', workspace, stateDir);
        expect(first.denyRead?.length).toBeGreaterThan(0);
        expect(first.denyWrite?.length).toBeGreaterThan(0);
        expect(first.additionalDirectories?.length).toBe(1);

        const realpathSpy = spyOn(realpathSync, 'native');
        for (const mode of ['default', 'acceptEdits', 'plan', 'default'] as const) {
          const cfg = sandboxConfigFromSettings(permSettings.snapshot(), mode, workspace, stateDir);
          expect(cfg.permissionMode).toBe(mode);
          expect(cfg.denyRead).toEqual(first.denyRead);
        }
        expect(realpathSpy.mock.calls.length).toBe(0);

        // Changing a rule creates a new snapshot and recomputes denyRead.
        permSettings.addRule('local', 'deny', 'Read(private.key)');
        const updated = sandboxConfigFromSettings(permSettings.snapshot(), 'default', workspace, stateDir);
        expect(updated.denyRead?.some(p => p.endsWith('/private.key'))).toBe(true);
        realpathSpy.mockRestore();
      } finally {
        db.close();
      }
    });
  });

  describe('5. SqliteSettings, AccountManager and ProviderRegistry cache parsed lists invalidated on write', () => {
    test('repeated list()/get() calls avoid re-reading/re-parsing settings and invalidate on write', async () => {
      const dir = makeTempDir('cosmew-hotpath-models-');
      const db = openPrivateDatabase(dir);
      try {
        const settings = new SqliteSettings(db);
        const registry = new ProviderRegistry(settings);
        const vault = memoryVault();
        const accounts = new AccountManager(settings, vault);

        registry.add({
          id: 'test-prov',
          name: 'Test Provider',
          protocol: 'chat',
          baseURL: 'https://example.com/v1',
          auth: 'api-key',
          catalog: 'openai',
          metadataVersion: 1,
          timeoutMs: 60000,
        });
        const acc = await accounts.add('test-prov', 'primary', {kind: 'keyring', key: crypto.randomUUID()}, 'secret-1');

        // Warm caches.
        expect(registry.get('test-prov').name).toBe('Test Provider');
        expect(accounts.get(acc.id).alias).toBe('primary');

        const readSpy = spyOn(settings, 'read');
        const querySpy = spyOn(db, 'query');

        for (let i = 0; i < 50; i++) {
          expect(accounts.list().length).toBe(1);
          expect(accounts.get(acc.id).alias).toBe('primary');
          expect(accounts.get('primary').id).toBe(acc.id);
          expect(registry.list().length).toBe(1);
          expect(registry.get('test-prov').id).toBe('test-prov');
        }
        expect(readSpy.mock.calls.length).toBe(0);
        const settingsTableReads = querySpy.mock.calls.filter(([sql]) => /FROM settings\b/.test(String(sql)));
        expect(settingsTableReads.length).toBe(0);

        // Mutations invalidate immediately.
        accounts.rename(acc.id, 'renamed');
        expect(accounts.get('renamed').id).toBe(acc.id);

        registry.add({
          id: 'test-prov-2',
          name: 'Second Provider',
          protocol: 'chat',
          baseURL: 'https://example.org/v1',
          auth: 'none',
          catalog: 'openai',
          metadataVersion: 1,
          timeoutMs: 60000,
        });
        expect(registry.list().map(p => p.id)).toEqual(['test-prov', 'test-prov-2']);

        // Direct store.update outside AccountManager/ProviderRegistry also invalidates via cacheKey.
        settings.update(s => {
          s.accounts[0]!.defaultModel = 'gpt-test';
        });
        expect(accounts.get(acc.id).defaultModel).toBe('gpt-test');
      } finally {
        db.close();
      }
    });
  });
});

test('repeated final usage is observed once and changed completion usage is retained', async () => {
  const dir = makeTempDir('cosmew-hotpath-usage-');
  const db = openPrivateDatabase(dir);
  try {
    const store = new SqliteConversations(db);
    const observe = spyOn(store, 'observeTurn');
    const selection = {accountId: crypto.randomUUID(), modelId: 'model-1'};
    for (const finalTokens of [3, 4]) {
      const usage = {inputTokens: 5, outputTokens: 3, costUSD: null};
      const model = streamingModel(async function* () {
        yield {type: 'textDelta', text: 'answer'};
        yield {type: 'usage', usage};
        yield {type: 'completed', finishReason: 'stop', usage: {...usage, outputTokens: finalTokens}};
      });
      const events: ModelEvent[] = [];
      const conv = new Conversation(selection, model, store);
      observe.mockClear();
      for await (const event of conv.send('report usage')) events.push(event);
      expect(observe).toHaveBeenCalledTimes(finalTokens === 3 ? 1 : 2);
      expect(events.find(event => event.type === 'usage')).toMatchObject({
        usage: {outputTokens: 3, breakdown: [{sessionId: conv.id}]},
      });
      expect(events.at(-1)).toMatchObject({type: 'completed', usage: {outputTokens: finalTokens}});
      expect(store.get(conv.id)?.turns?.at(-1)?.usage?.outputTokens).toBe(finalTokens);
    }
  } finally {
    db.close();
  }
});
