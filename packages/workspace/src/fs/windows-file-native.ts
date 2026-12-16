import {dlopen, ptr} from 'bun:ffi';
import {win32} from 'node:path';
import * as abi from './windows-file-abi';
import type {WindowsArch, WindowsFileIdentity, WindowsFileStat, WindowsHandle} from './windows-file-abi';

export {
  WindowsFileError,
  classifyNtStatus,
  fileRenameInfo,
  objectAttributes,
  splitWindowsDrivePath,
  unicodeString,
  unsupportedNtRenameInfoClass,
  validWindowsName,
  type WindowsFileIdentity,
  type WindowsFileStat,
  type WindowsHandle,
} from './windows-file-abi';

export class WindowsFiles {
  static load(): WindowsFiles | null {
    if (process.platform !== 'win32' || (process.arch !== 'x64' && process.arch !== 'arm64')) return null;
    const root = abi.splitWindowsDrivePath(process.env.SystemRoot ?? process.env.SYSTEMROOT ?? '');
    if (!root?.parts.length) return null;
    const system = win32.join(root.drive + '\\', ...root.parts, 'System32');
    try {
      const nt = dlopen(win32.join(system, 'ntdll.dll'), abi.ntSymbols);
      try {
        return new WindowsFiles(process.arch, nt, dlopen(win32.join(system, 'kernel32.dll'), abi.kernelSymbols));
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
    private readonly ntLibrary: ReturnType<typeof dlopen<typeof abi.ntSymbols>>,
    private readonly kernelLibrary: ReturnType<typeof dlopen<typeof abi.kernelSymbols>>,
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
    if (parent !== null && !abi.validWindowsName(name)) throw new abi.WindowsFileError('unsafe');
    const text = Buffer.from(name + '\0', 'utf16le');
    const {attributesSize, unicodeSize} = abi.windowsLayouts[this.arch];
    const textOffset = attributesSize + unicodeSize;
    // Giữ mọi vùng trỏ lồng nhau trong cùng một khối cấp phát truyền sang FFI.
    const attributes = Buffer.alloc(textOffset + text.length);
    const address = BigInt(ptr(attributes));
    abi.objectAttributes(this.arch, parent ?? 0n, address + BigInt(attributesSize)).copy(attributes);
    abi.unicodeString(this.arch, text.length - 2, address + BigInt(textOffset)).copy(attributes, attributesSize);
    text.copy(attributes, textOffset);
    const output = Buffer.alloc(8);
    const status = this.nt.NtCreateFile(
      output,
      access | abi.READ_ATTRIBUTES | abi.SYNCHRONIZE,
      attributes,
      Buffer.alloc(16), // Cấu trúc IO_STATUS_BLOCK
      null,
      directory ? 0 : 0x80, // FILE_ATTRIBUTE_NORMAL
      share,
      disposition,
      0x00200000 | 0x20 | (directory ? 0x1 : 0x40), // Cờ mở OPEN_REPARSE_POINT | SYNCHRONOUS_IO_NONALERT | type
      null,
      0,
    );
    const result = abi.classifyNtStatus(status);
    if (result === 'missing') return;
    if (result !== 'ok') throw new abi.WindowsFileError(result);
    const handle = output.readBigUInt64LE();
    if (handle === 0n) throw new abi.WindowsFileError();
    try {
      const tag = this.info(handle, abi.FileInfo.AttributeTag, 8);
      if (tag.readUInt32LE(0) & 0x400) throw new abi.WindowsFileError('unsafe'); // FILE_ATTRIBUTE_REPARSE_POINT
      return handle;
    } catch (error) {
      this.close(handle);
      throw error;
    }
  }

  openDrive(drive: string, list: boolean): WindowsHandle {
    if (!/^[A-Z]:$/.test(drive)) throw new abi.WindowsFileError('unsafe');
    const handle = this.open(
      null,
      '\\??\\' + drive + '\\',
      abi.TRAVERSE | (list ? abi.READ_DATA : 0),
      abi.SHARE_READ | abi.SHARE_WRITE,
      abi.FILE_OPEN,
      true,
    );
    if (handle === undefined) throw new abi.WindowsFileError();
    return handle;
  }

  /** Duyệt từ gốc ổ đĩa và giữ ghim từng thư mục cha cho đến khi bên gọi đóng chuỗi. */
  openPath(
    path: string,
    suffix: readonly string[] = [],
    createFrom = Infinity,
    list = false,
  ): WindowsHandle[] | undefined {
    const root = abi.splitWindowsDrivePath(path);
    if (!root || !suffix.every(abi.validWindowsName)) throw new abi.WindowsFileError('unsafe');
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
      abi.TRAVERSE | (list ? abi.READ_DATA : 0),
      abi.SHARE_READ | abi.SHARE_WRITE,
      how === 'open' ? abi.FILE_OPEN : how === 'create' ? abi.FILE_CREATE : abi.FILE_OPEN_IF,
      true,
    );
  }

  directoryForDeletion(parent: WindowsHandle, name: string): WindowsHandle | undefined {
    return this.open(parent, name, abi.READ_DATA | abi.DELETE, abi.SHARE_READ, abi.FILE_OPEN, true);
  }

  file(parent: WindowsHandle, name: string, how: 'read' | 'delete' | 'temp' | 'lock'): WindowsHandle | undefined {
    switch (how) {
      case 'read':
        return this.open(parent, name, abi.READ_DATA, abi.SHARE_READ, abi.FILE_OPEN, false);
      case 'delete':
        return this.open(parent, name, abi.READ_DATA | abi.DELETE, abi.SHARE_READ, abi.FILE_OPEN, false);
      case 'temp':
        return this.open(parent, name, abi.GENERIC_WRITE | abi.DELETE, 0, abi.FILE_CREATE, false);
      case 'lock':
        return this.open(
          parent,
          name,
          abi.READ_DATA | abi.GENERIC_WRITE,
          abi.SHARE_READ | abi.SHARE_WRITE,
          abi.FILE_OPEN_IF,
          false,
        );
    }
  }

  close(handle: WindowsHandle): void {
    if (this.nt.NtClose(handle) !== 0) throw new abi.WindowsFileError();
  }

  closeChain(handles: WindowsHandle[]): void {
    let failed = false;
    while (handles.length) {
      if (this.nt.NtClose(handles.pop()!) !== 0) failed = true;
    }
    if (failed) throw new abi.WindowsFileError();
  }

  private info(handle: WindowsHandle, kind: number, size: number): Buffer {
    const result = Buffer.alloc(size);
    if (!this.kernel.GetFileInformationByHandleEx(handle, kind, result, size)) throw new abi.WindowsFileError();
    return result;
  }

  /** Phân giải tên của mục đã mở để từ chối alias tên ngắn DOS tại ranh giới policy. */
  entryName(handle: WindowsHandle): string {
    const normalizedWithoutVolume = 4; // Cờ chuẩn hoá FILE_NAME_NORMALIZED | VOLUME_NAME_NONE
    let text = Buffer.alloc(1024);
    let length = this.kernel.GetFinalPathNameByHandleW(handle, text, text.length / 2, normalizedWithoutVolume);
    if (length >= text.length / 2 && length <= 32768) {
      text = Buffer.alloc(length * 2);
      length = this.kernel.GetFinalPathNameByHandleW(handle, text, text.length / 2, normalizedWithoutVolume);
    }
    if (!length || length >= text.length / 2) throw new abi.WindowsFileError();
    const path = text.toString('utf16le', 0, length * 2);
    const name = path.slice(path.lastIndexOf('\\') + 1);
    if (!abi.validWindowsName(name)) throw new abi.WindowsFileError('unsafe');
    return name;
  }

  identity(handle: WindowsHandle): WindowsFileIdentity {
    const info = this.info(handle, abi.FileInfo.Id, 24);
    return {dev: info.toString('hex', 0, 8), ino: info.toString('hex', 8, 24)};
  }

  stat(handle: WindowsHandle): WindowsFileStat {
    const info = this.info(handle, abi.FileInfo.Standard, 24);
    const basic = this.info(handle, abi.FileInfo.Basic, 40);
    const size = Number(info.readBigInt64LE(8));
    if (!Number.isSafeInteger(size) || size < 0 || info[20] || info[21]) throw new abi.WindowsFileError('unsafe');
    return {size, links: info.readUInt32LE(16), modified: basic.readBigInt64LE(16), changed: basic.readBigInt64LE(24)};
  }

  modified(handle: WindowsHandle): bigint {
    return this.info(handle, abi.FileInfo.Basic, 40).readBigInt64LE(16);
  }

  read(handle: WindowsHandle, limit: number): Buffer {
    const bytes = Buffer.alloc(limit);
    const done = Buffer.alloc(4);
    let offset = 0;
    while (offset < bytes.length) {
      const rest = bytes.subarray(offset);
      if (!this.kernel.ReadFile(handle, rest, rest.length, done, null)) {
        if (this.kernel.GetLastError() === 38) break; // Mã ERROR_HANDLE_EOF (cuối file)
        throw new abi.WindowsFileError();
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
      if (!this.kernel.WriteFile(handle, rest, rest.length, done, null)) throw new abi.WindowsFileError();
      const count = done.readUInt32LE();
      if (!count) throw new abi.WindowsFileError();
      offset += count;
    }
    if (!this.kernel.FlushFileBuffers(handle)) throw new abi.WindowsFileError();
  }

  private set(handle: WindowsHandle, kind: number, buffer: Buffer): number {
    if (this.kernel.SetFileInformationByHandle(handle, kind, buffer, buffer.length)) return 0;
    return this.kernel.GetLastError() || -1;
  }

  rename(handle: WindowsHandle, parent: WindowsHandle, name: string, replace: boolean): void {
    if (!abi.validWindowsName(name)) throw new abi.WindowsFileError('unsafe');
    const ioStatus = Buffer.alloc(16);
    const info = abi.fileRenameInfo(this.arch, parent, name, replace ? 3 : 0); // Cờ ghi đè REPLACE_IF_EXISTS | POSIX_SEMANTICS
    // NtSetInformationFile chấp nhận handle thư mục cha đã ghim trong RootDirectory.
    let status = this.nt.NtSetInformationFile(
      handle,
      ioStatus,
      info,
      info.length,
      replace ? abi.FileRenameInformationEx : abi.FileRenameInformation,
    );
    if (replace && abi.unsupportedNtRenameInfoClass(status)) {
      info.writeUInt32LE(1); // Trường ReplaceIfExists trong cấu trúc cổ điển.
      status = this.nt.NtSetInformationFile(handle, ioStatus, info, info.length, abi.FileRenameInformation);
    }
    const result = abi.classifyNtStatus(status);
    if (result !== 'ok') throw new abi.WindowsFileError(result === 'missing' ? 'failed' : result);
  }

  delete(handle: WindowsHandle): void {
    const error = this.set(handle, abi.FileInfo.DispositionEx, Buffer.from([3, 0, 0, 0])); // DELETE | POSIX_SEMANTICS
    if (!error) return;
    if (abi.unsupportedInfoClass(error) && !this.set(handle, abi.FileInfo.Disposition, Buffer.from([1]))) return;
    throw new abi.WindowsFileError();
  }

  *names(handle: WindowsHandle): Generator<string> {
    const bytes = Buffer.alloc(64 * 1024);
    let kind: number = abi.FileInfo.FullDirectoryRestart;
    for (;;) {
      if (!this.kernel.GetFileInformationByHandleEx(handle, kind, bytes, bytes.length)) {
        if (this.kernel.GetLastError() === 18) return; // Mã ERROR_NO_MORE_FILES (hết file)
        throw new abi.WindowsFileError();
      }
      kind = abi.FileInfo.FullDirectory;
      let offset = 0;
      for (;;) {
        // FILE_FULL_DIR_INFO với tên UTF-16 nội tuyến tại byte 68.
        if (offset + 68 > bytes.length) throw new abi.WindowsFileError();
        const next = bytes.readUInt32LE(offset);
        const length = bytes.readUInt32LE(offset + 60);
        if (!length || length % 2 || length > 510 || offset + 68 + length > bytes.length)
          throw new abi.WindowsFileError();
        const name = bytes.toString('utf16le', offset + 68, offset + 68 + length);
        if (name !== '.' && name !== '..') yield name;
        if (!next) break;
        if (next < 68 + length || next % 8) throw new abi.WindowsFileError();
        offset += next;
      }
    }
  }

  tryLock(handle: WindowsHandle): boolean {
    if (this.kernel.LockFileEx(handle, 3, 0, 1, 0, Buffer.alloc(32))) return true; // Cờ khoá EXCLUSIVE | FAIL_IMMEDIATELY
    if (this.kernel.GetLastError() === 33) return false; // ERROR_LOCK_VIOLATION
    throw new abi.WindowsFileError();
  }

  unlock(handle: WindowsHandle): void {
    if (!this.kernel.UnlockFileEx(handle, 0, 1, 0, Buffer.alloc(32))) throw new abi.WindowsFileError();
  }
}
