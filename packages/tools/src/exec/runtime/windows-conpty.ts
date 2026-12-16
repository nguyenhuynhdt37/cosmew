// Trình quản lý session pseudoconsole Windows gốc (ConPTY), ADR 0153. Thuần `bun:ffi` tới System32\kernel32.dll:
// không PowerShell, không binary phụ trợ và không native addon bên thứ ba.
import {
  canLoadWindowsConPty,
  encodeWindowsEnvBlock,
  isWindowsConPtyAvailable,
  packCoord,
  quoteWindowsArgv,
  readWindowsProcessInformation,
  WINDOWS_CONPTY_LAYOUT,
  WindowsConPtyError,
  windowsJobLimitInformation,
  windowsSecurityAttributes,
  windowsStartupInfoEx,
  type Kernel,
  type WindowsConPtyOptions,
  type WindowsConPtyProcess,
  type WindowsConPtyTerminal,
  type WindowsProcessInformation,
} from './conpty-ffi';
import {ConPtyResources, openConPtySession, signalName, WAIT_OBJECT_0} from './conpty-resources';

export {
  canLoadWindowsConPty,
  encodeWindowsEnvBlock,
  isWindowsConPtyAvailable,
  packCoord,
  quoteWindowsArgv,
  readWindowsProcessInformation,
  WINDOWS_CONPTY_LAYOUT,
  WindowsConPtyError,
  windowsJobLimitInformation,
  windowsSecurityAttributes,
  windowsStartupInfoEx,
  type WindowsConPtyOptions,
  type WindowsConPtyProcess,
  type WindowsConPtyTerminal,
  type WindowsProcessInformation,
};

const ERROR_BROKEN_PIPE = 109;
const ERROR_NO_DATA = 232;
const ERROR_PIPE_NOT_CONNECTED = 233;
const READ_CHUNK_BYTES = 64 * 1024;
const MAX_READS_PER_TICK = 16;
const WRITE_CHUNK_BYTES = 4096;
const ACTIVE_POLL_MS = 4;
const IDLE_POLL_MS = 16;
const ACTIVE_WINDOW_MS = 100;
const EXIT_QUIET_MS = 24;
const EXIT_DRAIN_MAX_MS = 250;

export function spawnWindowsConPty(argv: string[], options: WindowsConPtyOptions): WindowsConPtyProcess {
  const {kernel, resources, pid, nonBlockingInput} = openConPtySession(argv, options);
  return new ConPtyProcess(kernel, resources, pid, options.onData, nonBlockingInput);
}

class ConPtyProcess implements WindowsConPtyProcess {
  readonly exited: Promise<number>;
  readonly terminal: WindowsConPtyTerminal;
  private resolveExit: (code: number) => void = () => {};
  private code: number | null = null;
  private signal: string | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pending: Uint8Array[] = [];
  private terminalClosed = false;
  private outputEnded = false;
  private finished = false;
  private exitSeenAt: number | undefined;
  private lastActivity = performance.now();
  // Các tham số đầu ra thuộc sở hữu đối tượng này, nên FFI không bao giờ ghi vào vùng tạm đã bị thu gom.
  private readonly count = new Uint32Array(1);
  private readonly available = new Uint32Array(1);

  constructor(
    private readonly kernel: Kernel,
    private readonly resources: ConPtyResources,
    readonly pid: number,
    private readonly onData: (chunk: Uint8Array) => void,
    private readonly nonBlockingInput: boolean,
  ) {
    this.exited = new Promise<number>(resolve => (this.resolveExit = resolve));
    const isClosed = () => this.terminalClosed;
    this.terminal = {
      get closed() {
        return isClosed();
      },
      write: data => this.write(data),
      resize: (cols, rows) => this.resize(cols, rows),
      close: () => this.closeByUser(),
    };
    this.schedule(0);
  }

  get exitCode(): number | null {
    return this.code;
  }

  get signalCode(): string | null {
    return this.signal;
  }

  kill(signal?: string | number): void {
    if (this.finished) return;
    if (this.exitSeenAt === undefined && this.resources.running()) this.signal = signalName(signal);
    // Đóng job trước để leader không thể khởi chạy tiến trình con trong lúc đang bị chấm dứt.
    if (this.resources.job !== 0n) this.kernel.TerminateJobObject(this.resources.job, 1);
    if (this.resources.running()) this.kernel.TerminateProcess(this.resources.process, 1);
    this.drain();
    this.closeTerminal();
    this.schedule(0);
  }

  private resize(cols: number, rows: number): void {
    if (this.terminalClosed || this.resources.console === 0n) return;
    this.kernel.ResizePseudoConsole(this.resources.console, packCoord(cols, rows));
  }

  private closeByUser(): void {
    if (this.terminalClosed) return;
    this.drain();
    // ClosePseudoConsole gửi CTRL_CLOSE_EVENT và chấm dứt các client gắn kèm; vòng đọc sau đó
    // ghi nhận thoát và giải phóng các handle còn lại.
    this.closeTerminal();
    this.schedule(0);
  }

