import {CosmewError} from '@cosmew/contracts';
import {terminalText} from '@cosmew/security';

export function startupFailureLines(error: CosmewError, stateDirectory = '~/.cosmew'): string[] {
  const code = `Error code ${error.code}`;
  switch (error.code) {
    case 'STORAGE': {
      const path = terminalText(stateDirectory).replace(/\s/g, ' ').slice(0, 512);
      const cause = `Cosmew could not open state at ${path}.`;
      if (/^Stored settings could not be validated at \$[ -~]{0,255}\.$/.test(error.message)) {
        return [
          `${cause} ${error.message}`,
          'Update Cosmew if the settings came from a newer build, or restore a known-good settings backup.',
          code,
        ];
      }
      const schema = /^Database user_version \d+ exceeds the supported maximum of \d+\.$/.test(error.message);
      return schema
        ? [`${cause} ${error.message}`, 'Update Cosmew to a build that supports this database and retry.', code]
        : [
            cause,
            'Check directory permissions, close other Cosmew processes holding the database lock, or update Cosmew if this state came from a newer build.',
            code,
          ];
    }
    case 'AUTH':
      return ['Cosmew could not verify account credentials.', 'Run cosmew login to sign in again.', code];
    case 'TRANSPORT':
    case 'PROTOCOL':
      return [
        'Cosmew could not connect to its backend.',
        'Run cosmew again. If the error persists, update or reinstall Cosmew.',
        code,
      ];
    case 'CANCELLED':
      return ['Cosmew startup was cancelled.', 'Run cosmew to start again.', code];
    default:
      return [new CosmewError(error.code).message, 'Run cosmew --help to check the launch options.', code];
  }
}

/** Called at the process entry point, after the launcher has released its resources. */
export async function reportCliFailure(error: unknown, exitCode?: number): Promise<never> {
  const safe = error instanceof CosmewError ? error : new CosmewError('INVALID_INPUT');
  const ignoreSignalDuringRestore = () => {};
  process.on('SIGINT', ignoreSignalDuringRestore);
  process.on('SIGTERM', ignoreSignalDuringRestore);
  try {
    let diagnostic = JSON.stringify(safe) + '\n';
    if (process.stdin.isTTY && process.stdout.isTTY && !process.argv.includes('--json')) {
      try {
        const {restoreTerminal} = await import('@cosmew/tui');
        await restoreTerminal(process.stdin, process.stdout);
      } catch {
        // A disconnected terminal can make restoration fail. Still report the startup error.
      }
      diagnostic = '\r\n' + startupFailureLines(safe, process.env.COSMEW_HOME).join('\n') + '\n';
    }
    process.stdin.destroy();
    await new Promise<void>(resolve => {
      // A stalled stderr consumer must not keep a fatal launch alive.
      const timer = setTimeout(resolve, 250);
      process.stderr.write(diagnostic, () => {
        clearTimeout(timer);
        resolve();
      });
    });
  } finally {
    process.off('SIGINT', ignoreSignalDuringRestore);
    process.off('SIGTERM', ignoreSignalDuringRestore);
    process.exit(exitCode ?? (safe.code === 'CANCELLED' ? 130 : 1));
  }
}
