import {expect, test} from 'bun:test';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {prepareForkedParentMessages} from '@cosmew/agents';
import {
  SAMPLED_PROMPT,
  type ForkedPromptPrefix,
  type Message,
  type ModelEvent,
  type ModelPort,
  type ModelRequest,
  type SampledPromptEvent,
  type ToolCall,
  type ToolPort,
} from '@cosmew/contracts';
import {Conversation, type ConversationOptions} from '@cosmew/core';
import {openPrivateDatabase, SqliteConversations, SqliteToolOutputArchive} from '@cosmew/persistence';
import {SessionGrants} from '@cosmew/security';
import {ToolDispatcher} from '@cosmew/tools';
import {WorkspaceRoot} from '@cosmew/workspace';

const marker = 'range evidence '.repeat(30);
const usage = {inputTokens: null, outputTokens: null, costUSD: null};

async function fixture(mode: 'on' | 'off', body: (harness: ReturnType<typeof setup>) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'cosmew-read-context-'));
  const flags = ['COSMEW_OPT_READ_ELISION', 'COSMEW_OPT_CACHE_PRUNE', 'COSMEW_OPT_OUTPUT_FOLD'] as const;
  const previous = flags.map(key => process.env[key]);
  for (const key of flags) process.env[key] = mode;
  try {
    const harness = setup(root);
    try {
      await body(harness);
    } finally {
      harness.db.close();
    }
  } finally {
    for (const [index, key] of flags.entries()) {
      const value = previous[index];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, {recursive: true, force: true});
  }
}

function setup(root: string) {
  writeFileSync(join(root, 'text.txt'), Array.from({length: 12}, (_, i) => marker + i).join('\n'));
  const db = openPrivateDatabase(root);
  const store = new SqliteConversations(db);
  const selection = {accountId: crypto.randomUUID(), modelId: 'fixture'};
  let activeId = '';
  const dispatcher = new ToolDispatcher({
    workspace: new WorkspaceRoot(root),
    grants: new SessionGrants(),
    approve: async () => 'once',
    redact: text => text,
    sessionId: () => activeId,
    outputArchive: {
      store: new SqliteToolOutputArchive(db),
      scope: () => ({workspace: root, session: activeId}),
      permissionContext: () => 'rules',
    },
  });
  // Main and child hosts forward the existing call object across ToolPort wrappers.
  const tools: ToolPort = {
    descriptors: () => dispatcher.descriptors(),
    outputArchiveAvailable: outputId => dispatcher.outputArchiveAvailable(outputId),
    invoke: (call, signal, output, event, verification) => dispatcher.invoke(call, signal, output, event, verification),
  };
  const requests: ModelRequest[] = [];
  const scripts: ToolCall[][] = [];
  const measuredInput: number[] = [];
  const model: ModelPort = {
    async generate() {
      throw new Error('Unexpected generation');
    },
    async *stream(request) {
      requests.push(structuredClone(request));
      if (request.messages.at(-1)?.content.startsWith('CONTEXT CHECKPOINT.')) {
        yield {type: 'textDelta', text: 'The user asked to inspect text.txt. Read it again to check specific lines.'};
        yield {type: 'completed', finishReason: 'stop', usage};
        return;
      }
      const calls = scripts.shift() ?? [];
      for (const call of calls) yield {type: 'toolCallComplete', call};
      if (!calls.length) yield {type: 'textDelta', text: 'Finished inspection.'};
      const completed: SampledPromptEvent = {
        type: 'completed',
        finishReason: calls.length ? 'tool_calls' : 'stop',
        usage: {...usage, inputTokens: measuredInput.shift() ?? null},
        [SAMPLED_PROMPT]: {
          replay: {...selection, replayReasoning: false},
          cache: {readRate: 0.1, writeRate: 1.25, ttlMs: 300_000},
        },
      };
      yield completed;
    },
  };
  function open(existing?: {id: string; messages: ReturnType<Conversation['history']>}, options?: ConversationOptions) {
    const conversation = new Conversation(
      selection,
      model,
      store,
      existing && {...existing, messages: [...existing.messages]},
      tools,
      undefined,
      undefined,
      options,
    );
    activeId = conversation.id;
    return conversation;
  }
  return {
    db,
    root,
    requests,
    scripts,
    open,
    measuredInput,
    descriptors: () => tools.descriptors(),
    newId: () => store.create(selection),
    copyFork: (messages: readonly Message[]) => {
      const id = store.create(selection);
      const copied = prepareForkedParentMessages(messages);
      for (const message of copied) store.append(id, message, 'committed');
      return {id, messages: copied};
    },
  };
}

