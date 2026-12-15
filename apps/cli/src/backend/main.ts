import {runDetachedBackend} from './detached-host';
import {CHILD_SHUTDOWN_TIMEOUT_MS} from './host-lifecycle';
import {buildBackendSpawnArgs, spawnBackendProcess} from './host-spawn';
import {
  DEFAULT_CLOSE_TIMEOUT_MS,
  isCompiledBunfsPath,
  writeDetachedStartupError,
  type BackendProcessHandle,
  type SpawnBackendProcessOptions,
} from './shared';
import {runBackendHost as runStdioBackendHost} from './stdio-host';

export {
  buildBackendSpawnArgs,
  CHILD_SHUTDOWN_TIMEOUT_MS,
  DEFAULT_CLOSE_TIMEOUT_MS,
  isCompiledBunfsPath,
  spawnBackendProcess,
  type BackendProcessHandle,
  type SpawnBackendProcessOptions,
};

/**
 * Hidden child-process entry (`bun apps/cli/src/index.ts __backend`).
 * Routes `--socket` launches to the detached Unix-socket daemon and default launches
 * to the parent-owned Bun IPC host.
 */
export async function runBackendHost(argv: string[]): Promise<void> {
  if (argv.some(arg => arg === '--socket' || arg.startsWith('--socket='))) {
    try {
      await runDetachedBackend(argv);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'EADDRINUSE') writeDetachedStartupError(error);
      process.exitCode = 1;
    }
    return;
  }
  await runStdioBackendHost(argv);
}
