// Bố cục FFI, bộ mã hóa và trình nạp kernel32 cho pseudoconsole Windows gốc (ConPTY) (ADR 0153).
import {dlopen} from 'bun:ffi';
import {existsSync} from 'node:fs';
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

export type WindowsArch = 'x64' | 'arm64';

// Windows x64 và arm64 đều theo LLP64: con trỏ, HANDLE, SIZE_T và HPCON dài 8 byte, căn lề 8.
export const LLP64 = {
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

export const PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE = 0x00020016n;
export const EXTENDED_STARTUPINFO_PRESENT = 0x00080000;
export const CREATE_UNICODE_ENVIRONMENT = 0x00000400;
export const CREATE_SUSPENDED = 0x00000004;
export const STARTF_USESTDHANDLES = 0x00000100;
export const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
export const JobObjectExtendedLimitInformation = 9;
export const CREATE_FLAGS = EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | CREATE_SUSPENDED;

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
const MAX_COMMAND_LINE = 32767; // Số ký tự, gồm cả ký tự NUL kết thúc.
const PIPE_BUFFER_BYTES = 64 * 1024;

function coordPart(value: number): number {
  if (Number.isNaN(value)) return 1;
  return Math.min(COORD_MAX, Math.max(1, Math.trunc(value)));
}

/** Win32 `COORD {SHORT X; SHORT Y}` truyền theo giá trị là một thanh ghi 32-bit: X thấp, Y cao. */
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
    // Dấu gạch chéo ngược giữ nguyên trừ khi đứng trước dấu ngoặc kép: nhân đôi chúng, rồi escape ngoặc kép.
    quoted += '\\'.repeat(char === '"' ? backslashes * 2 + 1 : backslashes) + char;
    backslashes = 0;
  }
  // Các dấu gạch chéo ngược ở cuối đứng trước ngoặc kép đóng nên cũng phải nhân đôi.
  return quoted + '\\'.repeat(backslashes * 2) + '"';
}

/**
 * Tạo dòng lệnh sao cho `CommandLineToArgvW` (và MSVC runtime) tách lại đúng thành `argv`.
 * Tên chương trình theo quy tắc argv[0] đơn giản hơn: không escape, ngoặc kép chỉ bật/tắt nên không thể chứa `"`.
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
  // Windows sắp xếp khối biến môi trường theo tên, không phân biệt hoa/thường và không phụ thuộc locale.
  const a = left.toUpperCase();
  const b = right.toUpperCase();
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Khối UTF-16LE `KEY=VALUE\0...\0\0` cho `CREATE_UNICODE_ENVIRONMENT`. */
export function encodeWindowsEnvBlock(env: Record<string, string>): Uint8Array {
  const entries = Object.entries(env);
  const seen = new Set<string>();
  for (const [name, value] of entries) {
    if (!name || name.includes('=') || name.includes('\0'))
      throw new WindowsConPtyError('Environment names cannot be empty or contain "=" or NUL.');
    if (typeof value !== 'string' || value.includes('\0'))
      throw new WindowsConPtyError('Environment values must be strings without NUL.');
    // Tên biến Windows không phân biệt hoa/thường. Hai cách viết sẽ làm giá trị của tiến trình con bị mơ hồ.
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
  // Đường dẫn ổ đĩa cục bộ gồm các thành phần thông thường. Từ chối đường dẫn tương đối, tương đối theo ổ, UNC và thiết bị.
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

export function supportedArch(arch: string): arch is WindowsArch {
  return arch === 'x64' || arch === 'arm64';
}

/** Không dựa vào thứ tự tìm DLL: chỉ dùng `%SystemRoot%\System32\kernel32.dll` trên ổ đĩa cục bộ. */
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
  buffer.writeUInt32LE(0, layout.bInheritHandle); // Không kế thừa: tiến trình con chỉ nhận handle của ConPTY.
  return buffer;
}

export function windowsStartupInfoEx(arch: WindowsArch, attributeList: bigint): Buffer {
  const {startupInfo, startupInfoEx} = layoutFor(arch);
  const buffer = Buffer.alloc(startupInfoEx.size);
  buffer.writeUInt32LE(startupInfoEx.size, startupInfo.cb);
  // Đặt std handle bằng null kèm STARTF_USESTDHANDLES để tách stdio chuyển hướng của cha (pipe CI, file log)
  // khỏi tiến trình con, giúp console client gắn vào pseudoconsole. Cần xác minh trên windows-latest.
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

// HANDLE và HPCON là số nguyên mờ kích thước con trỏ (u64), khác với con trỏ bộ nhớ FFI của Bun.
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
export type Kernel = KernelLibrary['symbols'];

let library: KernelLibrary | null | undefined;

export function loadKernel(): Kernel | null {
  if (library !== undefined) return library?.symbols ?? null;
  library = null;
  const path = kernelPath(process.env.SystemRoot ?? process.env.SYSTEMROOT);
  if (!path || !canLoadWindowsConPty(process.platform, process.arch)) return null;
  try {
    // dlopen phân giải sẵn mọi symbol: host không export ConPTY sẽ fail-closed ngay tại đây.
    library = dlopen(path, kernelSymbols);
  } catch {
    library = null;
  }
  return library?.symbols ?? null;
}

/** Kết quả dò đã cache: win32 x64/arm64, có kernel32.dll trong System32 và export API ConPTY. */
export function isWindowsConPtyAvailable(): boolean {
  return loadKernel() !== null;
}

export function failWin32(kernel: Kernel, operation: string): never {
  throw new WindowsConPtyError(`${operation} failed`, kernel.GetLastError());
}

export function createConPtyPipe(kernel: Kernel, arch: WindowsArch): [read: bigint, write: bigint] {
  const read = Buffer.alloc(8);
  const write = Buffer.alloc(8);
  const ok = kernel.CreatePipe(read, write, windowsSecurityAttributes(arch), PIPE_BUFFER_BYTES);
  if (!ok) failWin32(kernel, 'CreatePipe');
  return [read.readBigUInt64LE(), write.readBigUInt64LE()];
}
