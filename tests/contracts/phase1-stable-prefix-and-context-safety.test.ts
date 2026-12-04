import {afterEach, beforeEach, expect, spyOn, test} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  accountSchema,
  providerSchema,
  requestSchema,
  type ForkedPromptPrefix,
  type ModelEvent,
  type ModelPort,
  type ModelRequest,
  type ProjectContextPort,
  type ToolCall,
  type ToolPort,
} from '@cosmew/contracts';
import {COMPACTION_PROMPT, Conversation, type ConversationOptions} from '@cosmew/core';
import {ProviderAdapter, ProviderTransport} from '@cosmew/models';
import {openPrivateDatabase, SqliteConversations} from '@cosmew/persistence';
import {ConfiguredNetworkPolicy, SessionGrants} from '@cosmew/security';
import {DEFAULT_SANDBOX_CONFIG, ToolDispatcher, type ToolDispatcherOptions} from '@cosmew/tools';
import {WorkspaceRoot} from '@cosmew/workspace';
import {compactSubagentResultForModel} from '../../packages/core/src/context/builder';
import {deriveContinuationLedger} from '../../packages/core/src/context/continuation-ledger';
import {fixtureFetch, memoryVault} from '../fixtures';
import {makeHarness} from '../fixtures/context-integrity';

const flagNames = [
  'COSMEW_OPT_MODE',
  'COSMEW_OPT_STABLE_PREFIX',
  'COSMEW_OPT_PROVIDER_CACHE',
  'COSMEW_OPT_TOOL_SCHEMA',
];
const cleanup: (() => void)[] = [];
beforeEach(() => {
  for (const name of flagNames) {
    const previous = process.env[name];
    cleanup.push(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
    delete process.env[name];
  }
});
afterEach(() => {
  for (const release of cleanup.splice(0).reverse()) release();
});

function directory() {
  const root = mkdtempSync(join(tmpdir(), 'cosmew-phase1-'));
  cleanup.push(() => rmSync(root, {force: true, recursive: true}));
  return root;
}

const selection = {accountId: crypto.randomUUID(), modelId: 'fixture'};
const read = {name: 'read', capability: 'fs.read', description: 'Read a file', inputSchema: {type: 'object'}} as const;
const call = (id: string, name = read.name as string, input: Record<string, unknown> = {}): ToolCall => ({
  id,
  name,
  input,
});
const finished = (finishReason = 'stop', inputTokens = 30): ModelEvent => ({
  type: 'completed',
  finishReason,
  usage: {inputTokens, outputTokens: 5, costUSD: 0},
});
const answer = (text: string): ModelEvent[] => [{type: 'textDelta', text}, finished()];
const toolRound = (tool: ToolCall, inputTokens?: number): ModelEvent[] => [
  {type: 'toolCallComplete', call: tool},
  finished('tool_calls', inputTokens),
];

function harness(
  reply: (round: number, request: ModelRequest) => ModelEvent[],
  options: ConversationOptions = {},
  tools?: ToolPort,
  project?: ProjectContextPort,
) {
  const db = openPrivateDatabase(directory());
  cleanup.push(() => db.close());
  const store = new SqliteConversations(db);
  const requests: ModelRequest[] = [];
  const model: ModelPort = {
    async generate() {
      throw new Error('Unexpected generate');
    },
    async *stream(request) {
      yield* reply(requests.push(request) - 1, request);
    },
  };
  const create = (id?: string) =>
    new Conversation(selection, model, store, id ? {id, messages: []} : undefined, tools, undefined, project, options);
  return {create, requests, store};
}

async function send(conversation: Conversation, prompt: string) {
  for await (const _ of conversation.send(prompt)) void _;
}

test.each(['on', 'off'] as const)(
  'project context refreshes and opening blocks last one turn with optimization %s',
  async mode => {
    process.env.COSMEW_OPT_MODE = mode;
    let epoch = 1;
    const root = directory();
    const h = harness(
      () => answer('Acknowledged.'),
      {
        skills: {
          instructions: () => `skill catalog ${epoch}`,
          loadPrompt: async prompt => (prompt.startsWith('@example') ? ['skill body', 'file lines'] : []),
        },
        contextNotes: () => [`context note ${epoch}`],
        memories: {context: () => `memory ${epoch}`},
        hooks: {
          snapshot: () => ({supported: true, hooks: []}),
          async run({event, prompt}) {
            const additionalContext =
              event === 'SessionStart'
                ? 'start marker'
                : event === 'UserPromptSubmit'
                  ? `submit for ${prompt}`
                  : undefined;
            return {action: 'continue', events: [], additionalContext};
          },
        },
      },
      undefined,
      {
        async load() {
          const content = `project ${epoch}`;
          return {
            root,
            workingDirectory: null,
            content,
            budgetBytes: 100,
            usedBytes: Buffer.byteLength(content),
            fingerprint: 'fixture-' + epoch,
            loadedAt: new Date().toISOString(),
            sources: [],
            diagnostics: [],
          };
        },
      },
    );
    const conversation = h.create();
    const first = '@example @notes.txt:9';
    await send(conversation, first);
    const one = h.requests[0]!;
    expect(one.messages.map(message => message.role)).toEqual(Array(9).fill('user'));
    expect(one.messages.map(message => message.content)).toEqual([
      'project 1',
      'skill catalog 1',
      'context note 1',
      'memory 1',
      'skill body',
      'file lines',
      expect.stringMatching(/^SessionStart hook context.*\nstart marker$/),
      expect.stringMatching(/^UserPromptSubmit hook context.*\nsubmit for @example @notes\.txt:9$/),
      first,
    ]);
    expect(one.instructions).not.toMatch(/project 1|skill body|start marker/);

    epoch = 2;
    await send(conversation, 'Follow up');
    const two = h.requests[1]!;
    const submit = expect.stringMatching(/^UserPromptSubmit hook context.*\nsubmit for Follow up$/);
    expect(two.messages.map(message => message.content)).toEqual([
      'project 2',
      'skill catalog 2',
      'context note 2',
      'memory 2',
      ...(mode === 'on' ? [first, 'Acknowledged.', submit] : [submit, first, 'Acknowledged.']),
      'Follow up',
    ]);
    expect(conversation.cacheTelemetry()[1]).toMatchObject({
      invalidationReason: 'project_prefix_changed',
      prefixChanged: true,
    });
    const recovered = h.store.recover(conversation.id);
    expect(recovered.messages.map(message => message.content)).toEqual([
      first,
      'Acknowledged.',
      'Follow up',
      'Acknowledged.',
    ]);
    expect(JSON.stringify(recovered.turns)).not.toMatch(/skill body|file lines|start marker|submit for/);
    expect(deriveContinuationLedger(recovered).requirements.map(requirement => requirement.text)).toEqual([
      first,
      'Follow up',
    ]);

    // Read the switch at turn time on the same instance.
    process.env.COSMEW_OPT_MODE = 'off';
    epoch = 3;
    await send(conversation, 'Legacy projection');
    expect(h.requests.at(-1)?.messages[0]?.content).toBe('project 3');
    expect(h.requests.at(-1)?.messages.some(message => message.content === 'skill body')).toBe(false);
  },
);

test('carried skill blocks are placed before the carried input and kept out of history', async () => {
  const h = harness(
    round => {
      if (round === 0) return toolRound(call('read'));
      if (round === 1) expect(conversation.steer('@carried', undefined, {preempt: false}).accepted).toBe(true);
      return answer('Acknowledged.');
    },
    {
      budget: () => ({maxSteps: 1}),
      skills: {
        instructions: () => 'Catalog',
        loadPrompt: async prompt => (prompt === '@carried' ? ['Carried body'] : []),
      },
    },
    {
      descriptors: () => [read],
      async invoke(tool) {
        return {callId: tool.id, name: tool.name, status: 'ok', content: 'Evidence.'};
      },
    },
  );
  const conversation = h.create();
  await send(conversation, 'First question.');
  expect(h.requests).toHaveLength(2);
  await send(conversation, 'Follow up.');
  expect(h.requests[2]!.messages.slice(-3)).toEqual(
    ['Carried body', '@carried', 'Follow up.'].map(content => ({role: 'user', content})),
  );
  const recovered = h.store.recover(conversation.id);
  expect(recovered.messages.slice(-3).map(message => message.content)).toEqual([
    '@carried',
    'Follow up.',
    'Acknowledged.',
  ]);
  expect(JSON.stringify(recovered.turns)).not.toContain('Carried body');
});

test('auto compaction during a tool round keeps the current injected prompt context', async () => {
  const h = harness(
    (round, request) =>
      request.messages.at(-1)?.content.startsWith(COMPACTION_PROMPT)
        ? answer('The read finished.')
        : round === 0
          ? toolRound(call('read'), 9000)
          : answer('Acknowledged.'),
    {
      contextLimit: () => 10_000,
      skills: {instructions: () => 'Catalog', loadPrompt: async () => ['Body']},
      hooks: {
        snapshot: () => ({supported: true, hooks: []}),
        async run({event}) {
          return {
            action: 'continue',
            events: [],
            additionalContext: event === 'UserPromptSubmit' ? 'Submit marker' : undefined,
          };
        },
      },
    },
    {
      descriptors: () => [read],
      async invoke(tool) {
        return {callId: tool.id, name: tool.name, status: 'ok', content: 'Page of evidence. '.repeat(1000)};
      },
    },
  );
  await send(h.create(), '@check');
  expect(h.requests).toHaveLength(3);
  expect(h.requests[1]!.messages.at(-1)!.content).toStartWith(COMPACTION_PROMPT);
  const messages = h.requests[2]!.messages;
  const index = messages.findIndex(message => message.content === 'Body');
  expect(index).toBeGreaterThan(0);
  expect(messages.slice(index, index + 3)).toEqual([
    {role: 'user', content: 'Body'},
    {role: 'user', content: expect.stringMatching(/^UserPromptSubmit hook context.*\nSubmit marker$/)},
    {role: 'user', content: '@check'},
  ]);
});

test('a steering prompt includes its resolved blocks in the next request of the active turn', async () => {
  const h = harness(
    round => {
      if (round === 0) expect(conversation.steer('@follow', undefined, {preempt: false}).accepted).toBe(true);
      return answer('Acknowledged.');
    },
    {skills: {instructions: () => '', loadPrompt: async prompt => (prompt === '@follow' ? ['Steering context'] : [])}},
  );
  const conversation = h.create();
  await send(conversation, 'First question.');
  expect(h.requests[1]?.messages.slice(-2)).toEqual(
    ['Steering context', '@follow'].map(content => ({role: 'user', content})),
  );
});

test('an exact fork prefix survives recutting a large child tool result above 85% pressure', async () => {
  const parentBody = 'Parent byte-exact evidence 🐱. '.repeat(1600);
  const childBody = 'Child pageable evidence 🐱. '.repeat(2400);
  const archiveId = crypto.randomUUID();
  const pointer = `\n\n[tool_output output_id=${archiveId}; use tool_output to retrieve archived evidence]`;
  const tools: ToolPort = {
    descriptors: () => [
      read,
      {
        name: 'tool_output',
        capability: 'agent.state',
        description: 'Read archived evidence',
        inputSchema: {type: 'object'},
      },
    ],
    outputArchiveAvailable: outputId => outputId === archiveId,
    async invoke(tool) {
      return {
        callId: tool.id,
        name: tool.name,
        status: 'ok',
        ...(tool.id === 'parent' ? {content: parentBody} : {content: childBody + pointer, evidenceOutputId: archiveId}),
      };
    },
  };
  const parent = harness(round => (round === 0 ? toolRound(call('parent')) : answer('Parent finished.')), {}, tools);
  const parentConversation = parent.create();
  const run = parentConversation.send('Inspect parent evidence.');
  let prefix: ForkedPromptPrefix | undefined;
  for await (const _ of run) {
    const candidate = parentConversation.promptPrefix();
    if (candidate?.messages.some(message => message.toolCallId === 'parent')) prefix = candidate;
  }
  expect(prefix?.messages.find(message => message.toolCallId === 'parent')?.content).toBe(parentBody);

  const child = harness(
    round => (round === 0 ? toolRound(call('child')) : answer('Child finished.')),
    {
      forkedPromptPrefix: () => prefix,
      contextLimit: () => 34_000,
      autoCompact: () => false,
      skills: {instructions: () => 'Child catalog', loadPrompt: async () => ['Child skill body']},
    },
    tools,
  );
  await send(child.create(), 'Inspect child evidence.');
  expect(child.requests).toHaveLength(2);
  expect(child.requests[0]?.messages.slice(-2).map(message => message.content)).toEqual([
    'Child skill body',
    'Inspect child evidence.',
  ]);
  const followup = child.requests[1]!;
  expect(JSON.stringify(followup.messages.slice(0, prefix!.messages.length))).toBe(
    JSON.stringify(parent.requests[1]!.messages),
  );
  const childResult = followup.messages.find(message => message.toolCallId === 'child')?.content ?? '';
  expect(childResult).toContain('[Cosmew context truncation:');
  expect(Buffer.byteLength(childResult)).toBeLessThan(Buffer.byteLength(childBody));
});

test.each(['context_window', 'budget_steps'] as const)(
  'tool withdrawal after %s preserves the cache and blocks dispatch',
  async stop => {
    let invocations = 0;
    const h = harness(
      round =>
        round === 0 ? toolRound(call('allowed'), stop === 'context_window' ? 9100 : 30) : toolRound(call('refused')),
      {
        autoCompact: () => false,
        contextLimit: () => 10_000,
        ...(stop === 'budget_steps' ? {budget: () => ({maxSteps: 1})} : {}),
      },
      {
        descriptors: () => [read],
        async invoke(tool) {
          invocations++;
          return {callId: tool.id, name: tool.name, status: 'ok', content: 'Observed.'};
        },
      },
    );
    const conversation = h.create();
    await expect(send(conversation, 'Inspect the workspace.')).rejects.toMatchObject({code: 'UNSUPPORTED'});
    const [first, last] = h.requests;
    expect(invocations).toBe(1);
    expect(last?.tools).toEqual(first?.tools);
    expect(last?.instructions).toBe(first?.instructions);
    expect(last).toHaveProperty('toolChoice', 'none');
    expect(
      h.store
        .recover(conversation.id)
        .turns[0]?.events.some(({data}) => data.type === 'tool.call' && data.call.id === 'refused'),
    ).toBe(false);
  },
);

test.each(['on', 'off'] as const)(
  'successful tool withdrawal reports the sampled prefix with optimization %s',
  async mode => {
    process.env.COSMEW_OPT_MODE = mode;
    const h = harness(
      round => (round === 0 ? toolRound(call('read'), 9100) : answer('Observed.')),
      {autoCompact: () => false, contextLimit: () => 10_000},
      {
        descriptors: () => [read],
        async invoke(tool) {
          return {callId: tool.id, name: tool.name, status: 'ok', content: 'Observed.'};
        },
      },
    );
    const conversation = h.create();
    await send(conversation, 'Inspect the workspace.');
    const [first, last] = h.requests;
    if (mode === 'on') {
      expect(last?.tools).toEqual(first?.tools);
      expect(last?.instructions).toBe(first?.instructions);
      expect(last).toHaveProperty('toolChoice', 'none');
      expect(conversation.cacheTelemetry()[1]).toMatchObject({
        invalidationReason: 'stable_append',
        prefixChanged: false,
      });
    } else {
      expect(last?.tools).toEqual([]);
      expect(last?.toolChoice).toBeUndefined();
      expect(conversation.cacheTelemetry()[1]?.invalidationReason).toBe('tools_changed');
    }
  },
);

test.each(['on', 'off'] as const)('authorization reporting blocks calls with optimization %s', async mode => {
  process.env.COSMEW_OPT_MODE = mode;
  const invoked: string[] = [];
  const h = harness(
    round =>
      round === 0
        ? toolRound(call('denied', 'verify_terminal', {cmd: 'bun menu.ts'}))
        : [{type: 'toolCallComplete', call: call('refused')}, ...answer('This check was declined.')],
    {verification: () => ({mode: 'strict'})},
    {
      descriptors: () => [read],
      verificationProbes: () => [{...read, name: 'verify_terminal', capability: 'process.execute'}],
      async invoke(tool) {
        invoked.push(tool.id);
        return {
          callId: tool.id,
          name: tool.name,
          status: 'denied',
          code: 'DENIED',
          content: 'This check was declined.',
          verification: {
            probe: {
              kind: 'terminal',
              authorizationDenied: 'declined by you',
              digest: 'a'.repeat(64),
              excerpt: '',
              target: {command: 'bun menu.ts', cwd: '.'},
              observation: {screen: '', rows: 0, cols: 0, cursorRow: 0},
              assertions: [],
            },
          },
        };
      },
    },
  );
  const conversation = h.create();
  await send(conversation, 'TUI `bun menu.ts` after pressing `x` shows `Selected`.');
  expect(invoked).toEqual(['denied']);
  const [first, report] = h.requests;
  expect(h.requests).toHaveLength(2);
  if (mode === 'on') {
    expect(report?.tools).toEqual(first?.tools);
    expect(report?.instructions).toBe(first?.instructions);
    expect(report?.toolChoice).toBe('none');
    expect(conversation.cacheTelemetry()[1]).toMatchObject({invalidationReason: 'stable_append', prefixChanged: false});
  } else {
    expect(report?.tools).toEqual([]);
    expect(report?.toolChoice).toBeUndefined();
  }
});

test.each([
  {mode: 'on', unsolicitedCall: true},
  {mode: 'off', unsolicitedCall: true},
  {mode: 'on', unsolicitedCall: false},
])(
  'the tools-disabled QA summary with optimization $mode and unsolicited call $unsolicitedCall',
  async ({mode, unsolicitedCall}) => {
    process.env.COSMEW_OPT_MODE = mode;
    const stream = spyOn(ProviderAdapter.prototype, 'stream');
    cleanup.push(() => stream.mockRestore());
    const h = makeHarness(directory(), {
      tools: 'write',
      verification: {mode: 'adaptive', qaSubagent: 'readonly'},
      reviewer: {
        async review() {
          return {
            usage: {inputTokens: 30, outputTokens: 5, costUSD: 0},
            stepsUsed: 1,
            exploratory: {
              status: 'pass',
              scenariosPlanned: 1,
              scenariosRun: 1,
              summary: 'QA observed a hard-to-read label.',
              evidenceIds: [],
              findings: [
                {severity: 'advisory', scenario: 'Open the page', symptom: 'Label is faint', file: 'app.ts', line: 1},
              ],
            },
          };
        },
      },
    });
    cleanup.push(() => h.close());
    const result = await h.send('Chỉnh sửa app.ts.', [
      {id: 'write', name: 'write', input: {path: 'app.ts', content: 'export const label = "OK";\n'}},
      {text: 'Đã chỉnh sửa tệp.'},
      unsolicitedCall
        ? {id: 'refused', name: 'write', input: {path: 'app.ts', content: 'must never execute'}}
        : {text: 'QA observed a hard-to-read label.'},
    ]);
    expect(result.tools.map(tool => tool.callId)).toEqual(['write']);
    const requests = stream.mock.calls.map(([request]) => request);
    const report = requests.at(-1);
    expect(report?.messages.at(-1)?.content).toContain('Reply with text only');
    expect(report?.toolChoice).toBe(mode === 'on' ? 'none' : undefined);
    expect(report?.tools).toEqual(mode === 'on' ? requests.at(-2)?.tools : []);
    if (mode === 'on') expect(report?.instructions).toBe(requests.at(-2)?.instructions);
    if (!unsolicitedCall) {
      expect(h.cacheTelemetry().at(-1)).toMatchObject({invalidationReason: 'stable_append', prefixChanged: false});
    }
  },
);

test('deferred MCP descriptions stay fixed and session activations append in selection order', async () => {
  const older = Array.from({length: 17}, (_, i) => `mcp__older__item_${i}`);
  let names = older;
  const mcp: NonNullable<ToolDispatcherOptions['mcp']> = {
    tools: () => names.map(name => ({name, description: 'Item', inputSchema: {type: 'object'}, readOnlyHint: true})),
    async call() {
      throw new Error('Catalog search must not run the remote tool');
    },
  };
  const dispatcher = new ToolDispatcher({
    workspace: new WorkspaceRoot(directory()),
    grants: new SessionGrants(),
    approve: async () => 'once',
    redact: text => text,
    mcp,
    sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, readOnly: false}),
  });
  const search = () => dispatcher.descriptors().find(tool => tool.name === 'tool_search')!.description;
  const active = () =>
    dispatcher
      .descriptors()
      .map(tool => tool.name)
      .filter(name => name.startsWith('mcp__'));
  const select = async (name: string) => {
    const result = await dispatcher.invoke(call(crypto.randomUUID(), 'tool_search', {query: `select:${name}`}));
    expect(result.status).toBe('ok');
  };
  const initial = search();
  const added = 'mcp__newer__extra';
  names = [...older, added];
  expect(search()).toBe(initial);
  const first = older[12]!;
  const last = older[0]!;
  await select(first);
  await select(added);
  await select(last);
  expect(active()).toEqual([first, added, last]);

  process.env.COSMEW_OPT_MODE = 'off';
  expect(search()).toContain('18 tools across 2 server(s)');
  expect(active()).toEqual([last, first, added]);

  process.env.COSMEW_OPT_MODE = 'on';
  names = names.filter(name => name !== added);
  expect(active()).toEqual([first, last]);
});

