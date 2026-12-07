import {afterEach, expect, test} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  FutrynError,
  readOptimizationFlags,
  type ModelEvent,
  type ModelPort,
  type ModelRequest,
  type ProjectContextPort,
  type ToolCall,
  type ToolDescriptor,
  type ToolPort,
  type ToolResult,
} from '@cosmew/contracts';
import {Conversation, explorationGuidance} from '@cosmew/core';
import {openPrivateDatabase, SqliteConversations} from '@cosmew/persistence';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const clean of cleanups.splice(0).reverse()) clean();
});

const usage = {inputTokens: 20, outputTokens: 10, costUSD: null};
const selection = {accountId: crypto.randomUUID(), modelId: 'fixture'};

function projectContext(content: string): ProjectContextPort {
  return {
    load: async () => ({
      root: '/workspace',
      workingDirectory: '/workspace',
      sources: [],
      diagnostics: [],
      budgetBytes: 4096,
      usedBytes: Buffer.byteLength(content),
      fingerprint: 'fixture-fingerprint',
      loadedAt: new Date(0).toISOString(),
      content,
    }),
  };
}

function createStore() {
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-prefix-cache-'));
  const db = openPrivateDatabase(dir);
  cleanups.push(() => {
    db.close();
    rmSync(dir, {recursive: true, force: true});
  });
  return {dir, db, store: new SqliteConversations(db)};
}

test('regular tool schemas stay byte-identical across rounds and turns of the same model session', async () => {
  const {store} = createStore();
  const seen: string[] = [];
  const read: ToolDescriptor = {
    name: 'read',
    description: 'Read file',
    capability: 'fs.read',
    inputSchema: {type: 'object', properties: {path: {type: 'string'}}},
  };
  const tools: ToolPort = {
    descriptors: () => [
      read,
      ...(seen.length
        ? [{name: 'lsp', description: 'Inspect code', capability: 'code.intel' as const, inputSchema: {}}]
        : []),
    ],
    invoke: async call => {
      read.description = 'Changed discovery metadata';
      return {callId: call.id, name: call.name, status: 'ok', content: 'export const x = 1;'};
    },
  };
  const model: ModelPort = {
    generate: async () => {
      throw new FutrynError('UNSUPPORTED');
    },
    async *stream(request): AsyncGenerator<ModelEvent> {
      const round = seen.push(JSON.stringify(request.tools));
      if (round === 1) {
        yield {type: 'toolCallComplete', call: {id: 'read-1', name: 'read', input: {path: 'app.ts'}}};
        yield {type: 'completed', finishReason: 'tool_calls', usage};
      } else {
        yield {type: 'textDelta', text: 'The value is 1.'};
        yield {type: 'completed', finishReason: 'stop', usage};
      }
    },
  };
  const conv = new Conversation(selection, model, store, undefined, tools);
  for await (const _ of conv.send('Read app.ts')) {
    /* drain */
  }
  for await (const _ of conv.send('What value did it export?')) {
    /* drain */
  }

  expect(seen).toHaveLength(3);
  expect(seen[0]).toContain('"name":"read"');
  expect(seen[1]).toBe(seen[0]!);
  expect(seen[2]).toBe(seen[0]!);
});

