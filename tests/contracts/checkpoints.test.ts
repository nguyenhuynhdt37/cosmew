import {expect, test} from 'bun:test';
import {mkdtempSync, writeFileSync, readFileSync, realpathSync, rmSync, existsSync, mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {memoryVault} from '../fixtures';
import {providerSchema, type CheckpointFile} from '@cosmew/contracts';
import {CheckpointStore} from '@cosmew/persistence';
import {NativeCommandRuntime} from '@cosmew/tools';
import {
  CosmewIpcHost,
  RemoteCosmewClient,
  type FutrynClient,
  type RemoteBackendMessage,
  type RemoteClientMessage,
} from '@cosmew/sdk';

async function harness(hook?: string, format?: 'allow' | 'ask') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'fyn-checkpoint-')));
  if (hook) {
    mkdirSync(join(root, 'state'), {mode: 0o700});
    writeFileSync(
      join(root, 'state', 'settings.json'),
      JSON.stringify({hooks: {UserPromptSubmit: [{hooks: [{type: 'command', command: hook}]}]}}),
    );
  }
  if (format) {
    const state = join(root, 'state');
    const script = join(root, 'fixture-formatter.ts');
    mkdirSync(state, {mode: 0o700, recursive: true});
    writeFileSync(script, 'process.stdout.write((await Bun.stdin.text()).toUpperCase())');
    writeFileSync(
      join(state, 'config.toml'),
      ['[formatter.fixture]', `command = ${JSON.stringify([process.execPath, script])}`, 'extensions = [".txt"]'].join(
        '\n',
      ),
    );
  }
  let nextPatch: string | undefined;
  let summarize: ((body: Record<string, unknown>) => 'ok' | 'fail') | undefined;
  const summaries: Record<string, unknown>[] = [];
  const fetchFixture = (async (_url: unknown, init?: RequestInit) => {
    if (!init?.body) return Response.json({data: [{id: 'fixture-model'}]});
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    const isSummary = JSON.stringify(body).includes('CONTEXT CHECKPOINT.');
    let summaryResult: 'ok' | 'fail' = 'ok';
    if (isSummary) {
      summaries.push(body);
      summaryResult = summarize?.(body) ?? 'ok';
    }
    const patch = nextPatch;
    nextPatch = undefined;
    const delta = patch
      ? {
          tool_calls: [
            {
              index: 0,
              id: crypto.randomUUID(),
              type: 'function',
              function: {name: 'apply_patch', arguments: JSON.stringify({patch})},
            },
          ],
        }
      : {content: isSummary ? 'Checkpoint suffix handoff' : 'Done'};
    const chunks = [
      {id: 'fixture', model: 'fixture-model', choices: [{index: 0, delta, finish_reason: null}]},
      {
        id: 'fixture',
        model: 'fixture-model',
        choices: [
          {
            index: 0,
            delta: {},
            finish_reason: isSummary && summaryResult === 'fail' ? 'length' : patch ? 'tool_calls' : 'stop',
          },
        ],
        usage: {prompt_tokens: 10, completion_tokens: 2, total_tokens: 12},
      },
    ];
    return new Response(chunks.map(c => 'data: ' + JSON.stringify(c) + '\n\n').join('') + 'data: [DONE]\n\n', {
      headers: {'content-type': 'text/event-stream'},
    });
  }) as typeof fetch;
  const app = startup(join(root, 'state'), {
    vault: memoryVault(),
    fetch: fetchFixture,
    skillsHome: root,
    memoriesHome: root,
    ...(format
      ? {
          commands: (workspaceRoot: string, stateDirectory: string) =>
            new NativeCommandRuntime({workspaceRoot, stateDirectory}),
          permissions: {allow: format === 'allow' ? [`Bash(${process.execPath}:*)`] : []},
        }
      : {}),
  });
  app.registry.add(
    providerSchema.parse({
      id: 'fixture',
      name: 'fixture',
      protocol: 'chat',
      baseURL: 'https://fixture.example/v1',
      auth: 'none',
      catalog: 'openai',
      metadataVersion: 1,
    }),
  );
  await app.accounts.add('fixture', 'main', {kind: 'none'});
  const client = app.createFutrynClient(root);
  await client.discoverModels();
  client.selectModel('fixture-model');
  client.setToolsEnabled(true);
  client.setPermissionMode('acceptEdits');
  let backendClosed = false;
  const closeBackend = async () => {
    if (backendClosed) return;
    await app.shutdownCommands();
    app.db.close();
    backendClosed = true;
  };
  return {
    root,
    app,
    client,
    summaries,
    onSummary(handler: (body: Record<string, unknown>) => 'ok' | 'fail') {
      summarize = handler;
    },
    async send(text: string, patch?: string) {
      nextPatch = patch;
      for await (const _event of client.sendMessage(text)) {
        /* consume */
      }
    },
    closeBackend,
    async cleanup() {
      await closeBackend();
      rmSync(root, {recursive: true, force: true});
    },
  };
}
async function withRemote<T>(client: FutrynClient, run: (remote: RemoteCosmewClient) => Promise<T>): Promise<T> {
  const toHost = new Set<(message: RemoteClientMessage) => void>();
  const toClient = new Set<(message: RemoteBackendMessage) => void>();
  const host = new CosmewIpcHost(client, {
    send: message => toClient.forEach(listener => listener(message)),
    onMessage(listener) {
      toHost.add(listener);
      return () => toHost.delete(listener);
    },
  });
  try {
    const remote = await RemoteCosmewClient.connect({
      send: message => toHost.forEach(listener => listener(message)),
      onMessage(listener) {
        toClient.add(listener);
        return () => toClient.delete(listener);
      },
      onExit: () => () => {},
      close: () => toClient.clear(),
    });
    return await run(remote);
  } finally {
    await host.dispose();
  }
}

