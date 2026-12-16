import {afterEach, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import * as contracts from '@cosmew/contracts';
import type {Message, ModelPort, ModelRequest, ProjectInstructionKind, ToolPort} from '@cosmew/contracts';
import {COMPACTION_PROMPT, Conversation} from '@cosmew/core';
import {openPrivateDatabase, SqliteConversations} from '@cosmew/persistence';
import {SessionGrants} from '@cosmew/security';
import {DEFAULT_SANDBOX_CONFIG, ToolDispatcher, type ToolAuditRecord} from '@cosmew/tools';
import {ProjectContextLoader, WorkspaceRoot} from '@cosmew/workspace';
import {pruneOldToolOutputs} from '../../packages/core/src/context/builder';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const flagsOn = {
  stablePrefix: true,
  toolSchema: true,
  cacheAwarePrune: true,
  providerCache: true,
  outputFolding: true,
  readElision: true,
  pruneRecall: true,
  r01Efficiency: true,
  runtime: true,
};

test('optimization flags default on and support case-insensitive overrides in both directions', () => {
  const {readOptimizationFlags, DEFAULT_OPTIMIZATION_FLAGS} = contracts;
  expect(DEFAULT_OPTIMIZATION_FLAGS).toEqual(flagsOn);
  expect(readOptimizationFlags({})).toEqual(flagsOn);
  for (const off of ['off', '0', 'FaLsE']) {
    expect(Object.values(readOptimizationFlags({COSMEW_OPT_MODE: off}))).toEqual(Array(9).fill(false));
  }
  expect(
    readOptimizationFlags({
      COSMEW_OPT_MODE: 'OFF',
      COSMEW_OPT_STABLE_PREFIX: 'ON',
      COSMEW_OPT_TOOL_SCHEMA: 'TRUE',
      COSMEW_OPT_CACHE_PRUNE: '1',
      COSMEW_OPT_PROVIDER_CACHE: '0',
      COSMEW_OPT_OUTPUT_FOLD: 'off',
      COSMEW_OPT_READ_ELISION: 'false',
      COSMEW_OPT_PRUNE_RECALL: 'false',
      COSMEW_OPT_R01_EFFICIENCY: '1',
      COSMEW_OPT_RUNTIME: 'on',
    }),
  ).toEqual({...flagsOn, providerCache: false, outputFolding: false, readElision: false, pruneRecall: false});
  expect(
    readOptimizationFlags({COSMEW_OPT_RUNTIME: 'FALSE', COSMEW_OPT_TOOL_SCHEMA: 'bad', COSMEW_OPT_MODE: '1'}),
  ).toEqual({...flagsOn, runtime: false});
});

test('old plan and question results survive eligible pruning while large reads are removed', () => {
  const plan: Message = {role: 'tool', toolName: 'update_plan', toolCallId: 'plan', content: 'p'.repeat(2000)};
  const answer: Message = {
    role: 'tool',
    toolName: 'request_user_input',
    toolCallId: 'answer',
    content: 'a'.repeat(2000),
  };
  const read: Message = {role: 'tool', toolName: 'read', toolCallId: 'read', content: 'r'.repeat(70_000)};
  const recent: Message = {role: 'tool', toolName: 'read', toolCallId: 'recent', content: 'n'.repeat(120_000)};
  const result = pruneOldToolOutputs([plan, answer, read, {role: 'user', content: 'Continue'}, recent]);
  expect(result.messages[0]).toEqual(plan);
  expect(result.messages[1]).toEqual(answer);
  expect(result.messages[2]?.content).toStartWith('[pruned earlier read output');
  expect(result.messages[4]).toEqual(recent);
});

function instructionFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-phase0-'));
  cleanups.push(() => rmSync(dir, {recursive: true, force: true}));
  const root = join(dir, 'workspace');
  const outside = join(dir, 'outside.md');
  mkdirSync(root);
  writeFileSync(outside, 'OUTSIDE_PRIVATE');
  const write = (path: string, data: string | Uint8Array) => {
    const destination = join(root, path);
    mkdirSync(dirname(destination), {recursive: true});
    writeFileSync(destination, data);
  };
  const workspace = new WorkspaceRoot(root);
  const grants = new SessionGrants();
  const audit: ToolAuditRecord[] = [];
  let approvals = 0;
  const dispatcher = new ToolDispatcher({
    workspace,
    grants,
    sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, additionalDirectories: [dir]}),
    approve: async () => {
      approvals++;
      return 'once';
    },
    redact: text => text.replaceAll('REDACT_ME', '[redacted]'),
    audit: record => audit.push(record),
    readPolicy: relative => {
      if (relative === 'docs/denied.md' || relative === 'docs/alias-denied.md') return 'deny';
      if (relative === 'docs/ask.md') return 'ask';
      return 'allow';
    },
  });
  return {
    root,
    outside,
    write,
    grants,
    audit,
    dispatcher,
    approvals: () => approvals,
    loader: new ProjectContextLoader(workspace, {read: dispatcher.readInstruction.bind(dispatcher)}),
  };
}

