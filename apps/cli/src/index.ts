#!/usr/bin/env -S bun --config=/dev/null --no-env-file
process.env.NODE_ENV ??= 'production';

try {
  // A backend never loads the terminal renderer, JSX compiler or administration CLI.
  if (process.argv[2] === '__backend') {
    const {runBackendHost} = await import('./backend-host');
    await runBackendHost(process.argv.slice(3));
  } else {
    const {interactiveLaunch} = await import('./interactive-options');
    const launch = interactiveLaunch(process.argv.slice(2), Boolean(process.stdin.isTTY && process.stdout.isTTY));
    if (launch) {
      if (launch.bypassWarning) {
        const {BYPASS_PERMISSIONS_WARNING} = await import('@cosmew/contracts');
        process.stderr.write(`${BYPASS_PERMISSIONS_WARNING}\n`);
      }
      const {runTuiWithBackendProcess} = await import('./interactive-entry');
      await runTuiWithBackendProcess(launch.options);
    } else {
      await import('../../tui/src/solid/plugin');
      await import('./main');
    }
  }
} catch (error) {
  const {FutrynError} = await import('@cosmew/contracts');
  const safe = error instanceof FutrynError ? error : new FutrynError('INVALID_INPUT');
  process.stderr.write(JSON.stringify(safe) + '\n');
  process.exitCode = safe.code === 'CANCELLED' ? 130 : 1;
}
export {};
