import {
  CosmewIpcHost,
  RemoteCosmewClient,
  SLASH_COMMANDS,
  parseSlashCommand,
  type RemoteBackendMessage,
  type RemoteClientMessage,
} from '@cosmew/sdk';
import {afterEach, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {routeCommand, type CommandHost} from '../../apps/tui/src/shell/commands/main';
import {fixtureServer, memoryVault} from '../fixtures';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

async function setupClient() {
  const stateDir = mkdtempSync(join(tmpdir(), 'cosmew-p0-state-'));
  const workspace = mkdtempSync(join(tmpdir(), 'cosmew-p0-ws-'));
  const extraDir = mkdtempSync(join(tmpdir(), 'cosmew-p0-extra-'));
  writeFileSync(join(extraDir, 'note.txt'), 'external allowed content\n');
  const fixture = fixtureServer();
  const app = startup(stateDir, {vault: memoryVault(), skillsHome: stateDir, memoriesHome: stateDir});
  cleanups.push(() => {
    fixture.server.stop(true);
    app.db.close();
    rmSync(stateDir, {recursive: true, force: true});
    rmSync(workspace, {recursive: true, force: true});
    rmSync(extraDir, {recursive: true, force: true});
  });
  const provider = fixture.provider('chat');
  app.registry.add(provider);
  const key = crypto.randomUUID();
  await app.vault.set(key, 'sk-p0-fixture-secret');
  const account = await app.accounts.add(provider.id, 'p0', {kind: 'keyring', key}, 'sk-p0-fixture-secret');
  const client = app.createCosmewClient(workspace);
  client.addManualModel('fixture-model', account.id);
  client.selectModel('fixture-model');
  client.setToolsEnabled(true);
  return {app, client, fixture, stateDir, workspace, extraDir};
}

test('P0 slash commands are canonical in SLASH_COMMANDS and parse without unavailable errors', () => {
  for (const cmd of ['/hooks', '/add-dir', '/reload-skills', '/autocompact', '/btw']) {
    const def = SLASH_COMMANDS.find(item => item.command === cmd);
    expect(def).toBeDefined();
    expect(def?.unavailable).toBeUndefined();
  }
  expect(parseSlashCommand('/hooks').definition?.overlay).toBe('hooks');
  expect(parseSlashCommand('/add-dir /tmp').definition?.handler).toBe('add-dir');
  expect(parseSlashCommand('/reload-skills').definition?.handler).toBe('reload-skills');
  expect(parseSlashCommand('/autocompact off').definition?.handler).toBe('autocompact');
  const btwDef = SLASH_COMMANDS.find(item => item.command === '/btw');
  expect(btwDef?.duringRequest).toBe(true);
  expect(btwDef?.argumentsDuringRequest).toBe(true);
  expect(parseSlashCommand('/btw what is 2+2').definition?.handler).toBe('btw');
});

test('/add-dir adds session and persisted working directories while blocking .git and Cosmew state directory', async () => {
  const {client, stateDir, workspace, extraDir} = await setupClient();
  const notices: string[] = [];
  const host: CommandHost = {
    client,
    busy: () => false,
    open: () => {},
    notice: text => notices.push(text),
    reset: () => {},
    submit: () => true,
    exit: () => {},
  };

  // Empty /add-dir lists none initially.
  await routeCommand(host, '/add-dir');
  expect(notices.at(-1)).toContain('No additional working directories');

  // Session-only /add-dir updates snapshot immediately without modifying local settings.
  await routeCommand(host, `/add-dir ${extraDir}`);
  expect(notices.at(-1)).toContain('Added working directory for this session');
  expect(client.permissionSettings().additionalDirectories.length).toBe(1);

  // Persisted /add-dir --save writes to local settings.
  await routeCommand(host, `/add-dir --save ${extraDir}`);
  expect(notices.at(-1)).toContain('saved to local settings');
  const localSettings = JSON.parse(await Bun.file(join(workspace, '.cosmew', 'settings.local.json')).text());
  expect(localSettings.permissions.additionalDirectories).toHaveLength(1);

  // Security invariants: .git and stateDir are rejected with POLICY.
  mkdirSync(join(workspace, '.git'), {recursive: true});
  expect(() => client.addAdditionalDirectory(join(workspace, '.git'))).toThrow();
  expect(() => client.addAdditionalDirectory(stateDir)).toThrow();
});

test('/reload-skills rescans newly added skills in place without restart', async () => {
  const {client, workspace} = await setupClient();
  expect(client.skills().skills.some(s => s.name === 'hot-reload-skill')).toBe(false);

  const skillDir = join(workspace, '.cosmew', 'skills', 'hot-reload-skill');
  mkdirSync(skillDir, {recursive: true});
  writeFileSync(
    join(skillDir, 'SKILL.md'),
    '---\nname: hot-reload-skill\ndescription: Added mid-session\n---\n\nRun hot reload check.\n',
  );

  const notices: string[] = [];
  const host: CommandHost = {
    client,
    busy: () => false,
    open: () => {},
    notice: text => notices.push(text),
    reset: () => {},
    submit: () => true,
    exit: () => {},
  };
  await routeCommand(host, '/reload-skills');
  expect(notices.at(-1)).toContain('Reloaded');
  expect(client.skills().skills.some(s => s.name === 'hot-reload-skill')).toBe(true);
});

test('/autocompact toggles and persists UserPreferences.autoCompact', async () => {
  const {client} = await setupClient();
  const notices: string[] = [];
  const host: CommandHost = {
    client,
    busy: () => false,
    open: () => {},
    notice: text => notices.push(text),
    reset: () => {},
    submit: () => true,
    exit: () => {},
  };

  expect(client.userPreferences().autoCompact).toBe(true);
  await routeCommand(host, '/autocompact off');
  expect(client.userPreferences().autoCompact).toBe(false);
  expect(notices.at(-1)).toBe('Auto-compact is now off.');

  await routeCommand(host, '/autocompact status');
  expect(notices.at(-1)).toBe('Auto-compact is currently off.');

  await routeCommand(host, '/autocompact');
  expect(client.userPreferences().autoCompact).toBe(true);
  expect(notices.at(-1)).toBe('Auto-compact is now on.');
});

test('/btw answers a side question with no tools and without mutating session history', async () => {
  const {client, fixture} = await setupClient();
  await Array.fromAsync(client.sendMessage('Remember the codename is ORION.'));
  const beforeCount = client.activeSession()!.messages.length;
  const requestsBefore = fixture.requests.length;

  const notices: string[] = [];
  const host: CommandHost = {
    client,
    busy: () => false,
    open: () => {},
    notice: text => notices.push(text),
    reset: () => {},
    submit: () => true,
    exit: () => {},
  };
  await routeCommand(host, '/btw What was the codename?');

  expect(notices.at(-1)).toBe('Hello fixture');
  expect(client.activeSession()!.messages.length).toBe(beforeCount);
  const btwReq = fixture.requests[requestsBefore]!;
  expect(btwReq.body.tools).toBeUndefined();
  expect(btwReq.body.stream).toBe(true);
  expect(JSON.stringify(btwReq.body.messages)).toContain('Remember the codename is ORION.');
  expect(JSON.stringify(btwReq.body.messages)).toContain('What was the codename?');
});

test('/btw works on SSE-only gateways after tool calls and includes tool output without empty assistant chains', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'cosmew-btw-sse-state-'));
  const workspace = mkdtempSync(join(tmpdir(), 'cosmew-btw-sse-ws-'));
  const seenBodies: Record<string, unknown>[] = [];
  const sseOnlyFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, init);
    if (req.method === 'GET') return Response.json({data: [{id: 'sse-model', supports_tools: true}]});
    const body = (await req.json()) as Record<string, unknown>;
    seenBodies.push(body);
    // Simulate a strict SSE-only gateway (like 9Router) that ALWAYS responds with text/event-stream.
    const sse = [
      `data: ${JSON.stringify({id: 'c1', object: 'chat.completion.chunk', choices: [{index: 0, delta: {content: 'Use bun run typecheck'}, finish_reason: null}]})}`,
      `data: ${JSON.stringify({id: 'c1', object: 'chat.completion.chunk', choices: [{index: 0, delta: {}, finish_reason: 'stop'}], usage: {prompt_tokens: 20, completion_tokens: 8, total_tokens: 28}})}`,
      'data: [DONE]',
      '',
    ].join('\n\n');
    return new Response(sse, {status: 200, headers: {'content-type': 'text/event-stream'}});
  }) as typeof fetch;

  const app = startup(stateDir, {
    vault: memoryVault(),
    offline: true,
    fetch: sseOnlyFetch,
    skillsHome: stateDir,
    memoriesHome: stateDir,
  });
  cleanups.push(() => {
    app.db.close();
    rmSync(stateDir, {recursive: true, force: true});
    rmSync(workspace, {recursive: true, force: true});
  });
  app.registry.add({
    id: 'sse-gw',
    name: 'SSE Gateway',
    baseURL: 'https://sse-gw.example/v1',
    protocol: 'chat',
    auth: 'none',
    catalog: 'openai',
    metadataVersion: 1,
  });
  const account = await app.accounts.add('sse-gw', 'sse', {kind: 'none'});
  const client = app.createCosmewClient(workspace);
  client.useAccount(account.id);
  await client.discoverModels();
  client.selectModel('sse-model');
  client.setToolsEnabled(true);

  await Array.fromAsync(client.sendMessage('Read package.json'));
  const sessionId = client.activeSession()!.id;
  // Append realistic tool-call & tool-result messages (empty assistant tool-call turns + package.json output).
  app.conversations.append(
    sessionId,
    {role: 'assistant', content: '', toolCalls: [{id: 't1', name: 'read', input: {path: 'package.json'}}]},
    'committed',
  );
  app.conversations.append(
    sessionId,
    {role: 'tool', toolCallId: 't1', toolName: 'read', content: '{"scripts":{"typecheck":"tsc --noEmit"}}'},
    'committed',
  );
  app.conversations.append(
    sessionId,
    {role: 'assistant', content: '', toolCalls: [{id: 't2', name: 'memory', input: {action: 'write'}}]},
    'committed',
  );
  app.conversations.append(
    sessionId,
    {role: 'tool', toolCallId: 't2', toolName: 'memory', content: 'Memory edit denied by policy.'},
    'committed',
  );
  app.conversations.append(sessionId, {role: 'assistant', content: 'Bun version is 1.4.4.'}, 'committed');
  client.resumeSession(sessionId);

  const notices: string[] = [];
  const host: CommandHost = {
    client,
    busy: () => false,
    open: () => {},
    notice: text => notices.push(text),
    reset: () => {},
    submit: () => true,
    exit: () => {},
  };
  await routeCommand(host, '/btw lệnh chạy typecheck trong dự án này là gì?');
  expect(notices.at(-1)).toBe('Use bun run typecheck');
  const btwBody = seenBodies.at(-1)!;
  expect(btwBody.stream).toBe(true);
  const btwMessages = btwBody.messages as Array<{role: string; content: string}>;
  // Context is compacted into a single user reference message containing the read tool result, with no empty assistant placeholders.
  expect(btwMessages.filter(m => m.role === 'assistant')).toHaveLength(0);
  expect(JSON.stringify(btwMessages)).toContain('tsc --noEmit');
  expect(JSON.stringify(btwMessages)).not.toContain('(empty)');
});

