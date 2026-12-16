import {spawn} from 'node:child_process';
import {homedir} from 'node:os';
import {FutrynError, readOptimizationFlags, type CommandOutcome, type CommandSandbox} from '@cosmew/contracts';
import {isInjectedNodeEnv} from '../node-env';
import {likelySandboxDenied} from '../sandbox-denial';
import {buildSandboxedEnv, type NativeSandboxEnvironment} from '../sandbox/env-init';
import {deduplicateWindowsEnv, EXEC_ENV, resolveWindowsConPtyProgram} from '../sandbox/env-paths';
import {
  finishSession,
  KILL_GRACE_MS,
  onLeaderExit,
  outcomeKind,
  PTY_DRAIN_MS,
  recordOutput,
  resetOutputWindow,
  signalGroup,
  STOP_TIMEOUT_MS,
  type NativeSession,
} from './native-session';
import {spawnWindowsConPty, type WindowsConPtyProcess} from './windows-conpty';

/**
 * Danh sách loại trừ mặc định của Codex `shell_environment_policy`, mở rộng thêm thông tin xác thực
 * cơ sở dữ liệu/dịch vụ và các biến nạp runtime/chèn mã.
 */
const HOST_ENV_EXCLUDED =
  /KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|DSN|^(?:PGPASSWORD|MYSQL_PWD|DATABASE_URL|REDIS_PASSWORD|REDIS_URL|MONGO_URI|MONGODB_URI|GITHUB_PAT|NPM_CONFIG__AUTH|NPM_CONFIG__AUTHTOKEN|NODE_OPTIONS|BUN_OPTIONS|LD_PRELOAD|LD_LIBRARY_PATH|DYLD_INSERT_LIBRARIES|DYLD_LIBRARY_PATH|DYLD_FRAMEWORK_PATH)$/i;

/**
 * Môi trường của lệnh được người dùng duyệt chạy KHÔNG qua sandbox (nâng quyền hoặc Full
 * Access, F12): môi trường thật và HOME của người dùng, theo `shell_environment_policy` của Codex
 * (kế thừa tất cả, mặc định loại `*KEY*`, `*SECRET*`, `*TOKEN*`) kèm lớp phủ unified-exec của Codex.
 * Các biến trạng thái và cấu hình nội bộ của Cosmew không bao giờ truyền qua, cũng như không truyền
 * thư mục tạm của sandbox (không chuyển hướng HOME tạm, XDG_* hay cache).
 */
export function buildHostEnv(
  sandboxEnv: NativeSandboxEnvironment,
  homeOverride: string | undefined,
  tty: boolean,
): Record<string, string> {
  const inherited: Record<string, string> = {};
  const dropNodeEnv = isInjectedNodeEnv(process.env);
  for (const [key, value] of Object.entries(process.env)) {
    if (key === 'NODE_ENV' && dropNodeEnv) continue;
    if (value === undefined || HOST_ENV_EXCLUDED.test(key) || /^(COSMEW|FUTRYN|HANNES)_/i.test(key)) continue;
    inherited[key] = value;
  }
  const {COSMEW_SANDBOX: _marker, ...overlay} = EXEC_ENV;
  const resolvedHome = homeOverride ?? process.env.HOME ?? process.env.USERPROFILE ?? homedir();
  return {
    ...inherited,
    ...overlay,
    ...(tty ? {TERM: 'xterm-256color', NO_COLOR: ''} : {}),
    PATH: sandboxEnv.path || process.env.PATH || '',
    HOME: resolvedHome,
    ...(process.platform === 'win32' ? {USERPROFILE: resolvedHome} : {}),
  };
}

export function buildCommandEnv(
  sandboxEnv: NativeSandboxEnvironment,
  homeOverride: string | undefined,
  tty: boolean,
  unsandboxed = false,
  sandbox?: CommandSandbox,
): Record<string, string> {
  if (unsandboxed) return buildHostEnv(sandboxEnv, homeOverride, tty);
  return buildSandboxedEnv(sandboxEnv, tty, sandbox);
}

export function buildSessionEnv(
  sandboxEnv: NativeSandboxEnvironment,
  homeOverride: string | undefined,
  session: NativeSession,
): Record<string, string> {
  const env = buildCommandEnv(
    sandboxEnv,
    homeOverride,
    session.tty,
    !session.guarded && session.sandbox.unsandboxed === true,
    session.sandbox,
  );
  if (session.guarded) env.PATH = '/usr/bin:/bin';
  return env;
}

