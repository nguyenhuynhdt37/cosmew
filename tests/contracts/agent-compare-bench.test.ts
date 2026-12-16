import {expect, test} from 'bun:test';
import {Database} from 'bun:sqlite';
import {mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {completionClaim, eventCollector} from '../../scripts/bench/events';
import {benchmarkPrompt, buildLaunch, DEFAULT_PRICES, schedule} from '../../scripts/bench/launch';
import {prepareCosmewHome} from '../../scripts/bench/prepare-cosmew-home';
import {buildSummary, summarize, summaryMarkdown, type SummaryRow} from '../../scripts/bench/report';
import {processTreeSnapshot, runAgent} from '../../scripts/bench/runtime';
import {tasks} from '../../scripts/bench/tasks';
import {auditWorkspace, gradeWork, prepareWorkspace} from '../../scripts/bench/work';

test('prepares a private allowlisted snapshot including committed WAL data', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bench-cosmew-home-'));
  const from = join(root, 'source');
  const to = join(root, 'copy');
  await mkdir(from);
  const source = new Database(join(from, 'provider-auth.sqlite'));
  try {
    source.run('PRAGMA journal_mode = WAL');
    source.run('PRAGMA wal_autocheckpoint = 0');
    source.run('CREATE TABLE accounts (alias TEXT)');
    source.run('PRAGMA wal_checkpoint(TRUNCATE)');
    source.run("INSERT INTO accounts VALUES ('fixture')");
    await writeFile(join(from, 'mcp.json'), '{"mcpServers":{}}');
    await writeFile(join(from, 'settings.json'), '{"permissions":{"allow":["Bash"]}}');
    await writeFile(join(from, 'config.toml'), '[agents]\nmax_threads = 2\n');
    for (const dir of ['mcp-auth', 'projects', 'run', 'cache', 'themes', 'plugins']) await mkdir(join(from, dir));
    const files = ['provider-auth.sqlite', 'provider-auth.sqlite-wal', 'config.toml', 'settings.json', 'mcp.json'];
    const before = await Promise.all(files.map(file => readFile(join(from, file))));
    const entries = await readdir(from);

    expect(await prepareCosmewHome(from, to)).toBe(to);
    expect((await stat(to)).mode & 0o777).toBe(0o700);
    expect((await readdir(to)).sort()).toEqual(['config.toml', 'provider-auth.sqlite', 'settings.json']);
    expect(JSON.parse(await readFile(join(to, 'settings.json'), 'utf8'))).toEqual({});
    expect(await readFile(join(to, 'config.toml'))).toEqual(before[2]!);
    const copy = new Database(join(to, 'provider-auth.sqlite'), {readonly: true});
    try {
      expect(copy.query('SELECT alias FROM accounts').all()).toEqual([{alias: 'fixture'}]);
    } finally {
      copy.close();
    }
    expect(await readdir(from)).toEqual(entries);
    expect(await Promise.all(files.map(file => readFile(join(from, file))))).toEqual(before);
    await expect(prepareCosmewHome(from, to)).rejects.toThrow('new or empty directory');
  } finally {
    source.close();
    await rm(root, {recursive: true, force: true});
  }
});

