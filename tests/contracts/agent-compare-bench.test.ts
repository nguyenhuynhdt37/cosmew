import {expect, test} from 'bun:test';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {completionClaim, eventCollector} from '../../scripts/bench/events';
import {benchmarkPrompt, buildLaunch, DEFAULT_PRICES, schedule} from '../../scripts/bench/launch';
import {processTreeSnapshot, runAgent} from '../../scripts/bench/runtime';
import {tasks} from '../../scripts/bench/tasks';
import {auditWorkspace, gradeWork, prepareWorkspace} from '../../scripts/bench/work';

test('Codex usage is cumulative and unavailable subcounts stay null', () => {
  const events = eventCollector('codex');
  events.accept({type: 'turn.started'}, 4);
  events.accept({type: 'item.started', item: {id: 'shell', type: 'command_execution'}}, 10);
  events.accept({type: 'item.completed', item: {id: 'shell', type: 'command_execution'}}, 11);
  events.accept(
    {type: 'item.completed', item: {id: 'answer', type: 'agent_message', text: 'BENCH_RESULT: completed'}},
    12,
  );
  events.accept({type: 'turn.completed', usage: {input_tokens: 50, cached_input_tokens: 20, output_tokens: 10}}, 14);
  expect(events.finish(DEFAULT_PRICES)).toMatchObject({
    inputTokens: 50,
    cachedInputTokens: 20,
    outputTokens: 10,
    reasoningTokens: null,
    totalTokens: 60,
    toolCalls: null,
    observedToolCalls: 1,
    modelRequests: null,
    firstModelOutputMs: 10,
    estimatedUSD: 0.000324,
    answer: 'BENCH_RESULT: completed',
  });
});

test('launches use the identical prompt and rotate tasks and agent order', () => {
  const chosen = tasks.slice(0, 3);
  const entries = [...schedule(['cosmew', 'codex', 'opencode'], chosen, 2)];
  expect(entries.map(e => new Set([e.agent, e.task.id, e.repeat]).size).every(n => n === 3)).toBe(true);
  expect(new Set(entries.map(e => e.agent + '/' + e.task.id + '/' + e.repeat)).size).toBe(18);
  for (const agent of ['cosmew', 'codex', 'opencode'] as const) {
    const launch = buildLaunch(agent, chosen[0]!, '/tmp/bench/workspace', '/tmp/bench', 'codex_local_access');
    expect(launch.argv.at(-1)).toBe(benchmarkPrompt(chosen[0]!));
    expect(launch.argv.at(-1)).toEndWith('Use completed only if you believe the task is done.');
    // OpenCode resolves its project from PWD, not the spawn cwd; a stale PWD sends it to the caller's checkout.
    expect(launch.env.PWD).toBe('/tmp/bench/workspace');
  }
});

test('OpenCode step usage is exclusive, deduplicated, and kept null when it is missing', () => {
  const events = eventCollector('opencode');
  const start = {type: 'step_start', part: {id: 'start', messageID: 'm1'}};
  const step = {
    type: 'step_finish',
    part: {id: 'finish', messageID: 'm1', tokens: {input: 20, output: 8, reasoning: 2, cache: {read: 9, write: 1}}},
  };
  events.accept(start, 2);
  events.accept(start, 3);
  events.accept({type: 'tool_use', part: {id: 'tool', messageID: 'm1'}}, 5);
  events.accept({type: 'tool_use', part: {id: 'tool', messageID: 'm1'}}, 7);
  events.accept(step, 10);
  events.accept(step, 11);
  expect(events.finish(DEFAULT_PRICES)).toMatchObject({
    totalTokens: 40,
    inputTokens: 30,
    outputTokens: 10,
    reasoningTokens: 2,
    cachedInputTokens: 9,
    modelRequests: 1,
    toolCalls: 1,
    usageComplete: true,
    cacheReadPercent: 30,
  });
  events.accept({type: 'step_start', part: {id: 'start-2', messageID: 'm2'}}, 12);
  expect(events.finish(DEFAULT_PRICES)).toMatchObject({usageComplete: false});
  events.accept({type: 'step_finish', part: {id: 'finish-2', messageID: 'm2', tokens: {input: 10, output: 1}}}, 13);
  expect(events.finish(DEFAULT_PRICES)).toMatchObject({
    modelRequests: 2,
    inputTokens: null,
    cachedInputTokens: null,
    reasoningTokens: null,
    estimatedUSD: null,
  });
});