/** Session PTY: Bun cấp phát terminal trên POSIX; Windows dùng fallback ConPTY gốc (ADR 0153). */
export function startPtyProcess(
  sandboxEnv: NativeSandboxEnvironment,
  session: NativeSession,
  argv: string[],
  cwd: string,
  env: Record<string, string>,
  windowsBunTerminal: boolean | undefined,
): void {
  const onData = (data: Uint8Array) => {
    recordOutput(session, 'stdout', Buffer.from(data));
  };
  let child: ReturnType<typeof Bun.spawn> | WindowsConPtyProcess;
  if (process.platform === 'win32' && windowsBunTerminal !== true) {
    const searchPath = sandboxEnv.os === 'win32' ? sandboxEnv.path : (process.env.PATH ?? '');
    const program = resolveWindowsConPtyProgram(argv[0] ?? '', searchPath);
    if (!program) throw new FutrynError('UNSUPPORTED');
    child = spawnWindowsConPty([program, ...argv.slice(1)], {
      cwd,
      env: deduplicateWindowsEnv(env),
      cols: 120,
      rows: 40,
      onData,
    });
  } else {
    const spawned = Bun.spawn(argv, {
      cwd,
      env,
      terminal: {
        cols: 120,
        rows: 40,
        data: (_terminal, data) => onData(data),
      },
    });
    if (!spawned.terminal) {
      void spawned.exited.catch(() => {});
      spawned.kill();
      throw new FutrynError('UNSUPPORTED');
    }
    child = spawned;
  }
  session.ptyChild = child;
  session.pid = child.pid;
  void child.exited.then(() => {
    setTimeout(() => {
      session.outputClosed = true;
      const signal = typeof child.signalCode === 'string' ? child.signalCode : null;
      onLeaderExit(session, child.exitCode, signal);
    }, PTY_DRAIN_MS);
  });
}

/** Session pipe: nhóm tiến trình tách rời trên POSIX (console ẩn trên Windows) để dừng được cả cây tiến trình. */
export function startPipeProcess(
  session: NativeSession,
  argv: string[],
  cwd: string,
  env: Record<string, string>,
  initialStdin?: string,
): void {
  const child = spawn(argv[0]!, argv.slice(1), {
    cwd,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
    ...(process.platform === 'win32' ? {windowsHide: true} : {}),
  });
  session.pipeChild = child;
  session.pid = child.pid;

  child.stdin!.on('error', () => {});
  if (initialStdin !== undefined) child.stdin!.end(initialStdin);
  child.stdout!.on('data', bytes => recordOutput(session, 'stdout', bytes));
  child.stderr!.on('data', bytes => recordOutput(session, 'stderr', bytes));
  child.once('error', () => {
    session.spawnFailed = true;
    session.outputClosed = true;
    onLeaderExit(session, null, null);
  });
  child.once('exit', (code, signal) => onLeaderExit(session, code, signal));
  child.once('close', () => {
    session.outputClosed = true;
    if (session.exitObserved) finishSession(session);
  });
}

