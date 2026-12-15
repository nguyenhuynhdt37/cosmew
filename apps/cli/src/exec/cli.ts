import {FutrynError} from '@cosmew/contracts';
import {terminalText} from '@cosmew/security';
import {withApplication} from '../app/app-lifecycle';
import {ExecTimings} from '../shared/exec-timings';
import {installStdoutEpipeGuard, isBrokenPipeError} from '../shared/startup-error';
import {readBoundedStdin} from './format';
import {runExec} from './main';
import {parseExecArgs} from './parse-args';
import {EXEC_HELP, type ExecOptions} from './types';

export async function execCli(args: string[]): Promise<number> {
  let options: ExecOptions;
  try {
    const parsed = parseExecArgs(args);
    if (parsed.help) {
      process.stdout.write(EXEC_HELP);
      return 0;
    }
    options = parsed.options;
  } catch (error) {
    const detail = error instanceof Error && error.message.trim() ? terminalText(error.message.trim()) : undefined;
    if (detail) process.stderr.write(`Error: ${detail}\n`);
    process.stderr.write(EXEC_HELP);
    return 64;
  }

  const timings = options.json && process.env.COSMEW_EXEC_TIMINGS === '1' ? new ExecTimings() : undefined;
  timings?.mark('cliParsedMs');
  // Never block on interactive [y/N] prompts in machine-readable --json mode or when stderr is redirected/piped.
  const interactive = !!process.stdin.isTTY && !!process.stderr.isTTY && !options.json && options.prompt !== '-';
  const controller = new AbortController();
  const epipe = installStdoutEpipeGuard(controller);
  try {
    return await withApplication<number>(
      {
        controller,
        services: {permissions: options.permissions ?? {}, execTimings: timings},
        destroyStdinOnInterrupt: options.prompt === '-',
        beforeStartup: async signal => {
          if (options.prompt === '-') {
            options.prompt = await readBoundedStdin(process.stdin, signal);
            if (!options.prompt.trim()) return {done: true, result: 64};
          }
          timings?.mark('startupStartedMs');
          return undefined;
        },
        onAfterStartup: () => {
          timings?.mark('applicationReadyMs');
        },
        onShutdownStart: () => {
          timings?.finishTurn();
        },
        onAfterShutdown: closedApp => {
          if (closedApp) timings?.mark('shutdownFinishedMs');
        },
      },
      async (app, signal) => runExec(app, options, signal, interactive, timings),
    ).then(code => (epipe.broken ? 0 : code));
  } catch (error) {
    if (epipe.broken || isBrokenPipeError(error)) return 0;
    const safe = controller.signal.aborted
      ? new FutrynError('CANCELLED')
      : error instanceof FutrynError
        ? error
        : new FutrynError('STORAGE');
    process.stderr.write(JSON.stringify(safe) + '\n');
    return safe.code === 'INVALID_INPUT' ? 64 : 1;
  } finally {
    if (timings && !epipe.broken) process.stdout.write(JSON.stringify(timings.record()) + '\n');
    epipe.dispose();
  }
}
