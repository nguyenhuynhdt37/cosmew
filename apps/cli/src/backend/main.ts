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
 * Điểm vào ẩn cho tiến trình con (`bun apps/cli/src/index.ts __backend`).
 * Điều hướng lệnh có `--socket` sang daemon Unix-socket tách rời và lệnh mặc định
 * sang host Bun IPC do tiến trình cha sở hữu.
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
