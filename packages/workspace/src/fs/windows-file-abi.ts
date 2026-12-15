// Keep Win32 ABI layouts and NTSTATUS helpers consistent between workspace and persistence.
export type WindowsArch = 'x64' | 'arm64';

export function validWindowsName(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= 255 &&
    !/[. ]$/.test(name) &&
    !/[:<>"|?*\/\\\x00-\x1f\x7f-\x9f]/.test(name) &&
    !/^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9¹²³]) *($|\.)/i.test(name)
  );
}

export function splitWindowsDrivePath(path: string): {drive: string; parts: string[]} | undefined {
  if (!/^[a-z]:[\\/]/i.test(path)) return;
  const suffix = path.slice(3).replace(/[\\/]$/, '');
  const parts = suffix ? suffix.split(/[\\/]/) : [];
  if (!parts.every(validWindowsName)) return;
  return {drive: path.slice(0, 2).toUpperCase(), parts};
}

export function classifyNtStatus(status: number): 'ok' | 'missing' | 'exists' | 'unsafe' | 'directory' | 'failed' {
  switch (status >>> 0) {
    case 0:
      return 'ok';
    case 0xc000000f: // STATUS_NO_SUCH_FILE
    case 0xc0000034: // STATUS_OBJECT_NAME_NOT_FOUND
      return 'missing';
    case 0xc0000035: // STATUS_OBJECT_NAME_COLLISION
      return 'exists';
    case 0xc00000ba: // STATUS_FILE_IS_A_DIRECTORY
      return 'directory';
    case 0xc0000103: // STATUS_NOT_A_DIRECTORY
    case 0xc0000279: // STATUS_IO_REPARSE_TAG_NOT_HANDLED
    case 0xc0000280: // STATUS_REPARSE_POINT_NOT_RESOLVED
    case 0xc000050b: // STATUS_REPARSE_POINT_ENCOUNTERED
    case 0x8000002d: // STATUS_STOPPED_ON_SYMLINK
      return 'unsafe';
    default:
      return 'failed';
  }
}

export function unsupportedNtRenameInfoClass(status: number): boolean {
  const code = status >>> 0;
  return code === 0xc0000003 || code === 0xc000000d || code === 0xc00000bb;
}

export function unsupportedInfoClass(error: number): boolean {
  return error === 1 || error === 50 || error === 87 || error === 120 || error === 124;
}

// Windows x64 and arm64 both align pointers to 8 bytes (LLP64).
export const windowsLayouts = {
  x64: {unicodeSize: 16, attributesSize: 48, renameSize: 24},
  arm64: {unicodeSize: 16, attributesSize: 48, renameSize: 24},
} as const;

export function unicodeString(arch: WindowsArch, length: number, data: bigint): Buffer {
  const buffer = Buffer.alloc(windowsLayouts[arch].unicodeSize);
  buffer.writeUInt16LE(length, 0);
  buffer.writeUInt16LE(length + 2, 2);
  buffer.writeBigUInt64LE(data, 8);
  return buffer;
}

export function objectAttributes(arch: WindowsArch, parent: bigint, name: bigint): Buffer {
  const buffer = Buffer.alloc(windowsLayouts[arch].attributesSize);
  buffer.writeUInt32LE(buffer.length, 0);
  buffer.writeBigUInt64LE(parent, 8);
  buffer.writeBigUInt64LE(name, 16);
  // OBJ_DONT_REPARSE for relative opens. The initial drive name needs DOS device resolution.
  if (parent !== 0n) buffer.writeUInt32LE(0x1000, 24);
  return buffer;
}

export function fileRenameInfo(arch: WindowsArch, parent: bigint, name: string, flags: number): Buffer {
  const text = Buffer.from(name + '\0', 'utf16le');
  const buffer = Buffer.alloc(Math.max(windowsLayouts[arch].renameSize, 20 + text.length));
  buffer.writeUInt32LE(flags, 0);
  buffer.writeBigUInt64LE(parent, 8);
  buffer.writeUInt32LE(text.length - 2, 16);
  text.copy(buffer, 20);
  return buffer;
}

export const ntSymbols = {
  NtCreateFile: {
    args: ['buffer', 'u32', 'buffer', 'buffer', 'ptr', 'u32', 'u32', 'u32', 'u32', 'ptr', 'u32'],
    returns: 'i32',
  },
  NtClose: {args: ['u64'], returns: 'i32'},
  NtSetInformationFile: {args: ['u64', 'buffer', 'buffer', 'u32', 'u32'], returns: 'i32'},
} as const;

export const kernelSymbols = {
  ReadFile: {args: ['u64', 'buffer', 'u32', 'buffer', 'ptr'], returns: 'i32'},
  WriteFile: {args: ['u64', 'buffer', 'u32', 'buffer', 'ptr'], returns: 'i32'},
  FlushFileBuffers: {args: ['u64'], returns: 'i32'},
  GetFinalPathNameByHandleW: {args: ['u64', 'buffer', 'u32', 'u32'], returns: 'u32'},
  GetFileInformationByHandleEx: {args: ['u64', 'i32', 'buffer', 'u32'], returns: 'i32'},
  SetFileInformationByHandle: {args: ['u64', 'i32', 'buffer', 'u32'], returns: 'i32'},
  LockFileEx: {args: ['u64', 'u32', 'u32', 'u32', 'u32', 'buffer'], returns: 'i32'},
  UnlockFileEx: {args: ['u64', 'u32', 'u32', 'u32', 'buffer'], returns: 'i32'},
  GetLastError: {args: [], returns: 'u32'},
} as const;

export const FileInfo = {
  Basic: 0,
  Standard: 1,
  Disposition: 4,
  AttributeTag: 9,
  FullDirectory: 14,
  FullDirectoryRestart: 15,
  Id: 18,
  DispositionEx: 21,
} as const;

export const FileRenameInformation = 10;
export const FileRenameInformationEx = 65;

export const READ_DATA = 0x1; // FILE_LIST_DIRECTORY for directories.
export const GENERIC_WRITE = 0x40000000;
export const TRAVERSE = 0x20;
export const READ_ATTRIBUTES = 0x80;
export const DELETE = 0x10000;
export const SYNCHRONIZE = 0x100000;
export const SHARE_READ = 0x1;
export const SHARE_WRITE = 0x2;
export const FILE_OPEN = 1;
export const FILE_CREATE = 2;
export const FILE_OPEN_IF = 3;

// HANDLE is an opaque pointer-sized integer, distinct from a Bun FFI memory pointer.
export type WindowsHandle = bigint;
type Failure = Exclude<ReturnType<typeof classifyNtStatus>, 'ok' | 'missing'>;

export class WindowsFileError extends Error {
  constructor(readonly reason: Failure = 'failed') {
    super(reason);
  }
}

export interface WindowsFileIdentity {
  dev: string;
  ino: string;
}

export interface WindowsFileStat {
  size: number;
  links: number;
  modified: bigint;
  changed: bigint;
}