test('frozen recovery checkpoint keeps instructions and message prefix byte-identical across 3 rounds after interruption', async () => {
  const {store} = createStore();
  const seen: ModelRequest[] = [];
  let turnPhase: 'interrupt' | 'recover' = 'interrupt';
  let recoverRound = 0;

  const model: ModelPort = {
    generate: async () => {
      throw new FutrynError('UNSUPPORTED');
    },
    async *stream(request): AsyncGenerator<ModelEvent> {
      seen.push(structuredClone(request));
      if (turnPhase === 'interrupt') {
        if (seen.length === 1) {
          yield {type: 'toolCallComplete', call: {id: 'r0', name: 'read', input: {path: 'app.ts'}}};
          yield {type: 'completed', finishReason: 'tool_calls', usage};
          return;
        }
        yield {type: 'textDelta', text: 'PARTIAL_BEFORE_CANCEL'};
        yield {type: 'completed', finishReason: 'stop', usage};
        return;
      }

      const round = recoverRound++;
      if (round === 0) {
        yield {type: 'toolCallComplete', call: {id: 'r1', name: 'read', input: {path: 'app.ts'}}};
        yield {type: 'completed', finishReason: 'tool_calls', usage};
        return;
      }
      if (round === 1) {
        yield {type: 'toolCallComplete', call: {id: 'e1', name: 'edit', input: {path: 'app.ts'}}};
        yield {type: 'completed', finishReason: 'tool_calls', usage};
        return;
      }
      yield {type: 'textDelta', text: 'Updated app.ts cleanly.'};
      yield {type: 'completed', finishReason: 'stop', usage};
    },
  };

  const tools: ToolPort = {
    descriptors: () => [
      {name: 'read', description: 'Read file', capability: 'fs.read', inputSchema: {type: 'object'}},
      {name: 'edit', description: 'Edit file', capability: 'fs.write', inputSchema: {type: 'object'}},
    ],
    invoke: async (call: ToolCall): Promise<ToolResult> => {
      if (call.name === 'edit') {
        return {
          callId: call.id,
          name: call.name,
          status: 'ok',
          content: JSON.stringify({changes: [{path: 'app.ts', action: 'update'}]}),
        };
      }
      return {callId: call.id, name: call.name, status: 'ok', content: 'export const x = 1;'};
    },
  };

  const conv = new Conversation(
    selection,
    model,
    store,
    undefined,
    tools,
    undefined,
    projectContext('Project conventions: keep edits minimal.'),
  );

  // Turn 1: interrupted mid-answer so recovery checkpoint is active on Turn 2.
  const controller = new AbortController();
  await expect(
    (async () => {
      for await (const ev of conv.send('Fix app.ts', controller.signal)) {
        if (ev.type === 'textDelta' && ev.text.includes('PARTIAL_BEFORE_CANCEL')) controller.abort();
      }
    })(),
  ).rejects.toMatchObject({code: 'CANCELLED'});

  // Turn 2: 3 model rounds with state.task mutated after rounds 0 and 1.
  seen.length = 0;
  turnPhase = 'recover';
  for await (const _ of conv.send('continue')) {
    /* drain */
  }

  expect(seen).toHaveLength(3);
  const [req0, req1, req2] = seen as [ModelRequest, ModelRequest, ModelRequest];

  // Instructions are byte-identical across all 3 rounds.
  expect(req1.instructions).toBe(req0.instructions);
  expect(req2.instructions).toBe(req0.instructions);

  // Recovery checkpoint is present in the prefix and stays byte-identical despite task mutations.
  const checkpointIdx = req0.messages.findIndex(m => m.content.includes('[Cosmew task checkpoint'));
  expect(checkpointIdx).toBeGreaterThan(0);
  expect(JSON.stringify(req1.messages.slice(0, req0.messages.length))).toBe(JSON.stringify(req0.messages));
  expect(JSON.stringify(req2.messages.slice(0, req1.messages.length))).toBe(JSON.stringify(req1.messages));
  expect(req1.messages[checkpointIdx]!.content).toBe(req0.messages[checkpointIdx]!.content);
  expect(req2.messages[checkpointIdx]!.content).toBe(req0.messages[checkpointIdx]!.content);

  // Live task tracking still persisted accurately for verification and future turns.
  const recovered = store.recover(conv.id);
  expect(recovered.task?.state).toBe('verified');
  expect(recovered.task?.verifiedActions.some(a => a.status === 'changed:app.ts')).toBe(true);
});

test('steering skills are appended at the tail rather than prepended into projectMessages', async () => {
  const {store} = createStore();
  const seen: ModelRequest[] = [];
  let conv!: Conversation;
  let steered = false;

  const model: ModelPort = {
    generate: async () => {
      throw new FutrynError('UNSUPPORTED');
    },
    async *stream(request): AsyncGenerator<ModelEvent> {
      const idx = seen.push(structuredClone(request)) - 1;
      if (idx === 0) {
        yield {type: 'toolCallComplete', call: {id: 'r0', name: 'read', input: {path: 'a.ts'}}};
        yield {type: 'completed', finishReason: 'tool_calls', usage};
        return;
      }
      yield {type: 'textDelta', text: 'Applied audit skill.'};
      yield {type: 'completed', finishReason: 'stop', usage};
    },
  };

  const tools: ToolPort = {
    descriptors: () => [{name: 'read', description: 'Read', capability: 'fs.read', inputSchema: {type: 'object'}}],
    invoke: async call => {
      if (!steered) {
        steered = true;
        expect(conv.steer('/audit inspect invariants').accepted).toBe(true);
      }
      return {callId: call.id, name: call.name, status: 'ok', content: 'file body'};
    },
  };

  conv = new Conversation(
    selection,
    model,
    store,
    undefined,
    tools,
    undefined,
    projectContext('Static project context header.'),
    {
      skills: {
        instructions: () => 'Skill catalog header.',
        loadPrompt: async text => (text.includes('/audit') ? ['[SKILL:audit] Check all invariants carefully.'] : []),
      },
    },
  );

  for await (const _ of conv.send('Read a.ts')) {
    /* drain */
  }

  expect(seen).toHaveLength(2);
  const [req0, req1] = seen as [ModelRequest, ModelRequest];

  // Prefix from round 0 is completely preserved byte-for-byte at the start of round 1.
  expect(JSON.stringify(req1.messages.slice(0, req0.messages.length))).toBe(JSON.stringify(req0.messages));
  // Steering skill and steering message appear strictly at the end of round 1 history.
  const tail = req1.messages.slice(req0.messages.length);
  const skillPos = tail.findIndex(m => m.content.includes('[SKILL:audit]'));
  const steerPos = tail.findIndex(m => m.content === '/audit inspect invariants');
  expect(skillPos).toBeGreaterThan(0);
  expect(steerPos).toBeGreaterThan(skillPos);
});