test('prepares a checkpointed WAL-mode home with no sidecars or config', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bench-checkpointed-home-'));
  const from = join(root, 'source');
  const to = join(root, 'existing-empty');
  const name = 'provider-auth.sqlite';
  try {
    await mkdir(from);
    await mkdir(to);
    const source = new Database(join(from, name));
    try {
      source.exec('PRAGMA journal_mode = WAL; CREATE TABLE fixture (id); INSERT INTO fixture VALUES (5);');
      source.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } finally {
      source.close();
    }
    for (const suffix of ['-wal', '-shm']) await rm(join(from, name + suffix), {force: true});
    const before = await readFile(join(from, name));
    await prepareCosmewHome(from, to);
    const copy = new Database(join(to, name), {readonly: true});
    try {
      expect(copy.query('SELECT id FROM fixture').get()).toEqual({id: 5});
    } finally {
      copy.close();
    }
    expect(await readdir(from)).toEqual([name]);
    expect(await readFile(join(from, name))).toEqual(before);
    expect((await readdir(to)).sort()).toEqual([name, 'settings.json']);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test('Cosmew dry runs require an explicit home and opt-in for MCP and real state', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bench-home-gate-'));
  try {
    const home = join(root, 'prepared');
    const userHome = join(root, '.cosmew');
    await mkdir(home);
    await mkdir(userHome);
    const run = (...args: string[]) =>
      Bun.spawnSync(
        [
          process.execPath,
          '--config=/dev/null',
          '--no-env-file',
          join(import.meta.dir, '../../scripts/agent-compare-bench.ts'),
          '--dry-run',
          '--agents',
          'cosmew',
          '--tasks',
          'http-items',
          ...args,
        ],
        {env: {...process.env, HOME: root}},
      );
    const missing = run();
    expect(missing.exitCode).toBe(1);
    expect(missing.stderr.toString()).toContain('prepare-cosmew-home.ts');
    expect(run('--cosmew-home', userHome).stderr.toString()).toContain('requires --allow-real-cosmew-home');
    const optedIn = run('--allow-real-cosmew-home');
    expect(optedIn.exitCode).toBe(0);
    expect(optedIn.stderr.toString()).toContain('Warning:');
    const launch = run('--cosmew-home', home);
    expect(launch.exitCode).toBe(0);
    expect(JSON.parse(launch.stdout.toString().trim().split('\n')[1]!).launch.env).toMatchObject({
      COSMEW_HOME: await realpath(home),
      COSMEW_EXEC_TIMINGS: '1',
    });
    await mkdir(join(home, 'plugins'));
    expect(run('--cosmew-home', home).stderr.toString()).toContain('contains plugins');
    await writeFile(join(home, 'mcp.json'), '{}');
    const mcp = run('--cosmew-home', home);
    expect(mcp.exitCode).toBe(1);
    expect(mcp.stderr.toString()).toContain('contains mcp.json');
    expect(run('--cosmew-home', home, '--allow-cosmew-mcp').exitCode).toBe(0);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test('Cosmew exec timing records feed the summary and do not count as model activity', () => {
  const sample = {
    type: 'exec.timings',
    cliParsedMs: 20,
    startupStartedMs: 20,
    applicationReadyMs: 40,
    verifyStartedMs: 45,
    verifyFinishedMs: 80,
    mcpStartedMs: 82,
    mcpSettledMs: 83,
    turnSubmittedMs: 85,
    firstRequestMs: 90,
    firstProviderByteMs: 120,
    firstOutputMs: 125.5,
    requestCount: 2,
    requestStartsMs: [90, 150],
    providerWaitMs: 65.5,
    toolMs: 9,
    turnFinishedMs: 195,
    shutdownFinishedMs: 200,
  };
  const collector = eventCollector('cosmew');
  collector.accept(sample, 210);
  const result = collector.finish(DEFAULT_PRICES);
  expect(result).toMatchObject({
    startupMs: 20,
    verifyMs: 35,
    mcpMs: 1,
    firstRequestMs: 90,
    firstProviderByteMs: 120,
    firstOutputMs: 125.5,
    providerWaitMs: 65.5,
    toolMs: 9,
    teardownMs: 5,
    observedModelActivity: false,
    firstModelOutputMs: null,
    execTimings: {requestCount: 2, requestStartsMs: [90, 150]},
  });
  const row: SummaryRow = {
    ...result,
    agent: 'cosmew',
    task: 'http-items',
    passed: null,
    claimedCompleted: null,
    falseCompletion: null,
    scopeViolation: null,
    wallMs: 220,
    peakRssKiB: null,
    cpuMs: null,
  };
  const codex = eventCollector('codex');
  codex.accept(sample, 210);
  expect(codex.finish(DEFAULT_PRICES).execTimings).toBeNull();
  const markdown = summaryMarkdown(buildSummary([row], ['cosmew', 'codex'], ['http-items']));
  expect(markdown).toContain('## Exec timing (ms)');
  expect(markdown).toContain('125.5 / 125.5 (1)');
  expect(markdown).toContain('| codex | n/a | n/a |');
});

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
    estimatedUSD: 0.000164,
    answer: 'BENCH_RESULT: completed',
  });
});

