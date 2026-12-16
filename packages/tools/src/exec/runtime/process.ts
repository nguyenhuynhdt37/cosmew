import {spawn} from 'node:child_process';
import type {CommandLifecycle} from '@cosmew/contracts';
import {HeadTailBuffer, type CommandOutputCapture} from '../output';

/** Chỉ ghi nhận trạng thái của một leader sở hữu, không đảm bảo mọi tiến trình con đã chết. */
export interface ProcessOutcome {
  kind: 'exited' | 'timeout' | 'cancelled' | 'spawn-failed' | 'oversized';
  exitCode: number | null;
  signal: string | null;
  output: HeadTailBuffer;
  durationMs: number;
  lifecycle: CommandLifecycle;
  stdout?: Buffer;
}
export interface ProcessSpec {
  argv: [string, ...string[]];
  cwd: string;
  /** Môi trường đầy đủ; không kế thừa biến nào từ tiến trình cha. */
  env: Record<string, string>;
  timeoutMs: number;
  maxOutputBytes: number;
  capture?: CommandOutputCapture;
  /** Dẫn byte qua bộ lọc có giới hạn, tách biệt với stderr và không giải mã. */
  filterInput?: string;
}

/**
 * Gửi tín hiệu theo nỗ lực tối đa chỉ giới hạn ở nhóm ban đầu trước khi ghi nhận leader thoát.
 * Không liệt kê bằng ps, không thử lại PID đã lưu sau khi thoát, và không cam kết cô lập con tách rời.
 * Node chuyển giao thông báo thoát của tiến trình con trên cùng luồng JS với các bước kiểm tra/tín hiệu này.
 */
