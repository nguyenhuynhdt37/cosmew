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

/** Mọi tài nguyên gốc của một session. Mỗi tài nguyên chỉ giải phóng đúng một lần, kể cả khi spawn lỗi giữa chừng. */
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
   * ClosePseudoConsole có thể chờ rút hết khung cuối từ output pipe. Đóng đầu đọc của ta
   * (và đầu ghi input) trước sẽ ngắt kênh, đảm bảo lời gọi không bao giờ làm deadlock event loop.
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
    this.close('job'); // KILL_ON_JOB_CLOSE: không tiến trình nào trong session sống sót sau khi đóng.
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
  // CreateProcessW khi tên ứng dụng là null sẽ tìm tên trần trong thư mục cha, cwd và PATH.
  // Bắt buộc dùng đường dẫn ổ đĩa tuyệt đối để tránh chọn nhầm file thực thi bị cài cắm.
  if (!argv[0] || !drivePath(argv[0])) throw new WindowsConPtyError('ConPTY needs an absolute program path.');
  if (!drivePath(options.cwd)) throw new WindowsConPtyError('ConPTY needs an absolute working directory.');
  // Xác thực và mã hóa mọi thứ trước khi tạo native handle đầu tiên. CreateProcessW có thể ghi đè
  // lpCommandLine tại chỗ, nên cần buffer có thể thay đổi và sống lâu hơn lời gọi.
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
    // Nỗ lực tối đa: input pipe không chặn giúp write() xếp hàng thay vì làm nghẽn event loop khi
    // ConPTY chưa đọc. Nếu không có, thao tác ghi chia mảnh nhỏ và xả output xen kẽ.
    const mode = new Uint32Array([PIPE_NOWAIT]);
    const nonBlockingInput = kernel.SetNamedPipeHandleState(resources.inputWrite, mode, null, null) !== 0;

    const job = (resources.job = kernel.CreateJobObjectW(null, null));
    if (job === 0n) failWin32(kernel, 'CreateJobObjectW');
    const limits = windowsJobLimitInformation(arch);
    const limited = kernel.SetInformationJobObject(job, JobObjectExtendedLimitInformation, limits, limits.length);
    if (!limited) failWin32(kernel, 'SetInformationJobObject');

    // Đo kích thước hai bước: lần gọi đầu trả về số byte của danh sách một thuộc tính.
    const listSize = new BigUint64Array(1);
    kernel.InitializeProcThreadAttributeList(null, 1, 0, listSize);
    if (listSize[0]! === 0n || listSize[0]! > 4096n) failWin32(kernel, 'InitializeProcThreadAttributeList');
    // Giữ tham chiếu tới danh sách đến khi gọi DeleteProcThreadAttributeList: STARTUPINFOEXW lưu địa chỉ thô của nó.
    const attributes = Buffer.alloc(Number(listSize[0]!));
    if (!kernel.InitializeProcThreadAttributeList(attributes, 1, 0, listSize))
      failWin32(kernel, 'InitializeProcThreadAttributeList');
    const information = Buffer.alloc(LLP64.processInformation.size);
    try {
      // Bẫy Win32: với PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, lpValue là chính giá trị HPCON dưới dạng PVOID
      // (mẫu của Microsoft truyền `hpc, sizeof(hpc)`), không phải con trỏ tới biến chứa nó. cbSize là
      // sizeof(HPCON), tức 8 trên Windows 64-bit. Do đó đối số FFI `u64` mang trực tiếp giá trị handle.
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
      // Tạo ở trạng thái tạm dừng để gắn vào job tự hủy khi đóng trước khi chạy mã: không tiến trình con nào
      // chạy ngoài job. bInheritHandles là FALSE để không rò rỉ handle của host vào tiến trình con.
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
      // ConPTY giữ bản sao riêng của các đầu pipe này. Giữ bản của ta mở sẽ cản trở phát hiện đứt pipe.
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