test('real instruction dispatch loads rules and relative imports and enforces automatic read boundaries', async () => {
  const {root, outside, write, grants, audit, dispatcher, approvals, loader} = instructionFixture();
  const refused = [
    '../outside.md',
    '/etc/passwd',
    '~/.ssh/id_rsa',
    '.env',
    '.git/config',
    '.cosmew/settings.json',
    '.claude/settings.local.json',
    '.cosmew/session.md',
    'docs/outside.md',
    'docs/secret-alias.md',
    'docs/alias-denied.md',
    'docs/denied.md',
    'docs/ask.md',
    'docs/credentials.json',
    'docs/key.pem',
    'docs/binary.md',
    'docs/disguised.txt',
  ];
  write(
    'CLAUDE.md',
    ['Claude instructions', '@./docs/guide.md', '@./.claude/reference.md', ...refused.map(path => `@${path}`)].join(
      '\n',
    ),
  );
  write('AGENTS.md', 'Agent instructions');
  write('.cosmew/rules/ts.md', 'TypeScript rule');
  write('.claude/rules/nested/api.md', 'API rule');
  write('.claude/reference.md', 'Shared project reference');
  write('.claude/rules/a/b/c/d/e/deep.md', 'PRIVATE_CONTENT');
  write('docs/guide.md', 'Workspace guide REDACT_ME\n@nested.md');
  write('docs/nested.md', 'Nested guide');
  for (const path of refused.slice(3)) {
    if (['docs/outside.md', 'docs/secret-alias.md', 'docs/alias-denied.md'].includes(path)) continue;
    write(path, 'PRIVATE_CONTENT');
  }
  write('docs/binary.md', Uint8Array.of(1, 0, 2));
  write('docs/disguised.txt', '-----BEGIN PRIVATE KEY-----\nPRIVATE_CONTENT');
  symlinkSync(outside, join(root, 'docs/outside.md'));
  symlinkSync('../.env', join(root, 'docs/secret-alias.md'));
  symlinkSync('guide.md', join(root, 'docs/alias-denied.md'));
  grants.grant('fs.read', realpathSync.native(join(root, '.env')));
  const snapshot = await loader.load();
  expect(snapshot.sources.map(source => [source.path, source.kind])).toEqual([
    ['CLAUDE.md', 'instruction'],
    ['docs/guide.md', 'import'],
    ['docs/nested.md', 'import'],
    ['.claude/reference.md', 'import'],
    ['AGENTS.md', 'instruction'],
    ['.cosmew/rules/ts.md', 'rule'],
    ['.claude/rules/nested/api.md', 'rule'],
  ]);
  expect(snapshot.content).toContain('Workspace guide [redacted]');
  expect(snapshot.content).toContain('TypeScript rule');
  expect(snapshot.content).toContain('API rule');
  expect(snapshot.content).not.toContain('PRIVATE_CONTENT');
  expect(snapshot.content).not.toContain('OUTSIDE_PRIVATE');
  expect(snapshot.diagnostics).toEqual(
    expect.arrayContaining([
      {path: 'docs/denied.md', code: 'DENIED'},
      {path: 'docs/ask.md', code: 'APPROVAL_REQUIRED'},
      {path: 'docs/outside.md', code: 'DENIED'},
      {path: 'docs/binary.md', code: 'BINARY_FILE'},
      {path: 'docs/disguised.txt', code: 'DENIED'},
    ]),
  );
  expect(approvals()).toBe(0);
  expect(audit).toEqual(
    expect.arrayContaining([
      expect.objectContaining({target: 'docs/guide.md', phase: 'completed', outcome: 'ok'}),
      expect.objectContaining({phase: 'completed', outcome: 'denied'}),
    ]),
  );
  expect(JSON.stringify(audit)).not.toContain('PRIVATE_CONTENT');
  expect(await dispatcher.readInstruction('docs/guide.md', 65_536)).toEqual({
    status: 'error',
    code: 'INVALID_INPUT',
  });
  expect(await dispatcher.readInstruction('docs/guide.md', 65_537, undefined, 'import')).toEqual({
    status: 'error',
    code: 'INVALID_INPUT',
  });
  for (const path of ['.env', '.git/config', '.cosmew/settings.json', 'docs/outside.md', 'docs/alias-denied.md']) {
    expect(await dispatcher.readInstruction(path, 1024, undefined, 'import')).toMatchObject({status: 'denied'});
  }
  expect(await dispatcher.readInstruction('.claude/rules/a/b/c/d/e/deep.md', 1024, undefined, 'rule')).toEqual({
    status: 'error',
    code: 'INVALID_INPUT',
  });
  expect(await dispatcher.readInstruction('.env', 1024, undefined, 'fingerprint' as ProjectInstructionKind)).toEqual({
    status: 'error',
    code: 'INVALID_INPUT',
  });
  for (const path of ['', 'docs/guide.md\0', join(root, 'docs/guide.md'), 'docs/../AGENTS.md', 'C:\\AGENTS.md']) {
    expect(await dispatcher.readInstruction(path, 10, undefined, 'import')).toEqual({
      status: 'error',
      code: 'INVALID_INPUT',
    });
  }
});