test('activating dynamic mcp__* tools keeps explorationGuidance and turn instructions byte-identical', async () => {
  const baseTools = ['read', 'grep', 'tool_search', 'mcp_resource'];
  const withDynamicMcp = [...baseTools, 'mcp__github__list_issues', 'mcp__slack__post_message'];
  expect(explorationGuidance(withDynamicMcp)).toBe(explorationGuidance(baseTools));

  const {store} = createStore();
  const seen: ModelRequest[] = [];
  let activated = false;

  const baseDescriptors: ToolDescriptor[] = [
    {name: 'read', description: 'Read file', capability: 'fs.read', inputSchema: {type: 'object'}},
    {
      name: 'tool_search',
      description: 'Search deferred MCP tools',
      capability: 'fs.read',
      inputSchema: {type: 'object'},
    },
  ];
  const dynamicDescriptor: ToolDescriptor = {
    name: 'mcp__github__list_issues',
    description: 'List GitHub issues',
    capability: 'network.fetch',
    inputSchema: {type: 'object'},
  };

  const model: ModelPort = {
    generate: async () => {
      throw new FutrynError('UNSUPPORTED');
    },
    async *stream(request): AsyncGenerator<ModelEvent> {
      const idx = seen.push(structuredClone(request)) - 1;
      if (idx === 0) {
        yield {type: 'toolCallComplete', call: {id: 'ts0', name: 'tool_search', input: {query: 'github'}}};
        yield {type: 'completed', finishReason: 'tool_calls', usage};
        return;
      }
      yield {type: 'textDelta', text: 'Activated tool without breaking system prompt.'};
      yield {type: 'completed', finishReason: 'stop', usage};
    },
  };

  const tools: ToolPort = {
    descriptors: () => (activated ? [...baseDescriptors, dynamicDescriptor] : baseDescriptors),
    invoke: async call => {
      if (call.name === 'tool_search') activated = true;
      return {callId: call.id, name: call.name, status: 'ok', content: 'Activated mcp__github__list_issues'};
    },
  };

  const conv = new Conversation(selection, model, store, undefined, tools);
  for await (const _ of conv.send('Find GitHub issues')) {
    /* drain */
  }

  expect(seen).toHaveLength(2);
  expect(seen[1]!.tools?.some(t => t.name === 'mcp__github__list_issues')).toBe(true);
  expect(seen[1]!.instructions).toBe(seen[0]!.instructions);
});