function read(id: string, input: Record<string, unknown> = {}) {
  return {id, name: 'read', input: {path: 'text.txt', ...input}};
}

async function send(conversation: Conversation, content: string, onEvent?: (event: ModelEvent) => void) {
  for await (const event of conversation.send(content)) onEvent?.(event);
}

function result(request: ModelRequest, id: string) {
  return request.messages.find(message => message.role === 'tool' && message.toolCallId === id)?.content;
}

test('a visible one-line reread returns an unchanged notice with a retrievable archive', async () => {
  await fixture('on', async ({root, open, requests, scripts}) => {
    writeFileSync(join(root, 'text.txt'), 'first version\n');
    const conversation = open();
    scripts.push([read('first')], [read('again')]);
    await send(conversation, 'Inspect the file twice');

    expect(result(requests[2]!, 'first')).toBe('1\tfirst version');
    const notice = result(requests[2]!, 'again')!;
    expect(notice).toStartWith('[unchanged]');
    expect(notice).not.toContain('first version');
    expect(Buffer.byteLength(notice)).toBeLessThan(300);
    const outputId = /\[tool_output output_id=([\da-f-]+);/.exec(notice)?.[1];
    expect(outputId).toBeDefined();
    expect(conversation.history().find(message => message.toolCallId === 'again')?.content).toContain('first version');

    scripts.push([{id: 'archive', name: 'tool_output', input: {output_id: outputId}}]);
    await send(conversation, 'Retrieve the unchanged result from the archive');
    expect(result(requests.at(-1)!, 'archive')).toContain('1\tfirst version');
  });
});

test('a failed archive write keeps an otherwise elidable reread visible in full', async () => {
  await fixture('on', async ({db, open, requests, scripts}) => {
    const conversation = open();
    db.exec('DROP TABLE tool_output_archive');
    scripts.push([read('first')], [read('again')]);
    await send(conversation, 'Inspect the file twice');

    const full = result(requests[2]!, 'first')!;
    expect(full).toContain(marker);
    expect(result(requests[2]!, 'again')).toBe(full);
  });
});

test('cross-turn reads cite intact request evidence, and force returns a full page', async () => {
  await fixture('on', async ({open, requests, scripts}) => {
    const conversation = open();
    scripts.push([read('first', {limit: 8})]);
    await send(conversation, 'Inspect the file');
    scripts.push([read('later', {offset: 3, limit: 3})], [read('forced', {offset: 3, limit: 3, force: true})]);
    await send(conversation, 'Inspect the same range again');
    expect(result(requests[3]!, 'first')).toContain(marker);
    expect(result(requests[3]!, 'later')).toContain('from call "first"');
    expect(result(requests[3]!, 'later')).toContain('{"path":"text.txt","offset":3,"limit":3,"force":true}');
    expect(result(requests[3]!, 'later')).not.toContain(marker);
    expect(result(requests[4]!, 'forced')).toContain(marker);
    expect(conversation.history().find(message => message.toolCallId === 'later')?.content).toContain(marker);
  });
});

test('adaptive pruning preserves a cited producer for first delivery and later reads its range in full', async () => {
  await fixture('on', async ({open, requests, scripts, measuredInput}) => {
    const conversation = open(undefined, {contextLimit: () => 30_000, autoCompact: () => false});
    scripts.push([read('first', {limit: 10})]);
    await send(conversation, 'Inspect the file');
    measuredInput.push(23_500, 23_500, 23_500);
    scripts.push(
      [read('later', {limit: 4})],
      [read('bridge', {offset: 11, limit: 2})],
      [read('after-prune', {offset: 5, limit: 3})],
    );
    await send(conversation, 'Inspect that range again');
    expect(result(requests[3]!, 'first')).toContain(marker);
    expect(result(requests[3]!, 'later')).toContain('from call "first"');
    expect(result(requests[4]!, 'first')).toContain('follow next_offset');
    expect(result(requests[4]!, 'later')).toContain(marker);
    expect(result(requests[5]!, 'after-prune')).toContain(marker + '4');
    expect(result(requests[5]!, 'after-prune')).not.toContain('from call "first"');
  });
});

test('compaction drops source attestations and reads the page again', async () => {
  await fixture('on', async ({open, requests, scripts}) => {
    const conversation = open();
    scripts.push([read('first')]);
    await send(conversation, 'Inspect the file');
    expect((await conversation.compact()).compacted).toBe(true);
    scripts.push([read('after-compact')]);
    await send(conversation, 'Check the file again');
    expect(result(requests.at(-1)!, 'first')).toBeUndefined();
    expect(result(requests.at(-1)!, 'after-compact')).toContain(marker);
  });
});

test('context size clipping disqualifies the original page even when it keeps the call ID', async () => {
  await fixture('on', async ({root, open, requests, scripts}) => {
    let window = 100_000;
    const conversation = open(undefined, {contextLimit: () => window, autoCompact: () => false});
    writeFileSync(join(root, 'text.txt'), Array.from({length: 140}, (_, i) => marker + i).join('\n'));
    scripts.push([read('large')]);
    await send(conversation, 'Read the large file');
    expect(result(requests[1]!, 'large')).toContain(marker + '40');
    window = 12_000;
    scripts.push([read('after-clip', {offset: 41, limit: 2})]);
    await send(conversation, 'Read lines 41 and 42');
    expect(result(requests[2]!, 'large')).toContain('Cosmew context truncation');
    expect(result(requests[3]!, 'after-clip')).toContain(marker + '40');
  });
});

test('late steering can release a read pin and restore the dependent page to fit the window', async () => {
  await fixture('on', async ({root, open, requests, scripts}) => {
    const conversation = open(undefined, {contextLimit: () => 30_000, autoCompact: () => false});
    writeFileSync(join(root, 'text.txt'), Array.from({length: 140}, (_, i) => marker + i).join('\n'));
    scripts.push([read('large')]);
    await send(conversation, 'Read the large file');
    scripts.push([read('after-steer', {offset: 41, limit: 2})]);
    await send(conversation, 'Read lines 41 and 42', event => {
      if (event.type !== 'toolCallComplete') return;
      expect(
        conversation.steer('Extra constraints\n' + 'details '.repeat(7000), undefined, {preempt: false}).accepted,
      ).toBe(true);
    });
    expect(result(requests[2]!, 'large')).toContain(marker + '40');
    expect(result(requests[3]!, 'large')).toContain('Cosmew context truncation');
    expect(result(requests[3]!, 'after-steer')).toContain(marker + '40');
    expect(result(requests[3]!, 'after-steer')).not.toContain('already in context');
  });
});

test('reopened conversations and live forks receive fresh scopes and can establish their own evidence', async () => {
  await fixture('on', async ({open, newId, requests, scripts, descriptors}) => {
    const parent = open();
    scripts.push([read('parent')]);
    await send(parent, 'Inspect the file as parent');
    const prefix = requests.at(-1)!;
    const child = open(
      {id: newId(), messages: parent.history()},
      {
        forkedPromptPrefix: () => ({
          cacheKey: prefix.cacheKey ?? parent.id,
          instructions: prefix.instructions ?? '',
          usesReasoningEffort: false,
          projectMessages: [],
          messages: prefix.messages,
          tools: descriptors(),
        }),
      },
    );
    scripts.push([read('child')], [read('child-repeat')]);
    await send(child, 'Check the same file as child');
    expect(result(requests.at(-1)!, 'parent')).toContain(marker);
    expect(result(requests.at(-1)!, 'child')).toContain(marker);
    expect(result(requests.at(-1)!, 'child-repeat')).toContain('from call "child"');
    const reopened = open({id: parent.id, messages: parent.history()});
    scripts.push([read('recovered')], [read('recovered-repeat')]);
    await send(reopened, 'Check the same file after reopening');
    expect(result(requests.at(-1)!, 'recovered')).toContain(marker);
    expect(result(requests.at(-1)!, 'recovered-repeat')).toContain('from call "recovered"');
  });
});

test.each(['pruning', 'pressure'])('fork restores inherited evidence after a parent %s cut', async mode => {
  await fixture('on', async ({root, db, open, requests, scripts, measuredInput, copyFork}) => {
    const needle = 'unique evidence from the parent source';
    writeFileSync(
      join(root, 'text.txt'),
      Array.from({length: 140}, (_, line) => marker + line + (line === 40 ? needle : '')).join('\n'),
    );
    const parent = open(undefined, {contextLimit: () => 30_000, autoCompact: () => false});
    let prefix: ForkedPromptPrefix | undefined;
    let parentHistory: Message[] = [];
    if (mode === 'pruning') {
      writeFileSync(join(root, 'a.txt'), 'first unrelated source');
      writeFileSync(join(root, 'b.txt'), 'second unrelated source');
      scripts.push([read('parent-large')], [read('parent-a', {path: 'a.txt'})], [read('parent-b', {path: 'b.txt'})]);
      measuredInput.push(23_500, 23_500, 23_500);
    } else {
      scripts.push([read('parent-large')]);
      measuredInput.push(26_000);
    }
    await send(parent, 'Inspect the source as parent', event => {
      if (event.type !== 'textDelta') return;
      prefix = parent.promptPrefix();
      parentHistory = parent.forkableHistory();
    });
    const parentCut = prefix?.messages.find(message => message.toolCallId === 'parent-large')?.content ?? '';
    const cutMarker = mode === 'pruning' ? '[pruned earlier read output' : '[Cosmew context truncation:';
    expect(parentCut).toContain(cutMarker);
    expect(parentCut).not.toContain(needle);
    const outputId = /\[tool_output output_id=([\w-]+);/.exec(parentCut)?.[1];
    expect(outputId).toBeDefined();
    expect(db.query('SELECT session FROM tool_output_archive WHERE id = ?').get(outputId!)).toEqual({
      session: parent.id,
    });
    const inherited = copyFork(parentHistory);
    expect(inherited.messages.find(message => message.toolCallId === 'parent-large')?.content).toContain(needle);

    const child = open(inherited, {
      cacheKey: () => prefix!.cacheKey,
      forkedPromptPrefix: () => prefix,
      contextLimit: () => 60_000,
      autoCompact: () => false,
    });
    const firstChildRequest = requests.length;
    scripts.push([{id: 'parent-archive', name: 'tool_output', input: {output_id: outputId}}]);
    await send(child, 'Inspect inherited evidence as child');
    expect(result(requests.at(-1)!, 'parent-archive')).toContain('OUTPUT_UNAVAILABLE');
    expect(result(requests[firstChildRequest]!, 'parent-large')?.includes(needle)).toBe(true);
    expect(requests[firstChildRequest]?.cacheKey).toBe(child.id);
  });
});

test('two reads produced by one request have no sibling evidence, and flag off restores suppression', async () => {
  for (const mode of ['on', 'off'] as const) {
    await fixture(mode, async ({open, requests, scripts}) => {
      scripts.push([read('first'), read('sibling')]);
      await send(open(), 'Inspect both results');
      expect(result(requests[1]!, 'first')).toContain(marker);
      if (mode === 'on') expect(result(requests[1]!, 'sibling')).toContain(marker);
      else expect(result(requests[1]!, 'sibling')).toContain('unchanged');
    });
  }
});

test('rereads beyond the recency window return full pages while earlier elisions stay stable', async () => {
  await fixture('on', async ({root, open, requests, scripts}) => {
    writeFileSync(join(root, 'other.txt'), 'helper line\n');
    const conversation = open();
    scripts.push(
      [read('first')],
      [read('near-elide')],
      [read('hop-1', {path: 'other.txt'})],
      [read('boundary-elide')],
      [read('after-far')],
    );
    await send(conversation, 'Inspect across the 2-round recency boundary');
    const finalRequest = requests.at(-1)!;
    expect(result(finalRequest, 'first')).toContain(marker);
    expect(result(finalRequest, 'near-elide')).toContain('[unchanged]');
    expect(result(finalRequest, 'boundary-elide')).toContain('[unchanged]');
    expect(result(finalRequest, 'after-far')).toContain(marker);
    expect(result(finalRequest, 'after-far')).not.toContain('[unchanged]');
  });

  await fixture('on', async ({root, open, requests, scripts}) => {
    const bulkContent = Array.from({length: 110}, (_, index) => `row-${index}-${'b'.repeat(95)}`).join('\n');
    writeFileSync(join(root, 'bulk-1.txt'), bulkContent);
    writeFileSync(join(root, 'bulk-2.txt'), bulkContent);

    const withinBytes = open();
    scripts.push([read('first-small')], [read('bulk-small', {path: 'bulk-1.txt'})], [read('within-bytes')]);
    await send(withinBytes, 'Inspect within 20 KB intervening output');
    expect(result(requests.at(-1)!, 'within-bytes')).toContain('[unchanged]');

    const overBytes = open();
    scripts.push(
      [read('first')],
      [read('bulk-1', {path: 'bulk-1.txt'}), read('bulk-2', {path: 'bulk-2.txt'})],
      [read('after-bulk')],
    );
    await send(overBytes, 'Inspect beyond 20 KB intervening output');
    const finalRequest = requests.at(-1)!;
    expect(result(finalRequest, 'after-bulk')).toContain(marker);
    expect(result(finalRequest, 'after-bulk')).not.toContain('[unchanged]');
  });
});
