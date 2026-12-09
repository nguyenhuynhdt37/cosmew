import {describe, expect, test} from 'bun:test';
import {resolve} from 'node:path';
import type {ExecutionEventData, ToolCall, ToolDescriptor, ToolPort} from '@cosmew/contracts';
import {Conversation} from '@cosmew/core';
import {ProgressQueue} from '../../packages/core/src/agent/progress-queue';
import {TurnTools} from '../../packages/core/src/agent/turn-tools';
import {ExecutionGate, type ExecutionLockMode} from '../../packages/core/src/agent/tool-runtime';

const barrier = {kind: 'barrier'} as const;
const shared = (...keys: string[]): ExecutionLockMode => ({kind: 'shared', keys});
const exclusive = (...keys: string[]): ExecutionLockMode => ({kind: 'exclusive-keys', keys});

function queue(gate: ExecutionGate) {
  const granted: string[] = [];
  const acquire = (id: string, mode: boolean | ExecutionLockMode, signal?: AbortSignal) =>
    gate.acquire(mode, signal).then(release => {
      granted.push(id);
      return release;
    });
  return {acquire, granted};
}

describe('ExecutionGate', () => {
  test('disjoint writes and reads overlap within the combined slot limit', async () => {
    const {acquire, granted} = queue(new ExecutionGate(3));
    const a = acquire('edit a', exclusive('a'));
    const b = acquire('edit b', exclusive('b'));
    const c = acquire('read c', shared('c'));
    const d = acquire('edit d', exclusive('d'));
    await Promise.resolve();
    expect(granted).toEqual(['edit a', 'edit b', 'read c']);

    const releaseA = await a;
    releaseA();
    releaseA();
    await Promise.resolve();
    expect(granted).toEqual(['edit a', 'edit b', 'read c', 'edit d']);
    for (const release of await Promise.all([b, c, d])) release();
  });

  test('same-file waiters run in arrival order, including normalized duplicate keys', async () => {
    const {acquire, granted} = queue(new ExecutionGate(4));
    const releaseFirst = await acquire('first edit', exclusive('./a', 'dir/../a', 'a'));
    const read = acquire('read', shared('a'));
    const edit = acquire('second edit', exclusive('a'));
    await Promise.resolve();
    expect(granted).toEqual(['first edit']);

    releaseFirst();
    await Promise.resolve();
    expect(granted).toEqual(['first edit', 'read']);
    (await read)();
    await Promise.resolve();
    expect(granted).toEqual(['first edit', 'read', 'second edit']);
    (await edit)();
  });

  test('queued writes prevent reader starvation while disjoint calls jump ahead', async () => {
    const {acquire, granted} = queue(new ExecutionGate(4));
    const releaseFirst = await acquire('first read a', shared('a'));
    const writer = acquire('edit a', exclusive('a'));
    const reader1 = acquire('second read a', shared('a'));
    const reader2 = acquire('third read a', shared('a'));
    const disjoint = acquire('edit b', exclusive('b'));
    await Promise.resolve();
    expect(granted).toEqual(['first read a', 'edit b']);

    releaseFirst();
    await Promise.resolve();
    expect(granted).toEqual(['first read a', 'edit b', 'edit a']);
    (await writer)();
    await Promise.resolve();
    expect(granted).toEqual(['first read a', 'edit b', 'edit a', 'second read a', 'third read a']);
    for (const release of await Promise.all([reader1, reader2, disjoint])) release();
  });

  test('multi-key requests acquire all keys at once and honor queued overlaps', async () => {
    const {acquire, granted} = queue(new ExecutionGate(4));
    const ab = acquire('a,b', exclusive('a', 'b'));
    const c = acquire('c', exclusive('c'));
    const bc = acquire('b,c', exclusive('b', 'c'));
    const ba = acquire('b,a', exclusive('b', 'a'));
    const laterC = acquire('read c', shared('c'));
    await Promise.resolve();
    expect(granted).toEqual(['a,b', 'c']);

    (await ab)();
    await Promise.resolve();
    expect(granted).toEqual(['a,b', 'c']);
    (await c)();
    await Promise.resolve();
    expect(granted).toEqual(['a,b', 'c', 'b,c']);
    (await bc)();
    await Promise.resolve();
    expect(granted).toEqual(['a,b', 'c', 'b,c', 'b,a', 'read c']);
    for (const release of await Promise.all([ba, laterC])) release();
  });

  test.each([
    ['explicit', shared('a'), exclusive('b'), barrier],
    ['boolean', false, false, true],
    ['empty exclusive keys', shared('a'), exclusive('b'), exclusive()],
  ] as const)(
    '%s barrier waits for every holder and blocks all later calls',
    async (_, firstMode, secondMode, barrierMode) => {
      const {acquire, granted} = queue(new ExecutionGate(4));
      const first = acquire('first', firstMode);
      const second = acquire('second', secondMode);
      const full = acquire('barrier', barrierMode);
      const laterRead = acquire('read c', shared('c'));
      const laterEdit = acquire('edit d', exclusive('d'));
      await Promise.resolve();
      expect(granted).toEqual(['first', 'second']);
      (await first)();
      await Promise.resolve();
      expect(granted).toEqual(['first', 'second']);
      (await second)();
      await Promise.resolve();
      expect(granted).toEqual(['first', 'second', 'barrier']);
      (await full)();
      await Promise.resolve();
      expect(granted).toEqual(['first', 'second', 'barrier', 'read c', 'edit d']);
      for (const release of await Promise.all([laterRead, laterEdit])) release();
    },
  );

  test('wildcard shared locks overlap each other and disjoint reads but conflict with exclusive-key writers', async () => {
    const {acquire, granted} = queue(new ExecutionGate(4));
    const wildA = acquire('wild a', false);
    const wildB = acquire('wild b', shared());
    const editB = acquire('edit b', exclusive('b'));
    const wildC = acquire('wild c', shared());
    const readC = acquire('read c', shared('c'));
    await Promise.resolve();
    expect(granted).toEqual(['wild a', 'wild b', 'read c']);

    (await wildA)();
    await Promise.resolve();
    expect(granted).toEqual(['wild a', 'wild b', 'read c']);
    (await wildB)();
    await Promise.resolve();
    expect(granted).toEqual(['wild a', 'wild b', 'read c', 'edit b']);
    (await editB)();
    await Promise.resolve();
    expect(granted).toEqual(['wild a', 'wild b', 'read c', 'edit b', 'wild c']);
    for (const release of await Promise.all([readC, wildC])) release();
  });

  test('aborting a queued writer immediately releases its place in the queue', async () => {
    const {acquire, granted} = queue(new ExecutionGate(3));
    const controller = new AbortController();
    const first = acquire('first read', shared('a'));
    const writer = acquire('edit', exclusive('a'), controller.signal);
    const rejected = writer.catch((error: unknown) => error);
    const next = acquire('second read', shared('a'));
    await Promise.resolve();
    expect(granted).toEqual(['first read']);

    controller.abort();
    expect(await rejected).toMatchObject({name: 'AbortError', code: 'CANCELLED'});
    expect(granted).toEqual(['first read', 'second read']);
    await expect(acquire('already aborted', barrier, controller.signal)).rejects.toMatchObject({name: 'AbortError'});
    for (const release of await Promise.all([first, next])) release();
  });

  test('aborting a granted holder leaves the lock held until it releases', async () => {
    const {acquire, granted} = queue(new ExecutionGate(2));
    const controller = new AbortController();
    const release = await acquire('edit', exclusive('a'), controller.signal);
    const next = acquire('read', shared('a'));
    controller.abort();
    await Promise.resolve();
    expect(granted).toEqual(['edit']);
    release();
    (await next)();
    expect(granted).toEqual(['edit', 'read']);
  });

  test('a repeated release leaves a later acquisition of the same mode held', async () => {
    const {acquire, granted} = queue(new ExecutionGate(2));
    const release = await acquire('first barrier', barrier);
    const second = acquire('second barrier', barrier);
    const reader = acquire('read', false);
    release();
    const releaseSecond = await second;
    release();
    await Promise.resolve();
    expect(granted).toEqual(['first barrier', 'second barrier']);
    releaseSecond();
    (await reader)();
  });
});

