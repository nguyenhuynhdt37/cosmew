import {expect, test} from 'bun:test';
import type {ToolDescriptor} from '@cosmew/contracts';
import {ProgressQueue} from './progress-queue';
import {executionLockMode} from './tool-locks';
import {ExecutionGate} from './tool-runtime';
import {TurnTools} from './turn-tools';

const descriptors: ToolDescriptor[] = [
  {name: 'read', capability: 'fs.read', description: 'read', inputSchema: {}, parallel: true},
  {name: 'grep', capability: 'fs.read', description: 'grep', inputSchema: {}, parallel: true},
  {name: 'edit', capability: 'fs.write', description: 'edit', inputSchema: {}, parallel: false},
  {name: 'exec_command', capability: 'process.execute', description: 'exec', inputSchema: {}, parallel: false},
  {name: 'update_plan', capability: 'agent.state', description: 'plan', inputSchema: {}, parallel: false},
];

test('update_plan executes immediately without waiting for in-flight shared, wildcard-shared, or file-write locks', async () => {
  let releaseIo!: () => void;
  const ioGate = new Promise<void>(resolve => {
    releaseIo = resolve;
  });
  const order: string[] = [];

  const tools = new TurnTools({
    port: {
      descriptors: () => descriptors,
      invoke: async call => {
        if (call.name !== 'update_plan') {
          await ioGate;
          order.push(`${call.name}:done`);
          return {callId: call.id, name: call.name, status: 'ok', content: 'ok'};
        }
        order.push(`update_plan:${call.id}`);
        return {callId: call.id, name: 'update_plan', status: 'ok', content: 'Plan updated'};
      },
    },
    workspaceRoot: '/workspace',
    budget: {},
    signal: new AbortController().signal,
    progress: new ProgressQueue(),
    parallelSlots: 2,
    record: () => 1,
    workExhausted: () => undefined,
    onSettled: () => {},
  });

  // Lấp đầy cả 2 parallelSlots bằng read + grep (wildcard shared) và xếp thêm edit (exclusive-keys)
  const fRead = tools.dispatch({id: 'r1', name: 'read', input: {path: 'a.ts'}});
  const fGrep = tools.dispatch({id: 'g1', name: 'grep', input: {pattern: 'todo'}});
  const fPlan1 = tools.dispatch({
    id: 'p1',
    name: 'update_plan',
    input: {plan: [{step: 'Step 1', status: 'in_progress'}]},
  });
  const fPlan2 = tools.dispatch({
    id: 'p2',
    name: 'update_plan',
    input: {
      plan: [
        {step: 'Step 1', status: 'completed'},
        {step: 'Step 2', status: 'in_progress'},
      ],
    },
  });

  await new Promise(resolve => setTimeout(resolve, 40));
  // Cả 2 lệnh update_plan phải hoàn tất tuần tự p1 -> p2 ngay trong khi read và grep vẫn đang chạy
  expect(order).toEqual(['update_plan:p1', 'update_plan:p2']);

  releaseIo();
  await Promise.all([fRead.settled, fGrep.settled, fPlan1.settled, fPlan2.settled]);
  expect(order.slice(0, 2)).toEqual(['update_plan:p1', 'update_plan:p2']);
});

test('update_plan still respects barrier tools queued or running ahead of it and serializes concurrent plan updates', async () => {
  const gate = new ExecutionGate(4);
  const events: string[] = [];

  let releaseExec!: () => void;
  const execDone = new Promise<void>(resolve => {
    releaseExec = resolve;
  });

  const barrierTask = (async () => {
    const release = await gate.acquire({kind: 'barrier'});
    events.push('exec:start');
    await execDone;
    events.push('exec:end');
    release();
  })();

  const planLock = executionLockMode(
    {id: 'p1', name: 'update_plan', input: {plan: []}},
    descriptors.find(d => d.name === 'update_plan'),
    '/workspace',
  );
  const planTask = (async () => {
    const release = await gate.acquire(planLock);
    events.push('plan:run');
    release();
  })();

  await new Promise(resolve => setTimeout(resolve, 30));
  expect(events).toEqual(['exec:start']);

  releaseExec();
  await Promise.all([barrierTask, planTask]);
  expect(events).toEqual(['exec:start', 'exec:end', 'plan:run']);
});
