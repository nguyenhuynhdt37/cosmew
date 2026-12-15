import {ptr} from 'bun:ffi';
import {constants} from 'node:os';
import {win32} from 'node:path';
import {
  CREATE_FLAGS,
  createConPtyPipe,
  encodeWindowsEnvBlock,
  failWin32,
  JobObjectExtendedLimitInformation,
  LLP64,
  loadKernel,
  packCoord,
  PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE,
  quoteWindowsArgv,
  readWindowsProcessInformation,
  supportedArch,
  WindowsConPtyError,
  windowsJobLimitInformation,
  windowsStartupInfoEx,
  type Kernel,
  type WindowsConPtyOptions,
} from './conpty-ffi';

export const WAIT_OBJECT_0 = 0;
export const WAIT_TIMEOUT = 0x102;
const RESUME_FAILED = 0xffffffff;
const PIPE_NOWAIT = 0x1;

export function signalName(signal?: string | number): string {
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
export class ConPtyResources {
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

export interface SpawnedConPtyHandles {
  kernel: Kernel;
  resources: ConPtyResources;
  pid: number;
  nonBlockingInput: boolean;
}

export function openConPtySession(argv: string[], options: WindowsConPtyOptions): SpawnedConPtyHandles {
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
  const resources = new ConPtyResources(kernel);
  try {
    [resources.inputRead, resources.inputWrite] = createConPtyPipe(kernel, arch);
    [resources.outputRead, resources.outputWrite] = createConPtyPipe(kernel, arch);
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
    if (job === 0n) failWin32(kernel, 'CreateJobObjectW');
    const limits = windowsJobLimitInformation(arch);
    const limited = kernel.SetInformationJobObject(job, JobObjectExtendedLimitInformation, limits, limits.length);
    if (!limited) failWin32(kernel, 'SetInformationJobObject');

    // Two-step sizing: the first call reports the byte size of a one-attribute list.
    const listSize = new BigUint64Array(1);
    kernel.InitializeProcThreadAttributeList(null, 1, 0, listSize);
    if (listSize[0]! === 0n || listSize[0]! > 4096n) failWin32(kernel, 'InitializeProcThreadAttributeList');
    // Keep the list referenced until DeleteProcThreadAttributeList: STARTUPINFOEXW stores its raw address.
    const attributes = Buffer.alloc(Number(listSize[0]!));
    if (!kernel.InitializeProcThreadAttributeList(attributes, 1, 0, listSize))
      failWin32(kernel, 'InitializeProcThreadAttributeList');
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
      if (!updated) failWin32(kernel, 'UpdateProcThreadAttribute');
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
      if (!created) failWin32(kernel, 'CreateProcessW');
    } finally {
      kernel.DeleteProcThreadAttributeList(attributes);
      // ConPTY holds its own duplicates of these ends. Keeping ours open would prevent broken-pipe detection.
      resources.close('inputRead');
      resources.close('outputWrite');
    }
    const child = readWindowsProcessInformation(arch, information);
    resources.process = child.process;
    resources.thread = child.thread;
    if (!kernel.AssignProcessToJobObject(resources.job, resources.process))
      failWin32(kernel, 'AssignProcessToJobObject');
    if (kernel.ResumeThread(resources.thread) === RESUME_FAILED) failWin32(kernel, 'ResumeThread');
    resources.close('thread');
    return {kernel, resources, pid: child.pid, nonBlockingInput};
  } catch (error) {
    resources.release();
    throw error instanceof WindowsConPtyError ? error : new WindowsConPtyError('Windows ConPTY spawn failed.');
  }
}
