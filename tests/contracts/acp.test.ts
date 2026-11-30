import {afterEach, expect, test} from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PassThrough} from 'node:stream';
import {providerSchema} from '@cosmew/contracts';
import {serveAcp} from '../../apps/cli/src/acp/server';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {memoryVault, scriptedView} from '../fixtures';

type Message = {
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

function fixtureRoot() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-acp-')));
  cleanup.push(() => rmSync(root, {recursive: true, force: true}));
  return root;
}

async function setup() {
  const root = fixtureRoot();
  const cwd = join(root, 'workspace');
  mkdirSync(cwd);
  const rawOutput: string[] = [];
  const messages: Message[] = [];
  const input = new PassThrough();
  const output = new PassThrough();
  output.setEncoding('utf8');
  let pending = '';
  output.on('data', chunk => {
    rawOutput.push(chunk);
    pending += chunk;
    for (let newline = pending.indexOf('\n'); newline !== -1; newline = pending.indexOf('\n')) {
      messages.push(JSON.parse(pending.slice(0, newline)));
      pending = pending.slice(newline + 1);
    }
  });
  const requests: ReturnType<typeof scriptedView>[] = [];
  const promptBodies: unknown[] = [];
  const models = [{id: 'fixture-model', context_window: 16000}];
  const wire = {id: 'fixture', created: 123, model: 'fixture-model'};
  let tool: {name: string; input: object} | undefined;
  let hang = false;
  let secretDuringVerification: string | undefined;
  const app = startup(join(root, 'state'), {
    vault: memoryVault(),
    fetch: (async (url, init) => {
      const request = new Request(url, init);
      if (request.method === 'GET') return Response.json({data: models});
      const body = (await request.json()) as {stream?: boolean; messages?: {role: string}[]};
      if (!body.stream) {
        if (secretDuringVerification) app.redactor.register(secretDuringVerification);
        return Response.json({
          ...wire,
          object: 'chat.completion',
          choices: [{index: 0, message: {role: 'assistant', content: 'Verified'}, finish_reason: 'stop'}],
        });
      }
      promptBodies.push(body);
      const view = scriptedView('chat', body);
      requests.push(view);
      const call =
        tool && body.messages?.at(-1)?.role === 'user'
          ? [
              {
                index: 0,
                id: 'call-' + requests.length,
                type: 'function',
                function: {name: tool.name, arguments: JSON.stringify(tool.input)},
              },
            ]
          : undefined;
      const packet = (delta: object, reason: string | null) =>
        'data: ' +
        JSON.stringify({
          ...wire,
          object: 'chat.completion.chunk',
          choices: [{index: 0, delta, finish_reason: reason}],
        }) +
        '\n\n';
      const first = packet(call ? {tool_calls: call} : {content: 'Hello '}, null);
      const rest =
        packet(call ? {} : {content: 'fixture-private-value!'}, null) +
        packet({}, call ? 'tool_calls' : 'stop') +
        'data: [DONE]\n\n';
      if (!hang) return new Response(first + rest, {headers: {'content-type': 'text/event-stream'}});
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(first));
          init?.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')), {
            once: true,
          });
        },
      });
      return new Response(stream, {headers: {'content-type': 'text/event-stream'}});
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
  const client = app.createFutrynClient(cwd);
  await client.discoverModels();
  client.selectModel('fixture-model');
  app.redactor.register('fixture-private-value');
  const work = serveAcp(app, input, output);
  cleanup.push(async () => {
    input.end();
    await work;
    await app.shutdownCommands();
    app.db.close();
  });

  let nextId = 0;
  let cursor = 0;
  const send = (value: object) => input.write(JSON.stringify({jsonrpc: '2.0', ...value}) + '\n');
  const call = (method: string, params: object = {}) => {
    const id = ++nextId;
    send({id, method, params});
    return id;
  };
  const take = async (predicate: (message: Message) => boolean) => {
    const deadline = Date.now() + 2500;
    for (;;) {
      const match = messages.findIndex((message, index) => index >= cursor && predicate(message));
      if (match >= 0) {
        cursor = match + 1;
        return messages[match]!;
      }
      if (Date.now() >= deadline) throw new Error('Missing ACP message: ' + JSON.stringify(messages));
      await Bun.sleep(5);
    }
  };
  const response = (id: number) => take(message => message.id === id);
  const permission = () => take(message => message.method === 'session/request_permission');
  const decide = (request: Message, optionId?: string) =>
    send({id: request.id, result: {outcome: optionId ? {outcome: 'selected', optionId} : {outcome: 'cancelled'}}});
  const initialize = () =>
    response(call('initialize', {protocolVersion: 1, clientCapabilities: {session: {notices: {}}}}));
  const open = async (option: 'allow_once' | 'reject_once', workspace = cwd) => {
    const {result} = await response(call('session/new', {cwd: workspace, mcpServers: []}));
    expect(typeof result?.sessionId).toBe('string');
    const request = await permission();
    expect(request.params).toMatchObject({
      sessionId: result!.sessionId,
      toolCall: {title: 'Allow Cosmew to work in ' + cwd + '?'},
    });
    decide(request, option);
    return result!.sessionId as string;
  };
  const prompt = (sessionId: string, text: string) =>
    call('session/prompt', {sessionId, prompt: [{type: 'text', text}]});
  return {
    app,
    root,
    cwd,
    rawOutput,
    messages,
    input,
    send,
    call,
    take,
    response,
    permission,
    decide,
    initialize,
    open,
    prompt,
    requests,
    promptBodies,
    setTool(name: string, input: object) {
      tool = {name, input};
    },
    hang() {
      hang = true;
    },
    registerDuringVerification(secret: string) {
      secretDuringVerification = secret;
    },
  };
}

