import type {
  CommandOutcome,
  CommandOutputChunk,
  CommandRequest,
  CommandSandbox,
  RunningVerificationTask,
  TerminalProbeControl,
} from '@cosmew/contracts';
import {spawnSync, type ChildProcess} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {CommandOutputCapture, HeadTailBuffer} from './output';
import type {WindowsConPtyProcess} from './windows-conpty';

export const NATIVE_LIMITS = {
  minLeaseMs: 1000,
  maxLeaseMs: 1_800_000,
  maxSessions: 16,
  maxStdinChars: 8000,
} as const;

/** After the leader exits, wait at most this long for pipes held open by descendants. */
export const OUTPUT_DRAIN_MS = 1000;
/** A PTY master keeps delivering output briefly after the leader exits. */
export const PTY_DRAIN_MS = 100;
/** SIGTERM first, then SIGKILL after this grace period. */
export const KILL_GRACE_MS = 2000;
/** Give up waiting for a stopped process after this long and report the outcome as unconfirmed. */
export const STOP_TIMEOUT_MS = 4000;

export type Stream = 'stdout' | 'stderr';
const RECENT_LOG_BYTES = 8 * 1024;
const STREAM_SNAPSHOT_BYTES = 16 * 1024;

export class RecentCommandLogs {
  private readonly bytes = Buffer.alloc(RECENT_LOG_BYTES);
  cursor = 0;

  push(chunk: Buffer): void {
    const retained = chunk.subarray(Math.max(0, chunk.length - RECENT_LOG_BYTES));
    this.cursor += chunk.length;
    const start = (this.cursor - retained.length) % RECENT_LOG_BYTES;
    const copied = retained.copy(this.bytes, start);
    retained.copy(this.bytes, 0, copied);
  }

  read(since?: number, maxBytes = RECENT_LOG_BYTES): string {
    const limit = Number.isFinite(maxBytes) ? Math.max(0, Math.floor(maxBytes)) : RECENT_LOG_BYTES;
    const from = Math.max(0, this.cursor - Math.min(limit, RECENT_LOG_BYTES), since ?? 0);
    const length = this.cursor - from;
    if (!Number.isSafeInteger(length) || length <= 0) return '';
    const start = from % RECENT_LOG_BYTES;
    const end = start + length;
    const first = this.bytes.subarray(start, end);
    const tail =
      end > RECENT_LOG_BYTES ? Buffer.concat([first, this.bytes.subarray(0, end - RECENT_LOG_BYTES)]) : first;
    return tail.toString('utf8');
  }
}

export interface NativeSession {
  id: string;
  request: CommandRequest;
  sandbox: CommandSandbox;
  tty: boolean;
  guarded?: boolean;
  start: number;
  /** Resolves when the session has ended (leader exited and output settled, or it was stopped). */
  done: Promise<void>;
  markDone: () => void;
  ended: boolean;
  exitCode: number | null;
  signal: string | null;
  /** True while a run/writeStdin call owns the session; concurrent calls are refused. */
  busy: boolean;
  observer?: (chunk: CommandOutputChunk) => void;
  /** Output since the previous call, bounded per stream. */
  buffers: Record<Stream, HeadTailBuffer>;
  decoders: Record<Stream, TextDecoder>;
  tailDecoders: Record<Stream, TextDecoder>;
  capture?: CommandOutputCapture;
  snapshots?: Record<Stream, HeadTailBuffer>;
  recentLogs?: RecentCommandLogs;
  verificationTask?: RunningVerificationTask;
  orphanWarning?: string;
  yielded?: boolean;
  budgets: Record<Stream, number>;
  streamed: Record<Stream, number>;
  outputClosed: boolean;
  exitObserved?: boolean;
  spawnFailed?: boolean;
  /** The process did not end within STOP_TIMEOUT_MS after SIGKILL. */
  unconfirmed?: boolean;
  stop?: 'cancelled' | 'timeout' | 'signalled';
  lease?: ReturnType<typeof setTimeout>;
  releaseAbort?: () => void;
  background?: boolean;
  /** True while writeStdin owns the session and will return any terminal outcome inline. */
  consumingForeground?: boolean;
  yieldForeground?: () => void;
  taskTail: string;
  taskChanged?: () => void;
  pid?: number;
  pipeChild?: ChildProcess;
  ptyChild?: ReturnType<typeof Bun.spawn> | WindowsConPtyProcess;
  probe?: TerminalProbeControl;
}

