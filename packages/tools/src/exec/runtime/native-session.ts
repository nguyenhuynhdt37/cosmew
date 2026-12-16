import type {CommandOutcome, CommandOutputChunk, CommandRequest, CommandSandbox} from '@cosmew/contracts';
import {spawnSync, type ChildProcess} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {CommandOutputCapture, HeadTailBuffer} from '../output';
import type {WindowsConPtyProcess} from './windows-conpty';

export const NATIVE_LIMITS = {
  minLeaseMs: 1000,
  maxLeaseMs: 1_800_000,
  maxSessions: 16,
  maxStdinChars: 8000,
} as const;

/** Sau khi leader thoát, chờ tối đa khoảng thời gian này cho các pipe còn bị tiến trình con giữ mở. */
export const OUTPUT_DRAIN_MS = 1000;
/** Đầu PTY master vẫn tiếp tục trả thêm output trong chốc lát sau khi leader thoát. */
export const PTY_DRAIN_MS = 100;
/** Gửi SIGTERM trước, rồi gửi SIGKILL sau khoảng thời gian ân hạn này. */
export const KILL_GRACE_MS = 2000;
/** Ngừng chờ tiến trình đã dừng sau thời gian này và báo kết quả là chưa xác nhận. */
export const STOP_TIMEOUT_MS = 4000;

export type Stream = 'stdout' | 'stderr';
const RECENT_LOG_BYTES = 8 * 1024;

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
  /** Hoàn tất khi session đã kết thúc (leader đã thoát và output đã ổn định, hoặc session đã bị dừng). */
  done: Promise<void>;
  markDone: () => void;
  ended: boolean;
  exitCode: number | null;
  signal: string | null;
  /** Đúng khi một lần gọi run/writeStdin đang giữ session; các lần gọi đồng thời sẽ bị từ chối. */
  busy: boolean;
  observer?: (chunk: CommandOutputChunk) => void;
  /** Output kể từ lần gọi trước, có giới hạn riêng cho từng stream. */
  buffers: Record<Stream, HeadTailBuffer>;
  decoders: Record<Stream, TextDecoder>;
  tailDecoders: Record<Stream, TextDecoder>;
  capture?: CommandOutputCapture;
  recentLogs?: RecentCommandLogs;
  yielded?: boolean;
  budgets: Record<Stream, number>;
  streamed: Record<Stream, number>;
  outputClosed: boolean;
  exitObserved?: boolean;
  spawnFailed?: boolean;
  /** Tiến trình không kết thúc trong vòng STOP_TIMEOUT_MS sau khi gửi SIGKILL. */
  unconfirmed?: boolean;
  stop?: 'cancelled' | 'timeout' | 'signalled';
  lease?: ReturnType<typeof setTimeout>;
  releaseAbort?: () => void;
  background?: boolean;
  /** Đúng khi writeStdin đang giữ session và sẽ trả trực tiếp mọi kết quả kết thúc. */
  consumingForeground?: boolean;
  yieldForeground?: () => void;
  taskTail: string;
  taskChanged?: () => void;
  pid?: number;
  pipeChild?: ChildProcess;
  ptyChild?: ReturnType<typeof Bun.spawn> | WindowsConPtyProcess;
}

export const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export function createSession(request: CommandRequest, sandbox: CommandSandbox): NativeSession {
  const tty = request.tty === true;
  // PTY gộp cả stdout và stderr, nên được hưởng toàn bộ hạn mức.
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
    streamed: {stdout: 0, stderr: 0},
    outputClosed: false,
  };
}

function appendTaskTail(current: string, text: string): string {
  const combined = current + text;
  if (combined.length <= 8192) return combined;
  const sliced = combined.slice(-8192);
  return /^[\uDC00-\uDFFF]/.test(sliced) ? sliced.slice(1) : sliced;
}