test('automatic instruction reads revalidate a rule that tightens after the initial decision', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-phase0-policy-'));
  cleanups.push(() => rmSync(dir, {recursive: true, force: true}));
  writeFileSync(join(dir, 'AGENTS.md'), 'Project instructions');
  let allowed = true;
  const dispatcher = new ToolDispatcher({
    workspace: new WorkspaceRoot(dir),
    grants: new SessionGrants(),
    redact: text => text,
    approve: async () => {
      throw new Error('automatic reads must not prompt');
    },
    audit: record => {
      if (record.phase === 'decided') allowed = false;
    },
    readPolicy: () => (allowed ? 'allow' : 'ask'),
  });
  expect(await dispatcher.readInstruction('AGENTS.md', 1024)).toEqual({status: 'denied', code: 'APPROVAL_REQUIRED'});
});

function conversationFor(model: ModelPort, tools?: ToolPort) {
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-phase0-cache-'));
  const db = openPrivateDatabase(dir);
  cleanups.push(
    () => rmSync(dir, {recursive: true, force: true}),
    () => db.close(),
  );
  return new Conversation(
    {accountId: crypto.randomUUID(), modelId: 'fixture'},
    model,
    new SqliteConversations(db),
    undefined,
    tools,
  );
}

async function send(conversation: Conversation, message: string) {
  for await (const _event of conversation.send(message)) {
    // Drain the normal turn stream.
  }
}