export const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export function createSession(request: CommandRequest, sandbox: CommandSandbox): NativeSession {
  const tty = request.tty === true;
  // A PTY merges stdout and stderr, so it gets the whole budget.
  const stdoutBudget = tty ? request.maxOutputBytes : Math.max(1, Math.ceil(request.maxOutputBytes / 2));
  const stderrBudget = Math.max(1, Math.floor(request.maxOutputBytes / 2));
  let markDone!: () => void;
  const done = new Promise<void>(resolve => {
    markDone = resolve;
  });
  return {
    id: randomUUID(),
    request,
    sandbox,
    tty,
    start: Date.now(),
    done,
    markDone,
    ended: false,
    exitCode: null,
    signal: null,
    busy: true,
    taskTail: '',
    observer: request.onOutput,
    budgets: {stdout: stdoutBudget, stderr: stderrBudget},
    buffers: {stdout: new HeadTailBuffer(stdoutBudget), stderr: new HeadTailBuffer(stderrBudget)},
    decoders: {
      stdout: new TextDecoder('utf-8', {fatal: false}),
      stderr: new TextDecoder('utf-8', {fatal: false}),
    },
    tailDecoders: {
      stdout: new TextDecoder('utf-8', {fatal: false}),
      stderr: new TextDecoder('utf-8', {fatal: false}),
    },
    capture: request.captureOutput ? new CommandOutputCapture() : undefined,
    snapshots: request.verificationRunMarker
      ? {stdout: new HeadTailBuffer(STREAM_SNAPSHOT_BYTES), stderr: new HeadTailBuffer(STREAM_SNAPSHOT_BYTES)}
      : undefined,
    streamed: {stdout: 0, stderr: 0},
    outputClosed: false,
  };
}

/** Keep bounded output for the result and stream a bounded prefix live to the observer. */
export function recordOutput(session: NativeSession, stream: Stream, bytes: Buffer): void {
  session.buffers[stream].push(bytes);
  session.capture?.push(bytes, stream);
  session.snapshots?.[stream].push(bytes);
  (session.recentLogs ??= new RecentCommandLogs()).push(bytes);
  const tailText = session.tailDecoders[stream].decode(bytes.subarray(Math.max(0, bytes.length - 8192)), {
    stream: true,
  });
  if (tailText) {
    session.taskTail = (session.taskTail + tailText).slice(-8192);
  }
  session.taskChanged?.();
  const limit = session.tty ? session.request.maxOutputBytes : session.budgets.stderr;
  if (session.streamed[stream] >= limit) return;

  const remaining = limit - session.streamed[stream];
  const truncated = bytes.length > remaining;
  const text = session.decoders[stream].decode(truncated ? bytes.subarray(0, remaining) : bytes, {
    stream: !truncated,
  });
  session.streamed[stream] += bytes.length;
  if (text) {
    try {
      session.observer?.({stream, text});
    } catch {
      session.observer = undefined;
    }
  }
}

/** Codex: each call reports only the output produced since the previous call on this session. */
export function resetOutputWindow(session: NativeSession): void {
  session.buffers = {
    stdout: new HeadTailBuffer(session.budgets.stdout),
    stderr: new HeadTailBuffer(session.budgets.stderr),
  };
  if (session.capture) session.capture = session.ended ? undefined : new CommandOutputCapture();
  session.streamed = {stdout: 0, stderr: 0};
}

/** Output held open by a descendant must not hold the result forever. */
export function onLeaderExit(session: NativeSession, code: number | null, signal: string | null): void {
  if (session.exitObserved) return;
  // Complete requested group cleanup at the owned leader's first exit notification. Otherwise
  // EOF can finish the session and cancel escalation while a TERM-ignoring child remains alive.
  // Never retry a saved group ID after recording this observation (macOS still permits setsid escapes).
  if (session.stop) signalGroup(session, 'SIGKILL');
  session.exitObserved = true;
  session.exitCode = code;
  session.signal = signal;
  if (session.outputClosed) finishSession(session);
  else setTimeout(() => finishSession(session), OUTPUT_DRAIN_MS);
}

