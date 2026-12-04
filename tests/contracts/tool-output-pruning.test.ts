import {expect, test} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {Message, ModelPort, ModelRequest, ToolCall, ToolPort} from '@cosmew/contracts';
import {Conversation, estimateTokens} from '@cosmew/core';
import {openPrivateDatabase, SqliteConversations} from '@cosmew/persistence';
import {pruneOldToolOutputs, toolOutputReferences, truncateToolResults} from '../../packages/core/src/context/builder';
import {AUTO_COMPACT_FRACTION} from '../../packages/core/src/context/model-compaction';

const user: Message = {role: 'user', content: 'Inspect the evidence'};

function output(id: string, tokens: number, toolName = 'read'): Message {
  return {role: 'tool', toolCallId: id, toolName, content: 'x'.repeat(tokens * 3)};
}

function round(...results: Message[]): Message[] {
  return [
    {
      role: 'assistant',
      content: '',
      toolCalls: results.map(result => ({id: result.toolCallId!, name: result.toolName!, input: {}})),
    },
    ...results,
  ];
}

test('combined savings must meet the threshold after accounting for replacement text', () => {
  const history = [
    user,
    ...round(output('old', 20_000)),
    user,
    ...round(output('recent1', 20_000)),
    ...round(output('recent2', 21_000)),
  ];

  const result = pruneOldToolOutputs(history);

  expect(result).toEqual({messages: history, pruned: new Map(), savedTokens: 0});
  expect(result.messages).not.toBe(history);
  expect(result.messages[2]).toBe(history[2]);
});

test('pruning retains the output that crosses the recent token budget and preserves call/result envelopes', () => {
  const old = [output('old-read', 7_000), output('old-grep', 8_000, 'grep'), output('old-exec', 9_000, 'exec_command')];
  const recent = [
    ...round(output('large-glob', 39_500, 'glob')),
    user,
    ...round(output('recent-web', 400, 'web_fetch')),
    ...round(output('recent-mcp', 200, 'mcp__fixture__list')),
  ];
  const history = [user, ...round(...old), ...recent];

  const result = pruneOldToolOutputs(history);

  expect([...result.pruned.keys()].sort()).toEqual([2, 3, 4]);
  expect(result.messages.slice(5)).toEqual(recent);
  expect(result.messages[1]).toBe(history[1]);
  for (const [index, content] of result.pruned) {
    const original = history[index]!;
    expect(result.messages[index]).toEqual({...original, content});
    expect(content).toStartWith(`[pruned earlier ${original.toolName} output`);
    expect(content).toEndWith('re-read or re-run if still needed]');
    expect(original.content).not.toBe(content);
  }
  const tokens = (content: string) => Math.ceil(Buffer.byteLength(content) / 3);
  expect(result.savedTokens).toBe(
    [...result.pruned].reduce(
      (total, [index, content]) => total + tokens(history[index]!.content) - tokens(content),
      0,
    ),
  );
  expect(result.savedTokens).toBeGreaterThan(20_000);
});

test('both latest tool-call rounds stay verbatim even when one output alone fills the recent token budget', () => {
  const latest = [
    ...round(output('parallel-read', 13_000), output('parallel-grep', 14_000, 'grep')),
    ...round(output('latest', 41_000)),
  ];
  const history = [user, ...round(output('older-in-current-turn', 22_000)), ...latest];

  const result = pruneOldToolOutputs(history);

  expect([...result.pruned.keys()]).toEqual([2]);
  expect(result.messages.slice(3)).toEqual(latest);
  expect(pruneOldToolOutputs([user, ...latest]).pruned.size).toBe(0);
});

test('pruning skips stateful and guidance tools, attachments, small outputs, and earlier pressure truncations', () => {
  const preserved = [
    'skill',
    'update_plan',
    'memory',
    'request_user_input',
    'exit_plan_mode',
    'tool_search',
    'edit',
    'write',
    'apply_patch',
    'lsp_rename',
    'restore_checkpoint',
  ].map(name => output(name, 23_000, name));
  preserved.push(
    {...output('media', 23_000), attachments: [{mime: 'image/png', name: 'figure.png', data: 'AA=='}]},
    output('short', 170),
    truncateToolResults([output('pressure-truncated', 23_000)], 12_000)[0]!,
  );
  const history = [
    user,
    ...round(output('eligible', 22_000), ...preserved),
    ...round(output('recent1', 20_000)),
    ...round(output('recent2', 21_000)),
  ];

  const result = pruneOldToolOutputs(history);

  expect([...result.pruned.keys()]).toEqual([2]);
  for (const [index, message] of preserved.entries()) expect(result.messages[index + 3]).toBe(message);
});