const root = resolve('lock-test-workspace');
const descriptors: ToolDescriptor[] = (
  [
    {name: 'read', capability: 'fs.read', parallel: true},
    {name: 'glob', capability: 'fs.read', parallel: true},
    {name: 'grep', capability: 'fs.read', parallel: true},
    {name: 'lsp', capability: 'code.intel', parallel: true},
    {name: 'write', capability: 'fs.write'},
    {name: 'edit', capability: 'fs.write'},
    {name: 'apply_patch', capability: 'fs.write'},
    {name: 'exec_command', capability: 'process.execute'},
    {name: 'agent', capability: 'agent.spawn', parallel: true},
  ] satisfies Pick<ToolDescriptor, 'name' | 'capability' | 'parallel'>[]
).map(descriptor => ({
  description: descriptor.name,
  inputSchema: {},
  ...descriptor,
}));

function controlledPort(onStart?: (id: string) => void) {
  const started: string[] = [];
  const releases = new Map<string, () => void>();
  const port: ToolPort = {
    descriptors: () => descriptors,
    async invoke(call) {
      const deferred = Promise.withResolvers<void>();
      releases.set(call.id, deferred.resolve);
      started.push(call.id);
      onStart?.(call.id);
      await deferred.promise;
      return {callId: call.id, name: call.name, status: 'ok', content: call.id};
    },
  };
  const release = (id: string) => {
    const finish = releases.get(id);
    expect(finish).toBeDefined();
    finish!();
  };
  return {port, started, release};
}