test('launches use the identical prompt and rotate tasks and agent order', () => {
  const chosen = tasks.slice(0, 3);
  const entries = [...schedule(['cosmew', 'codex', 'opencode'], chosen, 2)];
  expect(entries.map(e => new Set([e.agent, e.task.id, e.repeat]).size).every(n => n === 3)).toBe(true);
  expect(new Set(entries.map(e => e.agent + '/' + e.task.id + '/' + e.repeat)).size).toBe(18);
  for (const agent of ['cosmew', 'codex', 'opencode'] as const) {
    const launch = buildLaunch(
      agent,
      chosen[0]!,
      '/tmp/bench/workspace',
      '/tmp/bench',
      'codex_local_access',
      '/tmp/bench/home',
    );
    expect(launch.argv.at(-1)).toBe(benchmarkPrompt(chosen[0]!));
    expect(launch.argv.at(-1)).toEndWith('Use completed only if you believe the task is done.');
    // OpenCode resolves its project from PWD, not the spawn cwd; a stale PWD sends it to the caller's checkout.
    expect(launch.env.PWD).toBe('/tmp/bench/workspace');
  }
});

test('Cosmew ablation disables one feature and clears inherited optimization overrides', () => {
  const previous = process.env.COSMEW_OPT_READ_ELISION;
  process.env.COSMEW_OPT_READ_ELISION = 'off';
  try {
    const launch = buildLaunch(
      'cosmew',
      tasks[0]!,
      '/tmp/bench/workspace',
      '/tmp/bench',
      null,
      '/tmp/bench/home',
      'output-folding',
    );
    expect(launch.env).toMatchObject({COSMEW_OPT_MODE: 'on', COSMEW_OPT_OUTPUT_FOLD: 'off'});
    expect(launch.unsetEnv).toContain('COSMEW_OPT_READ_ELISION');
    expect(launch.unsetEnv).not.toContain('COSMEW_OPT_OUTPUT_FOLD');
    const withoutLsp = buildLaunch(
      'cosmew',
      tasks[0]!,
      '/tmp/bench/workspace',
      '/tmp/bench',
      null,
      '/tmp/bench/home',
      'lsp',
    );
    expect(withoutLsp.env.COSMEW_OPT_MODE).toBe('on');
    expect(withoutLsp.env.COSMEW_OPT_OUTPUT_FOLD).toBeUndefined();
    expect(withoutLsp.argv).toContain('Tool(inspect_settings)');
    expect(withoutLsp.argv).toContain('Tool(lsp)');
    expect(withoutLsp.argv).toContain('Tool(lsp_rename)');
  } finally {
    if (previous === undefined) delete process.env.COSMEW_OPT_READ_ELISION;
    else process.env.COSMEW_OPT_READ_ELISION = previous;
  }
});