test('conversation records model usage per request and compares across turns without modifying requests', async () => {
  const requests: ModelRequest[] = [];
  const usage = {
    inputTokens: 100,
    cacheReadTokens: 75,
    cacheWriteTokens: 10,
    outputTokens: 6,
    reasoningTokens: 3,
    costUSD: 0.125,
    costEstimated: true,
  };
  const model: ModelPort = {
    async generate() {
      throw new Error('unexpected generate');
    },
    async *stream(request) {
      requests.push(structuredClone(request));
      yield {type: 'started', requestId: request.requestId};
      yield {type: 'usage', usage};
      yield {type: 'textDelta', text: 'Answer.'};
      yield {type: 'completed', finishReason: 'stop', usage};
    },
  };
  const conversation = conversationFor(model);
  await send(conversation, 'First question');
  await send(conversation, 'Follow-up question');
  expect(requests[1]?.messages.slice(0, requests[0]?.messages.length)).toEqual(requests[0]?.messages);
  expect(Object.keys(requests[0]!)).not.toContain('cacheDiagnostics');
  expect(conversation.cacheTelemetry()).toEqual([
    expect.objectContaining({
      requestIndex: 0,
      round: 0,
      invalidationReason: 'initial',
      lcpChars: 0,
      lcpRatio: 0,
      prefixChanged: false,
      inputTokens: 100,
      cacheReadTokens: 75,
      cacheWriteTokens: 10,
      uncachedInputTokens: 15,
      outputTokens: 6,
      reasoningTokens: 3,
      estimatedCostUSD: 0.125,
    }),
    expect.objectContaining({
      requestIndex: 1,
      round: 0,
      invalidationReason: 'stable_append',
      lcpRatio: 1,
      prefixChanged: false,
    }),
  ]);
});

test('a runtime notice appends during a turn and invalidates the prefix when it drops out of the next turn', async () => {
  let requests = 0;
  const conversation = conversationFor(
    {
      async generate() {
        throw new Error('unexpected generate');
      },
      async *stream() {
        yield {type: 'textDelta', text: 'Answer segment.'};
        yield {
          type: 'completed',
          finishReason: requests++ === 0 ? 'length' : 'stop',
          usage: {inputTokens: 20, outputTokens: 5, costUSD: null},
        };
      },
    },
    {
      descriptors: () => [{name: 'read', description: 'Read a file', inputSchema: {}, capability: 'fs.read'}],
      async invoke() {
        throw new Error('unexpected tool call');
      },
    },
  );
  await send(conversation, 'First question');
  await send(conversation, 'Follow-up question');
  expect(
    conversation.cacheTelemetry().map(entry => [entry.requestIndex, entry.round, entry.invalidationReason]),
  ).toEqual([
    [0, 0, 'initial'],
    [1, 1, 'stable_append'],
    [2, 0, 'runtime_notice_drift'],
  ]);
});

test('manual compaction invalidates the next main request and its summary usage stays outside diagnostics', async () => {
  const conversation = conversationFor({
    async generate() {
      throw new Error('unexpected generate');
    },
    async *stream(request) {
      const summary = request.messages.at(-1)?.content.startsWith(COMPACTION_PROMPT.slice(0, 30));
      yield {type: 'textDelta', text: summary ? 'Keep the previous findings.' : 'Bulk evidence. '.repeat(2000)};
      yield {
        type: 'completed',
        finishReason: 'stop',
        usage: {inputTokens: summary ? 400 : 50, outputTokens: 12, costUSD: null},
      };
    },
  });
  await send(conversation, 'Investigate this question.');
  expect((await conversation.compact()).compacted).toBe(true);
  await send(conversation, 'Continue the investigation.');
  expect(conversation.cacheTelemetry().map(entry => [entry.invalidationReason, entry.inputTokens])).toEqual([
    ['initial', 50],
    ['compacted', 50],
  ]);
});