const update = (before: string, after: string) =>
  `*** Begin Patch\n*** Update File: note.txt\n@@\n-${before}\n+${after}\n*** End Patch`;

test('durable checkpoints restore cumulative file changes and fork conversation without changing old evidence', async () => {
  const h = await harness();
  try {
    writeFileSync(join(h.root, 'note.txt'), 'original\n');
    await h.send('first edit', update('original', 'first'));
    await h.send('second edit', update('first', 'second'));
    expect(readFileSync(join(h.root, 'note.txt'), 'utf8')).toBe('second\n');
    const [checkpoint] = h.client.checkpoints();
    expect(checkpoint!.text).toBe('first edit');
    expect(checkpoint!.promptId).toBe(checkpoint!.id);
    expect(checkpoint!.fileChanges).toEqual([{path: 'note.txt', additions: 1, deletions: 1}]);
    const old = h.client.activeSession()!.id;
    const evidence = JSON.stringify(h.app.conversations.get(old));
    const persistent = new CheckpointStore(h.app.db);
    expect(persistent.list(old, h.root)).toHaveLength(2);
    const outcome = await h.client.rewind({checkpointId: checkpoint!.id, scope: 'both'});
    expect(outcome.restored).toBe(true);
    expect(readFileSync(join(h.root, 'note.txt'), 'utf8')).toBe('original\n');
    expect(h.client.activeSession()!.id).not.toBe(old);
    expect(JSON.stringify(h.app.conversations.get(old))).toBe(evidence);
    expect(h.client.activeSession()!.messages.at(-1)!.content).toContain('Rewound conversation');
    expect(h.app.db.query('SELECT * FROM rewind_events').all()).toHaveLength(1);
  } finally {
    await h.cleanup();
  }
});

test('restore refuses changed files and permission mode, then restores added files only after permission', async () => {
  const h = await harness();
  try {
    await h.send('create note', '*** Begin Patch\n*** Add File: note.txt\n+created\n*** End Patch');
    const checkpoint = h.client.checkpoints()[0]!;
    writeFileSync(join(h.root, 'note.txt'), 'manual edit\n');
    expect((await h.client.rewind({checkpointId: checkpoint.id, scope: 'code'})).code).toBe('CHECKPOINT_CONFLICT');
    expect(readFileSync(join(h.root, 'note.txt'), 'utf8')).toBe('manual edit\n');
    writeFileSync(join(h.root, 'note.txt'), 'created\n');
    h.client.setPermissionMode('plan');
    expect((await h.client.rewind({checkpointId: checkpoint.id, scope: 'code'})).restored).toBe(false);
    expect(existsSync(join(h.root, 'note.txt'))).toBe(true);
    h.client.setPermissionMode('acceptEdits');
    expect((await h.client.rewind({checkpointId: checkpoint.id, scope: 'code'})).restored).toBe(true);
    expect(existsSync(join(h.root, 'note.txt'))).toBe(false);
  } finally {
    await h.cleanup();
  }
});