test('Cosmew ablation arms: all-off master switch, each per-feature flag, and route override', () => {
  const keys = ['COSMEW_BENCH_ACCOUNT', 'COSMEW_BENCH_MODEL'] as const;
  const previous = keys.map(key => process.env[key]);
  const launchFor = (ablation?: Parameters<typeof buildLaunch>[6]) =>
    buildLaunch('cosmew', tasks[0]!, '/tmp/bench/workspace', '/tmp/bench', null, '/tmp/bench/home', ablation);
  try {
    for (const key of keys) delete process.env[key];
    const all = launchFor('all');
    expect(all.env.COSMEW_OPT_MODE).toBe('off');
    expect(Object.keys(all.env).filter(key => key.startsWith('COSMEW_OPT_'))).toEqual(['COSMEW_OPT_MODE']);
    const flags = {
      'stable-prefix': 'COSMEW_OPT_STABLE_PREFIX',
      'tool-schema': 'COSMEW_OPT_TOOL_SCHEMA',
      'provider-cache': 'COSMEW_OPT_PROVIDER_CACHE',
    } as const;
    for (const [arm, flag] of Object.entries(flags))
      expect(launchFor(arm as keyof typeof flags).env).toMatchObject({COSMEW_OPT_MODE: 'on', [flag]: 'off'});
    // Default route is unchanged.
    const baseline = launchFor();
    expect(baseline.argv).toContain('chatgpt-1');
    expect(baseline.argv).toContain('--fast');
    expect(baseline.argv).toContain('gpt-6-sol');
    process.env.COSMEW_BENCH_ACCOUNT = 'xai';
    process.env.COSMEW_BENCH_MODEL = 'grok-4.7';
    const overridden = launchFor();
    expect(overridden.argv).toContain('xai');
    expect(overridden.argv).toContain('grok-4.7');
    expect(overridden.argv).not.toContain('chatgpt-1');
    expect(overridden.argv).not.toContain('--fast');
    expect(overridden.provider).toBe('xai (Cosmew account)');
  } finally {
    keys.forEach((key, index) => {
      if (previous[index] === undefined) delete process.env[key];
      else process.env[key] = previous[index];
    });
  }
});

test('reports incomplete claims on passes and counts failed attempts in tokens per success', () => {
  const collector = eventCollector('codex');
  collector.accept({type: 'turn.completed', usage: {input_tokens: 100, cached_input_tokens: 80, output_tokens: 10}}, 4);
  const usage = collector.finish(DEFAULT_PRICES);
  const passed: SummaryRow = {
    ...usage,
    agent: 'codex',
    task: 'example',
    passed: true,
    falseCompletion: false,
    claimedCompleted: false,
    scopeViolation: false,
    wallMs: 100,
    peakRssKiB: null,
    cpuMs: null,
  };
  const failed: SummaryRow = {
    ...passed,
    passed: false,
    falseCompletion: true,
    claimedCompleted: true,
    scopeViolation: true,
  };
  expect(summarize([passed, failed])).toMatchObject({
    pass: {count: 1, n: 2},
    falseCompletion: {count: 1, n: 1},
    incompleteOnPass: {count: 1, n: 1},
    totalTokensPerStrictPass: 220,
    uncachedInputTokensPerStrictPass: 40,
  });
  const unavailable = {...failed, passed: null, falseCompletion: null, claimedCompleted: null, usageComplete: false};
  expect(summarize([passed, unavailable])).toMatchObject({
    pass: {count: 1, n: 1},
    ungradedRuns: 1,
    missingCompletionClaims: 1,
    totalTokensPerStrictPass: null,
  });
});

test('checkout scope allows the optional regression test named in the prompt', async () => {
  const task = tasks.find(candidate => candidate.id === 'web-multi-bug-diagnostic')!;
  const root = await mkdtemp(join(tmpdir(), 'agent-compare-checkout-scope-'));
  try {
    const workspace = join(root, 'workspace');
    const git = Bun.which('git')!;
    await prepareWorkspace(root, workspace, git, task);
    const regression = 'tests/checkout.test.ts';
    expect(benchmarkPrompt(task)).toContain(regression);
    await writeFile(join(workspace, regression), '// Regression test fixture\n');
    expect(await auditWorkspace(root, workspace, git, task)).toMatchObject({scopeViolation: false});
    await writeFile(join(workspace, 'tests/public.test.ts'), '// Modified original oracle\n');
    expect(await auditWorkspace(root, workspace, git, task)).toMatchObject({
      scopeViolation: true,
      tamperedTests: ['tests/public.test.ts'],
    });
  } finally {
    await rm(root, {recursive: true, force: true});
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
  const read = {type: 'toolCallComplete', call: {id: 'call', name: 'read', input: {column: 2001}}};
  events.accept(read, 4);
  events.accept(read, 4);
  events.accept({type: 'toolCallComplete', call: {id: 'definition', name: 'lsp', input: {}}}, 4);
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
    toolCalls: 2,
    observedRetrievalCalls: {read: 1, readColumn: 1, grep: 0, lsp: 1, toolOutput: 0, execCommand: 0},
    usageComplete: true,
    firstModelOutputMs: 4,
  });
  expect(completionClaim(metrics.answer)).toBe(false);
  expect(completionClaim('BENCH_RESULT: completed\nAdditional prose')).toBeNull();
  expect(completionClaim('quoted BENCH_RESULT: completed')).toBeNull();
});