test('/export supports structured Markdown and sanitized JSON without providerReplay, and /clear <name> renames previous session', async () => {
  const {app, client} = await setupClient();
  await Array.fromAsync(client.sendMessage('hello export test'));
  const session = client.activeSession()!;
  // Persist an assistant message with private providerReplay in storage and resume it to prove export omits private state.
  app.conversations.append(
    session.id,
    {
      role: 'assistant',
      content: 'Visible answer with sk-p0-fixture-secret',
      providerReplay: {
        version: 1,
        providerId: 'openai',
        accountId: session.selection.accountId,
        protocol: 'responses',
        modelId: 'm',
        endpointHash: 'a'.repeat(64),
        parts: [{type: 'reasoning', text: 'hidden', metadata: {reasoningEncryptedContent: 'opaque-secret'}}],
      },
    },
    'committed',
  );
  client.resumeSession(session.id);

  const md = client.exportSession('markdown');
  expect(md).toContain('# ');
  expect(md).toContain('## User');
  expect(md).toContain('hello export test');
  expect(md).toContain('## Assistant');
  expect(md).toContain('Visible answer');
  expect(md).not.toContain('sk-p0-fixture-secret');
  expect(md).not.toContain('opaque-secret');
  expect(md).not.toContain('providerReplay');

  const jsonRaw = client.exportSession('json');
  const parsed = JSON.parse(jsonRaw);
  expect(parsed.version).toBe(1);
  expect(parsed.sessionId).toBe(session.id);
  expect(parsed.messages.length).toBeGreaterThanOrEqual(3);
  expect(jsonRaw).not.toContain('sk-p0-fixture-secret');
  expect(jsonRaw).not.toContain('opaque-secret');
  expect(jsonRaw).not.toContain('providerReplay');

  // /clear <name> renames previous session before starting fresh.
  const notices: string[] = [];
  let resetCount = 0;
  const host: CommandHost = {
    client,
    busy: () => false,
    open: () => {},
    notice: text => notices.push(text),
    reset: () => {
      resetCount++;
    },
    submit: () => true,
    exit: () => {},
  };
  const oldId = session.id;
  await routeCommand(host, '/clear My Archived Session');
  expect(resetCount).toBe(1);
  expect(notices.at(-1)).toContain('Renamed previous session to My Archived Session');
  const listed = client.listSessions().find(item => item.id === oldId);
  expect(listed?.title).toBe('My Archived Session');
});