test('approved secret-file patches omit preimages and receipts and refuse file rewind', async () => {
  const h = await harness();
  try {
    const file = join(h.root, '.env');
    const secret = 'DB_PASSWORD=hunter2-unique';
    writeFileSync(file, secret + '\n');
    h.client.setPromptsAvailable(true);
    const previews: (string | undefined)[] = [];
    const stop = h.client.onInteractionEvent(event => {
      if (event.type !== 'permission.requested') return;
      previews.push(event.request.diffPreview);
      h.client.resolvePermission(event.request.approvalId, event.request.scopeHash, 'once');
    });
    try {
      await h.send('Add a feature flag', '*** Begin Patch\n*** Update File: .env\n@@\n+FEATURE=on\n*** End Patch');
      expect(readFileSync(file, 'utf8')).toContain('FEATURE=on');
      expect(previews).toHaveLength(1);
      expect(JSON.stringify(previews)).not.toContain(secret);
      const rows = h.app.db.query('SELECT * FROM turn_checkpoints').all();
      expect(rows).toHaveLength(1);
      expect(JSON.stringify(rows)).not.toContain(secret);
      const journal = h.app.db.query('SELECT * FROM conversation_events').all();
      expect(JSON.stringify(journal)).toContain('diffsOmitted');
      expect(JSON.stringify(journal)).not.toContain(secret);
      const checkpoint = h.client.checkpoints()[0]!;
      expect(await h.client.undoLast()).toMatchObject({
        restored: false,
        code: 'FILES_UNAVAILABLE',
        message: expect.stringContaining('Secret files cannot be restored'),
      });
      const outcome = await h.client.rewind({checkpointId: checkpoint.id, scope: 'code'});
      expect(outcome).toMatchObject({restored: false, code: 'SECRET_FILE_NOT_RESTORABLE'});
      expect(outcome.message).toContain('.env');
      expect(readFileSync(file, 'utf8')).toContain('FEATURE=on');
      expect(await h.client.rewind({checkpointId: checkpoint.id, scope: 'conversation'})).toMatchObject({
        restored: true,
      });
    } finally {
      stop();
    }
  } finally {
    await h.cleanup();
  }
});

test('checkpoint storage rejects secret preimages and cannot expose foreign workspace checkpoints', async () => {
  const h = await harness();
  try {
    await h.send('no change');
    const checkpoint = h.client.checkpoints()[0]!;
    const store = new CheckpointStore(h.app.db, s => s.replaceAll('secret\nvalue', '[redacted]'));
    const change: CheckpointFile = {
      path: 'note.txt',
      before: 'secret\nvalue',
      beforeMode: 0o644,
      afterHash: null,
      afterMode: null,
      additions: 0,
      deletions: 2,
    };
    store.capture(checkpoint.id, [change]);
    expect(store.get(checkpoint.id)!.restorable).toBe(false);
    expect(JSON.stringify(h.app.db.query('SELECT data FROM turn_checkpoints').all())).not.toContain('secret');
    expect(() => store.restoration(checkpoint.id, checkpoint.sessionId, join(h.root, 'foreign'))).toThrow();
    mkdirSync(join(h.root, 'foreign'));
    const foreign = h.app.createFutrynClient(join(h.root, 'foreign'));
    expect(() => foreign.resumeSession(checkpoint.sessionId)).toThrow();
    expect(foreign.activeSession()).toBeNull();
    expect(foreign.checkpoints()).toEqual([]);
    await expect(foreign.rewind({checkpointId: checkpoint.id, scope: 'conversation'})).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  } finally {
    await h.cleanup();
  }
});

