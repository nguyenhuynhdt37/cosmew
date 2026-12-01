// Keep this file byte-identical in workspace and persistence. Each package owns its file boundary.
import {dlopen, ptr} from 'bun:ffi';
import {win32} from 'node:path';

type WindowsArch = 'x64' | 'arm64';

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

// Windows x64 and arm64 both align pointers to 8 bytes (LLP64).
const layouts = {
  x64: {unicodeSize: 16, attributesSize: 48, renameSize: 24},
  arm64: {unicodeSize: 16, attributesSize: 48, renameSize: 24},
} as const;

export function unicodeString(arch: WindowsArch, length: number, data: bigint): Buffer {
  const buffer = Buffer.alloc(layouts[arch].unicodeSize);
  buffer.writeUInt16LE(length, 0);
  buffer.writeUInt16LE(length + 2, 2);
  buffer.writeBigUInt64LE(data, 8);
  return buffer;
}

export function objectAttributes(arch: WindowsArch, parent: bigint, name: bigint): Buffer {
  const buffer = Buffer.alloc(layouts[arch].attributesSize);
  buffer.writeUInt32LE(buffer.length, 0);
  buffer.writeBigUInt64LE(parent, 8);
  buffer.writeBigUInt64LE(name, 16);
  // OBJ_DONT_REPARSE for relative opens. The initial drive name needs DOS device resolution.
  if (parent !== 0n) buffer.writeUInt32LE(0x1000, 24);
  return buffer;
}

export function fileRenameInfo(arch: WindowsArch, parent: bigint, name: string, flags: number): Buffer {
  const text = Buffer.from(name + '\0', 'utf16le');
  const buffer = Buffer.alloc(Math.max(layouts[arch].renameSize, 20 + text.length));
  buffer.writeUInt32LE(flags, 0);
  buffer.writeBigUInt64LE(parent, 8);
  buffer.writeUInt32LE(text.length - 2, 16);
  text.copy(buffer, 20);
  return buffer;
}

const ntSymbols = {
  NtCreateFile: {
    args: ['buffer', 'u32', 'buffer', 'buffer', 'ptr', 'u32', 'u32', 'u32', 'u32', 'ptr', 'u32'],
    returns: 'i32',
  },
  NtClose: {args: ['u64'], returns: 'i32'},
  NtSetInformationFile: {args: ['u64', 'buffer', 'buffer', 'u32', 'u32'], returns: 'i32'},
} as const;