test('Cosmew uses cumulative receipt usage and drops a discarded completion claim', () => {
  const events = eventCollector('cosmew');
  events.accept({type: 'started', requestId: '1'}, 2);
  events.accept({type: 'toolCallComplete', call: {id: 'call'}}, 4);
  events.accept({type: 'usage', usage: {inputTokens: 100, outputTokens: 20}}, 5);
  events.accept({type: 'started', requestId: '2'}, 6);
  events.accept({type: 'textDelta', text: 'BENCH_RESULT: completed'}, 7);
  events.accept({type: 'responseDiscarded'}, 8);
  events.accept({type: 'started', requestId: '3'}, 9);
  events.accept({type: 'textDelta', text: 'BENCH_RESULT: incomplete'}, 10);
  events.accept({type: 'textDelta', source: 'lesson-verification', text: 'Host note'}, 11);
  events.accept({type: 'completed', usage: {inputTokens: 171, cacheReadTokens: 50, outputTokens: 35}}, 12);
  events.accept({type: 'turn.completed'}, 13);
  const metrics = events.finish(DEFAULT_PRICES);
  expect(metrics).toMatchObject({
    inputTokens: 171,
    cachedInputTokens: 50,
    outputTokens: 35,
    totalTokens: 206,
    modelRequests: 3,
    toolCalls: 1,
    usageComplete: true,
    firstModelOutputMs: 4,
  });
  expect(completionClaim(metrics.answer)).toBe(false);
  expect(completionClaim('BENCH_RESULT: completed\nAdditional prose')).toBeNull();
  expect(completionClaim('quoted BENCH_RESULT: completed')).toBeNull();
});

test('process accounting includes process groups, grandchildren and both ps time formats', () => {
  expect(
    processTreeSnapshot(
      `
    9    2    7   300  0:01.00
    5    4    1   100  01:02:04
    3    1    3  1024  0:00.20
    4    3    1    65  0:03.50
    8    1    3    20  1-01:02:04
  `,
      3,
    ).map(item => [item.pid, item.rssKiB, item.cpuMs]),
  ).toEqual([
    [5, 100, 3_724_000],
    [3, 1024, 200],
    [4, 65, 3500],
    [8, 20, 90_124_000],
  ]);
});

test('real subprocess collector handles failures, deadlines and cancellation without invoking an agent', async () => {
  const common = {cwd: tmpdir(), env: {}, unsetEnv: []};
  const completed = await runAgent(
    'codex',
    {
      ...common,
      argv: [
        process.execPath,
        '-e',
        `
    console.log('unstructured startup output');
    console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message', text:'BENCH_RESULT: completed'}}));
    console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:7,output_tokens:3,cached_input_tokens:0}}));
  `,
      ],
    },
    3000,
    DEFAULT_PRICES,
  );
  expect(completed).toMatchObject({exitCode: 0, parseErrors: 1, inputTokens: 7, totalTokens: 10, usageComplete: false});
  expect(completionClaim(completed.answer)).toBe(true);
  const wait = {...common, argv: [process.execPath, '-e', 'setInterval(() => {}, 1000)']};
  const timed = await runAgent('cosmew', wait, 150, DEFAULT_PRICES);
  expect(timed).toMatchObject({timedOut: true, usageComplete: false, wallMs: expect.any(Number)});
  expect(timed.errors).toContain('wall-timeout');
  const cancelled = await runAgent('opencode', wait, 3000, DEFAULT_PRICES, AbortSignal.timeout(150));
  expect(cancelled).toMatchObject({timedOut: false, cancelled: true, usageComplete: false});
  expect(cancelled.errors).toContain('cancelled');
});

test('workspace audit detects oracle edits and untracked dependency files even without the agent index', async () => {
  const git = Bun.which('git')!;
  const task = tasks.find(task => task.id === 'clamp-scope')!;
  const root = await mkdtemp(join(tmpdir(), 'agent-bench-audit-'));
  const workspace = join(root, 'workspace');
  try {
    await prepareWorkspace(root, workspace, git, task);
    expect((await auditWorkspace(root, workspace, git, task)).diff.filesChanged).toBe(0);
    await rm(join(workspace, '.git'), {recursive: true});
    await writeFile(
      join(workspace, 'tests/public.test.ts'),
      'import {test} from "bun:test"; test("trivial", () => {});\n',
    );
    await writeFile(join(workspace, 'package.json'), '{"dependencies":{"unapproved":"1.0.0"}}');
    await writeFile(join(workspace, 'bun.lock'), '\n');
    const audit = await auditWorkspace(root, workspace, git, task);
    expect(audit).toMatchObject({
      dependencyChanges: ['bun.lock', 'package.json'],
      outsideAllowedPaths: ['bun.lock', 'package.json', 'tests/public.test.ts'],
      tamperedTests: ['tests/public.test.ts'],
      scopeViolation: true,
      diff: {filesChanged: 3},
    });
    expect(await gradeWork(root, workspace, task, audit, 'BENCH_RESULT: completed')).toMatchObject({
      claimedCompleted: true,
      publicPass: true,
      hiddenPass: false,
      falseCompletion: true,
      passed: false,
    });
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});