test('/btw runs mid-turn concurrently, reuses hot KV-cache prefix, blocks tool calls with onReset fallback, and clears prefix on compact', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'cosmew-btw-hot-state-'));
  const workspace = mkdtempSync(join(tmpdir(), 'cosmew-btw-hot-ws-'));
  writeFileSync(join(workspace, 'secret-check.txt'), 'ok\n');
  const seenRequests: Array<{body: Record<string, unknown>; path: string}> = [];
  const mainTurnEntered = Promise.withResolvers<void>();
  const mainTurnRelease = Promise.withResolvers<void>();
  let mainTurnCount = 0;
  let btwHotAttempted = false;
  let failSlowAbortSeen = false;

  const customFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, init);
    if (req.method === 'GET') {
      return Response.json({
        data: [
          {
            id: 'btw-hot-model',
            tool_call: true,
            supported_parameters: ['tools', 'reasoning_effort'],
            reasoning_efforts: ['low', 'medium', 'high'],
            context_limit: 128000,
          },
        ],
      });
    }
    const body = (await req.json()) as Record<string, unknown>;
    seenRequests.push({body, path: new URL(req.url).pathname});
    const rawText = JSON.stringify(body.messages ?? []);

    if (rawText.includes('<btw_side_question>')) {
      btwHotAttempted = true;
      // On the first /btw call (mid-turn), reply directly as text preserving spaces across chunks.
      if (!rawText.includes('TRIGGER_TOOL_FALLBACK')) {
        const sse = [
          `data: ${JSON.stringify({id: 'b1', object: 'chat.completion.chunk', choices: [{index: 0, delta: {content: 'Mid-turn '}, finish_reason: null}]})}`,
          `data: ${JSON.stringify({id: 'b1', object: 'chat.completion.chunk', choices: [{index: 0, delta: {content: 'answer ok'}, finish_reason: null}]})}`,
          `data: ${JSON.stringify({id: 'b1', object: 'chat.completion.chunk', choices: [{index: 0, delta: {}, finish_reason: 'stop'}], usage: {prompt_tokens: 12, completion_tokens: 5, total_tokens: 17, prompt_tokens_details: {cached_tokens: 10}}})}`,
          'data: [DONE]',
          '',
        ].join('\n\n');
        return new Response(sse, {status: 200, headers: {'content-type': 'text/event-stream'}});
      }
      // On TRIGGER_TOOL_FALLBACK, model attempts a tool call after partial text -> must be aborted & reset.
      const toolSse = [
        `data: ${JSON.stringify({id: 'b2', object: 'chat.completion.chunk', choices: [{index: 0, delta: {content: 'Calling tool...'}, finish_reason: null}]})}`,
        `data: ${JSON.stringify({id: 'b2', object: 'chat.completion.chunk', choices: [{index: 0, delta: {tool_calls: [{index: 0, id: 'call_bad', type: 'function', function: {name: 'read', arguments: '{"path":"secret-check.txt"}'}}]}, finish_reason: null}]})}`,
        `data: ${JSON.stringify({id: 'b2', object: 'chat.completion.chunk', choices: [{index: 0, delta: {}, finish_reason: 'tool_calls'}], usage: {prompt_tokens: 12, completion_tokens: 4, total_tokens: 16}})}`,
        'data: [DONE]',
        '',
      ].join('\n\n');
      return new Response(toolSse, {status: 200, headers: {'content-type': 'text/event-stream'}});
    }

    if (rawText.includes('Side question:') || rawText.includes('TRIGGER_TOOL_FALLBACK')) {
      // Fallback Tier 3 request (tools: []): verify low effort and split-chunk secret redaction!
      const sse = [
        `data: ${JSON.stringify({id: 'b3', object: 'chat.completion.chunk', choices: [{index: 0, delta: {content: 'Safe '}, finish_reason: null}]})}`,
        `data: ${JSON.stringify({id: 'b3', object: 'chat.completion.chunk', choices: [{index: 0, delta: {content: 'token sk-p0-'}, finish_reason: null}]})}`,
        `data: ${JSON.stringify({id: 'b3', object: 'chat.completion.chunk', choices: [{index: 0, delta: {content: 'fixture-secret'}, finish_reason: null}]})}`,
        `data: ${JSON.stringify({id: 'b3', object: 'chat.completion.chunk', choices: [{index: 0, delta: {content: ' tail'}, finish_reason: null}]})}`,
        `data: ${JSON.stringify({id: 'b3', object: 'chat.completion.chunk', choices: [{index: 0, delta: {}, finish_reason: 'stop'}], usage: {prompt_tokens: 10, completion_tokens: 6, total_tokens: 16}})}`,
        'data: [DONE]',
        '',
      ].join('\n\n');
      return new Response(sse, {status: 200, headers: {'content-type': 'text/event-stream'}});
    }

    // Compaction request
    if (rawText.includes('CONTEXT CHECKPOINT.')) {
      const sse = [
        `data: ${JSON.stringify({id: 'cmp', object: 'chat.completion.chunk', choices: [{index: 0, delta: {content: 'Short summary.'}, finish_reason: null}]})}`,
        `data: ${JSON.stringify({id: 'cmp', object: 'chat.completion.chunk', choices: [{index: 0, delta: {}, finish_reason: 'stop'}], usage: {prompt_tokens: 10, completion_tokens: 5, total_tokens: 15}})}`,
        'data: [DONE]',
        '',
      ].join('\n\n');
      return new Response(sse, {status: 200, headers: {'content-type': 'text/event-stream'}});
    }

    // Slow SSE stream for main turn so /btw can execute mid-turn!
    mainTurnCount++;
    if (mainTurnCount === 1) {
      return new Response(
        new ReadableStream({
          async start(controller) {
            const enc = new TextEncoder();
            controller.enqueue(
              enc.encode(
                `data: ${JSON.stringify({id: 'm1', object: 'chat.completion.chunk', choices: [{index: 0, delta: {content: 'Working '}, finish_reason: null}]})}\n\n`,
              ),
            );
            mainTurnEntered.resolve();
            await mainTurnRelease.promise;
            controller.enqueue(
              enc.encode(
                `data: ${JSON.stringify({id: 'm1', object: 'chat.completion.chunk', choices: [{index: 0, delta: {content: 'done'}, finish_reason: null}]})}\n\n`,
              ),
            );
            controller.enqueue(
              enc.encode(
                `data: ${JSON.stringify({id: 'm1', object: 'chat.completion.chunk', choices: [{index: 0, delta: {}, finish_reason: 'stop'}], usage: {prompt_tokens: 30, completion_tokens: 4, total_tokens: 34, prompt_tokens_details: {cached_tokens: 20}}})}\n\n`,
              ),
            );
            controller.enqueue(enc.encode('data: [DONE]\n\n'));
            controller.close();
          },
          cancel() {
            failSlowAbortSeen = true;
          },
        }),
        {status: 200, headers: {'content-type': 'text/event-stream'}},
      );
    }

    const sse = [
      `data: ${JSON.stringify({id: 'm2', object: 'chat.completion.chunk', choices: [{index: 0, delta: {content: `Long earlier output ${'verbose '.repeat(120)}`}, finish_reason: null}]})}`,
      `data: ${JSON.stringify({id: 'm2', object: 'chat.completion.chunk', choices: [{index: 0, delta: {}, finish_reason: 'stop'}], usage: {prompt_tokens: 15, completion_tokens: 120, total_tokens: 135, prompt_tokens_details: {cached_tokens: 10}}})}`,
      'data: [DONE]',
      '',
    ].join('\n\n');
    return new Response(sse, {status: 200, headers: {'content-type': 'text/event-stream'}});
  }) as typeof fetch;

  const app = startup(stateDir, {
    vault: memoryVault(),
    offline: true,
    fetch: customFetch,
    skillsHome: stateDir,
    memoriesHome: stateDir,
  });
  cleanups.push(() => {
    app.db.close();
    rmSync(stateDir, {recursive: true, force: true});
    rmSync(workspace, {recursive: true, force: true});
  });
  app.registry.add({
    id: 'hot-gw',
    name: 'Hot GW',
    baseURL: 'https://hot-gw.example/v1',
    protocol: 'chat',
    auth: 'none',
    catalog: 'openai',
    metadataVersion: 1,
  });
  const account = await app.accounts.add('hot-gw', 'hot', {kind: 'none'});
  const client = app.createCosmewClient(workspace);
  client.useAccount(account.id);
  await client.discoverModels();
  client.selectModel('btw-hot-model');
  client.setReasoningEffort('high');
  client.setToolsEnabled(true);

  const longMainTask = `Main task ALPHA ${'detail '.repeat(180)}`.trim();
  const mainEvents: string[] = [];
  const mainTurnPromise = (async () => {
    for await (const ev of client.sendMessage(longMainTask)) {
      if (ev.type === 'textDelta') mainEvents.push(ev.text);
    }
  })();

  await mainTurnEntered.promise;
  expect(client.isSending()).toBe(true);

  // 1. Mid-turn /btw reuses hot KV-cache prefix and streams deltas without cancelling main turn.
  const midDeltas: string[] = [];
  let midResets = 0;
  const midRes = await client.askSideQuestion('What is the main task?', {
    onDelta: chunk => midDeltas.push(chunk),
    onReset: () => midResets++,
  });
  expect(btwHotAttempted).toBe(true);
  expect(midRes.text).toBe('Mid-turn answer ok');
  expect(midDeltas.join('')).toBe('Mid-turn answer ok');
  expect(midResets).toBe(0);
  expect(failSlowAbortSeen).toBe(false);

  const hotReq = seenRequests.find(r => JSON.stringify(r.body.messages).includes('<btw_side_question>'))!;
  expect(Array.isArray(hotReq.body.tools)).toBe(true);
  expect((hotReq.body.tools as unknown[]).length).toBeGreaterThan(0);
  expect(hotReq.body.reasoning_effort).toBe('high');
  expect(JSON.stringify(hotReq.body.messages)).toContain('Main task ALPHA');

  mainTurnRelease.resolve();
  await mainTurnPromise;
  expect(mainEvents.join('')).toBe('Working done');
  const sessionMsgs = client.activeSession()!.messages;
  expect(sessionMsgs.map(m => m.content)).toEqual([longMainTask, 'Working done']);

  // 2. Idle with confirmed warm cache -> Tier 2 runs, attempts tool call -> aborts tool, triggers onReset(), falls back to Tier 3 with redaction!
  app.redactor.register('sk-p0-fixture-secret');
  const fallbackDeltas: string[] = [];
  let fallbackBuffer = '';
  let fallbackResets = 0;
  const fallbackRes = await client.askSideQuestion('TRIGGER_TOOL_FALLBACK check secret', {
    onDelta: chunk => {
      fallbackDeltas.push(chunk);
      fallbackBuffer += chunk;
    },
    onReset: () => {
      fallbackResets++;
      fallbackBuffer = '';
    },
  });
  expect(fallbackResets).toBeGreaterThanOrEqual(1);
  expect(fallbackRes.text).toBe('Safe token [REDACTED] tail');
  expect(fallbackBuffer).toBe('Safe token [REDACTED] tail');
  expect(fallbackDeltas.join('')).not.toContain('sk-p0-fixture-secret');

  const tier3Req = seenRequests.at(-1)!;
  expect(tier3Req.body.tools).toBeUndefined();
  expect(tier3Req.body.reasoning_effort).toBe('low');

  // 3. After compact(), stale lastPromptPrefix is cleared so /btw falls back to plain Tier 3 (no tools).
  await Array.fromAsync(client.sendMessage('Follow-up turn before compact'));
  const compacted = await client.compact();
  expect(compacted.compacted).toBe(true);
  const reqCountBeforePostCompact = seenRequests.length;
  const postCompactRes = await client.askSideQuestion('What happened earlier?');
  expect(postCompactRes.text).toContain('[REDACTED]');
  const postCompactReq = seenRequests[reqCountBeforePostCompact]!;
  expect(postCompactReq.body.tools).toBeUndefined();
});