test.each([
  ['PROVIDER_BILLING', 'provider-billing'],
  ['RATE_LIMIT', 'provider-rate-limit'],
])('Cosmew %s without observed work is an infrastructure failure', (code, providerError) => {
  const events = eventCollector('cosmew');
  events.accept({type: 'started'}, 2);
  events.accept({type: 'turn.failed', error: {code}}, 3);
  expect(events.finish(DEFAULT_PRICES, 1)).toMatchObject({
    modelRequests: 1,
    providerError,
    observedModelActivity: false,
  });
  events.accept({type: 'toolCallComplete', call: {id: 'already-working', name: 'read'}}, 4);
  expect(events.finish(DEFAULT_PRICES, 1)).toMatchObject({observedModelActivity: true});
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

test.skipIf(process.platform === 'win32')(
  'benchmark leaves startup failures ungraded and grades failures with observed work',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-bench-startup-failure-'));
    try {
      await symlink(Bun.which('git')!, join(root, 'git'));
      await writeFile(
        join(root, 'opencode'),
        `#!/bin/sh
case "$BENCH_FAKE_SCENARIO" in
  started) printf '%s\\n' '{"type":"step_start","part":{"messageID":"m1"}}' ;;
  usage) printf '%s\\n' '{"type":"step_finish","part":{"tokens":{"input":7}}}' ;;
  changed) printf '%s\\n' '// unexpected file' > unexpected.txt ;;
esac
exit 1
`,
        {mode: 0o700},
      );
      const run = async (scenario: string) => {
        const out = join(root, scenario);
        const child = Bun.spawn(
          [
            process.execPath,
            '--config=/dev/null',
            '--no-env-file',
            join(import.meta.dir, '../../scripts/agent-compare-bench.ts'),
            '--agents',
            'opencode',
            '--tasks',
            'clamp-scope',
            '--out',
            out,
          ],
          {
            env: {PATH: `${root}:/usr/bin:/bin`, BENCH_FAKE_SCENARIO: scenario},
            stdout: 'ignore',
            stderr: 'ignore',
          },
        );
        expect(await child.exited).toBe(0);
        const row = JSON.parse(await readFile(join(out, 'runs.jsonl'), 'utf8'));
        delete row.launch;
        return row;
      };
      expect(await run('startup')).toMatchObject({
        exitCode: 1,
        errors: ['agent-nonzero-exit'],
        passed: null,
        hiddenPass: null,
        publicPass: null,
        falseCompletion: null,
        diff: {filesChanged: 0},
      });
      expect(await run('started')).toMatchObject({exitCode: 1, passed: false, modelRequests: 1, usageComplete: false});
      expect(await run('usage')).toMatchObject({exitCode: 1, passed: false, hiddenPass: false, usageComplete: false});
      expect(await run('changed')).toMatchObject({
        exitCode: 1,
        passed: false,
        scopeViolation: true,
        changedPaths: ['unexpected.txt'],
      });
    } finally {
      await rm(root, {recursive: true, force: true});
    }
  },
  15_000,
);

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