function turn(workspaceRoot: string | null = root) {
  const {port, started, release} = controlledPort();
  const events: ExecutionEventData[] = [];
  const controller = new AbortController();
  const tools = new TurnTools({
    workspaceRoot: workspaceRoot ?? undefined,
    budget: {},
    signal: controller.signal,
    progress: new ProgressQueue(),
    parallelSlots: 6,
    record: event => events.push(event),
    workExhausted: () => undefined,
    onSettled: () => {},
    port,
  });
  const dispatch = (id: string, name: string, input: unknown) => tools.dispatch({id, name, input});
  const finish = async (flight: ReturnType<typeof dispatch>) => {
    release(flight.call.id);
    await flight.settled;
  };
  return {tools, events, started, dispatch, finish, controller};
}

describe('TurnTools', () => {
  test('independent edits overlap and drain yields model order after out-of-order completion', async () => {
    const h = turn();
    const a = h.dispatch('a', 'edit', {path: 'a.ts'});
    const b = h.dispatch('b', 'edit', {path: 'b.ts'});
    const drain = h.tools.drain([a, b]);
    const first = drain.next();
    await Promise.resolve();
    expect(h.started).toEqual(['a', 'b']);
    await h.finish(b);
    expect(h.events.at(-1)).toMatchObject({type: 'tool.result', result: {callId: 'b'}});
    await h.finish(a);

    expect(await first).toMatchObject({done: false, value: {type: 'toolResult', result: {callId: 'a'}}});
    expect(await drain.next()).toMatchObject({done: false, value: {type: 'toolResult', result: {callId: 'b'}}});
    expect(await drain.next()).toMatchObject({done: true, value: {results: [{callId: 'a'}, {callId: 'b'}]}});
  });

  test('same-path reads and wildcard directory scans wait for an active edit while disjoint reads and parallel scans overlap', async () => {
    const h = turn();
    const edit = h.dispatch('edit', 'edit', {path: 'nested/../a.ts'});
    const readA = h.dispatch('read a', 'read', {path: resolve(root, 'a.ts')});
    const readB = h.dispatch('read b', 'read', {path: 'b.ts'});
    const glob = h.dispatch('glob', 'glob', {path: '.'});
    const grep = h.dispatch('grep', 'grep', {path: '.'});
    const lsp = h.dispatch('lsp', 'lsp', {path: 'a.ts', operation: 'hover'});
    const pathlessLsp = h.dispatch('lsp pathless', 'lsp', {operation: 'workspaceSymbol'});
    await Promise.resolve();
    expect(h.started).toEqual(['edit', 'read b']);
    await h.finish(edit);
    expect(h.started).toEqual(['edit', 'read b', 'read a', 'glob', 'grep', 'lsp', 'lsp pathless']);
    await Promise.all([readA, readB, glob, grep, lsp, pathlessLsp].map(h.finish));
  });

  test('a patch locks all add, update, delete and move targets together', async () => {
    const h = turn();
    const patch = h.dispatch('patch', 'apply_patch', {
      patch: [
        "<<'EOF'",
        '*** Begin Patch',
        '*** Update File: a.ts',
        '*** Move to: ./b.ts',
        '@@',
        '-old',
        '+*** Add File: c.ts',
        '*** Add File: new file.ts',
        '+hello',
        '*** Delete File: old.ts',
        '*** End Patch',
        'EOF',
      ].join('\r\n'),
    });
    const a = h.dispatch('edit a', 'edit', {path: 'a.ts'});
    const b = h.dispatch('read b', 'read', {path: 'b.ts'});
    const c = h.dispatch('read c', 'read', {path: 'c.ts'});
    const added = h.dispatch('write added', 'write', {path: 'new file.ts'});
    const deleted = h.dispatch('read deleted', 'read', {path: 'old.ts'});
    await Promise.resolve();
    expect(h.started).toEqual(['patch', 'read c']);
    await h.finish(patch);
    expect(h.started).toEqual(['patch', 'read c', 'edit a', 'read b', 'write added', 'read deleted']);
    await Promise.all([a, b, c, added, deleted].map(h.finish));
  });

  test.each([
    ['non-string patch', 'apply_patch', {patch: 42}],
    ['no patch targets', 'apply_patch', {patch: '*** Begin Patch\n*** End Patch'}],
    ['empty patch target', 'apply_patch', {patch: '*** Begin Patch\n*** Add File: \n+hi\n*** End Patch'}],
    [
      'empty move after a valid target',
      'apply_patch',
      {patch: '*** Begin Patch\n*** Update File: b.ts\n*** Move to: \n@@\n-old\n+new\n*** End Patch'},
    ],
    [
      'malformed patch body',
      'apply_patch',
      {patch: '*** Begin Patch\n*** Update File: b.ts\n@@\ninvalid\n*** End Patch'},
    ],
    ['unwrapped patch target', 'apply_patch', {patch: '*** Delete File: b.ts'}],
    ['missing edit path', 'edit', {}],
    ['invalid write path', 'write', {path: 'b\0.ts'}],
    ['shell command', 'exec_command', {cmd: 'true'}],
    ['unknown tool', 'custom_tool', {}],
    ['mutable subagent', 'agent', {agent_type: 'worker'}],
  ] as const)('%s is a barrier between reads and edits', async (_, name, input) => {
    const h = turn();
    const read = h.dispatch('read', 'read', {path: 'a.ts'});
    const full = h.dispatch('barrier', name, input);
    const edit = h.dispatch('edit', 'edit', {path: 'c.ts'});
    await Promise.resolve();
    expect(h.started).toEqual(['read']);
    await h.finish(read);
    expect(h.started).toEqual(['read', 'barrier']);
    await h.finish(full);
    expect(h.started).toEqual(['read', 'barrier', 'edit']);
    await h.finish(edit);
  });

  test('without a known root, relative mutations use barriers and absolute paths retain locks', async () => {
    const h = turn(null);
    const editA = h.dispatch('edit a', 'edit', {path: resolve(root, 'a.ts')});
    const readB = h.dispatch('read b', 'read', {path: resolve(root, 'b.ts')});
    const editC = h.dispatch('edit c', 'edit', {path: 'c.ts'});
    await Promise.resolve();
    expect(h.started).toEqual(['edit a', 'read b']);
    await Promise.all([editA, readB].map(h.finish));
    expect(h.started).toEqual(['edit a', 'read b', 'edit c']);
    await h.finish(editC);
  });

  test('built-in read-only subagents can still enter their scheduler concurrently', async () => {
    const h = turn();
    const a = h.dispatch('explore', 'agent', {agent_type: 'explore'});
    const b = h.dispatch('plan', 'agent', {agent_type: 'plan'});
    await Promise.resolve();
    expect(h.started).toEqual(['explore', 'plan']);
    await Promise.all([a, b].map(h.finish));
  });

  test('cancelling a queued call records cancellation without invoking the tool', async () => {
    const h = turn();
    const edit = h.dispatch('edit', 'edit', {path: 'a.ts'});
    const read = h.dispatch('read', 'read', {path: 'a.ts'});
    await Promise.resolve();
    expect(h.started).toEqual(['edit']);
    h.controller.abort();
    expect(await read.settled).toMatchObject({result: {status: 'error', code: 'CANCELLED'}});
    expect(h.events.some(event => event.type === 'tool.intent' && event.callId === 'read')).toBe(false);
    expect(h.started).toEqual(['edit']);
    await h.finish(edit);
  });
});

