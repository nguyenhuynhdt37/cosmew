// Native Windows pseudoconsole (ConPTY) backend, ADR 0153. Pure `bun:ffi` to System32\kernel32.dll:
// no PowerShell, no helper binaries and no third-party native addons.
import {dlopen, ptr} from 'bun:ffi';
import {existsSync} from 'node:fs';
import {constants} from 'node:os';
import {win32} from 'node:path';

export interface WindowsConPtyTerminal {
  readonly closed: boolean;
  write(data: string | Uint8Array): number;
  resize(cols: number, rows: number): void;
  close(): void;
}

export interface WindowsConPtyProcess {
  readonly pid: number;
  readonly exitCode: number | null;
  readonly signalCode: string | null;
  readonly exited: Promise<number>;
  readonly terminal: WindowsConPtyTerminal;
  kill(signal?: string | number): void;
}

export interface WindowsConPtyOptions {
  cwd: string;
  env: Record<string, string>;
  cols: number;
  rows: number;
  onData: (chunk: Uint8Array) => void;
}

export class WindowsConPtyError extends Error {
  constructor(
    message: string,
    readonly win32Error?: number,
  ) {
    super(win32Error === undefined ? message : `${message} (Win32 error ${win32Error})`);
    this.name = 'WindowsConPtyError';
  }
}

type WindowsArch = 'x64' | 'arm64';

// Windows x64 and arm64 are both LLP64: pointers, HANDLE, SIZE_T and HPCON are 8 bytes aligned to 8.
const LLP64 = {
  pointerSize: 8,
  hpconSize: 8,
  securityAttributes: {size: 24, nLength: 0, lpSecurityDescriptor: 8, bInheritHandle: 16},
  startupInfo: {
    size: 104,
    cb: 0,
    lpReserved: 8,
    lpDesktop: 16,
    lpTitle: 24,
    dwX: 32,
    dwY: 36,
    dwXSize: 40,
    dwYSize: 44,
    dwXCountChars: 48,
    dwYCountChars: 52,
    dwFillAttribute: 56,
    dwFlags: 60,
    wShowWindow: 64,
    cbReserved2: 66,
    lpReserved2: 72,
    hStdInput: 80,
    hStdOutput: 88,
    hStdError: 96,
  },
  startupInfoEx: {size: 112, startupInfo: 0, lpAttributeList: 104},
  processInformation: {size: 24, hProcess: 0, hThread: 8, dwProcessId: 16, dwThreadId: 20},
  jobBasicLimit: {
    size: 64,
    perProcessUserTimeLimit: 0,
    perJobUserTimeLimit: 8,
    limitFlags: 16,
    minimumWorkingSetSize: 24,
    maximumWorkingSetSize: 32,
    activeProcessLimit: 40,
    affinity: 48,
    priorityClass: 56,
    schedulingClass: 60,
  },
  jobExtendedLimit: {
    size: 144,
    basicLimitInformation: 0,
    ioInfo: 64,
    processMemoryLimit: 112,
    jobMemoryLimit: 120,
    peakProcessMemoryUsed: 128,
    peakJobMemoryUsed: 136,
  },
} as const;

const PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE = 0x00020016n;
const EXTENDED_STARTUPINFO_PRESENT = 0x00080000;
const CREATE_UNICODE_ENVIRONMENT = 0x00000400;
const CREATE_SUSPENDED = 0x00000004;
const STARTF_USESTDHANDLES = 0x00000100;
const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
const JobObjectExtendedLimitInformation = 9;
const CREATE_FLAGS = EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | CREATE_SUSPENDED;

export const WINDOWS_CONPTY_LAYOUT = {
  x64: LLP64,
  arm64: LLP64,
  PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE,
  EXTENDED_STARTUPINFO_PRESENT,
  CREATE_UNICODE_ENVIRONMENT,
  CREATE_SUSPENDED,
  STARTF_USESTDHANDLES,
  JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
  JobObjectExtendedLimitInformation,
} as const;