/** Dừng toàn bộ nhóm tiến trình (pipe: nhóm tách rời; PTY: session của nó), nâng cấp lên SIGKILL nếu cần. */
export async function stopNativeSession(
  session: NativeSession,
  reason: 'cancelled' | 'timeout' | 'signalled',
): Promise<void> {
  if (session.ended || session.stop) return session.done;
  session.stop = reason;

  signalGroup(session, 'SIGTERM');
  const escalate = setTimeout(() => signalGroup(session, 'SIGKILL'), KILL_GRACE_MS);
  let stopTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      session.done,
      new Promise<void>(resolve => {
        stopTimer = setTimeout(resolve, STOP_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(escalate);
    clearTimeout(stopTimer);
  }

  if (!session.ended) {
    signalGroup(session, 'SIGKILL');
    session.unconfirmed = true;
    finishSession(session);
  }
  return session.done;
}

export function buildSessionOutcome(sandboxEnv: NativeSandboxEnvironment, session: NativeSession): CommandOutcome {
  const kind = outcomeKind(session);
  const stdout = session.buffers.stdout;
  const stderr = session.buffers.stderr;
  const output = stdout.text() + (stderr.totalBytes ? '\n[stderr]\n' + stderr.text() : '');
  const omittedBytes = stdout.omittedBytes + stderr.omittedBytes;
  const exitCode = kind === 'exited' ? session.exitCode : null;
  // Seatbelt không thể chứng minh tiến trình con gọi setsid đã chết; PID namespace của bubblewrap thì làm được.
  const descendants = session.ended && sandboxEnv.sandbox?.containsDescendants ? 'terminated' : 'unconfirmed';

  return {
    kind,
    ...(session.ended ? {} : {sessionId: session.id}),
    ...(kind === 'spawn-failed' ? {sandboxFailed: true} : {}),
    ...(!session.sandbox.unsandboxed &&
    kind === 'exited' &&
    (likelySandboxDenied(exitCode, output) ||
      (session.recentLogs ? likelySandboxDenied(exitCode, session.recentLogs.read()) : false))
      ? {sandboxDenied: true}
      : {}),
    exitCode,
    signal: kind === 'exited' ? session.signal : session.stop ? 'SIGTERM' : null,
    output,
    omittedBytes,
    // Khi shell đã yield, ngay cả cửa sổ ngắn hoặc rỗng vẫn tham gia vào quá trình redact bản lưu trữ.
    ...(session.capture &&
    (omittedBytes ||
      !session.ended ||
      session.yielded ||
      ((kind === 'timeout' || kind === 'cancelled') && readOptimizationFlags().outputFolding))
      ? {capturedOutput: session.capture.result()}
      : {}),
    durationMs: Date.now() - session.start,
    lifecycle: {
      leader: session.spawnFailed ? 'not-started' : session.exitObserved ? 'exited' : 'unconfirmed',
      stopRequested: !!session.stop,
      output: session.outputClosed ? 'closed' : 'cut-off',
      descendants: session.spawnFailed ? 'not-started' : descendants,
    },
  };
}

/** Chờ tối đa `yieldMs`, sau đó báo cáo trạng thái session và output phát sinh từ lần gọi trước. */
export async function collectNativeSession(
  sandboxEnv: NativeSandboxEnvironment,
  sessions: Map<string, NativeSession>,
  moveToBackground: (session: NativeSession) => void,
  session: NativeSession,
  yieldMs: number,
  signal?: AbortSignal,
): Promise<CommandOutcome> {
  let resolveBackgroundAbort: (() => void) | undefined;
  const abort = () => {
    if (!session.background) void stopNativeSession(session, 'cancelled');
    else {
      // Lần gọi write_stdin bị hủy sẽ không trả kết quả thoát, nên khi thoát ở nền phải gửi thông báo.
      session.consumingForeground = false;
      resolveBackgroundAbort?.();
    }
  };
  if (signal?.aborted) {
    if (!session.background) await stopNativeSession(session, 'cancelled');
    else {
      session.consumingForeground = false;
      throw new FutrynError('CANCELLED');
    }
  } else {
    signal?.addEventListener('abort', abort, {once: true});
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (!session.ended) {
      const waiters: Promise<void>[] = [
        session.done,
        new Promise<void>(resolve => {
          session.yieldForeground = resolve;
        }),
        new Promise<void>(resolve => {
          timer = setTimeout(resolve, yieldMs);
        }),
      ];
      if (session.background && signal) {
        waiters.push(
          new Promise<void>(resolve => {
            resolveBackgroundAbort = resolve;
            if (signal.aborted) resolve();
          }),
        );
      }
      await Promise.race(waiters);
    }
    if (signal?.aborted) {
      if (!session.background) await stopNativeSession(session, 'cancelled');
      else {
        session.consumingForeground = false;
        throw new FutrynError('CANCELLED');
      }
    }

    if (session.ended) await session.done;
    else moveToBackground(session);
    const result = buildSessionOutcome(sandboxEnv, session);
    if (!session.ended) session.yielded = true;
    resetOutputWindow(session);
    if (session.ended) {
      session.releaseAbort?.();
      sessions.delete(session.id);
    }
    return result;
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    resolveBackgroundAbort = undefined;
    session.observer = undefined;
    session.yieldForeground = undefined;
  }
}