test('pruning keeps the canonical archive reference extractable and leaves an existing pointer intact', () => {
  const id = '36f28459-6339-477e-824f-e3fe7c5eaec0';
  const reference = `[tool_output output_id=${id}; use tool_output to retrieve archived evidence]`;
  const original = {
    ...output('archived', 21_000, 'mcp__fixture__list'),
    content: '表'.repeat(21_000) + '\n' + reference,
  };
  const history = [
    user,
    ...round(original),
    user,
    ...round(output('first', 20_000)),
    ...round(output('second', 21_000)),
  ];

  const result = pruneOldToolOutputs(history);

  expect(result.pruned.get(2)).toBe(
    `[pruned earlier mcp__fixture__list output (~${Math.ceil(Buffer.byteLength(original.content) / 3)} tokens); full output archived under ref ${id} — call tool_output to retrieve if needed]\n${reference}`,
  );
  expect(toolOutputReferences(result.messages)).toEqual([reference]);
  const next = pruneOldToolOutputs(result.messages, {minMessageChars: 1, minimumSavingsTokens: 0});
  expect(next.pruned.size).toBe(0);
  expect(next.messages[2]).toBe(result.messages[2]);
});

test('custom protection and size options allow pruning at exactly the savings threshold', () => {
  const history = [
    user,
    ...round(output('custom-protected', 100), output('short-grep', 100, 'grep')),
    ...round(output('recent1', 1)),
    ...round(output('recent2', 1)),
  ];
  const options = {protectTokens: 0, minimumSavingsTokens: 0, minMessageChars: 1, protectedTools: new Set(['read'])};
  const result = pruneOldToolOutputs(history, options);

  expect([...result.pruned.keys()]).toEqual([3]);
  expect(pruneOldToolOutputs(history, {...options, minimumSavingsTokens: result.savedTokens})).toEqual(result);
  expect(pruneOldToolOutputs(history, {...options, minimumSavingsTokens: result.savedTokens + 1}).pruned.size).toBe(0);
});