export function runProcess(spec: ProcessSpec, signal?: AbortSignal): Promise<ProcessOutcome> {
  if (!Number.isSafeInteger(spec.timeoutMs) || spec.timeoutMs < 1 || spec.timeoutMs > 120000)
    throw new RangeError('Invalid process timeout');
  const started = performance.now();
  const output = new HeadTailBuffer(spec.filterInput === undefined ? spec.maxOutputBytes : 1);
  const absent = (kind: 'cancelled' | 'spawn-failed'): ProcessOutcome => ({
    kind,
    exitCode: null,
    signal: null,
    output,
    durationMs: Math.round(performance.now() - started),
    lifecycle: {leader: 'not-started', stopRequested: false, output: 'closed', descendants: 'not-started'},
  });
  if (signal?.aborted) return Promise.resolve(absent('cancelled'));
  return new Promise(resolvePromise => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(spec.argv[0], spec.argv.slice(1), {
        cwd: spec.cwd,
        env: spec.env,
        detached: true,
        stdio: [spec.filterInput === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      });
    } catch {
      resolvePromise(absent('spawn-failed'));
      return;
    }
    let settled = false,
      stopRequested = false;
    let reason: 'timeout' | 'cancelled' | 'oversized' | null = null;
    const stdout: Buffer[] = [];
    let filterBytes = 0;
    let exit: {code: number | null; signal: string | null} | null = null;
    let drain: ReturnType<typeof setTimeout> | undefined;
    let stopDeadline: ReturnType<typeof setTimeout> | undefined;
    const requestStop = () => {
      // Trạng thái thoát đã ghi nhận sẽ chặn các tín hiệu đến muộn. Đây không phải định danh ổn định ở nhân
      // hay handle cho tiến trình con; không gửi tín hiệu tới ID số đã lưu sau khi ghi nhận thoát.
      if (!child.pid || exit || child.exitCode !== null || child.signalCode !== null) return;
      stopRequested = true;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        /* không gửi được; không suy diễn là thành công */
      }
      try {
        child.kill('SIGKILL');
      } catch {
        /* không gửi được; chờ ghi nhận thoát thực tế */
      }
    };
    const finish = (kind: ProcessOutcome['kind'], outputClosed: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      clearTimeout(drain);
      clearTimeout(stopDeadline);
      signal?.removeEventListener('abort', onAbort);
      child.stdout?.removeAllListeners('data');
      child.stderr?.removeAllListeners('data');
      child.stdout?.destroy();
      child.stderr?.destroy();
      child.stdin?.destroy();
      // Tín hiệu gửi lỗi không được làm quá trình tắt ứng dụng cục bộ chờ vô hạn. Gọi unref là
      // giải phóng tài nguyên, không phải kết thúc tiến trình. Trạng thái không rõ được mang theo trong kết quả.
      if (!exit) child.unref();
      resolvePromise({
        kind,
        exitCode: exit?.code ?? null,
        signal: exit?.signal ?? null,
        output,
        ...(spec.filterInput !== undefined && !reason && outputClosed ? {stdout: Buffer.concat(stdout)} : {}),
        durationMs: Math.round(performance.now() - started),
        lifecycle: {
          leader: child.pid ? (exit ? 'exited' : 'unconfirmed') : 'not-started',
          stopRequested,
          output: outputClosed ? 'closed' : 'cut-off',
          descendants: child.pid ? 'unconfirmed' : 'not-started',
        },
      });
    };
    const stop = (why: NonNullable<typeof reason>) => {
      if (settled || reason) return;
      reason = why;
      requestStop();
      stopDeadline = setTimeout(() => finish(why, false), 1000);
    };
    const onAbort = () => stop('cancelled');
    const timeout = setTimeout(() => stop('timeout'), spec.timeoutMs);
    const record = (chunk: Buffer, stream: 'stdout' | 'stderr') => {
      if (spec.filterInput !== undefined) {
        if (reason) return;
        filterBytes += chunk.length;
        if (filterBytes > spec.maxOutputBytes) stop('oversized');
        else if (stream === 'stdout') stdout.push(chunk);
        return;
      }
      output.push(chunk);
      spec.capture?.push(chunk, stream);
    };
    child.stdout!.on('data', (chunk: Buffer) => record(chunk, 'stdout'));
    child.stderr!.on('data', (chunk: Buffer) => record(chunk, 'stderr'));
    child.once('error', () => {
      if (!child.pid) finish('spawn-failed', true);
      // Lỗi khi gửi tín hiệu tới tiến trình con đang tồn tại không phải lỗi spawn hay trạng thái thoát đã ghi nhận.
    });
    child.once('exit', (code, sig) => {
      exit = {code, signal: sig};
      if (settled) return;
      clearTimeout(timeout);
      // Việc leader thoát và EOF của pipe là độc lập. Tiến trình ghi nền có thể giữ pipe mở.
      drain = setTimeout(() => finish(reason ?? 'exited', false), 250);
    });
    child.once('close', (code, sig) => {
      if (!exit && child.pid) exit = {code, signal: sig};
      finish(reason ?? (child.pid ? 'exited' : 'spawn-failed'), true);
    });
    signal?.addEventListener('abort', onAbort, {once: true});
    if (signal?.aborted) onAbort();
    if (child.stdin) {
      child.stdin.on('error', () => {});
      if (!signal?.aborted) child.stdin.end(spec.filterInput);
    }
  });
}

/** Quản lý quyền sở hữu cục bộ, hủy bỏ và giải phóng tài nguyên có giới hạn; KHÔNG phải ranh giới vòng đời của OS. */
export class ProcessSupervisor {
  private closed = false;
  private readonly active = new Set<{abort: AbortController; done: Promise<ProcessOutcome>}>();
  get activeCount(): number {
    return this.active.size;
  }
  run(spec: ProcessSpec, signal?: AbortSignal): Promise<ProcessOutcome> {
    const abort = new AbortController();
    const forward = () => abort.abort();
    if (this.closed || signal?.aborted) abort.abort();
    signal?.addEventListener('abort', forward, {once: true});
    let done: Promise<ProcessOutcome>;
    try {
      done = runProcess(spec, abort.signal);
    } catch (error) {
      signal?.removeEventListener('abort', forward);
      throw error;
    }
    const entry = {abort, done};
    this.active.add(entry);
    return done.finally(() => {
      signal?.removeEventListener('abort', forward);
      this.active.delete(entry);
    });
  }
  async shutdown(): Promise<void> {
    this.closed = true;
    const runs = [...this.active];
    for (const run of runs) run.abort.abort();
    await Promise.allSettled(runs.map(run => run.done));
  }
}