export function finishSession(session: NativeSession): void {
  if (session.ended) return;
  for (const stream of ['stdout', 'stderr'] as const) {
    const tailFlushed = session.tailDecoders[stream].decode();
    if (tailFlushed) {
      session.taskTail = (session.taskTail + tailFlushed).slice(-8192);
    }
    const limit = session.tty ? session.request.maxOutputBytes : session.budgets.stderr;
    const flushed = session.decoders[stream].decode();
    if (flushed && session.streamed[stream] < limit) {
      try {
        session.observer?.({stream, text: flushed});
      } catch {
        session.observer = undefined;
      }
    }
  }
  session.ended = true;
  clearTimeout(session.lease);
  try {
    const terminal = session.ptyChild?.terminal;
    if (terminal && !terminal.closed) terminal.close();
  } catch {
    /* already closed */
  }
  try {
    if (session.pipeChild?.stdin && !session.pipeChild.stdin.destroyed) {
      session.pipeChild.stdin.destroy();
    }
  } catch {
    /* already closed */
  }
  if (session.request.verificationRunMarker && session.exitObserved && !session.spawnFailed) {
    void checkVerificationDescendants(session).finally(session.markDone);
  } else session.markDone();
}

function processGroupPresent(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function checkVerificationDescendants(session: NativeSession): Promise<void> {
  const {pid} = session;
  // Only observe the original process group. Never signal a saved group after leader exit.
  if (pid && process.platform !== 'win32' && processGroupPresent(pid)) {
    if (session.stop) await sleep(50);
    if (processGroupPresent(pid)) {
      session.orphanWarning = 'The command process group was still present after the leader exited.';
      return;
    }
  }
  if (!session.tty && !session.outputClosed)
    session.orphanWarning = 'Output pipes remained open after the leader exited. A descendant may still be running.';
}

export function outcomeKind(session: NativeSession): CommandOutcome['kind'] {
  if (!session.ended) return 'running';
  if (session.spawnFailed) return 'spawn-failed';
  if (session.unconfirmed) return 'unconfirmed';
  if (session.stop === 'timeout') return 'timeout';
  // A model-requested SIGTERM is a normal, completed request: report how the process ended.
  if (session.stop === 'signalled') return 'exited';
  if (session.stop === 'cancelled') return 'cancelled';
  return 'exited';
}

export function signalGroup(session: NativeSession, signal: NodeJS.Signals): void {
  if (session.exitObserved || session.spawnFailed) return;
  if (process.platform === 'win32') {
    if (session.ptyChild) {
      try {
        session.ptyChild.kill(signal);
        return;
      } catch {
        /* fall through to taskkill */
      }
    }
    if (session.pid) {
      try {
        spawnSync('taskkill', ['/T', '/F', '/PID', String(session.pid)], {stdio: 'ignore', windowsHide: true});
        return;
      } catch {
        /* fall through to direct child kill */
      }
    }
    try {
      session.pipeChild?.kill();
      session.ptyChild?.kill();
    } catch {
      /* already gone */
    }
    return;
  }
  try {
    if (session.pid) process.kill(-session.pid, signal);
  } catch {
    try {
      session.pipeChild?.kill(signal);
      session.ptyChild?.kill(signal);
    } catch {
      /* already gone */
    }
  }
}

export function interruptForeground(session: NativeSession): void {
  if (session.tty) {
    session.ptyChild?.terminal?.write('\u0003');
    return;
  }
  if (process.platform === 'win32') {
    signalGroup(session, 'SIGINT');
    return;
  }
  try {
    process.kill(-session.pid!, 'SIGINT');
  } catch {
    /* already gone */
  }
}

export function sendInput(session: NativeSession, chars: string): void {
  if (session.tty) session.ptyChild?.terminal?.write(chars);
  else session.pipeChild?.stdin?.write(chars);
}