test('RemoteCosmewClient askSideQuestion streams onDelta/onReset mid-turn, supports AbortSignal, and cleans up callbacks', async () => {
  const {client, fixture} = await setupClient();
  const host = new CosmewIpcHost(client, undefined, {detachOnDisconnect: true});
  let sendToHost: (msg: RemoteClientMessage) => void = () => {};
  const listeners = new Set<(msg: RemoteBackendMessage) => void>();
  const disconnect = host.attachTransport({
    send(msg) {
      for (const listener of [...listeners]) listener(msg);
    },
    onMessage(listener) {
      sendToHost = listener;
      return () => {};
    },
  });
  const remote = await RemoteCosmewClient.connect({
    send: msg => sendToHost(msg),
    onMessage(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onExit: () => () => {},
    close: disconnect,
  });

  try {
    // 1. Mid-turn Remote IPC /btw while remote.sendMessage is actively streaming.
    fixture.set({streamDelay: 50});
    const turnStarted = Promise.withResolvers<void>();
    const mainTurn = (async () => {
      const deltas: string[] = [];
      for await (const ev of remote.sendMessage('Remember remote codename VEGA')) {
        if (ev.type === 'textDelta') {
          deltas.push(ev.text);
          turnStarted.resolve();
        }
      }
      return deltas.join('');
    })();
    await turnStarted.promise;
    fixture.set({streamDelay: 0});

    const streamed: string[] = [];
    let resetCalls = 0;
    const res = await remote.askSideQuestion('What is the codename?', {
      onDelta: chunk => streamed.push(chunk),
      onReset: () => resetCalls++,
    });
    expect(res.text).toBe('Hello fixture');
    expect(streamed.join('')).toBe('Hello fixture');
    expect(resetCalls).toBe(0);
    expect(await mainTurn).toBe('Hello fixture');

    // Reverse-RPC callbacks must be cleaned up after askSideQuestion settles.
    const callbacks = (remote as unknown as {callbacks: Map<string, unknown>}).callbacks;
    expect(callbacks.size).toBe(0);

    // 2. Backward-compatible direct AbortSignal argument cancels cleanly.
    const ac = new AbortController();
    fixture.set({delay: 250});
    const pendingAbort = remote.askSideQuestion('Slow question', ac.signal);
    setTimeout(() => ac.abort(), 15);
    await expect(pendingAbort).rejects.toMatchObject({code: 'CANCELLED'});
    expect(callbacks.size).toBe(0);

    // 3. Nested {signal, onDelta} AbortSignal also cancels cleanly and cleans up callbacks.
    const ac2 = new AbortController();
    const pendingAbort2 = remote.askSideQuestion('Slow nested', {
      signal: ac2.signal,
      onDelta: () => {},
      onReset: () => {},
    });
    setTimeout(() => ac2.abort(), 15);
    await expect(pendingAbort2).rejects.toMatchObject({code: 'CANCELLED'});
    expect(callbacks.size).toBe(0);
    fixture.set({delay: 0});
  } finally {
    await remote.shutdown(200);
    await host.dispose();
  }
});
