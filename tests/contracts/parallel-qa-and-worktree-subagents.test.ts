import {expect, test} from 'bun:test';
import {resolve} from 'node:path';
import {setImmediate} from 'node:timers/promises';
import type {ToolCall, ToolDescriptor, ToolPort} from '@cosmew/contracts';
import {ProgressQueue} from '../../packages/core/src/agent/progress-queue';
import {TurnTools} from '../../packages/core/src/agent/turn-tools';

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