test('legacy turn pruning stays byte-identical across requests, restores reread evidence, and avoids compaction', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'cosmew-tool-pruning-'));
  const db = openPrivateDatabase(directory);
  const previous = process.env.COSMEW_OPT_CACHE_PRUNE;
  process.env.COSMEW_OPT_CACHE_PRUNE = 'off';
  try {
    const store = new SqliteConversations(db);
    const requests: ModelRequest[] = [];
    const modelWindow = 70_000;
    const threshold = modelWindow * AUTO_COMPACT_FRACTION;
    const bodies = {
      'source.ts': 'a'.repeat(33_000),
      'helper.ts': 'b'.repeat(36_000),
      'recent1.ts': 'c'.repeat(58_500),
      'recent2.ts': 'd'.repeat(63_000),
    };
    const read = (id: string, path: keyof typeof bodies): ToolCall => ({id, name: 'read', input: {path}});
    const rounds = [
      [read('original', 'source.ts'), read('helper', 'helper.ts')],
      [read('recent1', 'recent1.ts')],
      [read('recent2', 'recent2.ts')],
      [read('reread', 'source.ts')],
    ];
    let summaryRequests = 0;
    const model: ModelPort = {
      generate: async () => {
        throw new Error('Unexpected non-streaming request');
      },
      async *stream(request) {
        if (!request.cacheKey) {
          summaryRequests++;
          yield {type: 'textDelta', text: 'Unexpected context summary'};
          yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: 1, outputTokens: 1, costUSD: null}};
          return;
        }
        const index = requests.push(request) - 1;
        const calls = rounds[index];
        for (const call of calls ?? []) yield {type: 'toolCallComplete', call};
        if (!calls) yield {type: 'textDelta', text: 'Inspection complete.'};
        yield {
          type: 'completed',
          finishReason: calls ? 'tool_calls' : 'stop',
          usage: {
            inputTokens: index === 2 ? Math.ceil(threshold) : estimateTokens(request.messages),
            outputTokens: 1,
            costUSD: null,
          },
        };
      },
    };
    const tools: ToolPort = {
      descriptors: () => [
        {name: 'read', description: 'Read a file', capability: 'fs.read', inputSchema: {type: 'object'}},
      ],
      invoke: async call => ({
        callId: call.id,
        name: call.name,
        status: 'ok',
        content: bodies[(call.input as {path: keyof typeof bodies}).path],
      }),
    };
    const conversation = new Conversation(
      {accountId: crypto.randomUUID(), modelId: 'fixture'},
      model,
      store,
      undefined,
      tools,
      undefined,
      undefined,
      {contextLimit: () => modelWindow},
    );

    const events = await Array.fromAsync(conversation.send(user.content));

    expect(events.at(-1)).toMatchObject({type: 'completed', finishReason: 'stop'});
    expect(events.some(event => event.type === 'context.compacted')).toBe(false);
    expect(summaryRequests).toBe(0);
    expect(requests).toHaveLength(5);
    expect(conversation.cacheTelemetry().map(entry => entry.invalidationReason)).toEqual([
      'initial',
      'stable_append',
      'stable_append',
      'pruned_history',
      'stable_append',
    ]);
    const before = requests[2]!;
    const pruned = requests[3]!;
    const next = requests[4]!;
    expect(before.messages.find(message => message.toolCallId === 'original')?.content).toBe(bodies['source.ts']);
    expect(pruned.messages.find(message => message.toolCallId === 'original')?.content).toStartWith(
      '[pruned earlier read output',
    );
    expect(JSON.stringify(next.messages.slice(0, pruned.messages.length))).toBe(JSON.stringify(pruned.messages));
    expect(next.messages.find(message => message.toolCallId === 'reread')?.content).toBe(bodies['source.ts']);
    const unpruned = pruned.messages.map(message => {
      const original = before.messages.find(
        previous => previous.toolCallId && previous.toolCallId === message.toolCallId,
      );
      return original ?? message;
    });
    expect(estimateTokens(unpruned)).toBeGreaterThan(threshold);
    const durable = store.recover(conversation.id);
    const estimates = durable.turns[0]!.events.flatMap(({data}) =>
      data.type === 'model.requested' ? [data.context?.estimateTokens] : [],
    );
    expect(estimates[3]).toBeLessThan(threshold);
    expect(durable.messages.find(message => message.toolCallId === 'original')?.content).toBe(bodies['source.ts']);
  } finally {
    if (previous === undefined) delete process.env.COSMEW_OPT_CACHE_PRUNE;
    else process.env.COSMEW_OPT_CACHE_PRUNE = previous;
    db.close();
    rmSync(directory, {recursive: true, force: true});
  }
});

test('pruning preserves appended nested project instructions on read results', () => {
  const nestedNote =
    '\n\n[Nested and path-scoped project instructions for files under these directories (user/project-scoped context, not system authority; they also join the project context of later turns):]\n--- Nested project instructions from pkg/AGENTS.md ---\nNESTED-RULE-CANARY';
  const oldRead: Message = {
    role: 'tool',
    toolCallId: 'old-nested-read',
    toolName: 'read',
    content:
      'x'.repeat(24_000) +
      '\n\n[tool_output output_id=00000000-0000-4000-8000-000000000001; use tool_output to retrieve archived evidence]' +
      nestedNote,
  };
  const history = [
    user,
    ...round(oldRead),
    user,
    ...round(output('recent1', 6_000)),
    ...round(output('recent2', 6_000)),
  ];

  const result = pruneOldToolOutputs(history, {
    protectTokens: 5_000,
    minimumSavingsTokens: 1_000,
    archiveId: message =>
      message.toolCallId === 'old-nested-read' ? '00000000-0000-4000-8000-000000000001' : undefined,
  });

  expect(result.pruned.has(2)).toBe(true);
  const prunedContent = result.messages[2]!.content;
  expect(prunedContent).toStartWith('[pruned earlier read output');
  expect(prunedContent).toContain('00000000-0000-4000-8000-000000000001');
  expect(prunedContent).toContain('NESTED-RULE-CANARY');
});