test('model-family prompts stay byte-identical across rounds and dynamic mcp__* activation for every model family', async () => {
  const families = ['gpt-5.4', 'claude-sonnet-4-6', 'gemini-2.5-pro', 'deepseek-v3'] as const;
  const baseDescriptors: ToolDescriptor[] = [
    {name: 'read', description: 'Read file', capability: 'fs.read', inputSchema: {type: 'object'}},
    {name: 'edit', description: 'Edit file', capability: 'fs.write', inputSchema: {type: 'object'}},
    {name: 'exec_command', description: 'Run command', capability: 'process.execute', inputSchema: {type: 'object'}},
    {
      name: 'tool_search',
      description: 'Search deferred MCP tools',
      capability: 'fs.read',
      inputSchema: {type: 'object'},
    },
  ];
  const baseNames = baseDescriptors.map(tool => tool.name);
  const dynamicDescriptor: ToolDescriptor = {
    name: 'mcp__github__list_issues',
    description: 'List GitHub issues',
    capability: 'network.fetch',
    inputSchema: {type: 'object'},
  };
  const seenByModel = new Map<string, string>();
  const previewByModel = new Map<string, number>();

  for (const modelId of families) {
    const {store} = createStore();
    const seen: ModelRequest[] = [];
    let activated = false;

    const model: ModelPort = {
      generate: async () => {
        throw new FutrynError('UNSUPPORTED');
      },
      async *stream(request): AsyncGenerator<ModelEvent> {
        const idx = seen.push(structuredClone(request)) - 1;
        if (idx === 0) {
          yield {type: 'toolCallComplete', call: {id: 'ts0', name: 'tool_search', input: {query: 'github'}}};
          yield {type: 'completed', finishReason: 'tool_calls', usage};
          return;
        }
        if (idx === 1) {
          yield {type: 'toolCallComplete', call: {id: 'r1', name: 'read', input: {path: 'app.ts'}}};
          yield {type: 'completed', finishReason: 'tool_calls', usage};
          return;
        }
        yield {type: 'textDelta', text: `Finished cleanly for ${modelId}.`};
        yield {type: 'completed', finishReason: 'stop', usage};
      },
    };

    const tools: ToolPort = {
      descriptors: () => (activated ? [...baseDescriptors, dynamicDescriptor] : baseDescriptors),
      invoke: async call => {
        if (call.name === 'tool_search') {
          activated = true;
          return {callId: call.id, name: call.name, status: 'ok', content: 'Activated mcp__github__list_issues'};
        }
        return {callId: call.id, name: call.name, status: 'ok', content: 'export const ok = true;'};
      },
    };

    const familySelection = {accountId: crypto.randomUUID(), modelId};
    const conv = new Conversation(familySelection, model, store, undefined, tools);
    const expectedInstructions = explorationGuidance(baseNames, {}, undefined, modelId);
    previewByModel.set(modelId, conv.previewContext({role: 'user', content: 'Find GitHub issues'}, 0).estimateTokens);

    for await (const _ of conv.send('Find GitHub issues')) {
      /* drain */
    }

    expect(seen).toHaveLength(3);
    expect(seen[0]!.tools?.some(t => t.name === 'mcp__github__list_issues')).toBe(false);
    expect(seen[1]!.tools?.some(t => t.name === 'mcp__github__list_issues')).toBe(true);
    expect(seen[2]!.tools?.some(t => t.name === 'mcp__github__list_issues')).toBe(true);
    expect(seen[0]!.instructions).toBe(expectedInstructions);
    expect(seen[1]!.instructions).toBe(seen[0]!.instructions);
    expect(seen[2]!.instructions).toBe(seen[0]!.instructions);
    seenByModel.set(modelId, seen[0]!.instructions!);
  }

  expect(new Set(seenByModel.values()).size).toBe(families.length);
  expect(previewByModel.get('gemini-2.5-pro')!).toBeGreaterThan(previewByModel.get('gpt-5.4')!);
});

test('non-preemptive steering does not cancel an in-flight stream and delivers on the next round', async () => {
  const {store} = createStore();
  const seen: ModelRequest[] = [];
  const events: ModelEvent[] = [];
  let conv!: Conversation;
  let notified = false;

  const model: ModelPort = {
    generate: async () => {
      throw new FutrynError('UNSUPPORTED');
    },
    async *stream(request): AsyncGenerator<ModelEvent> {
      const idx = seen.push(structuredClone(request)) - 1;
      if (idx === 0) {
        yield {type: 'textDelta', text: 'part-1 '};
        if (!notified) {
          notified = true;
          const outcome = conv.steer('<task-notification>exit 0</task-notification>', undefined, {preempt: false});
          expect(outcome.accepted).toBe(true);
        }
        await Bun.sleep(10);
        yield {type: 'textDelta', text: 'part-2'};
        yield {type: 'completed', finishReason: 'stop', usage};
        return;
      }
      yield {type: 'textDelta', text: 'Acknowledged background task notification.'};
      yield {type: 'completed', finishReason: 'stop', usage};
    },
  };

  conv = new Conversation(selection, model, store);
  for await (const ev of conv.send('Start task')) events.push(ev);

  expect(events.some(e => e.type === 'responseDiscarded')).toBe(false);
  expect(seen).toHaveLength(2);
  const assistantTurn0 = seen[1]!.messages.find(m => m.role === 'assistant');
  expect(assistantTurn0?.content).toBe('part-1 part-2');
  expect(seen[1]!.messages.at(-1)?.content).toBe('<task-notification>exit 0</task-notification>');
  expect(JSON.stringify(seen[1]!.messages.slice(0, seen[0]!.messages.length))).toBe(JSON.stringify(seen[0]!.messages));
});