  private write(data: string | Uint8Array): number {
    if (this.terminalClosed) return 0;
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
    if (!bytes.length) return 0;
    // Sao chép: bên gọi có thể tái dùng buffer trước khi phần dư trong hàng đợi được đẩy hết.
    this.pending.push(new Uint8Array(bytes));
    this.lastActivity = performance.now();
    this.flushInput();
    this.schedule(ACTIVE_POLL_MS);
    return bytes.length;
  }

  private flushInput(): void {
    while (this.pending.length && this.resources.inputWrite !== 0n) {
      const chunk = this.pending[0]!;
      const size = Math.min(chunk.length, WRITE_CHUNK_BYTES);
      if (!this.kernel.WriteFile(this.resources.inputWrite, chunk, size, this.count, null)) {
        const error = this.kernel.GetLastError();
        // Pseudoconsole đã đóng đầu input: sẽ không còn gì đọc phần còn lại.
        if (error === ERROR_NO_DATA || error === ERROR_BROKEN_PIPE || error === ERROR_PIPE_NOT_CONNECTED) {
          this.pending = [];
          this.resources.close('inputWrite');
        }
        return;
      }
      const written = this.count[0]!;
      if (written === 0) return; // Pipe không chặn đã đầy: thử lại ở tick kế tiếp.
      if (written >= chunk.length) this.pending.shift();
      else this.pending[0] = chunk.subarray(written);
      // Chỉ ghi an toàn vào input pipe dạng chặn khi output của ConPTY vẫn đang được xả.
      if (!this.nonBlockingInput) this.drain();
    }
  }

  /** Chỉ đọc lượng dữ liệu PeekNamedPipe báo sẵn có để ReadFile không bao giờ chặn event loop. */
  private drain(): number {
    let total = 0;
    for (let reads = 0; reads < MAX_READS_PER_TICK && this.resources.outputRead !== 0n; reads++) {
      const handle = this.resources.outputRead;
      if (!this.kernel.PeekNamedPipe(handle, null, 0, null, this.available, null)) {
        // ERROR_BROKEN_PIPE / ERROR_PIPE_NOT_CONNECTED kết thúc stream. Mọi lỗi khác xử lý tương tự
        // để vòng đọc không bao giờ lặp vô hạn trên handle hỏng.
        this.endOutput();
        break;
      }
      const available = this.available[0]!;
      if (available === 0) break;
      const chunk = new Uint8Array(Math.min(available, READ_CHUNK_BYTES));
      if (!this.kernel.ReadFile(handle, chunk, chunk.length, this.count, null)) {
        this.endOutput();
        break;
      }
      const read = this.count[0]!;
      if (read === 0) break;
      total += read;
      try {
        this.onData(chunk.subarray(0, read));
      } catch {
        // Lỗi từ consumer không được làm treo vòng đời tiến trình hay rò rỉ native handle.
      }
    }
    if (total) this.lastActivity = performance.now();
    return total;
  }

  private endOutput(): void {
    this.outputEnded = true;
    this.resources.close('outputRead');
  }

  private closeTerminal(): void {
    if (this.terminalClosed) return;
    this.terminalClosed = true;
    this.pending = [];
    this.outputEnded = true;
    this.resources.closeConsole();
  }

  private schedule(delay: number): void {
    if (this.finished) return;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.tick(), delay);
  }

  private tick(): void {
    this.timer = undefined;
    if (this.finished) return;
    const received = this.drain();
    this.flushInput();
    const now = performance.now();
    // Chờ 0 ms là dò thoát không chặn. WAIT_FAILED được tính là đã thoát để vòng đọc luôn kết thúc.
    if (this.exitSeenAt === undefined && !this.resources.running()) this.exitSeenAt = now;
    if (this.exitSeenAt !== undefined) {
      const elapsed = now - this.exitSeenAt;
      // ConPTY giữ output pipe mở sau khi client thoát: rút hết đến khi im hẳn rồi mới đóng.
      const quiet = received === 0 && elapsed >= EXIT_QUIET_MS;
      if (this.outputEnded || quiet || elapsed >= EXIT_DRAIN_MAX_MS) return this.finish();
    }
    const active = received > 0 || now - this.lastActivity < ACTIVE_WINDOW_MS || this.exitSeenAt !== undefined;
    this.schedule(active ? ACTIVE_POLL_MS : IDLE_POLL_MS);
  }

  private finish(): void {
    if (this.finished) return;
    this.finished = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    let code = -1;
    try {
      this.closeTerminal();
      const status = new Uint32Array(1);
      const handle = this.resources.process;
      const signaled = this.kernel.WaitForSingleObject(handle, 0) === WAIT_OBJECT_0;
      if (signaled && this.kernel.GetExitCodeProcess(handle, status)) code = status[0]!;
    } finally {
      this.resources.release();
      this.code = code;
      this.resolveExit(code);
    }
  }
}
