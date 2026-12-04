import type {Agent} from './launch';

const timingLabels = {
  cliParsedMs: 'CLI parsed',
  startupMs: 'Bootstrap',
  verifyMs: 'Account/model check',
  mcpMs: 'MCP settle',
  firstRequestMs: 'First request',
  firstProviderByteMs: 'First provider byte',
  firstOutputMs: 'First decoded output',
  providerWaitMs: 'Provider wait',
  toolMs: 'Tools',
  teardownMs: 'Teardown',
} as const;
const metricLabels = {
  inputTokens: 'Input tokens',
  cachedInputTokens: 'Cached input tokens',
  uncachedInputTokens: 'Uncached input tokens',
  outputTokens: 'Output tokens',
  reasoningTokens: 'Reasoning tokens',
  totalTokens: 'Total tokens',
  modelRequests: 'Model requests',
  observedToolCalls: 'Observed tool calls',
  cacheReadPercent: 'Cache read %',
  estimatedUSD: 'Est. USD',
  wallMs: 'Wall ms',
  firstModelOutputMs: 'First output ms',
  peakRssKiB: 'Peak RSS KiB',
  cpuMs: 'Sampled CPU ms',
  ...timingLabels,
} as const;
type Metric = keyof typeof metricLabels;
const metrics = Object.keys(metricLabels) as Metric[];

export type SummaryRow = {
  agent: Agent;
  task: string;
  passed: boolean | null;
  falseCompletion: boolean | null;
  claimedCompleted: boolean | null;
  scopeViolation: boolean | null;
  usageComplete: boolean;
} & Record<Metric, number | null>;

export function summarize(rows: readonly SummaryRow[]) {
  function rate(values: (boolean | null)[]) {
    const measured = values.filter(value => value !== null);
    const count = measured.filter(Boolean).length;
    return {count, n: measured.length, rate: measured.length ? count / measured.length : null};
  }
  function statistics(metric: Metric) {
    const values = rows.flatMap(row => (row[metric] === null ? [] : [row[metric]])).sort((a, b) => a - b);
    const n = values.length;
    const mean = n ? values.reduce((sum, value) => sum + value, 0) / n : null;
    const middle = Math.floor(n / 2);
    const median = n ? (values[middle]! + values[Math.floor((n - 1) / 2)]!) / 2 : null;
    return {n, mean, median};
  }
  const pass = rate(rows.map(row => row.passed));
  const passing = rows.filter(row => row.passed === true);
  // Include the expense of failed attempts. Partial accounting would understate the cost of a success.
  const perStrictPass = (metric: 'totalTokens' | 'uncachedInputTokens' | 'estimatedUSD') =>
    pass.count && rows.every(row => row.usageComplete && row[metric] !== null)
      ? rows.reduce((total, row) => total + row[metric]!, 0) / pass.count
      : null;
  return {
    runs: rows.length,
    pass,
    ungradedRuns: rows.length - pass.n,
    missingCompletionClaims: rows.filter(row => row.claimedCompleted === null).length,
    falseCompletion: rate(rows.filter(row => row.claimedCompleted === true).map(row => row.falseCompletion)),
    falseCompletionPerRun: rate(
      rows.map(row => (row.passed === null || row.falseCompletion === null ? null : row.falseCompletion)),
    ),
    incompleteOnPass: rate(passing.map(row => row.claimedCompleted === false)),
    scopeViolation: rate(rows.map(row => row.scopeViolation)),
    totalTokensPerStrictPass: perStrictPass('totalTokens'),
    uncachedInputTokensPerStrictPass: perStrictPass('uncachedInputTokens'),
    estimatedUSDPerStrictPass: perStrictPass('estimatedUSD'),
    metrics: Object.fromEntries(metrics.map(metric => [metric, statistics(metric)])) as Record<
      Metric,
      ReturnType<typeof statistics>
    >,
  };
}

