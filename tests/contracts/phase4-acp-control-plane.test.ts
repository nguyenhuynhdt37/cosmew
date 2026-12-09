import {afterEach, expect, test} from 'bun:test';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PassThrough, Writable} from 'node:stream';
import {providerSchema, type PermissionPromptRequest, type WorkspaceDiffReport} from '@cosmew/contracts';
import {Redactor} from '@cosmew/security';
import {serveAcp} from '../../apps/cli/src/acp/server';
import {TurnUpdates} from '../../apps/cli/src/acp/updates';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {memoryVault} from '../fixtures';

type RpcMessage = {
  jsonrpc: string;
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: {code: number; message: string};
};

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

function fixtureRoot(prefix = 'cosmew-phase4-acp-') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  cleanup.push(() => rmSync(root, {recursive: true, force: true}));
  return root;
}

function initGitRepo(cwd: string) {
  const env = {...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1'};
  execFileSync('git', ['init', '-b', 'main'], {cwd, env, stdio: 'ignore'});
  execFileSync('git', ['config', 'user.email', 'test@cosmew.local'], {cwd, env, stdio: 'ignore'});
  execFileSync('git', ['config', 'user.name', 'Cosmew Test'], {cwd, env, stdio: 'ignore'});
  writeFileSync(join(cwd, 'modified.txt'), 'line 1\nline 2\n');
  writeFileSync(join(cwd, 'deleted.txt'), 'remove me\n');
  execFileSync('git', ['add', 'modified.txt', 'deleted.txt'], {cwd, env, stdio: 'ignore'});
  execFileSync('git', ['commit', '-m', 'init'], {cwd, env, stdio: 'ignore'});
}

function updateOf(message: RpcMessage, kind: string) {
  return (
    message.method === 'session/update' && (message.params?.update as {sessionUpdate?: string})?.sessionUpdate === kind
  );
}

interface HarnessOptions {
  git?: boolean;
  hangVerify?: boolean;
  delayedChunks?: {text: string; delayMs?: number}[];
  customOutput?: Writable;
  wrapApp?: (app: ReturnType<typeof startup>) => void;
}

async function setupAcp(options: HarnessOptions = {}) {
  const root = fixtureRoot();
  const cwd = join(root, 'workspace');
  const otherCwd = join(root, 'other-workspace');
  const stateDir = join(root, 'state');
  mkdirSync(cwd);
  mkdirSync(otherCwd);
  mkdirSync(stateDir, {mode: 0o700});
  if (options.git) initGitRepo(cwd);

  const models = [
    {id: 'fixture-model-a', context_window: 32000},
    {id: 'fixture-model-b', context_window: 64000},
  ];
  let streamCalls = 0;
  let hangStream = false;
  let hangVerify = Boolean(options.hangVerify);
  let queuedTool: {name: string; input: object} | undefined;
  let delayedChunks = options.delayedChunks;
  let lastUsagePayload: {prompt_tokens: number; completion_tokens: number} | undefined;
  const toolResultsSeen: string[] = [];
  const offeredTools: string[][] = [];

  const app = startup(stateDir, {
    vault: memoryVault(),
    offline: true,
    fetch: (async (url, init) => {
      const request = new Request(url, init);
      if (request.method === 'GET') return Response.json({data: models});
      const body = (await request.json()) as {
        model?: string;
        stream?: boolean;
        messages?: {role: string; content?: string}[];
        tools?: {function?: {name?: string}}[];
      };
      const modelId = body.model ?? 'fixture-model-a';
      const wire = {id: 'fixture', created: 123, model: modelId};
      if (!body.stream) {
        if (hangVerify) {
          await new Promise<void>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
              once: true,
            });
          });
        }
        return Response.json({
          ...wire,
          object: 'chat.completion',
          choices: [{index: 0, message: {role: 'assistant', content: 'Verified'}, finish_reason: 'stop'}],
        });
      }

      streamCalls++;
      offeredTools.push((body.tools ?? []).map(t => t.function?.name ?? '').filter(Boolean));
      for (const msg of body.messages ?? []) {
        if (msg.role === 'tool' && typeof msg.content === 'string') toolResultsSeen.push(msg.content);
      }

      const packet = (delta: object, reason: string | null, usage?: object) =>
        'data: ' +
        JSON.stringify({
          ...wire,
          object: 'chat.completion.chunk',
          choices: [{index: 0, delta, finish_reason: reason}],
          ...(usage ? {usage} : {}),
        }) +
        '\n\n';

      if (hangStream) {
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(packet({content: 'Hanging '}, null)));
            init?.signal?.addEventListener(
              'abort',
              () => {
                try {
                  controller.error(new DOMException('Aborted', 'AbortError'));
                } catch {}
              },
              {once: true},
            );
          },
        });
        return new Response(stream, {headers: {'content-type': 'text/event-stream'}});
      }

      if (queuedTool && body.messages?.at(-1)?.role === 'user') {
        const tool = queuedTool;
        queuedTool = undefined;
        const call = [
          {
            index: 0,
            id: 'call-' + streamCalls,
            type: 'function',
            function: {name: tool.name, arguments: JSON.stringify(tool.input)},
          },
        ];
        const payload = packet({tool_calls: call}, null) + packet({}, 'tool_calls') + 'data: [DONE]\n\n';
        return new Response(payload, {headers: {'content-type': 'text/event-stream'}});
      }

      if (delayedChunks?.length) {
        const parts = delayedChunks;
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            try {
              for (const part of parts) {
                if (part.delayMs) await Bun.sleep(part.delayMs);
                if (init?.signal?.aborted) {
                  controller.error(new DOMException('Aborted', 'AbortError'));
                  return;
                }
                controller.enqueue(encoder.encode(packet({content: part.text}, null)));
              }
              controller.enqueue(encoder.encode(packet({}, 'stop', lastUsagePayload) + 'data: [DONE]\n\n'));
              controller.close();
            } catch (error) {
              try {
                controller.error(error);
              } catch {}
            }
          },
        });
        return new Response(stream, {headers: {'content-type': 'text/event-stream'}});
      }

      const payload = packet({content: 'Reply ok'}, null) + packet({}, 'stop', lastUsagePayload) + 'data: [DONE]\n\n';
      return new Response(payload, {headers: {'content-type': 'text/event-stream'}});
    }) as typeof fetch,
  });

  app.registry.add(
    providerSchema.parse({
      id: 'fixture',
      name: 'Fixture',
      protocol: 'chat',
      baseURL: 'https://fixture.invalid/v1',
      auth: 'none',
      catalog: 'openai',
      metadataVersion: 1,
    }),
  );
  await app.accounts.add('fixture', 'fixture', {kind: 'none'});
  const seed = app.createFutrynClient(cwd);
  await seed.discoverModels();
  // Enrich fixture-model-b with reasoningEfforts so reasoning_effort config tests exercise real SDK validation.
  app.settings.update(state => {
    for (const cache of state.catalogs) {
      for (const model of cache.models) {
        if (model.id === 'fixture-model-b') {
          model.capabilities.reasoning = 'supported';
          model.reasoningEfforts = ['low', 'medium', 'high'];
          model.defaultReasoningEffort = 'medium';
        }
      }
    }
  });
  seed.selectModel('fixture-model-a');
  options.wrapApp?.(app);

  const input = new PassThrough();
  const messages: RpcMessage[] = [];
  const rawOutput: string[] = [];
  let pending = '';
  const parseOutputChunk = (chunk: string) => {
    rawOutput.push(chunk);
    pending += chunk;
    for (let nl = pending.indexOf('\n'); nl !== -1; nl = pending.indexOf('\n')) {
      messages.push(JSON.parse(pending.slice(0, nl)));
      pending = pending.slice(nl + 1);
    }
  };
  let output: Writable;
  if (options.customOutput) {
    output = options.customOutput;
  } else {
    const pass = new PassThrough();
    pass.setEncoding('utf8');
    pass.on('data', parseOutputChunk);
    output = pass;
  }

  const work = serveAcp(app, input, output);
  cleanup.push(async () => {
    input.end();
    await work;
    await app.shutdownCommands();
    app.db.close();
  });

  let nextId = 0;
  let cursor = 0;
  const send = (payload: object) => input.write(JSON.stringify({jsonrpc: '2.0', ...payload}) + '\n');
  const call = (method: string, params: object = {}) => {
    const id = ++nextId;
    send({id, method, params});
    return id;
  };
  const take = async (predicate: (msg: RpcMessage) => boolean, timeoutMs = 4000) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const idx = messages.findIndex((msg, i) => i >= cursor && predicate(msg));
      if (idx >= 0) {
        cursor = idx + 1;
        return messages[idx]!;
      }
      if (Date.now() >= deadline) throw new Error('Missing ACP message: ' + JSON.stringify(messages));
      await Bun.sleep(5);
    }
  };
  const response = (id: number | string) => take(msg => msg.id === id);
  const initialize = (clientCapabilities: Record<string, unknown> = {session: {notices: {}}}) =>
    response(call('initialize', {protocolVersion: 1, clientCapabilities}));
  const runTextCommand = async (sessionId: string, text: string) => {
    const startIndex = messages.length;
    const reqId = call('session/prompt', {sessionId, prompt: [{type: 'text', text}]});
    const res = await response(reqId);
    const out = messages
      .slice(startIndex)
      .filter(m => updateOf(m, 'agent_message_chunk'))
      .map(m => (m.params?.update as {content?: {text?: string}}).content?.text ?? '')
      .join('');
    return {res, text: out};
  };

  return {
    app,
    root,
    cwd,
    otherCwd,
    input,
    output,
    messages,
    rawOutput,
    parseOutputChunk,
    send,
    call,
    take,
    response,
    initialize,
    runTextCommand,
    toolResultsSeen,
    offeredTools,
    get streamCalls() {
      return streamCalls;
    },
    setHangStream(next: boolean) {
      hangStream = next;
    },
    setHangVerify(next: boolean) {
      hangVerify = next;
    },
    setTool(next?: {name: string; input: object}) {
      queuedTool = next;
    },
    setDelayedChunks(next?: {text: string; delayMs?: number}[]) {
      delayedChunks = next;
    },
    setUsagePayload(next?: {prompt_tokens: number; completion_tokens: number}) {
      lastUsagePayload = next;
    },
  };
}

