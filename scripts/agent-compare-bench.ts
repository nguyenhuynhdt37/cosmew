import {ok} from 'node:assert/strict';
import {lstat, mkdir, mkdtemp, open, readFile, realpath, rm, stat, writeFile} from 'node:fs/promises';
import {homedir, tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {
  agents,
  buildLaunch,
  cosmewAblations,
  cosmewTarget,
  codexProviderId,
  DEFAULT_PRICES,
  effort,
  model,
  parsePrices,
  schedule,
  serviceTier,
  type Agent,
  type CosmewAblation,
} from './bench/launch';
import {completionClaim, execTimingMetrics} from './bench/events';
import {buildSummary, summaryMarkdown, type SummaryRow} from './bench/report';
import {runAgent, sampleIntervalMs} from './bench/runtime';
import {tasks} from './bench/tasks';
import {auditWorkspace, gradeWork, prepareWorkspace, verifyFixture} from './bench/work';

const help = `bun scripts/agent-compare-bench.ts [--agents cosmew,codex,opencode] [--tasks <ids>]
    [--repeats N] [--out <dir>] [--timeout-ms N] [--prices <json-file>]
    [--cosmew-home <prepared-copy>] [--cosmew-disable <${Object.keys(cosmewAblations).join('|')}>]
    [--allow-real-cosmew-home] [--allow-cosmew-mcp]
    [--fixtures-only | --dry-run]

Default runs all agents and all ${tasks.length} tasks once, with a 600000 ms wall timeout.
--fixtures-only validates fixtures offline. --dry-run prints launch specifications.
Without either option the selected agents will make billable requests.
Task IDs: ${tasks.map(task => task.id).join(', ')}
`;

function selection<T extends string>(raw: string | undefined, choices: readonly T[], option: string): readonly T[] {
  if (raw === undefined) return choices;
  const values = raw.split(',').map(value => value.trim());
  ok(
    values.every(value => choices.includes(value as T)),
    'Unknown value in ' + option,
  );
  ok(new Set(values).size === values.length, 'Duplicate value in ' + option);
  return values as T[];
}

function positiveInteger(value: string, flag: string, max = Number.MAX_SAFE_INTEGER) {
  const number = Number(value);
  ok(
    /^\d+$/.test(value) && Number.isSafeInteger(number) && number > 0 && number <= max,
    flag + ' requires a positive integer up to ' + max,
  );
  return number;
}

async function benchmarkCosmewHome(path: string | undefined, allowReal: boolean, allowMcp: boolean) {
  const prepare = 'Run bun scripts/bench/prepare-cosmew-home.ts --to <new dir>, then pass --cosmew-home <new dir>.';
  ok(path || allowReal, 'Cosmew requires --cosmew-home for benchmarks. ' + prepare);
  const userHome = await realpath(homedir());
  const directory = await realpath(path ?? join(userHome, '.cosmew')).catch(() => undefined);
  ok(directory && (await stat(directory)).isDirectory(), 'Cosmew home must be an existing directory. ' + prepare);
  const realHomes = await Promise.all(
    ['.cosmew', '.futryn', '.hannes'].map(name => realpath(join(userHome, name)).catch(() => join(userHome, name))),
  );
  if (path === undefined || realHomes.includes(directory)) {
    ok(allowReal, 'The real Cosmew home requires --allow-real-cosmew-home. ' + prepare);
    console.error('Warning: the benchmark can modify real Cosmew state and interfere with concurrent tests.');
  }
  if (!allowMcp) {
    for (const name of ['mcp.json', 'plugins', 'plugins.json']) {
      try {
        await lstat(join(directory, name));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw error;
      }
      ok(false, `Cosmew home contains ${name}, which can configure MCP. ${prepare} Override with --allow-cosmew-mcp.`);
    }
  }
  return directory;
}

type Run = SummaryRow & {
  repeat: number;
  launch: ReturnType<typeof buildLaunch>;
  diff: Awaited<ReturnType<typeof auditWorkspace>>['diff'] | null;
  hiddenPass: boolean | null;
  publicPass: boolean | null;
  tscStatus: string | null;
  publicStatus: string | null;
  regressionPass: boolean | null;
  toolCalls: number | null;
  observedRetrievalCalls: Awaited<ReturnType<typeof runAgent>>['observedRetrievalCalls'];
  execTimings: Awaited<ReturnType<typeof runAgent>>['execTimings'];
  costIsEstimate: boolean;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  cancelled: boolean;
  processSamples: number;
  psAvailable: boolean | null;
  errorEvents: number | null;
  parseErrors: number | null;
  stderrBytes: number | null;
  changedPaths: string[] | null;
  outsideAllowedPaths: string[] | null;
  tamperedTests: string[] | null;
  dependencyChanges: string[] | null;
  unsafeFiles: string[] | null;
  errors: string[];
};

function missingRun(agent: Agent, task: string, repeat: number, launch: Run['launch']): Run {
  return {
    agent,
    task,
    repeat,
    launch,
    diff: null,
    hiddenPass: null,
    publicPass: null,
    passed: null,
    falseCompletion: null,
    claimedCompleted: null,
    scopeViolation: null,
    inputTokens: null,
    cachedInputTokens: null,
    uncachedInputTokens: null,
    outputTokens: null,
    reasoningTokens: null,
    totalTokens: null,
    modelRequests: null,
    observedToolCalls: null,
    cacheReadPercent: null,
    estimatedUSD: null,
    wallMs: null,
    firstModelOutputMs: null,
    ...execTimingMetrics(),
    peakRssKiB: null,
    cpuMs: null,
    errors: [],
    tscStatus: null,
    publicStatus: null,
    regressionPass: null,
    toolCalls: null,
    observedRetrievalCalls: null,
    usageComplete: false,
    costIsEstimate: true,
    exitCode: null,
    signal: null,
    timedOut: false,
    cancelled: false,
    processSamples: 0,
    psAvailable: null,
    errorEvents: null,
    parseErrors: null,
    stderrBytes: null,
    changedPaths: null,
    outsideAllowedPaths: null,
    tamperedTests: null,
    dependencyChanges: null,
    unsafeFiles: null,
  };
}

export async function main(args: string[]) {
  const {values} = parseArgs({
    args,
    options: {
      agents: {type: 'string'},
      tasks: {type: 'string'},
      repeats: {type: 'string', default: '1'},
      out: {type: 'string'},
      'timeout-ms': {type: 'string', default: '600000'},
      prices: {type: 'string'},
      'cosmew-home': {type: 'string'},
      'allow-real-cosmew-home': {type: 'boolean'},
      'allow-cosmew-mcp': {type: 'boolean'},
      'cosmew-disable': {type: 'string'},
      'fixtures-only': {type: 'boolean'},
      'dry-run': {type: 'boolean'},
      help: {type: 'boolean', short: 'h'},
    },
  });
  if (values.help) {
    console.log(help);
    return;
  }
  ok(!(values['dry-run'] && values['fixtures-only']), 'Choose one offline mode.');
  const selectedAgents = selection(values.agents, agents, '--agents');
  const cosmewDisable = values['cosmew-disable'] as CosmewAblation | undefined;
  ok(
    cosmewDisable === undefined ||
      (Object.hasOwn(cosmewAblations, cosmewDisable) && selectedAgents.length === 1 && selectedAgents[0] === 'cosmew'),
    '--cosmew-disable requires one supported optimization and --agents cosmew.',
  );
  ok(cosmewDisable === undefined || !values['fixtures-only'], 'Ablation applies to agent launches.');
  const ids = selection(
    values.tasks,
    tasks.map(task => task.id),
    '--tasks',
  );
  const selectedTasks = ids.map(id => tasks.find(task => task.id === id)!);
  const repeats = positiveInteger(values.repeats, '--repeats');
  const timeoutMs = positiveInteger(values['timeout-ms'], '--timeout-ms', 2_147_483_647);
  const prices =
    values.prices === undefined ? DEFAULT_PRICES : parsePrices(JSON.parse(await readFile(values.prices, 'utf8')));
  const metadata = {
    model,
    effort,
    serviceTier,
    speedLabel: 'fast/priority (1x)',
    timeoutMs,
    sampleIntervalMs,
    priceUSDPerMillion: prices,
    estimatedPricing: true,
    agents: selectedAgents,
    tasks: ids,
    repeats,
    cosmewDisable: cosmewDisable ?? null,
    cosmewTarget: cosmewTarget(),
  };
  const git = Bun.which('git');
  if (values['fixtures-only']) {
    ok(git, 'Git is required to validate benchmark scope.');
    for (const task of selectedTasks) {
      const root = await mkdtemp(join(tmpdir(), 'cosmew-agent-fixture-'));
      try {
        await verifyFixture(root, join(root, 'workspace'), git, task);
        console.log('PASS ' + task.id);
      } finally {
        await rm(root, {recursive: true, force: true});
      }
    }
    console.log('Validated ' + selectedTasks.length + ' fixtures offline.');
    return;
  }
  const cosmewHome = selectedAgents.includes('cosmew')
    ? await benchmarkCosmewHome(values['cosmew-home'], !!values['allow-real-cosmew-home'], !!values['allow-cosmew-mcp'])
    : undefined;
  const codexProvider = selectedAgents.includes('codex') ? await codexProviderId() : null;
  if (values['dry-run']) {
    console.log(JSON.stringify({mode: 'dry-run', ...metadata}));
    let index = 0;
    for (const {agent, task, repeat} of schedule(selectedAgents, selectedTasks, repeats)) {
      const root = join(tmpdir(), 'cosmew-agent-compare-dry-run', String(++index));
      console.log(
        JSON.stringify({
          agent,
          task: task.id,
          repeat,
          launch: buildLaunch(agent, task, join(root, 'workspace'), root, codexProvider, cosmewHome, cosmewDisable),
        }),
      );
    }
    return;
  }

  ok(git, 'Git is required to run the benchmark.');
  for (const agent of selectedAgents) {
    if (agent !== 'cosmew') ok(Bun.which(agent), 'Benchmark executable missing: ' + agent);
  }
  const out =
    values.out === undefined ? await mkdtemp(join(tmpdir(), 'cosmew-agent-compare-results-')) : resolve(values.out);
  await mkdir(out, {recursive: true});
  const raw = await open(join(out, 'runs.jsonl'), 'wx', 0o600);
  console.error('Benchmark output: ' + out);
  const rows: Run[] = [];
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.on('SIGINT', cancel);
  process.on('SIGTERM', cancel);
  try {
    for (const {agent, task, repeat} of schedule(selectedAgents, selectedTasks, repeats)) {
      if (controller.signal.aborted) break;
      const root = await mkdtemp(join(tmpdir(), 'cosmew-agent-compare-'));
      const workspace = join(root, 'workspace');
      const launch = buildLaunch(agent, task, workspace, root, codexProvider, cosmewHome, cosmewDisable);
      const row = missingRun(agent, task.id, repeat, launch);
      console.error(`Running ${agent} / ${task.id} / repeat ${repeat}`);
      let phase = 'fixture-setup';
      try {
        await prepareWorkspace(root, workspace, git, task);
        if (launch.config)
          await writeFile(launch.config.path, JSON.stringify(launch.config.value), {mode: 0o600, flag: 'wx'});
        if (controller.signal.aborted) break;
        phase = 'agent-run';
        const {answer, observedModelActivity, ...metrics} = await runAgent(
          agent,
          launch,
          timeoutMs,
          prices,
          controller.signal,
        );
        Object.assign(row, metrics);
        row.claimedCompleted = completionClaim(answer);
        phase = 'workspace-audit';
        const audit = await auditWorkspace(root, workspace, git, task);
        Object.assign(row, audit);
        if (!metrics.errors.length || observedModelActivity || audit.diff.filesChanged > 0) {
          phase = 'grading';
          Object.assign(row, await gradeWork(root, workspace, task, audit, answer));
        }
      } catch {
        row.errors.push(phase + '-failed');
      } finally {
        try {
          await rm(root, {recursive: true, force: true});
        } catch {
          row.errors.push('workspace-cleanup-failed');
        }
      }
      await raw.write(JSON.stringify(row) + '\n');
      rows.push(row);
    }
  } finally {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
    await raw.close();
    const summary = buildSummary(rows, selectedAgents, ids);
    const report = {
      ...metadata,
      codexProvider,
      cancelled: controller.signal.aborted,
      plannedRuns: selectedAgents.length * selectedTasks.length * repeats,
      ...summary,
    };
    await writeFile(join(out, 'summary.json'), JSON.stringify(report, null, 2) + '\n', {mode: 0o600});
    await writeFile(join(out, 'summary.md'), summaryMarkdown(summary), {mode: 0o600});
  }
  if (controller.signal.aborted) process.exitCode = 130;
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    if (
      error instanceof Error &&
      (error.name === 'AssertionError' || ('code' in error && String(error.code).startsWith('ERR_PARSE_ARGS_')))
    )
      console.error(error.message);
    else console.error('Benchmark failed to read options or write its output.');
    process.exitCode = 1;
  }
}
