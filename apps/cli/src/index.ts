#!/usr/bin/env -S bun --config=/dev/null --no-env-file
if (process.env.NODE_ENV === undefined) {
  process.env.NODE_ENV = 'production';
  // Lets user commands and hooks see the original (unset) NODE_ENV; inherited by the backend child.
  process.env.COSMEW_INJECTED_NODE_ENV = 'production';
}

let stdoutBroken = false;
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error?.code === 'EPIPE' || (stdoutBroken && error?.code === 'ERR_STREAM_DESTROYED')) {
    stdoutBroken = true;
    process.exitCode = 0;
    return;
  }
  if (process.stdout.listenerCount('error') <= 1)
    queueMicrotask(() => {
      throw error;
    });
});

const writeOut = (text: string) => !stdoutBroken && process.stdout.write(text);
const VERSION_FLAGS = new Set(['--version', '-v', '-V', 'version']);
const HELP_FLAGS = new Set(['--help', '-h', 'help']);

try {
  // A backend never loads the terminal renderer, JSX compiler or administration CLI.
  const rawArgs = process.argv.slice(2);
  const isBareVersion = rawArgs.length === 1 && VERSION_FLAGS.has(rawArgs[0]!);
  const isVersionJson = rawArgs.length === 2 && rawArgs.includes('--json') && rawArgs.some(a => VERSION_FLAGS.has(a));
  if (rawArgs[0] === '__backend') {
    await (await import('./backend/main')).runBackendHost(rawArgs.slice(1));
  } else if (rawArgs[0] === '__backend-smoke') {
    await (await import('./backend/smoke')).runBackendSmoke(rawArgs.slice(1));
    writeOut('backend-smoke ok\n');
  } else if (isBareVersion || isVersionJson) {
    const {version} = await import('../package.json');
    const contractVersion = isVersionJson ? (await import('@cosmew/contracts')).CONTRACT_VERSION : undefined;
    writeOut(isVersionJson ? JSON.stringify({name: 'cosmew', version, contractVersion}) + '\n' : `cosmew ${version}\n`);
  } else if (rawArgs.length === 1 && HELP_FLAGS.has(rawArgs[0]!)) {
    writeOut((await import('./help-text')).CLI_HELP);
  } else {
    const {extractSubcommand, interactiveLaunch} = await import('./cli/interactive/options');
    const sub = extractSubcommand(rawArgs);
    if (sub?.name === 'update' || sub?.name === 'upgrade') {
      process.exitCode = await (await import('./updater/cli')).updateCli(sub.args);
    } else if (sub?.name === 'exec') {
      (globalThis as typeof globalThis & {AI_SDK_LOG_WARNINGS: boolean}).AI_SDK_LOG_WARNINGS = false;
      process.exitCode = await (await import('./cli/exec/cli')).execCli(sub.args);
    } else {
      const isTty = Boolean(process.stdin.isTTY && process.stdout.isTTY);
      const launch = !sub ? interactiveLaunch(rawArgs, isTty) : undefined;
      if (launch) {
        if (launch.bypassWarning)
          process.stderr.write(`${(await import('@cosmew/contracts')).BYPASS_PERMISSIONS_WARNING}\n`);
        await (await import('./interactive-entry')).runTuiWithBackendProcess(launch.options);
      } else {
        await import('./main');
      }
    }
  }
  if (stdoutBroken) process.exitCode = 0;
} catch (error) {
  const code = (error as NodeJS.ErrnoException)?.code;
  if (stdoutBroken || code === 'EPIPE' || code === 'ERR_STREAM_DESTROYED') process.exitCode = 0;
  else await (await import('./shared/startup-error')).reportCliFailure(error);
}
export {};
