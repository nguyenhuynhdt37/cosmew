import type {Agent} from './launch';

const metricLabels = {
  inputTokens: 'Input tokens',
  cachedInputTokens: 'Cached input tokens',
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
  return {
    runs: rows.length,
    pass: rate(rows.map(row => row.passed)),
    falseCompletion: rate(rows.filter(row => row.claimedCompleted === true).map(row => row.falseCompletion)),
    falseCompletionPerRun: rate(
      rows.map(row => (row.passed === null || row.falseCompletion === null ? null : row.falseCompletion)),
    ),
    scopeViolation: rate(rows.map(row => row.scopeViolation)),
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
  function measurements(stats: Summary['metrics'][Metric], metric: Metric) {
    const digits = metric === 'estimatedUSD' ? 6 : 1;
    return stats.mean === null || stats.median === null
      ? '—'
      : `${display(stats.mean, digits)} / ${display(stats.median, digits)} (${stats.n})`;
  }
  function table(first: string, entries: [string, Summary][]) {
    const columns: Metric[] = ['totalTokens', 'cacheReadPercent', 'estimatedUSD', 'wallMs', 'peakRssKiB'];
    const header = [
      first,
      'Runs',
      'Pass',
      'False completion',
      'Scope violation',
      ...columns.map(metric => metricLabels[metric]),
    ];
    const lines = entries.map(([label, row]) => [
      label,
      row.runs,
      fraction(row.pass),
      fraction(row.falseCompletion),
      fraction(row.scopeViolation),
      ...columns.map(metric => measurements(row.metrics[metric], metric)),
    ]);
    return [header, header.map(() => '---'), ...lines].map(line => '| ' + line.join(' | ') + ' |').join('\n');
  }
  return (
    [
      '# Agent comparison benchmark',
      'Metric cells show mean / median (sample count). False completion is measured among explicit completion claims. Passing requires the applicable checks and zero scope violations.',
      '## Overall\n\n' + table('Group', [['All runs', summary.overall]]),
      '## By agent\n\n' + table('Agent', Object.entries(summary.byAgent)),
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
