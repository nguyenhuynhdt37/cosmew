import {expect, test} from 'bun:test';
import {resolve} from 'node:path';
import {setImmediate} from 'node:timers/promises';
import type {ModelRequest, ToolCall, ToolDescriptor, ToolPort, VerificationReviewRequest} from '@cosmew/contracts';
import {createExploratoryVerifier, type ExploratoryToolHost} from '../../apps/cli/src/bootstrap/verification-explorer';
import {ProgressQueue} from '../../packages/core/src/agent/progress-queue';
import {TurnTools} from '../../packages/core/src/agent/turn-tools';

const url = 'http://localhost:3000/';
const terminalCommand = 'bun app.ts';
const navigate = 'mcp__browser__browser_navigate';
const click = 'mcp__browser__browser_click';
const snapshot = 'mcp__browser__browser_snapshot';
const nudge =
  '[Host note: A live browser target is ready. Stop reading source files and start live browser probing now.]';

function descriptor(name: string, capability: ToolDescriptor['capability']): ToolDescriptor {
  return {name, capability, description: name, inputSchema: {type: 'object'}, parallel: true};
}

function heldInvocations(calls: readonly ToolCall[]) {
  const gates = new Map(calls.map(({id}) => [id, Promise.withResolvers<void>()]));
  const started: string[] = [];
  const finished: string[] = [];
  let inFlight = 0;
  let maxInFlight = 0;

  return {
    started,
    finished,
    get maxInFlight() {
      return maxInFlight;
    },
    async hold(id: string) {
      started.push(id);
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await gates.get(id)!.promise;
      inFlight--;
      finished.push(id);
    },
    release(...ids: string[]) {
      for (const id of ids) gates.get(id)!.resolve();
    },
    releaseAll() {
      for (const gate of gates.values()) gate.resolve();
    },
  };
}

const qaCall = (id: string, name = 'read', args = {}): ToolCall => ({id, name, input: {path: id, ...args}});

function qa(
  calls: readonly ToolCall[],
  {
    maxToolCalls = 16,
    observe = () => ({status: 'ok', content: 'x'.repeat(5000)}),
    onProbe,
  }: {
    maxToolCalls?: number;
    observe?: (call: ToolCall) => Awaited<ReturnType<ExploratoryToolHost['invoke']>>;
    onProbe?: VerificationReviewRequest['onProbe'];
  } = {},
) {
  const held = heldInvocations(calls);
  const requests: ModelRequest[] = [];
  const verifier = createExploratoryVerifier({
    tools: {
      descriptors: () => [
        descriptor('read', 'fs.read'),
        descriptor('verify_http', 'network.fetch'),
        descriptor('verify_terminal', 'process.execute'),
        ...[navigate, click, snapshot].map(name => descriptor(name, 'mcp.call')),
      ],
      async invoke(call) {
        await held.hold((call.input as {path: string}).path);
        return observe(call);
      },
    },
    async *stream(request) {
      requests.push(request);
      const first = requests.length === 1;
      if (first) {
        for (const call of calls) yield {type: 'toolCallComplete', call};
      } else {
        yield {type: 'textDelta', text: '{"status":"pass","summary":"Checked.","evidenceIds":[]}'};
      }
      yield {
        type: 'completed',
        finishReason: first ? 'tool_calls' : 'stop',
        usage: {inputTokens: 100, outputTokens: 20, costUSD: 0},
      };
    },
  });
  const review = verifier.review(
    {
      selection: {accountId: 'fixture', modelId: 'fixture'},
      observationPacket: 'Check the page.',
      budget: {maxSteps: 3, maxToolCalls, maxTokens: 100_000, maxDurationMs: 60_000},
      qaMode: 'interactive',
      liveServerUrls: [url],
      allowedTerminalCommands: [terminalCommand],
      onProbe,
    },
    new AbortController().signal,
  );
  return {
    held,
    requests,
    review,
    results: () => requests[1]!.messages.filter(message => message.role === 'tool'),
  };
}

