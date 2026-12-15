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
  if (process.stdout.listenerCount('error') <= 1) {
    queueMicrotask(() => {
      throw error;
    });
  }
});

const VERSION_FLAGS = new Set(['--version', '-v', '-V', 'version']);
const HELP_FLAGS = new Set(['--help', '-h', 'help']);

try {
  // A backend never loads the terminal renderer, JSX compiler or administration CLI.
  const rawArgs = process.argv.slice(2);
  const versionFlag = rawArgs.find(arg => VERSION_FLAGS.has(arg));
  const isBareVersion = rawArgs.length === 1 && VERSION_FLAGS.has(rawArgs[0]!);
  const isVersionJson = rawArgs.length === 2 && Boolean(versionFlag) && rawArgs.includes('--json');
  if (rawArgs[0] === '__backend') {
    const {runBackendHost} = await import('./backend-host');
    await runBackendHost(rawArgs.slice(1));
  } else if (rawArgs[0] === '__backend-smoke') {
    const {spawnBackendProcess} = await import('./backend-host');
    const handle = await spawnBackendProcess({workspace: process.cwd(), connectMcp: false});
    try {
      handle.client.listSessions();
    } finally {
      await handle.close();
    }
    if (rawArgs.includes('--keyring')) {
      const {SecureVault} = await import('@cosmew/security');
      const vault = new SecureVault();
      const key = crypto.randomUUID();
      const makeRecord = (size: number) =>
        JSON.stringify({
          v: 1,
          access: 'a'.repeat(size),
          refresh: 'r'.repeat(256),
          expires: 1_900_000_000_000,
          clientID: 'smoke-client',
        });
      const initial = makeRecord(3200);
      const rotated = makeRecord(3800);
      const short = crypto.randomUUID();
      try {
        await vault.set(key, initial);
        if ((await vault.get({kind: 'keyring', key})) !== initial) throw new Error('Keyring initial roundtrip failed');
        await vault.set(key, rotated);
        if ((await vault.get({kind: 'keyring', key})) !== rotated) throw new Error('Keyring rotated roundtrip failed');
        await vault.set(key, short);
        if ((await vault.get({kind: 'keyring', key})) !== short) throw new Error('Keyring short overwrite failed');
        await vault.delete({kind: 'keyring', key});
        if ((await vault.get({kind: 'keyring', key})) !== undefined) throw new Error('Keyring delete failed');
      } finally {
        await vault.delete({kind: 'keyring', key}).catch(() => undefined);
      }
    }
    if (!stdoutBroken) process.stdout.write('backend-smoke ok\n');
  } else if (isBareVersion || isVersionJson) {
    const {version} = await import('../package.json');
    if (isVersionJson) {
      const {CONTRACT_VERSION} = await import('@cosmew/contracts');
      if (!stdoutBroken)
        process.stdout.write(JSON.stringify({name: 'cosmew', version, contractVersion: CONTRACT_VERSION}) + '\n');
    } else if (!stdoutBroken) {
      process.stdout.write(`cosmew ${version}\n`);
    }
  } else if (rawArgs.length === 1 && HELP_FLAGS.has(rawArgs[0]!)) {
    const {CLI_HELP} = await import('./help-text');
    if (!stdoutBroken) process.stdout.write(CLI_HELP);
  } else {
    const {extractSubcommand, interactiveLaunch} = await import('./cli/interactive/options');
    const subcommand = extractSubcommand(process.argv.slice(2));
    if (subcommand?.name === 'update' || subcommand?.name === 'upgrade') {
      const {updateCli} = await import('./updater/cli');
      process.exitCode = await updateCli(subcommand.args);
    } else if (subcommand?.name === 'exec') {
      (globalThis as typeof globalThis & {AI_SDK_LOG_WARNINGS: boolean}).AI_SDK_LOG_WARNINGS = false;
      const {execCli} = await import('./cli/exec/cli');
      process.exitCode = await execCli(subcommand.args);
    } else if (subcommand) {
      await import('./main');
    } else {
      const launch = interactiveLaunch(process.argv.slice(2), Boolean(process.stdin.isTTY && process.stdout.isTTY));
      if (launch) {
        if (launch.bypassWarning) {
          const {BYPASS_PERMISSIONS_WARNING} = await import('@cosmew/contracts');
          process.stderr.write(`${BYPASS_PERMISSIONS_WARNING}\n`);
        }
        const {runTuiWithBackendProcess} = await import('./interactive-entry');
        await runTuiWithBackendProcess(launch.options);
      } else {
        await import('./main');
      }
    }
  }
  if (stdoutBroken) process.exitCode = 0;
} catch (error) {
  if (
    stdoutBroken ||
    (error as NodeJS.ErrnoException)?.code === 'EPIPE' ||
    (error as NodeJS.ErrnoException)?.code === 'ERR_STREAM_DESTROYED'
  ) {
    process.exitCode = 0;
  } else {
    const {reportCliFailure} = await import('./shared/startup-error');
    await reportCliFailure(error);
  }
}
export {};