test('restore requires permission outside roots and protects git/state even for persisted snapshots', async () => {
  const h = await harness();
  try {
    await h.send('boundary checkpoint');
    h.client.setPromptsAvailable(false); // An external restore cannot auto-write in acceptEdits.
    const checkpoint = h.client.checkpoints()[0]!;
    const store = new CheckpointStore(h.app.db);
    for (const path of ['../escape.txt', '.git/HEAD', 'state/private.txt']) {
      const boundaryId = store.begin(checkpoint.sessionId, h.root, 'boundary', []);
      store.capture(boundaryId, [
        {path, before: 'forbidden\n', beforeMode: 0o644, afterHash: null, afterMode: null, additions: 0, deletions: 1},
      ]);
      expect((await h.client.rewind({checkpointId: boundaryId, scope: 'code'})).restored).toBe(false);
    }
    expect(existsSync(join(h.root, '.git/HEAD'))).toBe(false);
    expect(existsSync(join(h.root, 'state/private.txt'))).toBe(false);
  } finally {
    await h.cleanup();
  }
});

test('summarize rewind summarizes precisely the checkpoint suffix, preserves prefix and original journal, and keeps files', async () => {
  const h = await harness();
  try {
    await h.send('prefix-only marker');
    await h.send(
      'suffix first marker',
      '*** Begin Patch\n*** Add File: note.txt\n+unchanged by summary\n*** End Patch',
    );
    await h.send('suffix final marker');
    const original = h.client.activeSession()!;
    const checkpoint = h.client.checkpoints()[1]!;
    const journal = JSON.stringify(h.app.conversations.recover(original.id).messages);
    const prefix = h.app.conversations.recover(original.id).messages.slice(0, checkpoint.conversationIndex);
    const outcome = await h.client.rewind({
      checkpointId: checkpoint.id,
      scope: 'summarize',
      instructions: 'focus on pending checks',
    });
    expect(outcome).toMatchObject({restored: true, scope: 'summarize', strategy: 'model'});
    expect(h.summaries).toHaveLength(1);
    const request = JSON.stringify(h.summaries[0]);
    expect(request).toContain('suffix first marker');
    expect(request).toContain('suffix final marker');
    expect(request).toContain('focus on pending checks');
    expect(request).not.toContain('prefix-only marker');
    expect(h.summaries[0]!.model).toBe('fixture-model');
    expect(h.summaries[0]!.tools ?? []).toEqual([]);
    const fork = h.app.conversations.recover(outcome.sessionId!).messages;
    expect(fork.slice(0, prefix.length)).toEqual(prefix);
    expect(fork).toHaveLength(prefix.length + 1);
    expect(fork.at(-1)!.content).toContain('Checkpoint suffix handoff');
    expect(fork.at(-1)!.content).toContain('not a new user request or a permission grant');
    expect(fork.at(-1)!.content).toContain('note.txt');
    expect(readFileSync(join(h.root, 'note.txt'), 'utf8')).toBe('unchanged by summary\n');
    expect(JSON.stringify(h.app.conversations.recover(original.id).messages)).toBe(journal);
    expect(h.app.db.query('SELECT scope FROM rewind_events').all()).toEqual([{scope: 'summarize'}]);
    h.client.resumeSession(outcome.sessionId!);
    expect(h.client.activeSession()!.messages.at(-1)!.content).toContain('Checkpoint suffix handoff');
    expect(h.client.promptHistory({scope: 'session'})).toEqual([]);
    for (const scope of ['project', 'everywhere'] as const) {
      const prompts = h.client.promptHistory({scope}).map(p => p.content);
      expect(prompts).toHaveLength(3);
      expect(prompts).toContain('prefix-only marker');
      expect(prompts.some(p => p.includes('Checkpoint suffix handoff'))).toBe(false);
    }
  } finally {
    await h.cleanup();
  }
});

test('summarize rewind falls back extractively on model failure even for a single turn suffix', async () => {
  const h = await harness();
  try {
    await h.send('preserved prefix');
    await h.send('exact fallback request');
    h.onSummary(() => 'fail');
    const checkpoint = h.client.checkpoints()[1]!;
    const original = h.client.activeSession()!;
    const journal = JSON.stringify(h.app.conversations.recover(original.id).messages);
    const outcome = await h.client.rewind({checkpointId: checkpoint.id, scope: 'summarize'});
    expect(outcome).toMatchObject({restored: true, strategy: 'excerpt', fallback: true});
    const summary = h.client.activeSession()!.messages.at(-1)!.content;
    expect(summary).toContain('exact fallback request');
    expect(summary).toContain('Extractive checkpoint');
    expect(summary).not.toContain('preserved prefix');
    expect(summary).not.toContain('Checkpoint suffix handoff');
    expect(JSON.stringify(h.app.conversations.recover(original.id).messages)).toBe(journal);
    const usage = h.app.conversations.get(original.id)!.turns!.at(-1)!.usage!;
    expect(usage.inputTokens).toBe(20); // The last turn plus the failed summary, each once.
    expect(usage.breakdown?.find(b => b.inputTokens === 20)).toMatchObject({
      providerId: 'fixture',
      modelId: 'fixture-model',
      sessionId: original.id,
    });
  } finally {
    await h.cleanup();
  }
});