const kernelSymbols = {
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

const FileInfo = {
  Basic: 0,
  Standard: 1,
  Disposition: 4,
  AttributeTag: 9,
  FullDirectory: 14,
  FullDirectoryRestart: 15,
  Id: 18,
  DispositionEx: 21,
} as const;

const FileRenameInformation = 10;
const FileRenameInformationEx = 65;

const READ_DATA = 0x1; // FILE_LIST_DIRECTORY for directories.
const GENERIC_WRITE = 0x40000000;
const TRAVERSE = 0x20;
const READ_ATTRIBUTES = 0x80;
const DELETE = 0x10000;
const SYNCHRONIZE = 0x100000;
const SHARE_READ = 0x1;
const SHARE_WRITE = 0x2;
const FILE_OPEN = 1;
const FILE_CREATE = 2;
const FILE_OPEN_IF = 3;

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

export class WindowsFiles {
  static load(): WindowsFiles | null {
    if (process.platform !== 'win32' || (process.arch !== 'x64' && process.arch !== 'arm64')) return null;
    const root = splitWindowsDrivePath(process.env.SystemRoot ?? process.env.SYSTEMROOT ?? '');
    if (!root?.parts.length) return null;
    const system = win32.join(root.drive + '\\', ...root.parts, 'System32');
    try {
      const nt = dlopen(win32.join(system, 'ntdll.dll'), ntSymbols);
      try {
        return new WindowsFiles(process.arch, nt, dlopen(win32.join(system, 'kernel32.dll'), kernelSymbols));
      } catch {
        nt.close();
        return null;
      }
    } catch {
      return null;
    }
  }

  private constructor(
    private readonly arch: WindowsArch,
    private readonly ntLibrary: ReturnType<typeof dlopen<typeof ntSymbols>>,
    private readonly kernelLibrary: ReturnType<typeof dlopen<typeof kernelSymbols>>,
  ) {}

  private get nt() {
    return this.ntLibrary.symbols;
  }

  private get kernel() {
    return this.kernelLibrary.symbols;
  }

  private open(
    parent: WindowsHandle | null,
    name: string,
    access: number,
    share: number,
    disposition: number,
    directory: boolean,
  ): WindowsHandle | undefined {
    if (parent !== null && !validWindowsName(name)) throw new WindowsFileError('unsafe');
    const text = Buffer.from(name + '\0', 'utf16le');
    const {attributesSize, unicodeSize} = layouts[this.arch];
    const textOffset = attributesSize + unicodeSize;
    // Keep every nested pointee in the same allocation passed to FFI.
    const attributes = Buffer.alloc(textOffset + text.length);
    const address = BigInt(ptr(attributes));
    objectAttributes(this.arch, parent ?? 0n, address + BigInt(attributesSize)).copy(attributes);
    unicodeString(this.arch, text.length - 2, address + BigInt(textOffset)).copy(attributes, attributesSize);
    text.copy(attributes, textOffset);
    const output = Buffer.alloc(8);
    const status = this.nt.NtCreateFile(
      output,
      access | READ_ATTRIBUTES | SYNCHRONIZE,
      attributes,
      Buffer.alloc(16), // IO_STATUS_BLOCK
      null,
      directory ? 0 : 0x80, // FILE_ATTRIBUTE_NORMAL
      share,
      disposition,
      0x00200000 | 0x20 | (directory ? 0x1 : 0x40), // OPEN_REPARSE_POINT | SYNCHRONOUS_IO_NONALERT | type
      null,
      0,
    );
    const result = classifyNtStatus(status);
    if (result === 'missing') return;
    if (result !== 'ok') throw new WindowsFileError(result);
    const handle = output.readBigUInt64LE();
    if (handle === 0n) throw new WindowsFileError();
    try {
      const tag = this.info(handle, FileInfo.AttributeTag, 8);
      if (tag.readUInt32LE(0) & 0x400) throw new WindowsFileError('unsafe'); // FILE_ATTRIBUTE_REPARSE_POINT
      return handle;
    } catch (error) {
      this.close(handle);
      throw error;
    }
  }

  openDrive(drive: string, list: boolean): WindowsHandle {
    if (!/^[A-Z]:$/.test(drive)) throw new WindowsFileError('unsafe');
    const handle = this.open(
      null,
      '\\??\\' + drive + '\\',
      TRAVERSE | (list ? READ_DATA : 0),
      SHARE_READ | SHARE_WRITE,
      FILE_OPEN,
      true,
    );
    if (handle === undefined) throw new WindowsFileError();
    return handle;
  }

  /** Walk from a drive root and keep each ancestor pinned until the caller closes the chain. */
  openPath(
    path: string,
    suffix: readonly string[] = [],
    createFrom = Infinity,
    list = false,
  ): WindowsHandle[] | undefined {
    const root = splitWindowsDrivePath(path);
    if (!root || !suffix.every(validWindowsName)) throw new WindowsFileError('unsafe');
    const parts = [...root.parts, ...suffix];
    const handles = [this.openDrive(root.drive, list && parts.length === 0)];
    let complete = false;
    try {
      for (const [index, name] of parts.entries()) {
        const next = this.directory(
          handles.at(-1)!,
          name,
          list && index === parts.length - 1,
          index >= createFrom ? 'open-if' : 'open',
        );
        if (next === undefined) return;
        handles.push(next);
      }
      complete = true;
      return handles;
    } finally {
      if (!complete) this.closeChain(handles);
    }
  }

  directory(
    parent: WindowsHandle,
    name: string,
    list: boolean,
    how: 'open' | 'create' | 'open-if' = 'open',
  ): WindowsHandle | undefined {
    return this.open(
      parent,
      name,
      TRAVERSE | (list ? READ_DATA : 0),
      SHARE_READ | SHARE_WRITE,
      how === 'open' ? FILE_OPEN : how === 'create' ? FILE_CREATE : FILE_OPEN_IF,
      true,
    );
  }

  directoryForDeletion(parent: WindowsHandle, name: string): WindowsHandle | undefined {
    return this.open(parent, name, READ_DATA | DELETE, SHARE_READ, FILE_OPEN, true);
  }

  file(parent: WindowsHandle, name: string, how: 'read' | 'delete' | 'temp' | 'lock'): WindowsHandle | undefined {
    switch (how) {
      case 'read':
        return this.open(parent, name, READ_DATA, SHARE_READ, FILE_OPEN, false);
      case 'delete':
        return this.open(parent, name, READ_DATA | DELETE, SHARE_READ, FILE_OPEN, false);
      case 'temp':
        return this.open(parent, name, GENERIC_WRITE | DELETE, 0, FILE_CREATE, false);
      case 'lock':
        return this.open(parent, name, READ_DATA | GENERIC_WRITE, SHARE_READ | SHARE_WRITE, FILE_OPEN_IF, false);
    }
  }

  close(handle: WindowsHandle): void {
    if (this.nt.NtClose(handle) !== 0) throw new WindowsFileError();
  }

  closeChain(handles: WindowsHandle[]): void {
    let failed = false;
    while (handles.length) {
      if (this.nt.NtClose(handles.pop()!) !== 0) failed = true;
    }
    if (failed) throw new WindowsFileError();
  }

  private info(handle: WindowsHandle, kind: number, size: number): Buffer {
    const result = Buffer.alloc(size);
    if (!this.kernel.GetFileInformationByHandleEx(handle, kind, result, size)) throw new WindowsFileError();
    return result;
  }

  /** Resolve the opened entry's name to reject DOS short-name aliases at policy boundaries. */
  entryName(handle: WindowsHandle): string {
    const normalizedWithoutVolume = 4; // FILE_NAME_NORMALIZED | VOLUME_NAME_NONE
    let text = Buffer.alloc(1024);
    let length = this.kernel.GetFinalPathNameByHandleW(handle, text, text.length / 2, normalizedWithoutVolume);
    if (length >= text.length / 2 && length <= 32768) {
      text = Buffer.alloc(length * 2);
      length = this.kernel.GetFinalPathNameByHandleW(handle, text, text.length / 2, normalizedWithoutVolume);
    }
    if (!length || length >= text.length / 2) throw new WindowsFileError();
    const path = text.toString('utf16le', 0, length * 2);
    const name = path.slice(path.lastIndexOf('\\') + 1);
    if (!validWindowsName(name)) throw new WindowsFileError('unsafe');
    return name;
  }

  identity(handle: WindowsHandle): WindowsFileIdentity {
    const info = this.info(handle, FileInfo.Id, 24);
    return {dev: info.toString('hex', 0, 8), ino: info.toString('hex', 8, 24)};
  }

  stat(handle: WindowsHandle): WindowsFileStat {
    const info = this.info(handle, FileInfo.Standard, 24);
    const basic = this.info(handle, FileInfo.Basic, 40);
    const size = Number(info.readBigInt64LE(8));
    if (!Number.isSafeInteger(size) || size < 0 || info[20] || info[21]) throw new WindowsFileError('unsafe');
    return {size, links: info.readUInt32LE(16), modified: basic.readBigInt64LE(16), changed: basic.readBigInt64LE(24)};
  }

  modified(handle: WindowsHandle): bigint {
    return this.info(handle, FileInfo.Basic, 40).readBigInt64LE(16);
  }

  read(handle: WindowsHandle, limit: number): Buffer {
    const bytes = Buffer.alloc(limit);
    const done = Buffer.alloc(4);
    let offset = 0;
    while (offset < bytes.length) {
      const rest = bytes.subarray(offset);
      if (!this.kernel.ReadFile(handle, rest, rest.length, done, null)) {
        if (this.kernel.GetLastError() === 38) break; // ERROR_HANDLE_EOF
        throw new WindowsFileError();
      }
      const count = done.readUInt32LE();
      if (!count) break;
      offset += count;
    }
    return bytes.subarray(0, offset);
  }

  writeAndFlush(handle: WindowsHandle, bytes: Buffer): void {
    const done = Buffer.alloc(4);
    let offset = 0;
    while (offset < bytes.length) {
      const rest = bytes.subarray(offset);
      if (!this.kernel.WriteFile(handle, rest, rest.length, done, null)) throw new WindowsFileError();
      const count = done.readUInt32LE();
      if (!count) throw new WindowsFileError();
      offset += count;
    }
    if (!this.kernel.FlushFileBuffers(handle)) throw new WindowsFileError();
  }

  private set(handle: WindowsHandle, kind: number, buffer: Buffer): number {
    if (this.kernel.SetFileInformationByHandle(handle, kind, buffer, buffer.length)) return 0;
    return this.kernel.GetLastError() || -1;
  }

  rename(handle: WindowsHandle, parent: WindowsHandle, name: string, replace: boolean): void {
    if (!validWindowsName(name)) throw new WindowsFileError('unsafe');
    const ioStatus = Buffer.alloc(16);
    const info = fileRenameInfo(this.arch, parent, name, replace ? 3 : 0); // REPLACE_IF_EXISTS | POSIX_SEMANTICS
    // NtSetInformationFile accepts the pinned parent handle in RootDirectory.
    let status = this.nt.NtSetInformationFile(
      handle,
      ioStatus,
      info,
      info.length,
      replace ? FileRenameInformationEx : FileRenameInformation,
    );
    if (replace && unsupportedNtRenameInfoClass(status)) {
      info.writeUInt32LE(1); // ReplaceIfExists in the classic structure.
      status = this.nt.NtSetInformationFile(handle, ioStatus, info, info.length, FileRenameInformation);
    }
    const result = classifyNtStatus(status);
    if (result !== 'ok') throw new WindowsFileError(result === 'missing' ? 'failed' : result);
  }

  delete(handle: WindowsHandle): void {
    const error = this.set(handle, FileInfo.DispositionEx, Buffer.from([3, 0, 0, 0])); // DELETE | POSIX_SEMANTICS
    if (!error) return;
    if (unsupportedInfoClass(error) && !this.set(handle, FileInfo.Disposition, Buffer.from([1]))) return;
    throw new WindowsFileError();
  }

  *names(handle: WindowsHandle): Generator<string> {
    const bytes = Buffer.alloc(64 * 1024);
    let kind: number = FileInfo.FullDirectoryRestart;
    for (;;) {
      if (!this.kernel.GetFileInformationByHandleEx(handle, kind, bytes, bytes.length)) {
        if (this.kernel.GetLastError() === 18) return; // ERROR_NO_MORE_FILES
        throw new WindowsFileError();
      }
      kind = FileInfo.FullDirectory;
      let offset = 0;
      for (;;) {
        // FILE_FULL_DIR_INFO with its inline UTF-16 name at byte 68.
        if (offset + 68 > bytes.length) throw new WindowsFileError();
        const next = bytes.readUInt32LE(offset);
        const length = bytes.readUInt32LE(offset + 60);
        if (!length || length % 2 || length > 510 || offset + 68 + length > bytes.length) throw new WindowsFileError();
        const name = bytes.toString('utf16le', offset + 68, offset + 68 + length);
        if (name !== '.' && name !== '..') yield name;
        if (!next) break;
        if (next < 68 + length || next % 8) throw new WindowsFileError();
        offset += next;
      }
    }
  }

  tryLock(handle: WindowsHandle): boolean {
    if (this.kernel.LockFileEx(handle, 3, 0, 1, 0, Buffer.alloc(32))) return true; // EXCLUSIVE | FAIL_IMMEDIATELY
    if (this.kernel.GetLastError() === 33) return false; // ERROR_LOCK_VIOLATION
    throw new WindowsFileError();
  }

  unlock(handle: WindowsHandle): void {
    if (!this.kernel.UnlockFileEx(handle, 0, 1, 0, Buffer.alloc(32))) throw new WindowsFileError();
  }
}

function unsupportedInfoClass(error: number): boolean {
  return error === 1 || error === 50 || error === 87 || error === 120 || error === 124;
}