test('QA runs read and GET concurrently and replays results in provider order', async () => {
  const {held, review, results} = qa([qaCall('read'), qaCall('get', 'verify_http', {method: 'gEt', url})]);
  try {
    await setImmediate();
    expect(held.started).toEqual(['read', 'get']);
    expect(held.maxInFlight).toBeGreaterThanOrEqual(2);
    held.release('get');
    await setImmediate();
    expect(held.finished).toEqual(['get']);
    held.release('read');
    await review;
    expect(results().map(message => message.toolCallId)).toEqual(['read', 'get']);
  } finally {
    held.releaseAll();
    await review;
  }
});

test('QA serializes browser, terminal and mutating HTTP probes', async () => {
  const calls = [
    qaCall('navigate', navigate, {url}),
    qaCall('click', click),
    qaCall('snapshot', snapshot),
    qaCall('terminal', 'verify_terminal', {cmd: terminalCommand}),
    qaCall('post', 'verify_http', {method: 'POST', url, body: '{"label":"fixture"}'}),
    qaCall('get-with-body', 'verify_http', {method: 'GET', url, body: undefined}),
  ].flatMap(probe => [qaCall(`before-${probe.id}`), probe]);
  const {held, review, results} = qa(calls);
  const ids = calls.map(call => call.id);
  try {
    for (const [index, id] of ids.entries()) {
      await setImmediate();
      expect(held.started).toEqual(ids.slice(0, index + 1));
      held.release(id);
    }
    await review;
    expect(held.maxInFlight).toBe(1);
    expect(results().map(message => message.toolCallId)).toEqual(ids);
  } finally {
    held.releaseAll();
    await review;
  }
});

test('QA drains each read wave on either side of a browser barrier', async () => {
  const ids = ['read-a', 'read-b', 'navigate', 'read-c', 'read-d'];
  const {held, review, results} = qa(ids.map(id => (id === 'navigate' ? qaCall(id, navigate, {url}) : qaCall(id))));
  try {
    await setImmediate();
    expect(held.started).toEqual(ids.slice(0, 2));
    expect(held.maxInFlight).toBe(2);
    held.release('read-b');
    await setImmediate();
    expect(held.started).toEqual(ids.slice(0, 2));
    held.release('read-a');
    await setImmediate();
    expect(held.started).toEqual(ids.slice(0, 3));
    expect(held.finished).toEqual(['read-b', 'read-a']);
    held.release('navigate');
    await setImmediate();
    expect(held.started).toEqual(ids);
    expect(held.finished).toEqual(['read-b', 'read-a', 'navigate']);
    expect(held.maxInFlight).toBe(2);
    held.release('read-d', 'read-c');
    await review;
    expect(results().map(message => message.toolCallId)).toEqual(ids);
  } finally {
    held.releaseAll();
    await review;
  }
});

test('QA caps read waves at four workers and applies the call budget and nudge in call order', async () => {
  const ids = ['one', 'two', 'three', 'four', 'five', 'six', 'seven'];
  const calls = [...ids.map(id => qaCall(id)), qaCall('navigate', navigate, {url})];
  const {held, review, requests, results} = qa(calls, {maxToolCalls: 5});
  try {
    await setImmediate();
    expect(held.started).toEqual(ids.slice(0, 4));
    expect(held.maxInFlight).toBe(4);
    held.release('four', 'three', 'two', 'one');
    await setImmediate();
    expect(held.started).toEqual(ids.slice(0, 5));
    held.release('five');
    expect(await review).toMatchObject({toolCallsUsed: 5});
    expect(held.started).toEqual(ids.slice(0, 5));
    expect(requests[1]!.tools).toEqual([]);
    const messages = results();
    expect(messages.map(message => message.toolCallId)).toEqual(calls.map(call => call.id));
    expect(messages.filter(message => message.content?.endsWith(nudge)).map(message => message.toolCallId)).toEqual([
      'three',
      'four',
      'five',
    ]);
    for (const message of messages) expect(message.content!.length).toBeLessThanOrEqual(4000);
    for (const message of messages.slice(5)) expect(message.content).toContain('tool-call limit');
  } finally {
    held.releaseAll();
    await review;
  }
});