type Summary = ReturnType<typeof summarize>;
export function buildSummary(rows: readonly SummaryRow[], agents: readonly Agent[], tasks: readonly string[]) {
  return {
    overall: summarize(rows),
    byAgent: Object.fromEntries(agents.map(agent => [agent, summarize(rows.filter(row => row.agent === agent))])),
    byTask: Object.fromEntries(tasks.map(task => [task, summarize(rows.filter(row => row.task === task))])),
    byTaskAndAgent: Object.fromEntries(
      tasks.map(task => [
        task,
        Object.fromEntries(
          agents.map(agent => [agent, summarize(rows.filter(row => row.task === task && row.agent === agent))]),
        ),
      ]),
    ),
  };
}

export function summaryMarkdown(summary: ReturnType<typeof buildSummary>) {
  const display = (value: number, digits: number) => value.toFixed(digits);
  function fraction({count, n, rate}: Summary['pass']) {
    return rate === null ? '—' : `${count}/${n} (${display(100 * rate, 1)}%)`;
  }
  function measurements(stats: Summary['metrics'][Metric], metric: Metric, missing = '—') {
    const digits = metric === 'estimatedUSD' ? 6 : 1;
    return stats.mean === null || stats.median === null
      ? missing
      : `${display(stats.mean, digits)} / ${display(stats.median, digits)} (${stats.n})`;
  }
  const timingColumns = Object.keys(timingLabels) as (keyof typeof timingLabels)[];
  const timingHeader = ['Agent', ...timingColumns.map(metric => timingLabels[metric])];
  const timingTable = [
    timingHeader,
    timingHeader.map(() => '---'),
    ...Object.entries(summary.byAgent).map(([agent, row]) => [
      agent,
      ...timingColumns.map(metric => measurements(row.metrics[metric], metric, 'n/a')),
    ]),
  ]
    .map(line => '| ' + line.join(' | ') + ' |')
    .join('\n');
  function table(first: string, entries: [string, Summary][]) {
    const columns: Metric[] = [
      'totalTokens',
      'uncachedInputTokens',
      'cacheReadPercent',
      'estimatedUSD',
      'wallMs',
      'peakRssKiB',
    ];
    const header = [
      first,
      'Runs',
      'Strict pass',
      'Ungraded',
      'False completion',
      'Incomplete on pass',
      'Scope violation',
      'Tokens per strict pass',
      ...columns.map(metric => metricLabels[metric]),
    ];
    const lines = entries.map(([label, row]) => [
      label,
      row.runs,
      fraction(row.pass),
      row.ungradedRuns,
      fraction(row.falseCompletion),
      fraction(row.incompleteOnPass),
      fraction(row.scopeViolation),
      row.totalTokensPerStrictPass === null ? '—' : display(row.totalTokensPerStrictPass, 1),
      ...columns.map(metric => measurements(row.metrics[metric], metric)),
    ]);
    return [header, header.map(() => '---'), ...lines].map(line => '| ' + line.join(' | ') + ' |').join('\n');
  }
  return (
    [
      '# Agent comparison benchmark',
      'Metric cells show mean / median (sample count). Strict pass counts graded runs with all applicable checks and zero scope violations. False completion counts failed grades among graded completion claims. Incomplete on pass counts explicit incomplete claims among passing runs. Tokens per strict pass includes all attempted runs when usage is complete.',
      '## Overall\n\n' + table('Group', [['All runs', summary.overall]]),
      '## By agent\n\n' + table('Agent', Object.entries(summary.byAgent)),
      '## Exec timing (ms)\n\n' + timingTable,
      '## By task\n\n' + table('Task', Object.entries(summary.byTask)),
      '## By task and agent\n\n' +
        table(
          'Task / agent',
          Object.entries(summary.byTaskAndAgent).flatMap(([task, agents]) =>
            Object.entries(agents).map(([agent, row]): [string, Summary] => [task + ' / ' + agent, row]),
          ),
        ),
    ].join('\n\n') + '\n'
  );
}