test('Conversation uses the project context root to match relative edits with absolute reads', async () => {
  const sameStarted = Promise.withResolvers<void>();
  const {port, started, release} = controlledPort(id => {
    if (id === 'same') sameStarted.resolve();
  });
  const calls: ToolCall[] = [
    {id: 'edit', name: 'edit', input: {path: 'a.ts'}},
    {id: 'same', name: 'read', input: {path: resolve(root, 'a.ts')}},
    {id: 'other', name: 'read', input: {path: resolve(root, 'b.ts')}},
  ];
  const requested = Promise.withResolvers<void>();
  const usage = {inputTokens: 10, outputTokens: 5, costUSD: null};
  const conversation = new Conversation(
    {accountId: crypto.randomUUID(), modelId: 'fixture'},
    {
      async *stream(request) {
        if (request.messages.some(message => message.role === 'tool')) {
          yield {type: 'textDelta', text: 'Done.'};
          yield {type: 'completed', finishReason: 'stop', usage};
          return;
        }
        for (const call of calls) yield {type: 'toolCallComplete', call};
        requested.resolve();
        yield {type: 'completed', finishReason: 'tool_calls', usage};
      },
      async generate() {
        throw new Error('Unexpected generation call');
      },
    },
    {create: () => crypto.randomUUID(), append: () => 1, complete: () => {}, interrupt: () => {}},
    undefined,
    port,
    undefined,
    {
      async load() {
        return {
          root,
          workingDirectory: null,
          sources: [],
          diagnostics: [],
          budgetBytes: 0,
          usedBytes: 0,
          fingerprint: '',
          loadedAt: new Date().toISOString(),
          content: '',
        };
      },
    },
  );
  const events = Array.fromAsync(conversation.send('Edit and inspect the project files.'));
  await requested.promise;
  expect(started).toEqual(['edit', 'other']);
  release('other');
  release('edit');
  await sameStarted.promise;
  expect(started).toEqual(['edit', 'other', 'same']);
  release('same');
  expect((await events).flatMap(event => (event.type === 'toolResult' ? [event.result.callId] : []))).toEqual([
    'edit',
    'same',
    'other',
  ]);
});
