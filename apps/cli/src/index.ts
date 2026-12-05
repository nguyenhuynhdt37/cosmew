#!/usr/bin/env -S bun --config=/dev/null --no-env-file
process.env.NODE_ENV ??= 'production';

try {
  // A backend never loads the terminal renderer, JSX compiler or administration CLI.
  if (process.argv[2] === '__backend') {
    const {runBackendHost} = await import('./backend-host');
    await runBackendHost(process.argv.slice(3));
  } else if (process.argv[2] === 'update' || process.argv[2] === 'upgrade') {
    const {updateCli} = await import('./updater/cli');
    process.exitCode = await updateCli(process.argv.slice(3));
  } else if (process.argv.length === 3 && ['--version', '-v', '-V', 'version'].includes(process.argv[2]!)) {
    const {version} = await import('../package.json');
    process.stdout.write(`cosmew ${version}\n`);
  } else if (process.argv.length === 3 && ['--help', '-h', 'help'].includes(process.argv[2]!)) {
    const {CLI_HELP} = await import('./help-text');
    process.stdout.write(CLI_HELP);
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
    } else if (process.argv[2] === 'exec') {
      (globalThis as typeof globalThis & {AI_SDK_LOG_WARNINGS: boolean}).AI_SDK_LOG_WARNINGS = false;
      const {execCli} = await import('./exec');
      process.exitCode = await execCli(process.argv.slice(3));
    } else {
      await import('./main');
    }
  }
} catch (error) {
  const {reportCliFailure} = await import('./startup-error');
  await reportCliFailure(error);
}
export {};