/** Giữ output có giới hạn cho kết quả và stream trực tiếp phần tiền tố có giới hạn tới observer. */
export function recordOutput(session: NativeSession, stream: Stream, bytes: Buffer): void {
  session.buffers[stream].push(bytes);
  session.capture?.push(bytes, stream);
  (session.recentLogs ??= new RecentCommandLogs()).push(bytes);
  let tailStart = Math.max(0, bytes.length - 8192);
  if (tailStart > 0) {
    // Việc bỏ qua các byte đầu trong chunk này làm mất hiệu lực chuỗi đa byte chưa hoàn chỉnh đã đệm trước đó.
    session.tailDecoders[stream] = new TextDecoder('utf-8', {fatal: false});
    while (tailStart < bytes.length && (bytes[tailStart]! & 0xc0) === 0x80) tailStart++;
  }
  const tailText = session.tailDecoders[stream].decode(bytes.subarray(tailStart), {
    stream: true,
  });
  if (tailText) {
    session.taskTail = appendTaskTail(session.taskTail, tailText);
  }
  session.taskChanged?.();
  const limit = session.tty ? session.request.maxOutputBytes : session.budgets[stream];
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

/** Codex: mỗi lần gọi chỉ báo cáo phần output sinh ra kể từ lần gọi trước trên session này. */
export function resetOutputWindow(session: NativeSession): void {
  session.buffers = {
    stdout: new HeadTailBuffer(session.budgets.stdout),
    stderr: new HeadTailBuffer(session.budgets.stderr),
  };
  if (session.capture) session.capture = session.ended ? undefined : new CommandOutputCapture();
  session.streamed = {stdout: 0, stderr: 0};
}

/** Output bị tiến trình con giữ mở không được giữ chân kết quả vô hạn. */
export function onLeaderExit(session: NativeSession, code: number | null, signal: string | null): void {
  if (session.exitObserved) return;
  // Hoàn tất dọn dẹp nhóm theo yêu cầu ngay khi nhận thông báo thoát đầu tiên của leader sở hữu. Nếu không,
  // EOF có thể kết thúc session và hủy nâng cấp tín hiệu trong khi tiến trình con phớt lờ TERM vẫn sống.
  // Không bao giờ thử lại group ID đã lưu sau khi ghi nhận trạng thái này (macOS vẫn cho phép thoát bằng setsid).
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
      session.taskTail = appendTaskTail(session.taskTail, tailFlushed);
    }
    const limit = session.tty ? session.request.maxOutputBytes : session.budgets[stream];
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
    /* đã đóng */
  }
  try {
    if (session.pipeChild?.stdin && !session.pipeChild.stdin.destroyed) {
      session.pipeChild.stdin.destroy();
    }
  } catch {
    /* đã đóng */
  }
  session.markDone();
}

export function outcomeKind(session: NativeSession): CommandOutcome['kind'] {
  if (!session.ended) return 'running';
  if (session.spawnFailed) return 'spawn-failed';
  if (session.unconfirmed) return 'unconfirmed';
  if (session.stop === 'timeout') return 'timeout';
  // SIGTERM do model yêu cầu là yêu cầu bình thường đã hoàn tất: báo cáo cách tiến trình kết thúc.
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
        /* chuyển tiếp xuống taskkill */
      }
    }
    if (session.pid) {
      try {
        spawnSync('taskkill', ['/T', '/F', '/PID', String(session.pid)], {stdio: 'ignore', windowsHide: true});
        return;
      } catch {
        /* chuyển tiếp xuống diệt trực tiếp tiến trình con */
      }
    }
    try {
      session.pipeChild?.kill();
      session.ptyChild?.kill();
    } catch {
      /* đã kết thúc */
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
      /* đã kết thúc */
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
    /* đã kết thúc */
  }
}

export function sendInput(session: NativeSession, chars: string): void {
  if (session.tty) session.ptyChild?.terminal?.write(chars);
  else session.pipeChild?.stdin?.write(chars);
}

/** Thu hồi các session nền đã kết thúc khi cần thêm chỗ trống mà không làm mất output trực tiếp. */
export function reclaimCompletedSessionSlots(sessions: Map<string, NativeSession>): void {
  if (sessions.size < NATIVE_LIMITS.maxSessions) return;
  for (const [id, session] of sessions) {
    if (sessions.size < NATIVE_LIMITS.maxSessions) break;
    if (session.background && session.ended && !session.busy) sessions.delete(id);
  }
}