test('subagent result compaction keeps all distinct output references from the omitted middle', () => {
  const references = [
    '[tool_output output_id=37532976-8be9-430e-b26f-a2773b3c7710; use tool_output to retrieve archived evidence]',
    '[tool_output output_id=ac36bf6d-9ba8-4a74-9bcb-9bbe241fd401]',
  ];
  const header = 'Subagent [explore] "Inspect evidence" (agent_id: child)\n\nResult:\n';
  const result = compactSubagentResultForModel(
    header + 'a'.repeat(11_000) + references.join('\n') + 'z'.repeat(11_000),
  );
  expect(result).toContain('[... subagent result truncated for model context ...]');
  for (const reference of references) expect(result).toContain(reference);
  expect(result.length).toBeLessThanOrEqual(header.length + 12_000);
  expect(compactSubagentResultForModel(result)).toBe(result);
});

test.each(['responses', 'chat', 'anthropic', 'bedrock'] as const)(
  '%s forwards the supported tool choice to the provider SDK and omits it for empty catalogs',
  async protocol => {
    const fixture = fixtureFetch();
    const bedrockBody: Record<string, unknown>[] = [];
    const standard = protocol === 'bedrock' ? 'chat' : protocol;
    const modelId = protocol === 'bedrock' ? 'us.anthropic.claude-sonnet-4-5-20250929-v1:0' : 'fixture';
    fixture.set({modelName: modelId, script: () => ({text: 'OK'})});
    const key = crypto.randomUUID();
    const provider =
      protocol === 'bedrock'
        ? providerSchema.parse({...fixture.provider(standard), protocol, catalog: 'manual', aws: {region: 'us-east-1'}})
        : fixture.provider(standard);
    const fetch: typeof globalThis.fetch =
      protocol === 'bedrock'
        ? ((async (input, init) => {
            bedrockBody.push(await new Request(input, init).json());
            return Response.json({
              output: {message: {role: 'assistant', content: [{text: 'OK'}]}},
              stopReason: 'end_turn',
              usage: {inputTokens: 20, outputTokens: 2, totalTokens: 22},
            });
          }) as typeof globalThis.fetch)
        : fixture.fetch;
    const account = accountSchema.parse({
      id: key,
      providerId: provider.id,
      alias: 'Fixture',
      credential: {kind: 'keyring', key},
      status: 'unvalidated',
      validatedAt: null,
    });
    const vault = memoryVault();
    await vault.set(key, 'fixture-key');
    const adapter = new ProviderAdapter(
      new ProviderTransport(provider, account, vault, new ConfiguredNetworkPolicy(), fetch),
      modelId,
    );
    const {capability: _, ...schema} = read;
    const base: ModelRequest = {
      requestId: crypto.randomUUID(),
      modelId,
      messages: [{role: 'user', content: 'Hello.'}],
      tools: [schema],
      instructions: 'Stable host guidance.',
    };
    for (const [toolChoice, tools] of [
      ['auto', [schema]],
      ['none', [schema]],
      ['none', []],
    ] as const) {
      const request = requestSchema.parse({...base, toolChoice, tools});
      if (protocol === 'bedrock') expect((await adapter.generate(request)).text).toBe('OK');
      else {
        const events: ModelEvent[] = [];
        for await (const event of adapter.stream(request)) events.push(event);
        expect(events.map(event => event.type)).toContain('completed');
      }
    }
    if (protocol === 'bedrock') {
      expect(bedrockBody[0]?.toolConfig).toMatchObject({toolChoice: {auto: {}}, tools: [expect.anything()]});
      expect(bedrockBody[1]?.toolConfig).toBeUndefined();
      expect(bedrockBody[2]?.toolConfig).toBeUndefined();
    } else {
      const [auto, none, empty] = fixture.requests.map(entry => entry.body);
      expect(auto.tool_choice).toEqual(protocol === 'anthropic' ? {type: 'auto'} : 'auto');
      expect(none.tool_choice).toEqual(protocol === 'anthropic' ? {type: 'none'} : 'none');
      expect(none.tools).toEqual(auto.tools);
      expect(empty.tool_choice).toBeUndefined();
    }
  },
);
