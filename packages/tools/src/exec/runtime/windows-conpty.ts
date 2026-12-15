// Native Windows pseudoconsole (ConPTY) session manager, ADR 0153. Pure `bun:ffi` to System32\kernel32.dll:
// no PowerShell, no helper binaries and no third-party native addons.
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
  // Out-parameters owned by this object, so FFI never writes into a collected temporary.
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
    // The job first, so the leader cannot start a descendant while it is being terminated.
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
    // ClosePseudoConsole sends CTRL_CLOSE_EVENT and terminates the attached clients; the pump then
    // observes the exit and releases the remaining handles.
    this.closeTerminal();
    this.schedule(0);
  }

  private write(data: string | Uint8Array): number {
    if (this.terminalClosed) return 0;
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
    if (!bytes.length) return 0;
    // Copy: the caller may reuse its buffer before a queued remainder is flushed.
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
        // The pseudoconsole closed its input side: nothing will ever read the rest.
        if (error === ERROR_NO_DATA || error === ERROR_BROKEN_PIPE || error === ERROR_PIPE_NOT_CONNECTED) {
          this.pending = [];
          this.resources.close('inputWrite');
        }
        return;
      }
      const written = this.count[0]!;
      if (written === 0) return; // The non-blocking pipe is full: retry on the next tick.
      if (written >= chunk.length) this.pending.shift();
      else this.pending[0] = chunk.subarray(written);
      // A blocking input pipe is only written safely while ConPTY's output keeps moving.
      if (!this.nonBlockingInput) this.drain();
    }
  }

  /** Reads only what PeekNamedPipe reports available, so ReadFile never blocks the event loop. */
  private drain(): number {
    let total = 0;
    for (let reads = 0; reads < MAX_READS_PER_TICK && this.resources.outputRead !== 0n; reads++) {
      const handle = this.resources.outputRead;
      if (!this.kernel.PeekNamedPipe(handle, null, 0, null, this.available, null)) {
        // ERROR_BROKEN_PIPE / ERROR_PIPE_NOT_CONNECTED end the stream. Any other failure is treated the
        // same, so the pump can never spin on a broken handle.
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
        // A consumer error must not wedge the process lifecycle or leak native handles.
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
    // A 0 ms wait is a non-blocking exit poll. WAIT_FAILED counts as exited so the pump always ends.
    if (this.exitSeenAt === undefined && !this.resources.running()) this.exitSeenAt = now;
    if (this.exitSeenAt !== undefined) {
      const elapsed = now - this.exitSeenAt;
      // ConPTY keeps its output pipe open after the client exits: drain until quiet, then close.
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