test('rapid duplicate steer calls in the same turn are deduplicated within the dedup window', async () => {
  const {store} = createStore();
  const seen: ModelRequest[] = [];
  let conv!: Conversation;
  const steerIds: string[] = [];

  const model: ModelPort = {
    generate: async () => {
      throw new FutrynError('UNSUPPORTED');
    },
    async *stream(request): AsyncGenerator<ModelEvent> {
      const idx = seen.push(structuredClone(request)) - 1;
      if (idx === 0) {
        yield {type: 'toolCallComplete', call: {id: 'r0', name: 'read', input: {path: 'x.ts'}}};
        yield {type: 'completed', finishReason: 'tool_calls', usage};
        return;
      }
      yield {type: 'textDelta', text: 'Done'};
      yield {type: 'completed', finishReason: 'stop', usage};
    },
  };

  const tools: ToolPort = {
    descriptors: () => [{name: 'read', description: 'Read', capability: 'fs.read', inputSchema: {type: 'object'}}],
    invoke: async call => {
      for (let i = 0; i < 5; i++) {
        const out = conv.steer('  sao r  ');
        expect(out.accepted).toBe(true);
        if (out.accepted) steerIds.push(out.steerId);
      }
      const distinct = conv.steer('different follow-up');
      expect(distinct.accepted).toBe(true);
      if (distinct.accepted) steerIds.push(distinct.steerId);
      return {callId: call.id, name: call.name, status: 'ok', content: 'ok'};
    },
  };

  conv = new Conversation(selection, model, store, undefined, tools);
  for await (const _ of conv.send('Run check')) {
    /* drain */
  }

  // First 5 duplicate calls share a single steerId; the distinct message gets a new steerId.
  expect(new Set(steerIds.slice(0, 5)).size).toBe(1);
  expect(steerIds[5]).not.toBe(steerIds[0]);

  const steeredContents = seen[1]!.messages.filter(m => m.role === 'user').map(m => m.content);
  expect(steeredContents.filter(c => c === 'sao r')).toHaveLength(1);
  expect(steeredContents.filter(c => c === 'different follow-up')).toHaveLength(1);

  const journalSteers = store.recover(conv.id).turns[0]!.events.filter(e => e.data.type === 'user.steered');
  expect(journalSteers).toHaveLength(2);
});

test('stagnation notice appends at tail without mutating instructions or durable history', async () => {
  const {store} = createStore();
  const seen: ModelRequest[] = [];

  const model: ModelPort = {
    generate: async () => {
      throw new FutrynError('UNSUPPORTED');
    },
    async *stream(request): AsyncGenerator<ModelEvent> {
      const idx = seen.push(structuredClone(request)) - 1;
      if (idx < 4) {
        yield {type: 'toolCallComplete', call: {id: `r${idx}`, name: 'read', input: {path: 'same.ts'}}};
        yield {type: 'completed', finishReason: 'tool_calls', usage};
        return;
      }
      yield {type: 'textDelta', text: 'Recovered using earlier read.'};
      yield {type: 'completed', finishReason: 'stop', usage};
    },
  };

  const tools: ToolPort = {
    descriptors: () => [{name: 'read', description: 'Read', capability: 'fs.read', inputSchema: {type: 'object'}}],
    invoke: async call => ({callId: call.id, name: call.name, status: 'ok', content: 'const x = 1;'}),
  };

  const conv = new Conversation(selection, model, store, undefined, tools);
  for await (const _ of conv.send('Inspect same.ts')) {
    /* drain */
  }

  // The first read makes progress. Three identical rereads trigger a notice in the next request.
  expect(seen).toHaveLength(5);
  for (let i = 1; i < seen.length; i++) {
    expect(seen[i]!.instructions).toBe(seen[0]!.instructions);
    expect(seen[i]!.instructions).not.toContain('Progress correction');
  }
  const lastMessages = seen[4]!.messages;
  expect(lastMessages.at(-1)?.role).toBe('user');
  expect(lastMessages.at(-1)?.content).toContain('Progress correction');
  expect(lastMessages.find(message => message.toolCallId === 'r3')?.content).toContain(
    readOptimizationFlags().readElision ? 'const x = 1;' : '[unchanged]',
  );
  // Durable history stays clean (no internal runtime notice saved to SQLite).
  const persisted = store.recover(conv.id).messages;
  expect(persisted.some(m => m.content.includes('Progress correction'))).toBe(false);
});

