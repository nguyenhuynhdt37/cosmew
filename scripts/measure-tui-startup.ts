/**
 * Host PTY benchmark: bun scripts/measure-tui-startup.ts [repetitions=5]
 * Every run uses fresh, isolated user state and a workspace with onboarding complete.
 * First frame means visible application text, excluding terminal capability probes.
 * No credentials, network requests or workspace grants are required.
 */
import {mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {TerminalScreen} from '../tests/fixtures/terminal-screen';
import {startup} from '../apps/cli/src/bootstrap/startup';

const repetitions = Number(process.argv[2] ?? 5);
if (!Number.isSafeInteger(repetitions) || repetitions < 1) throw new Error('Expected a positive repetition count.');
const entry = resolve(import.meta.dir, '../apps/cli/src/index.ts');
const results: {backendProcess: number; run: number; firstFrameMs: number; workspaceConsentMs: number}[] = [];
for (let run = 1; run <= repetitions; run++) {
  // Alternate ordering to reduce warm-cache/order bias.
  for (const backendProcess of run % 2 ? [0, 1] : [1, 0]) {
    const fixture = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-startup-')));
    const isolatedEnvironment = ['HOME', 'COSMEW_HOME', 'TMPDIR', 'XDG_CACHE_HOME', 'BUN_INSTALL_CACHE_DIR'] as const;
    const previousEnvironment = Object.fromEntries(isolatedEnvironment.map(key => [key, process.env[key]]));
    const state = join(fixture, 'state');
    process.env.COSMEW_HOME = state;
    process.env.HOME = fixture;
    process.env.TMPDIR = fixture;
    process.env.XDG_CACHE_HOME = join(fixture, 'cache');
    process.env.BUN_INSTALL_CACHE_DIR = join(fixture, 'bun-cache');
    try {
      const app = startup(state);
      try {
        await app.migrationCleanup;
        const client = app.createFutrynClient(fixture);
        for (const step of ['theme', 'auth', 'security']) client.completeOnboardingStep(step);
        client.updateAppearance({animations: {...client.getAppearance().animations, enabled: false}});
      } finally {
        await app.shutdownCommands();
        app.db.close();
      }
      const screen = new TerminalScreen(100, 30);
      let firstFrameMs: number | undefined;
      let workspaceConsentMs: number | undefined;
      const started = performance.now();
      const terminal = new Bun.Terminal({
        cols: 100,
        rows: 30,
        data(_terminal, bytes) {
          screen.write(bytes);
          const text = screen.text();
          if (firstFrameMs === undefined && /Cosmew|COSMEW|Welcome|Accessing workspace:/.test(text))
            firstFrameMs = performance.now() - started;
          if (workspaceConsentMs === undefined && text.includes('Accessing workspace:'))
            workspaceConsentMs = performance.now() - started;
        },
      });
      const child = Bun.spawn([process.execPath, entry, 'tui'], {
        cwd: fixture,
        terminal,
        env: {
          ...process.env,
          HOME: fixture,
          COSMEW_HOME: state,
          COSMEW_BACKEND_PROCESS: String(backendProcess),
          COSMEW_COMMAND_BACKEND: 'none',
          TERM: 'xterm-256color',
          NO_COLOR: '1',
        },
      });
      try {
        const deadline = started + 15_000;
        while (workspaceConsentMs === undefined && child.exitCode === null && performance.now() < deadline)
          await Bun.sleep(5);
        if (firstFrameMs === undefined || workspaceConsentMs === undefined)
          throw new Error(
            `Startup failed (backend=${backendProcess}, code=${child.exitCode}). Screen:\n${screen.text()}`,
          );
        const result = {
          backendProcess,
          run,
          firstFrameMs: Math.round(firstFrameMs),
          workspaceConsentMs: Math.round(workspaceConsentMs),
        };
        results.push(result);
        console.log(JSON.stringify(result));
      } finally {
        child.kill('SIGTERM');
        await child.exited;
        terminal.close();
      }
    } finally {
      for (const key of isolatedEnvironment) {
        if (previousEnvironment[key] === undefined) delete process.env[key];
        else process.env[key] = previousEnvironment[key];
      }
      rmSync(fixture, {recursive: true, force: true});
    }
  }
}
const median = (values: number[]) => {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};
for (const backendProcess of [0, 1]) {
  const rows = results.filter(row => row.backendProcess === backendProcess);
  console.log(
    JSON.stringify({
      summary: 'median',
      backendProcess,
      firstFrameMs: median(rows.map(row => row.firstFrameMs)),
      workspaceConsentMs: median(rows.map(row => row.workspaceConsentMs)),
    }),
  );
}
const delta =
  median(results.filter(row => row.backendProcess === 1).map(row => row.workspaceConsentMs)) -
  median(results.filter(row => row.backendProcess === 0).map(row => row.workspaceConsentMs));
console.log(JSON.stringify({backendConsentOverheadMs: delta, targetMs: 100, withinTarget: delta <= 100}));