const COORD_MAX = 32767;
const MAX_COMMAND_LINE = 32767; // Characters, including the terminating NUL.

function coordPart(value: number): number {
  if (Number.isNaN(value)) return 1;
  return Math.min(COORD_MAX, Math.max(1, Math.trunc(value)));
}

/** Win32 `COORD {SHORT X; SHORT Y}` passed by value is one 32-bit register value: X low, Y high. */
export function packCoord(cols: number, rows: number): number {
  return (((coordPart(rows) & 0xffff) << 16) | (coordPart(cols) & 0xffff)) >>> 0;
}

function quoteArgument(arg: string): string {
  if (arg !== '' && !/[ \t\n\v"]/.test(arg)) return arg;
  let quoted = '"';
  let backslashes = 0;
  for (const char of arg) {
    if (char === '\\') {
      backslashes++;
      continue;
    }
    // Backslashes are literal unless they precede a quote: double them, then escape the quote.
    quoted += '\\'.repeat(char === '"' ? backslashes * 2 + 1 : backslashes) + char;
    backslashes = 0;
  }
  // Trailing backslashes precede the closing quote, so they are doubled too.
  return quoted + '\\'.repeat(backslashes * 2) + '"';
}

/**
 * Builds a command line that `CommandLineToArgvW` (and the MSVC runtime) splits back into exactly `argv`.
 * The program name follows the simpler argv[0] rule: no escapes, quotes only toggle, so it cannot hold `"`.
 */
export function quoteWindowsArgv(argv: string[]): string {
  const [program, ...args] = argv;
  if (!program || program.includes('"')) throw new WindowsConPtyError('Invalid program path.');
  if (argv.some(arg => arg.includes('\0'))) throw new WindowsConPtyError('Arguments cannot contain NUL.');
  const head = /[ \t\n\v]/.test(program) ? `"${program}"` : program;
  const line = [head, ...args.map(quoteArgument)].join(' ');
  if (line.length >= MAX_COMMAND_LINE) throw new WindowsConPtyError('The command line is too long.');
  return line;
}

function compareEnvNames(left: string, right: string): number {
  // Windows sorts environment blocks by name, case-insensitively and without regard to locale.
  const a = left.toUpperCase();
  const b = right.toUpperCase();
  return a < b ? -1 : a > b ? 1 : 0;
}

/** UTF-16LE `KEY=VALUE\0...\0\0` block for `CREATE_UNICODE_ENVIRONMENT`. */
export function encodeWindowsEnvBlock(env: Record<string, string>): Uint8Array {
  const entries = Object.entries(env);
  const seen = new Set<string>();
  for (const [name, value] of entries) {
    if (!name || name.includes('=') || name.includes('\0'))
      throw new WindowsConPtyError('Environment names cannot be empty or contain "=" or NUL.');
    if (typeof value !== 'string' || value.includes('\0'))
      throw new WindowsConPtyError('Environment values must be strings without NUL.');
    // Windows names are case-insensitive. Two spellings would make the child's value ambiguous.
    const folded = name.toUpperCase();
    if (seen.has(folded)) throw new WindowsConPtyError('Environment names must be unique ignoring case.');
    seen.add(folded);
  }
  entries.sort(([a], [b]) => compareEnvNames(a, b));
  const text = entries.length ? entries.map(([name, value]) => `${name}=${value}\0`).join('') + '\0' : '\0\0';
  return new Uint8Array(Buffer.from(text, 'utf16le'));
}

function windowsSystemRoot(value: string | undefined): string | undefined {
  const root = value?.replace(/[\\/]+$/, '');
  // A local drive path of ordinary components. Rejects relative, drive-relative, UNC and device paths.
  if (
    !root ||
    !/^[A-Za-z]:[\\/](?:[^\\/:*?"<>|\x00-\x1f]+[\\/])*[^\\/:*?"<>|\x00-\x1f]+$/.test(root) ||
    root
      .split(/[\\/]/)
      .slice(1)
      .some(part => /[ .]$/.test(part))
  )
    return;
  return win32.normalize(root);
}

function kernelPath(systemRoot: string | undefined): string | undefined {
  const root = windowsSystemRoot(systemRoot);
  return root && win32.join(root, 'System32', 'kernel32.dll');
}

function supportedArch(arch: string): arch is WindowsArch {
  return arch === 'x64' || arch === 'arm64';
}

/** Never relies on the DLL search order: only `%SystemRoot%\System32\kernel32.dll` on a local drive. */
export function canLoadWindowsConPty(
  platform: string,
  arch: string,
  systemRoot: string | undefined = process.env.SystemRoot ?? process.env.SYSTEMROOT,
  exists: (path: string) => boolean = existsSync,
): boolean {
  if (platform !== 'win32' || !supportedArch(arch)) return false;
  const path = kernelPath(systemRoot);
  return !!path && exists(path);
}

function layoutFor(arch: WindowsArch): typeof LLP64 {
  if (!supportedArch(arch)) throw new WindowsConPtyError('Unsupported Windows architecture.');
  return WINDOWS_CONPTY_LAYOUT[arch];
}

export function windowsSecurityAttributes(arch: WindowsArch): Buffer {
  const {securityAttributes: layout} = layoutFor(arch);
  const buffer = Buffer.alloc(layout.size);
  buffer.writeUInt32LE(layout.size, layout.nLength);
  buffer.writeUInt32LE(0, layout.bInheritHandle); // Never inheritable: the child only gets ConPTY's handles.
  return buffer;
}

export function windowsStartupInfoEx(arch: WindowsArch, attributeList: bigint): Buffer {
  const {startupInfo, startupInfoEx} = layoutFor(arch);
  const buffer = Buffer.alloc(startupInfoEx.size);
  buffer.writeUInt32LE(startupInfoEx.size, startupInfo.cb);
  // Null std handles with STARTF_USESTDHANDLES keep the parent's redirected stdio (CI pipes, log files)
  // out of the child so the console client binds to the pseudoconsole. Needs verification on windows-latest.
  buffer.writeUInt32LE(STARTF_USESTDHANDLES, startupInfo.dwFlags);
  buffer.writeBigUInt64LE(attributeList, startupInfoEx.lpAttributeList);
  return buffer;
}

export function windowsJobLimitInformation(arch: WindowsArch): Buffer {
  const {jobExtendedLimit, jobBasicLimit} = layoutFor(arch);
  const buffer = Buffer.alloc(jobExtendedLimit.size);
  const offset = jobExtendedLimit.basicLimitInformation + jobBasicLimit.limitFlags;
  buffer.writeUInt32LE(JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, offset);
  return buffer;
}

export interface WindowsProcessInformation {
  process: bigint;
  thread: bigint;
  pid: number;
  tid: number;
}

export function readWindowsProcessInformation(arch: WindowsArch, buffer: Buffer): WindowsProcessInformation {
  const {processInformation: layout} = layoutFor(arch);
  return {
    process: buffer.readBigUInt64LE(layout.hProcess),
    thread: buffer.readBigUInt64LE(layout.hThread),
    pid: buffer.readUInt32LE(layout.dwProcessId),
    tid: buffer.readUInt32LE(layout.dwThreadId),
  };
}

// HANDLE and HPCON are opaque pointer-sized integers (u64), distinct from Bun FFI memory pointers.
const kernelSymbols = {
  CreatePipe: {args: ['buffer', 'buffer', 'buffer', 'u32'], returns: 'i32'},
  CreatePseudoConsole: {args: ['u32', 'u64', 'u64', 'u32', 'buffer'], returns: 'i32'},
  ResizePseudoConsole: {args: ['u64', 'u32'], returns: 'i32'},
  ClosePseudoConsole: {args: ['u64'], returns: 'void'},
  InitializeProcThreadAttributeList: {args: ['ptr', 'u32', 'u32', 'buffer'], returns: 'i32'},
  UpdateProcThreadAttribute: {args: ['ptr', 'u32', 'u64', 'u64', 'u64', 'ptr', 'ptr'], returns: 'i32'},
  DeleteProcThreadAttributeList: {args: ['ptr'], returns: 'void'},
  CreateProcessW: {
    args: ['ptr', 'buffer', 'ptr', 'ptr', 'i32', 'u32', 'buffer', 'buffer', 'buffer', 'buffer'],
    returns: 'i32',
  },
  CreateJobObjectW: {args: ['ptr', 'ptr'], returns: 'u64'},
  SetInformationJobObject: {args: ['u64', 'i32', 'buffer', 'u32'], returns: 'i32'},
  AssignProcessToJobObject: {args: ['u64', 'u64'], returns: 'i32'},
  TerminateJobObject: {args: ['u64', 'u32'], returns: 'i32'},
  ResumeThread: {args: ['u64'], returns: 'u32'},
  TerminateProcess: {args: ['u64', 'u32'], returns: 'i32'},
  WaitForSingleObject: {args: ['u64', 'u32'], returns: 'u32'},
  GetExitCodeProcess: {args: ['u64', 'buffer'], returns: 'i32'},
  PeekNamedPipe: {args: ['u64', 'ptr', 'u32', 'ptr', 'buffer', 'ptr'], returns: 'i32'},
  SetNamedPipeHandleState: {args: ['u64', 'buffer', 'ptr', 'ptr'], returns: 'i32'},
  ReadFile: {args: ['u64', 'buffer', 'u32', 'buffer', 'ptr'], returns: 'i32'},
  WriteFile: {args: ['u64', 'buffer', 'u32', 'buffer', 'ptr'], returns: 'i32'},
  CloseHandle: {args: ['u64'], returns: 'i32'},
  GetLastError: {args: [], returns: 'u32'},
} as const;

type KernelLibrary = ReturnType<typeof dlopen<typeof kernelSymbols>>;
type Kernel = KernelLibrary['symbols'];

let library: KernelLibrary | null | undefined;

function loadKernel(): Kernel | null {
  if (library !== undefined) return library?.symbols ?? null;
  library = null;
  const path = kernelPath(process.env.SystemRoot ?? process.env.SYSTEMROOT);
  if (!path || !canLoadWindowsConPty(process.platform, process.arch)) return null;
  try {
    // dlopen resolves every symbol up front: a host without the ConPTY exports fails here, closed.
    library = dlopen(path, kernelSymbols);
  } catch {
    library = null;
  }
  return library?.symbols ?? null;
}

/** Cached probe: win32 x64/arm64, System32 kernel32.dll present and exporting the ConPTY API. */
export function isWindowsConPtyAvailable(): boolean {
  return loadKernel() !== null;
}

const ERROR_BROKEN_PIPE = 109;
const ERROR_NO_DATA = 232;
const ERROR_PIPE_NOT_CONNECTED = 233;
const WAIT_OBJECT_0 = 0;
const WAIT_TIMEOUT = 0x102;
const RESUME_FAILED = 0xffffffff;
const PIPE_NOWAIT = 0x1;
const PIPE_BUFFER_BYTES = 64 * 1024;
const READ_CHUNK_BYTES = 64 * 1024;
const MAX_READS_PER_TICK = 16;
const WRITE_CHUNK_BYTES = 4096;
const ACTIVE_POLL_MS = 4;
const IDLE_POLL_MS = 16;
const ACTIVE_WINDOW_MS = 100;
const EXIT_QUIET_MS = 24;
const EXIT_DRAIN_MAX_MS = 250;

function signalName(signal?: string | number): string {
  if (typeof signal === 'string') return signal;
  if (typeof signal !== 'number') return 'SIGTERM';
  return Object.entries(constants.signals).find(([, value]) => value === signal)?.[0] ?? `SIG${signal}`;
}

function utf16z(text: string): Buffer {
  return Buffer.from(text + '\0', 'utf16le');
}

function drivePath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path) && !path.includes('\0');
}

type OwnedHandle = 'inputRead' | 'inputWrite' | 'outputRead' | 'outputWrite' | 'job' | 'process' | 'thread';

/** Every native resource of one session. Each is released exactly once, also when spawn fails midway. */
class Resources {
  inputRead = 0n;
  inputWrite = 0n;
  outputRead = 0n;
  outputWrite = 0n;
  console = 0n;
  job = 0n;
  process = 0n;
  thread = 0n;

  constructor(private readonly kernel: Kernel) {}

  close(name: OwnedHandle): void {
    const handle = this[name];
    this[name] = 0n;
    if (handle !== 0n) this.kernel.CloseHandle(handle);
  }

  /**
   * ClosePseudoConsole may wait until its final frame is drained from the output pipe. Closing our read end
   * (and the input write end) first breaks the channel, so the call can never deadlock the event loop.
   */
  closeConsole(): void {
    this.close('inputWrite');
    this.close('outputRead');
    const console = this.console;
    this.console = 0n;
    if (console !== 0n) this.kernel.ClosePseudoConsole(console);
  }

  running(): boolean {
    return this.process !== 0n && this.kernel.WaitForSingleObject(this.process, 0) === WAIT_TIMEOUT;
  }

  release(): void {
    if (this.running()) this.kernel.TerminateProcess(this.process, 1);
    if (this.job !== 0n) this.kernel.TerminateJobObject(this.job, 1);
    this.close('inputRead');
    this.close('outputWrite');
    this.closeConsole();
    this.close('thread');
    this.close('process');
    this.close('job'); // KILL_ON_JOB_CLOSE: nothing started inside the session outlives it.
  }
}

function fail(kernel: Kernel, operation: string): never {
  throw new WindowsConPtyError(`${operation} failed`, kernel.GetLastError());
}

function createPipe(kernel: Kernel, arch: WindowsArch): [read: bigint, write: bigint] {
  const read = Buffer.alloc(8);
  const write = Buffer.alloc(8);
  const ok = kernel.CreatePipe(read, write, windowsSecurityAttributes(arch), PIPE_BUFFER_BYTES);
  if (!ok) fail(kernel, 'CreatePipe');
  return [read.readBigUInt64LE(), write.readBigUInt64LE()];
}

export function spawnWindowsConPty(argv: string[], options: WindowsConPtyOptions): WindowsConPtyProcess {
  const kernel = loadKernel();
  const arch = process.arch;
  if (!kernel || !supportedArch(arch)) throw new WindowsConPtyError('Windows ConPTY is unavailable.');
  // CreateProcessW with a null application name searches the parent's directory, cwd and PATH for a bare
  // name. Require an absolute drive path so no planted executable can be chosen.
  if (!argv[0] || !drivePath(argv[0])) throw new WindowsConPtyError('ConPTY needs an absolute program path.');
  if (!drivePath(options.cwd)) throw new WindowsConPtyError('ConPTY needs an absolute working directory.');
  // Validate and encode everything before the first native handle exists. CreateProcessW may rewrite
  // lpCommandLine in place, so it is a mutable buffer that outlives the call.
  const commandLine = utf16z(quoteWindowsArgv(argv));
  const environment = encodeWindowsEnvBlock(options.env);
  const cwd = utf16z(win32.normalize(options.cwd));
  const resources = new Resources(kernel);
  try {
    [resources.inputRead, resources.inputWrite] = createPipe(kernel, arch);
    [resources.outputRead, resources.outputWrite] = createPipe(kernel, arch);
    const size = packCoord(options.cols, options.rows);
    const console = Buffer.alloc(8);
    const result = kernel.CreatePseudoConsole(size, resources.inputRead, resources.outputWrite, 0, console);
    if (result < 0) throw new WindowsConPtyError(`CreatePseudoConsole failed (HRESULT ${result >>> 0})`);
    resources.console = console.readBigUInt64LE();
    // Best effort: a non-blocking input pipe lets write() queue instead of stalling the event loop while
    // ConPTY is not reading. Without it, writes use small chunks and drain output between them.
    const mode = new Uint32Array([PIPE_NOWAIT]);
    const nonBlockingInput = kernel.SetNamedPipeHandleState(resources.inputWrite, mode, null, null) !== 0;

    const job = (resources.job = kernel.CreateJobObjectW(null, null));
    if (job === 0n) fail(kernel, 'CreateJobObjectW');
    const limits = windowsJobLimitInformation(arch);
    const limited = kernel.SetInformationJobObject(job, JobObjectExtendedLimitInformation, limits, limits.length);
    if (!limited) fail(kernel, 'SetInformationJobObject');

    // Two-step sizing: the first call reports the byte size of a one-attribute list.
    const listSize = new BigUint64Array(1);
    kernel.InitializeProcThreadAttributeList(null, 1, 0, listSize);
    if (listSize[0]! === 0n || listSize[0]! > 4096n) fail(kernel, 'InitializeProcThreadAttributeList');
    // Keep the list referenced until DeleteProcThreadAttributeList: STARTUPINFOEXW stores its raw address.
    const attributes = Buffer.alloc(Number(listSize[0]!));
    if (!kernel.InitializeProcThreadAttributeList(attributes, 1, 0, listSize))
      fail(kernel, 'InitializeProcThreadAttributeList');
    const information = Buffer.alloc(LLP64.processInformation.size);
    try {
      // Win32 gotcha: for PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, lpValue is the HPCON value itself as PVOID
      // (Microsoft's sample passes `hpc, sizeof(hpc)`), not a pointer to a variable holding it. cbSize is
      // sizeof(HPCON), 8 on 64-bit Windows. Hence the `u64` FFI argument carrying the handle value.
      const updated = kernel.UpdateProcThreadAttribute(
        attributes,
        0,
        PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE,
        resources.console,
        BigInt(LLP64.hpconSize),
        null,
        null,
      );
      if (!updated) fail(kernel, 'UpdateProcThreadAttribute');
      const startup = windowsStartupInfoEx(arch, BigInt(ptr(attributes)));
      // Created suspended so it joins the kill-on-close job before running any code: no descendant can start
      // outside the job. bInheritHandles is FALSE, so no host handle leaks into the child.
      const created = kernel.CreateProcessW(
        null,
        commandLine,
        null,
        null,
        0,
        CREATE_FLAGS,
        environment,
        cwd,
        startup,
        information,
      );
      if (!created) fail(kernel, 'CreateProcessW');
    } finally {
      kernel.DeleteProcThreadAttributeList(attributes);
      // ConPTY holds its own duplicates of these ends. Keeping ours open would prevent broken-pipe detection.
      resources.close('inputRead');
      resources.close('outputWrite');
    }
    const child = readWindowsProcessInformation(arch, information);
    resources.process = child.process;
    resources.thread = child.thread;
    if (!kernel.AssignProcessToJobObject(resources.job, resources.process)) fail(kernel, 'AssignProcessToJobObject');
    if (kernel.ResumeThread(resources.thread) === RESUME_FAILED) fail(kernel, 'ResumeThread');
    resources.close('thread');
    return new ConPtyProcess(kernel, resources, child.pid, options.onData, nonBlockingInput);
  } catch (error) {
    resources.release();
    throw error instanceof WindowsConPtyError ? error : new WindowsConPtyError('Windows ConPTY spawn failed.');
  }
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
    private readonly resources: Resources,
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