test('distinct debugging tool errors do not prematurely trigger STALLED, while repeated identical errors still stall', async () => {
  const {store} = createStore();
  let round = 0;

  const model: ModelPort = {
    generate: async () => {
      throw new FutrynError('UNSUPPORTED');
    },
    async *stream(): AsyncGenerator<ModelEvent> {
      const idx = round++;
      if (idx < 7) {
        yield {
          type: 'toolCallComplete',
          call: {id: `e${idx}`, name: 'exec_command', input: {cmd: `test-step-${idx}`}},
        };
        yield {type: 'completed', finishReason: 'tool_calls', usage};
        return;
      }
      yield {type: 'textDelta', text: 'Finished debugging after 7 distinct error checks.'};
      yield {type: 'completed', finishReason: 'stop', usage};
    },
  };

  const tools: ToolPort = {
    descriptors: () => [
      {name: 'exec_command', description: 'Run command', capability: 'process.execute', inputSchema: {type: 'object'}},
    ],
    invoke: async call => ({
      callId: call.id,
      name: call.name,
      status: 'error',
      code: 'EXEC_ERROR',
      content: `failed for ${String((call.input as {cmd?: string}).cmd)}`,
    }),
  };

  const conv = new Conversation(selection, model, store, undefined, tools);
  let answer = '';
  for await (const ev of conv.send('Debug failing test suite')) {
    if (ev.type === 'textDelta') answer += ev.text;
  }
  expect(answer).toContain('Finished debugging');

  // Repeating the exact same failing call 6+ times still terminates safely with STALLED.
  let repeatIdx = 0;
  const repeatModel: ModelPort = {
    generate: async () => {
      throw new FutrynError('UNSUPPORTED');
    },
    async *stream(): AsyncGenerator<ModelEvent> {
      const idx = repeatIdx++;
      yield {type: 'toolCallComplete', call: {id: `dup${idx}`, name: 'exec_command', input: {cmd: 'always-same'}}};
      yield {type: 'completed', finishReason: 'tool_calls', usage};
    },
  };
  const repeatConv = new Conversation(selection, repeatModel, store, undefined, tools);
  await expect(
    (async () => {
      for await (const _ of repeatConv.send('Loop same error')) {
        /* drain */
      }
    })(),
  ).rejects.toMatchObject({code: 'STALLED'});
});

test('appendMessageContextSize and compactModelVisibleHistory preserve exact byte counts and deterministic output', async () => {
  const {appendMessageContextSize, compactModelVisibleHistory, contextSize} =
    await import('../../packages/core/src/context/builder');
  const replay = {
    accountId: selection.accountId,
    modelId: selection.modelId,
    binding: {
      accountId: selection.accountId,
      modelId: selection.modelId,
      providerId: 'openai',
      endpointHash: 'ep',
      protocol: 'responses' as const,
    },
    replayReasoning: true,
  };
  const baseMessages = [
    {role: 'user' as const, content: 'Hello'},
    {
      role: 'assistant' as const,
      content: 'Working',
      reasoning: 'step by step',
      toolCalls: [{id: 't1', name: 'edit', input: {path: 'a.ts'}}],
    },
    {
      role: 'tool' as const,
      toolCallId: 't1',
      toolName: 'edit',
      content: JSON.stringify({
        status: 'applied',
        changes: [{path: 'a.ts', action: 'update', diff: '@@ -1 +1 @@\n-x\n+y\n'}],
      }),
    },
  ];
  const appended = {
    role: 'user' as const,
    content: 'Check attachment',
    attachments: [{mime: 'image/png' as const, data: 'AAAA', name: 'shot.png'}],
  };

  for (const profile of [undefined, replay]) {
    expect(appendMessageContextSize(contextSize([], profile), 0, appended, profile)).toEqual(
      contextSize([appended], profile),
    );
    expect(
      appendMessageContextSize(contextSize(baseMessages, profile), baseMessages.length, appended, profile),
    ).toEqual(contextSize([...baseMessages, appended], profile));
  }

  const pass1 = compactModelVisibleHistory(baseMessages);
  const pass2 = compactModelVisibleHistory(baseMessages);
  expect(pass1).toEqual(pass2);
  expect(pass1[2]!.content).not.toContain('@@ -1 +1 @@');
});