test('TurnUpdates stream redaction hides secrets split across chunks >50ms apart, handles reasoningDelta, and resets on responseDiscarded', async () => {
  const redactor = new Redactor();
  redactor.register('acp-split-secret-987654');
  const emitted: Record<string, unknown>[] = [];
  const updates = new TurnUpdates(
    '/tmp/workspace',
    update => emitted.push(update),
    () => redactor.stream(),
  );

  // 1. Literal and dynamic secrets split across chunks spaced >50ms apart (past flush timer).
  updates.event({type: 'textDelta', text: 'Prefix acp-split-'});
  await Bun.sleep(75);
  updates.event({type: 'textDelta', text: 'secret-987654 and sk-live-'});
  await Bun.sleep(75);
  updates.event({type: 'textDelta', text: 'token123456789 end.'});

  // 2. Switching to reasoningDelta flushes text tail and redacts split GitHub token in thought stream.
  updates.event({type: 'reasoningDelta', text: 'Checking ghp_'});
  await Bun.sleep(75);
  updates.event({type: 'reasoningDelta', text: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 ok'});
  updates.event({type: 'completed', finishReason: 'stop', usage: {inputTokens: 10, outputTokens: 5, costUSD: null}});
  updates.finish();

  const rawJson = JSON.stringify(emitted);
  expect(rawJson).not.toContain('acp-split-secret-987654');
  expect(rawJson).not.toContain('acp-split-');
  expect(rawJson).not.toContain('sk-live-token123456789');
  expect(rawJson).not.toContain('ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789');

  const agentText = emitted
    .filter(u => u.sessionUpdate === 'agent_message_chunk')
    .map(u => (u.content as {text: string}).text)
    .join('');
  const thoughtText = emitted
    .filter(u => u.sessionUpdate === 'agent_thought_chunk')
    .map(u => (u.content as {text: string}).text)
    .join('');
  expect(agentText).toBe('Prefix [REDACTED] and [REDACTED] end.');
  expect(thoughtText).toBe('Checking [REDACTED] ok');

  // 3. responseDiscarded discards pending stream state cleanly without leaking provisional prefixes.
  const discardedOut: Record<string, unknown>[] = [];
  const discardUpdates = new TurnUpdates(
    '/tmp/workspace',
    update => discardedOut.push(update),
    () => redactor.stream(),
  );
  discardUpdates.event({type: 'textDelta', text: 'Provisional sk-'});
  discardUpdates.event({type: 'responseDiscarded', reason: 'retry'});
  discardUpdates.event({type: 'textDelta', text: 'Clean replacement'});
  discardUpdates.finish();
  const cleanText = discardedOut
    .filter(u => u.sessionUpdate === 'agent_message_chunk')
    .map(u => (u.content as {text: string}).text)
    .join('');
  expect(cleanText).toBe('Clean replacement');

  // 4. End-to-end via serveAcp with delayed chunks >50ms apart.
  const x = await setupAcp({
    delayedChunks: [{text: 'Key: acp-e2e-'}, {text: 'secret-value-42!', delayMs: 80}],
  });
  x.app.redactor.register('acp-e2e-secret-value-42');
  await x.initialize();
  const openRes = await x.response(x.call('session/new', {cwd: x.cwd, mcpServers: []}));
  const sessionId = openRes.result!.sessionId as string;
  const consent = await x.take(m => m.method === 'session/request_permission');
  x.send({id: consent.id, result: {outcome: {outcome: 'selected', optionId: 'reject_once'}}});

  const {res, text} = await x.runTextCommand(sessionId, 'Stream a split secret');
  expect(res.result).toEqual({stopReason: 'end_turn'});
  expect(text).toContain('Key: [REDACTED]!');
  expect(x.rawOutput.join('')).not.toContain('acp-e2e-secret-value-42');
  expect(x.rawOutput.join('')).not.toContain('acp-e2e-');
});

test('/diff renders all files when report.truncated is true, uses /dev/null headers, and supports base arguments', async () => {
  const baseCalls: (string | undefined)[] = [];
  let syntheticReport: WorkspaceDiffReport | undefined;

  const x = await setupAcp({
    git: true,
    wrapApp(app) {
      const originalCreate = app.createFutrynClient.bind(app);
      app.createFutrynClient = ((...args: Parameters<typeof originalCreate>) => {
        const client = originalCreate(...args);
        const originalRefresh = client.refreshWorkspaceDiff.bind(client);
        client.refreshWorkspaceDiff = async (opts = {}) => {
          baseCalls.push(opts.base);
          if (syntheticReport) return syntheticReport;
          return originalRefresh(opts);
        };
        return client;
      }) as typeof app.createFutrynClient;
    },
  });

  // Create added, deleted, and modified changes in the real git workspace.
  writeFileSync(join(x.cwd, 'added.txt'), 'brand new file\n');
  rmSync(join(x.cwd, 'deleted.txt'));
  writeFileSync(join(x.cwd, 'modified.txt'), 'line 1\nline 2 edited\n');

  await x.initialize();
  const openRes = await x.response(x.call('session/new', {cwd: x.cwd, mcpServers: []}));
  const sessionId = openRes.result!.sessionId as string;
  const consent = await x.take(m => m.method === 'session/request_permission');
  x.send({id: consent.id, result: {outcome: {outcome: 'selected', optionId: 'allow_session'}}});

  // 1. Real git diff emits /dev/null headers for added/untracked and deleted files.
  const gitDiff = await x.runTextCommand(sessionId, '/diff uncommitted');
  expect(gitDiff.res.result).toEqual({stopReason: 'end_turn'});
  expect(baseCalls.at(-1)).toBe('uncommitted');
  expect(gitDiff.text).toContain('--- /dev/null\n+++ b/added.txt');
  expect(gitDiff.text).toContain('--- a/deleted.txt\n+++ /dev/null');
  expect(gitDiff.text).toContain('--- a/modified.txt\n+++ b/modified.txt');

  // 2. When report.truncated === true but budget (32 KiB) still has room, ALL files must be printed.
  syntheticReport = {
    workspace: x.cwd,
    gitAvailable: true,
    base: 'session',
    state: 'ready',
    truncated: true,
    totalAdditions: 2,
    totalDeletions: 1,
    files: [
      {
        path: 'first.ts',
        status: 'added',
        additions: 1,
        deletions: 0,
        lines: [{type: 'add', oldLine: null, newLine: 1, content: 'export const first = 1;'}],
      },
      {
        path: 'second.ts',
        status: 'deleted',
        additions: 0,
        deletions: 1,
        lines: [{type: 'del', oldLine: 1, newLine: null, content: 'export const second = 2;'}],
      },
      {
        path: 'third.ts',
        status: 'modified',
        additions: 1,
        deletions: 0,
        lines: [{type: 'add', oldLine: null, newLine: 2, content: 'export const third = 3;'}],
      },
    ],
  };

  const sessionDiff = await x.runTextCommand(sessionId, '/diff session');
  expect(sessionDiff.res.result).toEqual({stopReason: 'end_turn'});
  expect(baseCalls.at(-1)).toBe('session');
  expect(sessionDiff.text).toContain('--- /dev/null\n+++ b/first.ts');
  expect(sessionDiff.text).toContain('--- a/second.ts\n+++ /dev/null');
  expect(sessionDiff.text).toContain('--- a/third.ts\n+++ b/third.ts');
  expect(sessionDiff.text).toContain('[Diff truncated]');

  const branchDiff = await x.runTextCommand(sessionId, '/diff branch');
  expect(branchDiff.res.result).toEqual({stopReason: 'end_turn'});
  expect(baseCalls.at(-1)).toBe('branch');

  // Invalid /diff arg yields polite guidance (not -32602) and never calls the LLM.
  const badDiff = await x.runTextCommand(sessionId, '/diff bogus');
  expect(badDiff.res.error).toBeUndefined();
  expect(badDiff.res.result).toEqual({stopReason: 'end_turn'});
  expect(badDiff.text).toContain('Usage: /diff [uncommitted|session|branch]');
  expect(x.streamCalls).toBe(0);
});

test('session/load rolls back cleanly when replay fails so a subsequent load succeeds with live permission observers', async () => {
  let failReplayOnce = false;
  const x = await setupAcp({
    wrapApp(app) {
      const originalText = app.redactor.text.bind(app.redactor);
      app.redactor.text = (value: string) => {
        if (failReplayOnce && value.includes('trigger-replay-failure')) {
          failReplayOnce = false;
          throw new Error('Synthetic replay failure');
        }
        return originalText(value);
      };
    },
  });

  // Seed a durable session with committed history.
  const seedClient = x.app.createFutrynClient(x.cwd);
  seedClient.trustWorkspace();
  const durable = seedClient.createSession();
  for await (const _ev of seedClient.sendMessage('Please trigger-replay-failure during load')) {
    // Persist user + assistant messages.
  }

  await x.initialize();

  // First session/load fails mid-replay -> must roll back cleanly without leaving a stuck session.
  failReplayOnce = true;
  const failedLoad = await x.response(x.call('session/load', {sessionId: durable.id, cwd: x.cwd, mcpServers: []}));
  expect(failedLoad.error?.code).toBe(-32603);

  // Prompting the failed session ID must report Unknown ACP session (-32002), proving clean rollback.
  const ghostPrompt = await x.response(
    x.call('session/prompt', {sessionId: durable.id, prompt: [{type: 'text', text: 'ghost'}]}),
  );
  expect(ghostPrompt.error?.code).toBe(-32002);

  // Second session/load succeeds, replays messages, and attaches onInteractionEvent properly.
  const secondLoad = await x.response(x.call('session/load', {sessionId: durable.id, cwd: x.cwd, mcpServers: []}));
  expect(secondLoad.error).toBeUndefined();
  expect(secondLoad.result?.modes).toBeDefined();

  x.setTool({name: 'write', input: {path: 'after-reload.txt', content: 'ok\n'}});
  const promptId = x.call('session/prompt', {
    sessionId: durable.id,
    prompt: [{type: 'text', text: 'Write after reload'}],
  });
  const permReq = await x.take(m => m.method === 'session/request_permission');
  expect(permReq.params).toMatchObject({sessionId: durable.id});
  x.send({id: permReq.id, result: {outcome: {outcome: 'selected', optionId: 'reject_once'}}});
  const promptRes = await x.response(promptId);
  expect(promptRes.result).toEqual({stopReason: 'end_turn'});
});

test('workspaceConsent advertises allow_session/allow_always, supports legacy allow_once, and /trust re-enables tools from chat-only', async () => {
  const x = await setupAcp();
  await x.initialize();

  // 1. Open session #1 and inspect advertised optionIds, then decline -> chat-only.
  const open1 = await x.response(x.call('session/new', {cwd: x.cwd, mcpServers: []}));
  const session1 = open1.result!.sessionId as string;
  const consent1 = await x.take(m => m.method === 'session/request_permission');
  expect(consent1.params?.options).toEqual([
    {optionId: 'allow_session', kind: 'allow_once', name: 'Allow for this session'},
    {optionId: 'allow_always', kind: 'allow_always', name: 'Allow and remember this folder'},
    {optionId: 'reject_once', kind: 'reject_once', name: 'Deny'},
  ]);
  x.send({id: consent1.id, result: {outcome: {outcome: 'selected', optionId: 'reject_once'}}});

  const statusBefore = await x.runTextCommand(session1, '/status');
  expect(statusBefore.text).toContain('Tools: chat-only');

  // 2. Re-request consent via /trust and approve for this session only (allow_session).
  const trustPromptId = x.call('session/prompt', {sessionId: session1, prompt: [{type: 'text', text: '/trust'}]});
  const retryConsent = await x.take(m => m.method === 'session/request_permission');
  x.send({id: retryConsent.id, result: {outcome: {outcome: 'selected', optionId: 'allow_session'}}});
  const trustRes = await x.response(trustPromptId);
  expect(trustRes.result).toEqual({stopReason: 'end_turn'});

  const statusAfter = await x.runTextCommand(session1, '/status');
  expect(statusAfter.text).toContain('Tools: enabled');
  expect(x.app.createFutrynClient(x.cwd).workspaceTrusted()).toBe(false);

  // 3. Open session #2 and approve with allow_always -> persists folder trust.
  const open2 = await x.response(x.call('session/new', {cwd: x.cwd, mcpServers: []}));
  const session2 = open2.result!.sessionId as string;
  expect(session2).not.toBe(session1);
  const consent2 = await x.take(m => m.method === 'session/request_permission');
  x.send({id: consent2.id, result: {outcome: {outcome: 'selected', optionId: 'allow_always'}}});
  const status2 = await x.runTextCommand(session2, '/status');
  expect(status2.text).toContain('Tools: enabled');
  expect(x.app.createFutrynClient(x.cwd).workspaceTrusted()).toBe(true);
});

test('invalid expiresAt in PermissionPromptRequest does not crash toolPermission', async () => {
  const x = await setupAcp({
    wrapApp(app) {
      const originalCreate = app.createFutrynClient.bind(app);
      app.createFutrynClient = ((...args: Parameters<typeof originalCreate>) => {
        const client = originalCreate(...args);
        const originalOn = client.onInteractionEvent.bind(client);
        client.onInteractionEvent = listener =>
          originalOn(event => {
            if (event.type === 'permission.requested') {
              const malformed: PermissionPromptRequest = {...event.request, expiresAt: 'not-a-valid-iso-date'};
              listener({type: 'permission.requested', request: malformed});
              return;
            }
            listener(event);
          });
        return client;
      }) as typeof app.createFutrynClient;
    },
  });

  await x.initialize();
  const openRes = await x.response(x.call('session/new', {cwd: x.cwd, mcpServers: []}));
  const sessionId = openRes.result!.sessionId as string;
  const consent = await x.take(m => m.method === 'session/request_permission');
  x.send({id: consent.id, result: {outcome: {outcome: 'selected', optionId: 'allow_session'}}});

  x.setTool({name: 'write', input: {path: 'nan-guard.txt', content: 'hello\n'}});
  const turnId = x.call('session/prompt', {sessionId, prompt: [{type: 'text', text: 'Write nan-guard.txt'}]});
  const ask = await x.take(m => m.method === 'session/request_permission');
  expect(ask.params).toMatchObject({sessionId, toolCall: {kind: 'edit'}});
  x.send({id: ask.id, result: {outcome: {outcome: 'selected', optionId: 'reject_once'}}});
  const res = await x.response(turnId);
  expect(res.result).toEqual({stopReason: 'end_turn'});
});

test('blank stdio lines do not trigger -32700 and $/cancel_request aborts in-flight prompt and session/new requests', async () => {
  const x = await setupAcp();

  // Send blank / whitespace lines before and between valid requests.
  x.input.write('\n\r\n   \t  \n');
  const initRes = await x.initialize();
  expect(initRes.result?.protocolVersion).toBe(1);
  x.input.write('\n   \n');
  const authRes = await x.response(x.call('authenticate'));
  expect(authRes.result).toEqual({});
  expect(x.messages.some(m => m.error?.code === -32700)).toBe(false);

  // Open a session for prompt cancellation via $/cancel_request (using params.id).
  const openRes = await x.response(x.call('session/new', {cwd: x.cwd, mcpServers: []}));
  const sessionId = openRes.result!.sessionId as string;
  const consent = await x.take(m => m.method === 'session/request_permission');
  x.send({id: consent.id, result: {outcome: {outcome: 'selected', optionId: 'reject_once'}}});

  x.setHangStream(true);
  const promptReqId = x.call('session/prompt', {sessionId, prompt: [{type: 'text', text: 'Hang prompt'}]});
  await x.take(m => updateOf(m, 'agent_message_chunk'));
  x.send({method: '$/cancel_request', params: {id: promptReqId}});
  const promptRes = await x.response(promptReqId);
  expect(promptRes.result).toEqual({stopReason: 'cancelled'});

  // Cancel an in-flight session/new during provider verification via $/cancel_request (using params.requestId).
  x.setHangVerify(true);
  const newReqId = x.call('session/new', {cwd: x.otherCwd, mcpServers: []});
  await Bun.sleep(25);
  x.send({method: '$/cancel_request', params: {requestId: newReqId}});
  const cancelledOpen = await x.response(newReqId);
  expect(cancelledOpen.error?.code).toBe(-32800);

  // Connection remains healthy after both cancellations.
  expect((await x.response(x.call('authenticate'))).result).toEqual({});
});

test('slash commands handle extra args & non-ACP Cosmew commands politely, and /usage & /context work read-only', async () => {
  const x = await setupAcp();
  x.setUsagePayload({prompt_tokens: 120, completion_tokens: 45});
  await x.initialize();
  const openRes = await x.response(x.call('session/new', {cwd: x.cwd, mcpServers: []}));
  const sessionId = openRes.result!.sessionId as string;
  const consent = await x.take(m => m.method === 'session/request_permission');
  x.send({id: consent.id, result: {outcome: {outcome: 'selected', optionId: 'allow_session'}}});

  const commandsUpdate = x.messages.find(m => updateOf(m, 'available_commands_update'));
  const advertised = (commandsUpdate!.params?.update as {availableCommands: {name: string}[]}).availableCommands;
  expect(advertised.map(c => c.name)).toEqual(['help', 'status', 'model', 'diff', 'usage', 'context', 'compact']);

  // Run one real prompt so /usage and /context have real telemetry to report.
  const turn = await x.runTextCommand(sessionId, 'Hello model');
  expect(turn.res.result).toEqual({stopReason: 'end_turn'});
  const callsAfterTurn = x.streamCalls;

  // Read-only /usage and /context must not invoke the LLM.
  const usageOut = await x.runTextCommand(sessionId, '/usage');
  expect(usageOut.res.result).toEqual({stopReason: 'end_turn'});
  expect(usageOut.text).toContain('Session usage (fixture-model-a)');
  expect(usageOut.text).toContain('Input tokens:');
  expect(usageOut.text).toContain('Output tokens:');
  expect(usageOut.text).toContain('Cache read tokens:');
  expect(usageOut.text).toContain('Estimated cost:');

  const contextOut = await x.runTextCommand(sessionId, '/context');
  expect(contextOut.res.result).toEqual({stopReason: 'end_turn'});
  expect(contextOut.text).toContain('Context window (fixture-model-a)');
  expect(contextOut.text).toContain('Auto-compaction:');
  expect(contextOut.text).toContain('threshold:');

  // Extra args on /help, /status, /usage, /context, /trust return polite guidance instead of -32602.
  for (const cmd of ['/help extra', '/status extra', '/usage extra', '/context extra', '/trust extra']) {
    const out = await x.runTextCommand(sessionId, cmd);
    expect(out.res.error).toBeUndefined();
    expect(out.res.result).toEqual({stopReason: 'end_turn'});
    expect(out.text).toContain('Usage:');
  }

  // Known non-ACP Cosmew slash commands return polite TUI/CLI guidance instead of calling the LLM.
  for (const cmd of ['/clear', '/theme', '/mcp', '/plugin', '/hooks']) {
    const out = await x.runTextCommand(sessionId, cmd);
    expect(out.res.error).toBeUndefined();
    expect(out.res.result).toEqual({stopReason: 'end_turn'});
    expect(out.text).toContain('Cosmew TUI or CLI');
  }

  expect(x.streamCalls).toBe(callsAfterTurn);
});

test('control plane methods: session/list, session/set_model, and session/set_config_option (forbidding bypassPermissions)', async () => {
  const x = await setupAcp();
  x.app.redactor.register('list-secret-token-xyz');

  // Seed 2 sessions in cwd (one containing a secret) and 1 session in otherCwd for workspace isolation.
  const clientA = x.app.createFutrynClient(x.cwd);
  clientA.trustWorkspace();
  const s1 = clientA.createSession();
  for await (const _e of clientA.sendMessage('First session with list-secret-token-xyz')) {
    // commit
  }
  const s2 = clientA.createSession();
  for await (const _e of clientA.sendMessage('Second workspace session')) {
    // commit
  }
  const clientB = x.app.createFutrynClient(x.otherCwd);
  clientB.trustWorkspace();
  const sOther = clientB.createSession();
  for await (const _e of clientB.sendMessage('Other workspace session')) {
    // commit
  }

  const init = await x.initialize();
  expect(init.result?.agentCapabilities).toMatchObject({sessionCapabilities: {list: {}}});

  // 1. session/list returns only cwd sessions with redacted preview/title.
  const listRes = await x.response(x.call('session/list', {cwd: x.cwd}));
  expect(listRes.error).toBeUndefined();
  const listed = listRes.result!.sessions as {sessionId: string; cwd: string; preview: string; title: string}[];
  expect(listed.map(item => item.sessionId)).toContain(s1.id);
  expect(listed.map(item => item.sessionId)).toContain(s2.id);
  expect(listed.map(item => item.sessionId)).not.toContain(sOther.id);
  expect(JSON.stringify(listed)).not.toContain('list-secret-token-xyz');

  // Open an active session for model & config option tests.
  const openRes = await x.response(x.call('session/new', {cwd: x.cwd, mcpServers: []}));
  const sessionId = openRes.result!.sessionId as string;
  expect(Array.isArray(openRes.result?.configOptions)).toBe(true);

  // 2. session/set_model switches model + reasoningEffort when idle and notifies via config_option_update.
  const setModelRes = await x.response(
    x.call('session/set_model', {sessionId, modelId: 'fixture-model-b', reasoningEffort: 'high'}),
  );
  expect(setModelRes.error).toBeUndefined();
  expect(setModelRes.result).toMatchObject({
    modelId: 'fixture-model-b',
    reasoningEffort: 'high',
  });
  expect(x.messages.some(m => updateOf(m, 'config_option_update'))).toBe(true);
  const modelCheck = await x.runTextCommand(sessionId, '/model');
  expect(modelCheck.text).toContain('Model: fixture-model-b');
  expect(modelCheck.text).toContain('Reasoning effort: high');

  // Unknown model is rejected with -32602.
  const badModel = await x.response(x.call('session/set_model', {sessionId, modelId: 'does-not-exist'}));
  expect(badModel.error?.code).toBe(-32602);

  // 3. session/set_config_option switches mode, model, reasoning_effort and strictly forbids bypassPermissions.
  const bypassAttempt = await x.response(
    x.call('session/set_config_option', {sessionId, configId: 'mode', value: 'bypassPermissions'}),
  );
  expect(bypassAttempt.error?.code).toBe(-32602);

  const setModeOpt = await x.response(
    x.call('session/set_config_option', {sessionId, configId: 'mode', value: 'acceptEdits'}),
  );
  expect(setModeOpt.error).toBeUndefined();
  const modeOpts = setModeOpt.result!.configOptions as {id: string; currentValue: string}[];
  expect(modeOpts.find(o => o.id === 'mode')?.currentValue).toBe('acceptEdits');

  const setEffortOpt = await x.response(
    x.call('session/set_config_option', {sessionId, configId: 'reasoning_effort', value: 'low'}),
  );
  expect(setEffortOpt.error).toBeUndefined();
  const effortOpts = setEffortOpt.result!.configOptions as {id: string; currentValue: string}[];
  expect(effortOpts.find(o => o.id === 'reasoning_effort')?.currentValue).toBe('low');

  const setModelOpt = await x.response(
    x.call('session/set_config_option', {sessionId, configId: 'model', value: 'fixture-model-a'}),
  );
  expect(setModelOpt.error).toBeUndefined();
  const modelOpts = setModelOpt.result!.configOptions as {id: string; currentValue: string}[];
  expect(modelOpts.find(o => o.id === 'model')?.currentValue).toBe('fixture-model-a');

  // 4. session/set_model is rejected while a turn is active.
  x.setHangStream(true);
  const hangId = x.call('session/prompt', {sessionId, prompt: [{type: 'text', text: 'Busy turn'}]});
  await x.take(m => updateOf(m, 'agent_message_chunk'));
  const busyModelSwitch = await x.response(x.call('session/set_model', {sessionId, modelId: 'fixture-model-b'}));
  expect(busyModelSwitch.error?.code).toBe(-32602);
  x.send({method: 'session/cancel', params: {sessionId}});
  expect((await x.response(hangId)).result).toEqual({stopReason: 'cancelled'});
});

test('capability-gated request_user_input and exit_plan_mode bridge via RPC when advertised, and remain disabled by default', async () => {
  // 1. Default ACP v1 client (no questions/planApproval capabilities): user input tools are NOT offered.
  const legacy = await setupAcp();
  await legacy.initialize({session: {notices: {}}});
  legacy.app.createFutrynClient(legacy.cwd).trustWorkspace();
  const legacyOpen = await legacy.response(legacy.call('session/new', {cwd: legacy.cwd, mcpServers: []}));
  const legacySessionId = legacyOpen.result!.sessionId as string;
  const legacyPrompt = await legacy.runTextCommand(legacySessionId, 'Check available tools');
  expect(legacyPrompt.res).toMatchObject({result: {stopReason: 'end_turn'}});
  expect(legacy.offeredTools[0]).not.toContain('request_user_input');
  expect(legacy.messages.some(m => m.method === 'session/request_user_input')).toBe(false);

  // 2. Capable editor advertises questions + planApproval capabilities.
  const x = await setupAcp();
  await x.initialize({session: {notices: {}, questions: {}, planApproval: {}}});
  x.app.createFutrynClient(x.cwd).trustWorkspace();
  const openRes = await x.response(x.call('session/new', {cwd: x.cwd, mcpServers: []}));
  const sessionId = openRes.result!.sessionId as string;

  // 2a. request_user_input is offered, bridges via session/request_user_input, and passes answers back to the model.
  x.setTool({
    name: 'request_user_input',
    input: {
      questions: [
        {
          id: 'target_env',
          header: 'Environment',
          question: 'Which environment?',
          options: [
            {label: 'Staging (Recommended)', description: 'Safe validation environment'},
            {label: 'Production', description: 'Live environment'},
          ],
        },
      ],
    },
  });
  const qPromptId = x.call('session/prompt', {sessionId, prompt: [{type: 'text', text: 'Ask for environment'}]});
  const qRpc = await x.take(m => m.method === 'session/request_user_input');
  expect(qRpc.params).toMatchObject({
    sessionId,
    questions: [{id: 'target_env', header: 'Environment'}],
  });
  x.send({id: qRpc.id, result: {answers: {target_env: {answers: ['Staging (Recommended)']}}}});
  expect((await x.response(qPromptId)).result).toEqual({stopReason: 'end_turn'});
  expect(x.offeredTools[0]).toContain('request_user_input');
  expect(x.toolResultsSeen.some(content => content.includes('Staging (Recommended)'))).toBe(true);

  // 2b. Switch to plan mode and test exit_plan_mode -> session/request_plan_approval.
  expect((await x.response(x.call('session/set_mode', {sessionId, modeId: 'plan'}))).result).toEqual({});

  // First attempt: editor tries to return forbidden bypassPermissions -> rejected safely, stays in plan mode.
  x.setTool({
    name: 'exit_plan_mode',
    input: {title: 'Test Plan', plan: '# Plan\n1. Inspect code\n2. Apply fix'},
  });
  const badPlanPromptId = x.call('session/prompt', {sessionId, prompt: [{type: 'text', text: 'Propose plan 1'}]});
  const badPlanRpc = await x.take(m => m.method === 'session/request_plan_approval');
  expect(badPlanRpc.params).toMatchObject({sessionId, title: 'Test Plan'});
  x.send({id: badPlanRpc.id, result: {mode: 'bypassPermissions'}});
  expect((await x.response(badPlanPromptId)).result).toEqual({stopReason: 'end_turn'});
  const stillPlanStatus = await x.runTextCommand(sessionId, '/status');
  expect(stillPlanStatus.text).toContain('Permission mode: plan');

  // Second attempt: editor approves with acceptEdits -> transitions mode and emits current_mode_update.
  x.setTool({
    name: 'exit_plan_mode',
    input: {title: 'Approved Plan', plan: '# Plan\n1. Implement feature\n2. Run tests'},
  });
  const planPromptId = x.call('session/prompt', {sessionId, prompt: [{type: 'text', text: 'Propose plan 2'}]});
  const planRpc = await x.take(m => m.method === 'session/request_plan_approval');
  expect(planRpc.params).toMatchObject({
    sessionId,
    title: 'Approved Plan',
    plan: '# Plan\n1. Implement feature\n2. Run tests',
  });
  x.send({id: planRpc.id, result: {mode: 'acceptEdits'}});
  expect((await x.response(planPromptId)).result).toEqual({stopReason: 'end_turn'});
  const afterPlanStatus = await x.runTextCommand(sessionId, '/status');
  expect(afterPlanStatus.text).toContain('Permission mode: acceptEdits');
  expect(
    x.messages.some(
      m =>
        updateOf(m, 'current_mode_update') &&
        (m.params?.update as {currentModeId?: string})?.currentModeId === 'acceptEdits',
    ),
  ).toBe(true);
});