test('cancelling summarize rewind during the model call changes no sessions, checkpoints, usage or journal', async () => {
  const h = await harness();
  try {
    await h.send('cancel this suffix');
    const original = h.client.activeSession()!;
    const before = JSON.stringify(h.app.conversations.get(original.id));
    const sessions = h.client.listSessions();
    const checkpoints = h.client.checkpoints();
    const controller = new AbortController();
    h.onSummary(() => {
      controller.abort();
      return 'ok';
    });
    await expect(
      h.client.rewind({checkpointId: checkpoints[0]!.id, scope: 'summarize'}, controller.signal),
    ).rejects.toThrow();
    expect(h.summaries).toHaveLength(1);
    expect(h.client.activeSession()!.id).toBe(original.id);
    expect(JSON.stringify(h.app.conversations.get(original.id))).toBe(before);
    expect(h.client.listSessions()).toEqual(sessions);
    expect(h.client.checkpoints()).toEqual(checkpoints);
    expect(h.app.db.query('SELECT * FROM rewind_events').all()).toEqual([]);
    await h.send('still usable after abort');
  } finally {
    await h.cleanup();
  }
});

test('one-step undo restores bytes and prompt, and a fresh process can redo it', async () => {
  const h = await harness();
  try {
    const file = join(h.root, 'note.txt');
    writeFileSync(file, 'original\n');
    await h.send('edit my note', update('original', 'changed'));
    const source = h.client.activeSession()!.id;
    const undone = await withRemote(h.client, async remote => {
      const preview = await remote.previewUndo();
      expect(preview).toMatchObject({files: ['note.txt'], canRestoreFiles: true});
      expect(readFileSync(file, 'utf8')).toBe('changed\n');
      expect(remote.activeSession()?.id).toBe(source);
      const outcome = await remote.undoLast(
        {checkpointId: preview!.checkpointId, scope: 'both'},
        new AbortController().signal,
      );
      expect(remote.activeSession()?.id).toBe(outcome.sessionId);
      return outcome;
    });
    expect(undone).toMatchObject({restored: true, draft: 'edit my note'});
    expect(h.client.activeSession()!.messages).toEqual([]);
    expect(readFileSync(file)).toEqual(Buffer.from('original\n'));

    await h.closeBackend();
    const backend = Bun.spawn(
      [
        process.execPath,
        '--eval',
        `
        import {startup} from './apps/cli/src/bootstrap/startup';
        import {memoryVault} from './tests/fixtures';
        const [root, fork] = Bun.argv.slice(-2);
        const app = startup(root + '/state', {vault: memoryVault(), skillsHome: root, memoriesHome: root});
        try {
          const client = app.createFutrynClient(root);
          client.resumeSession(fork);
          client.setToolsEnabled(true);
          client.setPermissionMode('acceptEdits');
          console.log(JSON.stringify({outcome: await client.redo(), session: client.activeSession()}));
        } finally {
          await app.shutdownCommands();
          app.db.close();
        }
      `,
        h.root,
        undone.sessionId!,
      ],
      {stdout: 'pipe', stderr: 'pipe'},
    );
    const [output, errors, exitCode] = await Promise.all([
      new Response(backend.stdout).text(),
      new Response(backend.stderr).text(),
      backend.exited,
    ]);
    expect(exitCode, errors).toBe(0);
    const replay = JSON.parse(output);
    expect(replay).toMatchObject({outcome: {restored: true}, session: {id: source}});
    expect(replay.session.messages[0]).toMatchObject({role: 'user', content: 'edit my note'});
    expect(replay.session.messages.at(-1)).toMatchObject({role: 'assistant', content: 'Done'});
    expect(readFileSync(file)).toEqual(Buffer.from('changed\n'));
  } finally {
    await h.cleanup();
  }
});