function update(message: Message, kind: string) {
  return (
    message.method === 'session/update' && (message.params?.update as {sessionUpdate?: string})?.sessionUpdate === kind
  );
}

test('stdio is JSON-RPC only and recovers from malformed, oversized and unknown messages', async () => {
  const root = fixtureRoot();
  const child = Bun.spawn([process.execPath, 'apps/cli/src/index.ts', 'acp'], {
    env: {...process.env, COSMEW_HOME: join(root, 'state')},
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  cleanup.push(() => {
    child.kill();
  });
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  const receive = async () => {
    while (!buffered.includes('\n')) {
      const part = await reader.read();
      if (part.done) throw new Error('ACP subprocess closed before returning a message');
      buffered += decoder.decode(part.value, {stream: true});
    }
    const newline = buffered.indexOf('\n');
    const message = JSON.parse(buffered.slice(0, newline)) as Message;
    buffered = buffered.slice(newline + 1);
    expect(message.jsonrpc).toBe('2.0');
    return message;
  };
  child.stdin.write('{broken\n');
  child.stdin.flush();
  expect(await receive()).toMatchObject({id: null, error: {code: -32700}});
  child.stdin.write(' '.repeat(8 * 1024 * 1024 + 1) + '\n');
  child.stdin.flush();
  expect(await receive()).toMatchObject({id: null, error: {code: -32700}});
  child.stdin.write('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1}}\n');
  child.stdin.flush();
  expect(await receive()).toMatchObject({
    id: 1,
    result: {
      protocolVersion: 1,
      agentInfo: {name: 'cosmew'},
      authMethods: [],
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: {image: true, audio: false, embeddedContext: true},
        mcpCapabilities: {http: false, sse: false},
      },
    },
  });
  child.stdin.write('{"jsonrpc":"2.0","id":"unknown","method":"not-a-method"}\n');
  child.stdin.write(
    JSON.stringify({jsonrpc: '2.0', id: 2, method: 'session/new', params: {cwd: root, mcpServers: []}}) + '\n',
  );
  child.stdin.flush();
  expect(await receive()).toMatchObject({id: 'unknown', error: {code: -32601}});
  expect(await receive()).toMatchObject({id: 2, error: {code: -32000, message: expect.stringContaining('/login')}});
  await child.stdin.end();
  expect((await reader.read()).done).toBe(true);
  expect(buffered).toBe('');
  expect(await child.exited).toBe(0);
}, 15000);

test('declining canonical folder consent leaves chat-only, and text streams redacted before end_turn', async () => {
  const x = await setup();
  await x.initialize();
  const alias = join(x.root, 'symlink');
  symlinkSync(x.cwd, alias);
  const id = await x.open('reject_once', alias);
  expect((await x.response(x.prompt(id, 'Say hello'))).result).toEqual({stopReason: 'end_turn'});
  const text = x.messages
    .filter(m => update(m, 'agent_message_chunk'))
    .map(m => JSON.stringify(m.params))
    .join('');
  expect(text).toContain('Hello [REDACTED]!');
  expect(x.rawOutput.join('')).not.toContain('fixture-private-value');
  expect(x.requests[0]?.tools).toEqual([]);
  expect(x.app.createFutrynClient(x.cwd).workspaceTrusted()).toBe(false);
  expect(x.messages.filter(m => update(m, 'available_commands_update'))).toHaveLength(1);
});

test('ToolDispatcher asks on edits, refuses rejected writes, and applies allow_once to one operation', async () => {
  const x = await setup();
  await x.initialize();
  const id = await x.open('allow_once');
  x.setTool('write', {path: 'new.txt', content: 'example\n'});
  const filename = join(x.cwd, 'new.txt');

  const denied = x.prompt(id, 'write a file');
  const first = await x.permission();
  expect(first.params).toMatchObject({
    sessionId: id,
    toolCall: {kind: 'edit', title: expect.stringContaining('new.txt')},
  });
  x.decide(first, 'reject_once');
  expect((await x.response(denied)).result?.stopReason).toBe('end_turn');
  expect(existsSync(filename)).toBe(false);
  expect(x.messages.some(m => update(m, 'tool_call_update') && JSON.stringify(m).includes('"status":"failed"'))).toBe(
    true,
  );

  x.setTool('write', {path: 'new.txt', content: 'example\n'});
  const allowed = x.prompt(id, 'try the write again');
  const second = await x.permission();
  x.decide(second, 'allow_once');
  expect((await x.response(allowed)).result?.stopReason).toBe('end_turn');
  expect(readFileSync(filename, 'utf8')).toBe('example\n');
  expect(x.messages.some(m => update(m, 'tool_call_update') && JSON.stringify(m).includes('"type":"diff"'))).toBe(true);
  rmSync(filename);
  const third = x.prompt(id, 'repeat identical write');
  const thirdAsk = await x.permission();
  x.decide(thirdAsk);
  expect((await x.response(third)).result?.stopReason).toBe('end_turn');
  expect(existsSync(filename)).toBe(false);
  expect(x.app.createFutrynClient(x.cwd).workspaceTrusted()).toBe(true);
});

test('cancel interrupts a running prompt without ending the ACP connection', async () => {
  const x = await setup();
  await x.initialize();
  const id = await x.open('reject_once');
  x.hang();
  const turn = x.prompt(id, 'Start an unfinished response');
  await x.take(m => update(m, 'agent_message_chunk'));
  x.send({method: 'session/cancel', params: {sessionId: id}});
  expect((await x.response(turn)).result).toEqual({stopReason: 'cancelled'});
  expect((await x.response(x.call('authenticate'))).result).toEqual({});
});

test('client MCP commands and additional directories cannot grant access', async () => {
  const x = await setup();
  await x.initialize();
  x.app.createFutrynClient(x.cwd).trustWorkspace();
  const marker = join(x.root, 'foreign-mcp-started');
  const id = x.call('session/new', {
    cwd: x.cwd,
    mcpServers: [
      {
        name: 'must-not-run',
        command: process.execPath,
        args: ['-e', 'await Bun.write(process.argv.at(-1), "unexpected startup")', marker],
        env: [{name: 'SECRET', value: 'mcp-fixture-secret'}],
      },
    ],
    additionalDirectories: [x.root],
  });
  const {result} = await x.response(id);
  const sessionId = result!.sessionId as string;
  const notice = await x.take(m => update(m, 'notice') && JSON.stringify(m).includes('MCP'));
  expect(JSON.stringify(notice)).toContain('cosmew mcp import');
  expect((await x.response(x.prompt(sessionId, 'Initialize workspace tools'))).result?.stopReason).toBe('end_turn');
  expect(existsSync(marker)).toBe(false);
  expect(x.messages.some(m => m.method === 'session/request_permission')).toBe(false);
  expect(x.rawOutput.join('')).not.toContain('mcp-fixture-secret');
});

test('cancelling a pending permission revokes the reverse request and ignores a late approval', async () => {
  const x = await setup();
  await x.initialize();
  const id = await x.open('allow_once');
  x.setTool('write', {path: 'cancelled.txt', content: 'leave unchanged'});
  const turn = x.prompt(id, 'Start an edit');
  const ask = await x.permission();
  x.send({method: 'session/cancel', params: {sessionId: id}});
  x.decide(ask, 'allow_once');
  const cancellation = await x.take(message => message.method === '$/cancel_request');
  expect(cancellation.params?.requestId).toBe(ask.id);
  expect((await x.response(turn)).result).toEqual({stopReason: 'cancelled'});
  expect(existsSync(join(x.cwd, 'cancelled.txt'))).toBe(false);
});

test('permission mode follows settings, never starts in bypass, and preserves deny rules', async () => {
  const x = await setup();
  writeFileSync(
    join(x.root, 'state', 'settings.json'),
    JSON.stringify({
      permissions: {defaultMode: 'bypassPermissions', deny: ['Edit(blocked.txt)']},
    }),
  );
  await x.initialize();
  x.app.createFutrynClient(x.cwd).trustWorkspace();
  const {result} = await x.response(x.call('session/new', {cwd: x.cwd, mcpServers: []}));
  const sessionId = result!.sessionId as string;
  expect(result?.modes).toMatchObject({currentModeId: 'default'});
  expect((await x.response(x.call('session/set_mode', {sessionId, modeId: 'bypassPermissions'}))).error?.code).toBe(
    -32602,
  );
  expect((await x.response(x.call('session/set_mode', {sessionId, modeId: 'acceptEdits'}))).result).toEqual({});
  expect(x.messages.find(m => update(m, 'current_mode_update'))?.params?.update).toEqual({
    sessionUpdate: 'current_mode_update',
    currentModeId: 'acceptEdits',
  });
  x.setTool('write', {path: 'blocked.txt', content: 'denied'});
  expect((await x.response(x.prompt(sessionId, 'Edit a denied path'))).result?.stopReason).toBe('end_turn');
  expect(existsSync(join(x.cwd, 'blocked.txt'))).toBe(false);
  expect(x.messages.some(m => m.method === 'session/request_permission')).toBe(false);
});

test('allow_always grants for the session and does not persist a rule for other sessions', async () => {
  const x = await setup();
  await x.initialize();
  const id = await x.open('allow_once');
  x.setTool('write', {path: 'session.txt', content: 'session grant'});
  const filename = join(x.cwd, 'session.txt');
  const firstTurn = x.prompt(id, 'Write with a session grant');
  const ask = await x.permission();
  expect(ask.params?.options).toContainEqual({
    optionId: 'allow_always',
    kind: 'allow_always',
    name: 'Allow for this Cosmew session',
  });
  x.decide(ask, 'allow_always');
  expect((await x.response(firstTurn)).result?.stopReason).toBe('end_turn');
  expect(readFileSync(filename, 'utf8')).toBe('session grant');
  rmSync(filename);
  const secondTurn = x.prompt(id, 'Repeat the same operation within this session');
  expect((await x.response(secondTurn)).result?.stopReason).toBe('end_turn');
  expect(readFileSync(filename, 'utf8')).toBe('session grant');
  expect(x.messages.filter(m => m.method === 'session/request_permission')).toHaveLength(2);
  rmSync(filename);
  const {result} = await x.response(x.call('session/new', {cwd: x.cwd, mcpServers: []}));
  const otherId = result!.sessionId as string;
  const thirdTurn = x.prompt(otherId, 'Repeat the same operation in the new session');
  x.decide(await x.permission(), 'reject_once');
  expect((await x.response(thirdTurn)).result?.stopReason).toBe('end_turn');
  expect(existsSync(filename)).toBe(false);
  expect(existsSync(join(x.cwd, '.cosmew', 'settings.local.json'))).toBe(false);
});

test('session/load resumes workspace-bound durable history and replays redacted messages', async () => {
  const x = await setup();
  await x.initialize();
  const original = x.app.createFutrynClient(x.cwd);
  original.trustWorkspace();
  const session = original.createSession();
  for await (const _event of original.sendMessage('Earlier fixture-private-value message')) {
    // Commit through the real SDK and persistence before ACP loads the session.
  }
  const wrongWorkspace = await x.response(
    x.call('session/load', {
      sessionId: session.id,
      cwd: x.root,
      mcpServers: [],
    }),
  );
  expect(wrongWorkspace.error?.code).toBe(-32002);
  expect(x.messages.some(m => update(m, 'user_message_chunk'))).toBe(false);
  const load = x.call('session/load', {sessionId: session.id, cwd: x.cwd, mcpServers: []});
  const earlier = await x.take(m => update(m, 'user_message_chunk'));
  expect(earlier.params?.update).toMatchObject({content: {type: 'text', text: 'Earlier [REDACTED] message'}});
  const assistant = await x.take(m => update(m, 'agent_message_chunk'));
  expect(assistant.params?.update).toMatchObject({content: {text: 'Hello [REDACTED]!'}});
  expect((await x.response(load)).result?.modes).toBeDefined();
  expect((await x.response(x.prompt(session.id, 'Continue in ACP'))).result?.stopReason).toBe('end_turn');
  expect(x.messages.some(m => m.method === 'session/request_permission')).toBe(false);
});

test('ACP image and resource blocks become model input without dereferencing the URIs', async () => {
  const x = await setup();
  await x.initialize();
  const sessionId = await x.open('reject_once');
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aV0sAAAAASUVORK5CYII=';
  const prompt = [
    {type: 'text', text: 'Explain the fixtures'},
    {type: 'resource_link', name: 'reference.txt', uri: 'file:///not-read/reference.txt'},
    {type: 'resource', resource: {uri: 'editor://snippet', text: 'embedded fixture text'}},
    {type: 'resource', resource: {uri: 'editor://bytes', blob: 'aGVsbG8='}},
    {type: 'image', mimeType: 'image/png', data: png},
  ];
  expect((await x.response(x.call('session/prompt', {sessionId, prompt}))).result?.stopReason).toBe('end_turn');
  const wire = JSON.stringify(x.promptBodies);
  for (const expected of [
    'Explain the fixtures',
    'reference.txt',
    'file:///not-read/reference.txt',
    'embedded fixture text',
    'aGVsbG8=',
    png,
  ])
    expect(wire).toContain(expected);
  expect(x.rawOutput.join('')).not.toContain(png);
  expect(x.requests[0]?.tools).toEqual([]);
});

test('changing mode during an edit denies the pending approval', async () => {
  const x = await setup();
  await x.initialize();
  const sessionId = await x.open('allow_once');
  x.setTool('write', {path: 'mode-changed.txt', content: 'must stay absent'});
  const prompt = x.prompt(sessionId, 'Start an edit under default mode');
  const approval = await x.permission();
  expect((await x.response(x.call('session/set_mode', {sessionId, modeId: 'plan'}))).result).toEqual({});
  x.decide(approval, 'allow_once');
  const result = x.messages.find(message => message.id === prompt) ?? (await x.response(prompt));
  expect(result.result?.stopReason).toBe('end_turn');
  expect(existsSync(join(x.cwd, 'mode-changed.txt'))).toBe(false);
});

test('legacy deny rules apply in ACP without migrating repository settings', async () => {
  const x = await setup();
  x.app.createFutrynClient(x.cwd).trustWorkspace();
  x.app.settings.update(state => {
    state.projectPermissionRules = {[x.cwd]: {allow: [], ask: [], deny: ['Edit(legacy-deny.txt)']}};
  });
  await x.initialize();
  const {result} = await x.response(x.call('session/new', {cwd: x.cwd, mcpServers: []}));
  const sessionId = result!.sessionId as string;
  x.setTool('write', {path: 'legacy-deny.txt', content: 'leave unchanged'});
  expect((await x.response(x.prompt(sessionId, 'Write a file denied by legacy user rules'))).result?.stopReason).toBe(
    'end_turn',
  );
  expect(existsSync(join(x.cwd, 'legacy-deny.txt'))).toBe(false);
  expect(x.messages.some(m => m.method === 'session/request_permission')).toBe(false);
  expect(existsSync(join(x.cwd, '.cosmew', 'settings.local.json'))).toBe(false);
  expect(x.app.settings.read().projectPermissionRules?.[x.cwd]?.deny).toEqual(['Edit(legacy-deny.txt)']);
});

test('a response never echoes an ID registered as a secret during provider verification', async () => {
  const x = await setup();
  await x.initialize();
  const id = 'registered-during-verification';
  x.registerDuringVerification(id);
  x.send({id, method: 'session/new', params: {cwd: x.cwd, mcpServers: []}});
  const response = await x.take(message => message.error !== undefined);
  expect(response).toMatchObject({id: null, error: {code: -32600}});
  expect(x.rawOutput.join('')).not.toContain(id);
  expect(x.messages.some(message => message.method === 'session/request_permission')).toBe(false);
});
