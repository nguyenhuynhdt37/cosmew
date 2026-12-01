type Counts = {passed: number; failed: number; skipped: number};
type Summary = Counts & {runner: string; assertions?: number};

function totals(text: string): Counts | undefined {
  const counts: Counts = {passed: 0, failed: 0, skipped: 0};
  let found = false;
  for (const match of text.matchAll(
    /\b(\d+)\s+(passed|failed|skipped|ignored|pending|todo|xfailed|xpassed|deselected|filtered out|errors?)\b/gi,
  )) {
    const [, number, rawLabel] = match;
    const label = rawLabel!.toLowerCase();
    const kind =
      label === 'passed'
        ? 'passed'
        : label === 'failed' || /^errors?$/.test(label) || label === 'xpassed'
          ? 'failed'
          : 'skipped';
    counts[kind] += Number(number);
    found = true;
  }
  return found ? counts : undefined;
}

function bunCounts(line: string, output: string): Counts & {assertions?: number} {
  const assertions = /^[ \t]*(\d+) expect\(\) calls?[ \t]*\r?$/m.exec(output)?.[1];
  return {
    passed: Number(/^\s*(\d+) pass/m.exec(line)?.[1] ?? 0),
    failed: Number(/^\s*(\d+) fail/m.exec(line)?.[1] ?? 0),
    skipped: [...line.matchAll(/^\s*(\d+) (?:skip|todo)/gm)].reduce((sum, match) => sum + Number(match[1]), 0),
    ...(assertions === undefined ? {} : {assertions: Number(assertions)}),
  };
}

const RUNNERS = [
  {
    name: 'bun',
    header: /^bun test v[\d.]+\b/m,
    command: /(?:^|[\\/\s])bun(?:\.exe)?['\x22]?\s+test(?:\s|$)/i,
    summary: /^\s*(\d+) pass\s*\n(?:(?:\s*\d+ (?:skip|todo))\s*\n)*\s*\d+ fail[ \t]*\r?$/gm,
    read: bunCounts,
    empty: /^(?:No tests(?: found\b|!| ran\b)|0 tests ran\b)/im,
  },
  {
    name: 'vitest',
    summary: /^[ \t]+Tests[ \t]+([^\n]+)$/gm,
    empty: /^(?:No test files found\b|[ \t]+Tests[ \t]+no tests\b)/im,
    read: totals,
  },
  {
    name: 'jest',
    summary: /^Tests:[ \t]+([^\n]+)$/gm,
    empty: /^(?:No tests found\b|Tests:[ \t]+0 total\b)/im,
    read: totals,
  },
  {
    name: 'pytest',
    summary:
      /^(?:=+\s*)?\d+ (?:passed|failed|skipped|xfailed|xpassed|deselected|filtered out|errors?)\b[^\n]* in \d+(?:\.\d+)?s(?:\s*=+)?$/gim,
    empty: /^(?:=+\s*)?(?:no tests ran|collected 0 items)\b/im,
    read: totals,
  },
  {
    name: 'go',
    summary: /^--- (PASS|FAIL|SKIP): .+$/gm,
    empty:
      /^(?:\?\s+\S+\s+\[no test files\]|(?:testing: )?warning: no tests to run|ok\s+[^\n]+\[no tests to run\])\s*$/im,
    // Quiet Go summaries can include successful packages for which no per-test totals exist.
    zeroSummary: (output: string) => {
      const packages = [...output.matchAll(/^ok[ \t]+[^\n]+$/gm)];
      return (
        packages.every(pkg => /\[no tests to run\]/.test(pkg[0])) ||
        (packages.length === 1 && /warning: no tests to run/i.test(output))
      );
    },
    read: (line: string): Counts => ({
      passed: line.startsWith('--- PASS') ? 1 : 0,
      failed: line.startsWith('--- FAIL') ? 1 : 0,
      skipped: line.startsWith('--- SKIP') ? 1 : 0,
    }),
  },
  {
    name: 'cargo',
    summary: /^test result: (?:ok|FAILED)\. .+$/gm,
    empty: /^running 0 tests\s*$/m,
    zeroSummary: (output: string) => !/^running [1-9]\d* tests?$/m.test(output),
    read: totals,
  },
] satisfies {
  name: string;
  header?: RegExp;
  command?: RegExp;
  summary: RegExp;
  empty: RegExp;
  zeroSummary?: (output: string) => boolean;
  read(line: string, output: string): (Counts & {assertions?: number}) | undefined;
}[];

export function testSummary(output: string, command: string): Summary | undefined {
  for (const runner of RUNNERS) {
    if (runner.header && !runner.header.test(output) && !runner.command?.test(command)) continue;
    const matches = [...output.matchAll(runner.summary)];
    const counts: (Counts & {assertions?: number})[] = matches.flatMap(match => {
      const count = runner.read(match[0], output);
      return count && Object.values(count).every(value => Number.isSafeInteger(value) && value <= 1_000_000_000)
        ? [count]
        : [];
    });
    if (!counts.length && (!runner.empty.test(output) || runner.zeroSummary?.(output) === false)) continue;
    return counts.reduce<Summary>(
      (total, count) => ({
        runner: runner.name,
        passed: total.passed + count.passed,
        failed: total.failed + count.failed,
        skipped: total.skipped + count.skipped,
        ...(count.assertions === undefined ? {} : {assertions: (total.assertions ?? 0) + count.assertions}),
      }),
      {runner: runner.name, passed: 0, failed: 0, skipped: 0},
    );
  }
}
