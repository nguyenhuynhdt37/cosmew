import {CosmewError} from '@cosmew/contracts';
import {terminalText} from '@cosmew/security';
import {defaultStateDirectory} from './paths';

const epipeGuards = new Set<{controller?: AbortController; markBroken: () => void; isBroken: () => boolean}>();
let epipeListenerInstalled = false;

export function isBrokenPipeError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'EPIPE' || code === 'ERR_STREAM_DESTROYED';
}

export function installStdoutEpipeGuard(controller?: AbortController): {
  readonly broken: boolean;
  dispose: () => void;
} {
  let broken = false;
  if (!epipeListenerInstalled) {
    epipeListenerInstalled = true;
    process.stdout.on('error', (error: NodeJS.ErrnoException) => {
      if (
        error?.code === 'EPIPE' ||
        (error?.code === 'ERR_STREAM_DESTROYED' && [...epipeGuards].some(guard => guard.isBroken()))
      ) {
        process.exitCode = 0;
        for (const guard of epipeGuards) {
          guard.markBroken();
          guard.controller?.abort();
        }
        return;
      }
      if (process.stdout.listenerCount('error') <= 1) {
        queueMicrotask(() => {
          throw error;
        });
      }
    });
  }
  const entry = {
    controller,
    markBroken: () => {
      broken = true;
    },
    isBroken: () => broken,
  };
  epipeGuards.add(entry);
  return {
    get broken() {
      return broken;
    },
    dispose() {
      epipeGuards.delete(entry);
    },
  };
}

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
    case 'INVALID_INPUT': {
      const defaultMessage = new CosmewError('INVALID_INPUT').message;
      const custom = error.message ? terminalText(error.message).replace(/\s+/g, ' ').trim().slice(0, 512) : '';
      const detail = custom && custom !== defaultMessage ? custom : defaultMessage;
      return [detail, 'Run cosmew --help to check the launch options.', code];
    }
    default:
      return [new CosmewError(error.code).message, 'Run cosmew --help to check the launch options.', code];
  }
}

/** Được gọi tại điểm vào của tiến trình, sau khi launcher đã giải phóng tài nguyên. */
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
        // Terminal bị ngắt kết nối có thể làm khôi phục thất bại. Vẫn phải báo lỗi khởi động.
      }
      let stateDirectory: string | undefined;
      try {
        stateDirectory = defaultStateDirectory();
      } catch {
        stateDirectory = process.env.COSMEW_HOME;
      }
      diagnostic = '\r\n' + startupFailureLines(safe, stateDirectory).join('\n') + '\n';
    }
    process.stdin.destroy();
    await new Promise<void>(resolve => {
      // Consumer stderr bị treo không được giữ tiến trình gặp lỗi nghiêm trọng tiếp tục sống.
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