test('QA replays the first authorization denial and skips later waves', async () => {
  const calls = [qaCall('get', 'verify_http', {url}), qaCall('read'), qaCall('navigate', navigate, {url})];
  const probeStatuses: (string | undefined)[] = [];
  const {held, review, requests, results} = qa(calls, {
    onProbe: (_id, _probe, status) => probeStatuses.push(status),
    observe: call =>
      call.name === 'verify_http'
        ? {
            status: 'denied',
            content: 'Probe was declined.',
            probe: {
              kind: 'http',
              digest: 'a'.repeat(64),
              excerpt: '',
              authorizationDenied: 'declined',
              target: {
                taskId: crypto.randomUUID(),
                origin: new URL(url).origin,
                url,
                method: 'GET',
                workspaceScoped: true,
              },
              observation: {},
              assertions: [],
            },
          }
        : {status: 'ok', content: 'This sibling was already in flight.'},
  });
  try {
    await setImmediate();
    expect(held.started).toEqual(['get', 'read']);
    held.release('get');
    await setImmediate();
    expect(probeStatuses).toEqual(['denied']);
    expect(held.started).toEqual(['get', 'read']);
    held.release('read');
    expect(await review).toMatchObject({toolCallsUsed: 2});
    expect(held.started).toEqual(['get', 'read']);
    expect(requests[1]!.tools).toEqual([]);
    expect(results().map(message => message.toolCallId)).toEqual(calls.map(call => call.id));
    for (const message of results()) expect(message.content).toContain('Probe was declined.');
  } finally {
    held.releaseAll();
    await review;
  }
});

const general = (id: string, isolation?: 'worktree'): ToolCall => ({
  id,
  name: 'agent',
  input: {agent_type: 'general', ...(isolation ? {isolation} : {})},
});
const edit: ToolCall = {id: 'edit', name: 'edit', input: {path: 'app.ts'}};

test.each([
  {label: 'two worktree agents', calls: [general('first', 'worktree'), general('second', 'worktree')], peak: 2},
  {label: 'two shared-workspace general agents', calls: [general('first'), general('second')], peak: 1},
  {label: 'an edit followed by a shared-workspace general agent', calls: [edit, general('second')], peak: 1},
])('TurnTools schedules $label with peak concurrency $peak', async ({calls, peak}) => {
  const held = heldInvocations(calls);
  const port: ToolPort = {
    descriptors: () => [descriptor('agent', 'agent.spawn'), descriptor('edit', 'fs.write')],
    async invoke(call) {
      await held.hold(call.id);
      return {callId: call.id, name: call.name, status: 'ok', content: call.id};
    },
  };
  const tools = new TurnTools({
    workspaceRoot: resolve('fixture-workspace'),
    budget: {},
    signal: new AbortController().signal,
    progress: new ProgressQueue(),
    parallelSlots: 2,
    record: () => 1,
    workExhausted: () => undefined,
    onSettled: () => {},
    port,
  });
  const flights = calls.map(call => tools.dispatch(call).settled);
  const ids = calls.map(call => call.id);
  try {
    await setImmediate();
    expect(held.started).toEqual(ids.slice(0, peak));
    held.release(ids[0]!);
    await flights[0];
    await setImmediate();
    expect(held.started).toEqual(ids);
    held.release(ids[1]!);
    const outcomes = await Promise.all(flights);
    expect(outcomes.map(({result}) => result.status)).toEqual(['ok', 'ok']);
    expect(held.maxInFlight).toBe(peak);
  } finally {
    held.releaseAll();
    await Promise.all(flights);
  }
});