test('one-step undo and redo use the formatted checkpoint and preserve the pre-edit bytes', async () => {
  const h = await harness(undefined, 'allow');
  try {
    h.client.setPromptsAvailable(false);
    const file = join(h.root, 'note.txt');
    writeFileSync(file, 'original\n');
    await h.send('apply my edit', update('original', 'changed'));
    expect(readFileSync(file, 'utf8')).toBe('CHANGED\n');
    expect((await h.client.previewUndo())?.canRestoreFiles).toBe(true);
    expect((await h.client.undoLast()).restored).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe('original\n');
    await h.client.redo();
    expect(readFileSync(file, 'utf8')).toBe('CHANGED\n');
  } finally {
    await h.cleanup();
  }
});

test('the headless permission adapter declines formatter prompts and keeps the original patch', async () => {
  const h = await harness(undefined, 'ask');
  try {
    h.client.setPromptsAvailable(false);
    const file = join(h.root, 'note.txt');
    writeFileSync(file, 'original\n');
    await h.send('apply my edit', update('original', 'changed'));
    expect(h.client.listPendingPermissions()).toEqual([]);
    expect(readFileSync(file, 'utf8')).toBe('changed\n');
  } finally {
    await h.cleanup();
  }
});

test('one-step undo and redo traverse two turns in order on the same file', async () => {
  const h = await harness();
  try {
    const file = join(h.root, 'note.txt');
    writeFileSync(file, 'original\n');
    await h.send('first edit', update('original', 'first'));
    await h.send('second edit', update('first', 'second'));
    expect((await h.client.undoLast()).draft).toBe('second edit');
    expect(readFileSync(file, 'utf8')).toBe('first\n');
    expect((await h.client.undoLast()).draft).toBe('first edit');
    expect(readFileSync(file, 'utf8')).toBe('original\n');
    expect((await h.client.redo()).restored).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe('first\n');
    expect((await h.client.redo()).restored).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe('second\n');
    expect((await h.client.redo()).restored).toBe(false);
  } finally {
    await h.cleanup();
  }
});

test('redo refuses drift and denied writes and drops the stack when a turn starts', async () => {
  const h = await harness();
  try {
    const file = join(h.root, 'note.txt');
    writeFileSync(file, 'original\n');
    await h.send('edit', update('original', 'changed'));
    expect((await h.client.undoLast()).restored).toBe(true);
    const fork = h.client.activeSession()!.id;
    h.client.setPermissionMode('plan');
    expect((await h.client.redo()).restored).toBe(false);
    expect(readFileSync(file, 'utf8')).toBe('original\n');
    expect(h.client.activeSession()!.id).toBe(fork);
    h.client.setPermissionMode('acceptEdits');
    writeFileSync(file, 'manual edit\n');
    expect(await h.client.redo()).toMatchObject({restored: false, code: 'FILES_CHANGED'});
    expect(readFileSync(file, 'utf8')).toBe('manual edit\n');
    writeFileSync(file, 'original\n');
    await h.send('new turn');
    expect((await h.client.redo()).restored).toBe(false);
    h.client.resumeSession(fork);
    expect((await h.client.redo()).restored).toBe(false);
  } finally {
    await h.cleanup();
  }
});

test('undo preview offers conversation-only when a changed file has become binary', async () => {
  const h = await harness();
  try {
    const file = join(h.root, 'note.txt');
    writeFileSync(file, 'original\n');
    await h.send('edit', update('original', 'changed'));
    const binary = Buffer.from([0, 255, 1]);
    writeFileSync(file, binary);
    const preview = await h.client.previewUndo();
    expect(preview).toMatchObject({files: ['note.txt'], canRestoreFiles: false});
    expect((await h.client.undoLast()).restored).toBe(false);
    expect((await h.client.undoLast({checkpointId: preview!.checkpointId, scope: 'conversation'})).restored).toBe(true);
    expect(h.client.activeSession()!.messages).toEqual([]);
    expect((await h.client.redo()).restored).toBe(true);
    expect(readFileSync(file)).toEqual(binary);
  } finally {
    await h.cleanup();
  }
});

test('a separate Cosmew file edit invalidates redo even while undone files still match', async () => {
  const h = await harness();
  try {
    const file = join(h.root, 'note.txt');
    writeFileSync(file, 'original\n');
    await h.send('edit the note', update('original', 'changed'));
    expect((await h.client.undoLast()).restored).toBe(true);
    expect((await h.client.createCommandFile('helper.md', 'A separate write')).status).toBe('ok');
    expect(await h.client.redo()).toMatchObject({
      restored: false,
      message: "Can't redo: files changed since the undo.",
    });
    expect(readFileSync(file, 'utf8')).toBe('original\n');
  } finally {
    await h.cleanup();
  }
});

test('a newly completed turn after undo can itself be undone and inherits the earlier history', async () => {
  const h = await harness();
  try {
    const file = join(h.root, 'note.txt');
    writeFileSync(file, 'original\n');
    await h.send('first', update('original', 'first'));
    await h.send('second', update('first', 'second'));
    expect((await h.client.undoLast()).draft).toBe('second');
    await h.send('different second', update('first', 'new'));
    expect((await h.client.undoLast()).draft).toBe('different second');
    expect((await h.client.undoLast()).draft).toBe('first');
    expect(readFileSync(file, 'utf8')).toBe('original\n');
  } finally {
    await h.cleanup();
  }
});

test('redo checks all file permissions before writing any of a multi-file restore', async () => {
  const h = await harness();
  try {
    const note = join(h.root, 'note.txt');
    const other = join(h.root, 'other.txt');
    writeFileSync(note, 'original\n');
    await h.send(
      'edit two files',
      update('original', 'changed').replace('*** End Patch', '*** Add File: other.txt\n+new file\n*** End Patch'),
    );
    expect((await h.client.undoLast()).restored).toBe(true);
    const fork = h.client.activeSession()?.id;
    h.client.addPermissionRule('deny', 'Edit(./other.txt)');
    expect((await h.client.redo()).restored).toBe(false);
    expect(readFileSync(note, 'utf8')).toBe('original\n');
    expect(existsSync(other)).toBe(false);
    expect(h.client.activeSession()?.id).toBe(fork);
    h.client.removePermissionRule('deny', 'Edit(./other.txt)');
    expect((await h.client.redo()).restored).toBe(true);
    expect(readFileSync(other, 'utf8')).toBe('new file\n');
  } finally {
    await h.cleanup();
  }
});

test('redo revalidates the post-undo state after a permission prompt', async () => {
  const h = await harness();
  try {
    const note = join(h.root, 'note.txt');
    writeFileSync(note, 'original\n');
    await h.send('edit the note', update('original', 'changed'));
    expect((await h.client.undoLast()).restored).toBe(true);
    h.client.setPermissionMode('default');
    h.client.setPromptsAvailable(true);
    let prompted = false;
    const unsubscribe = h.client.onInteractionEvent(event => {
      if (event.type !== 'permission.requested' || event.request.capability !== 'fs.write') return;
      prompted = true;
      writeFileSync(note, 'edited during approval\n');
      h.client.resolvePermission(event.request.approvalId, event.request.scopeHash, 'once');
    });
    try {
      expect(await h.client.redo()).toMatchObject({restored: false, code: 'FILES_CHANGED'});
      expect(prompted).toBe(true);
      expect(readFileSync(note, 'utf8')).toBe('edited during approval\n');
    } finally {
      unsubscribe();
    }
  } finally {
    await h.cleanup();
  }
});

test('a hook that writes an untracked binary file makes the turn conversation-only', async () => {
  const h = await harness("printf '\\000\\377' > opaque.bin");
  try {
    const file = join(h.root, 'opaque.bin');
    await h.send('allow the hook to run');
    expect(readFileSync(file)).toEqual(Buffer.from([0, 255]));
    const preview = await h.client.previewUndo();
    expect(preview).toMatchObject({files: [], canRestoreFiles: false});
    expect((await h.client.undoLast({scope: 'conversation'})).restored).toBe(true);
    expect(readFileSync(file)).toEqual(Buffer.from([0, 255]));
  } finally {
    await h.cleanup();
  }
});
