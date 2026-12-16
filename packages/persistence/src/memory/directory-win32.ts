import {FutrynError} from '@cosmew/contracts';
import {WindowsFileError, WindowsFiles, splitWindowsDrivePath, type WindowsHandle} from './windows-file-native';

const native = WindowsFiles.load();
const heldLocks = new Set<string>();
const lockWait = new Int32Array(new SharedArrayBuffer(4));
const temporaryName = /^\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/;
const fail = (): never => {
  throw new FutrynError('STORAGE');
};

function storage<T>(operate: () => T): T {
  try {
    return operate();
  } catch (error) {
    if (error instanceof FutrynError) throw error;
    return fail();
  }
}

/** Thư mục và tệp kế thừa ACL của thư mục trạng thái theo người dùng trên Windows. */
export class WindowsMemoryDirectory {
  private lockHandle: WindowsHandle | undefined;
  private lockIdentity: string | undefined;

  private constructor(
    private readonly api: WindowsFiles,
    private readonly chain: WindowsHandle[],
  ) {}

  static open(
    root: string,
    id: string,
    create: boolean,
    area: 'memory' | 'lessons' = 'memory',
  ): WindowsMemoryDirectory | undefined {
    if (!native) return fail();
    const base = splitWindowsDrivePath(root);
    if (!base) return fail();
    const api = native;
    return storage(() => {
      const chain = api.openPath(root, ['projects', id, area], create ? base.parts.length - 1 : Infinity, true);
      return chain ? new WindowsMemoryDirectory(api, chain) : undefined;
    });
  }

  static openPrivate(root: string): WindowsMemoryDirectory {
    if (!native) return fail();
    const api = native;
    return storage(() => {
      const chain = api.openPath(root, [], Infinity, true);
      if (!chain) return fail();
      return new WindowsMemoryDirectory(api, chain);
    });
  }

  private get directory(): WindowsHandle {
    const handle = this.chain.at(-1);
    if (handle === undefined) return fail();
    return handle;
  }

  close(): void {
    storage(() => {
      try {
        this.unlock();
      } finally {
        this.api.closeChain(this.chain);
      }
    });
  }

  private checkFile(handle: WindowsHandle, name: string): void {
    if (this.api.stat(handle).links !== 1 || this.api.entryName(handle) !== name) fail();
  }

  private withFile<T>(name: string, mode: 'read' | 'delete', operate: (handle: WindowsHandle) => T): T | undefined {
    return storage(() => {
      const handle = this.api.file(this.directory, name, mode);
      if (handle === undefined) return;
      try {
        this.checkFile(handle, name);
        return operate(handle);
      } finally {
        this.api.close(handle);
      }
    });
  }

  size(name: string): number | undefined {
    return this.withFile(name, 'read', handle => this.api.stat(handle).size);
  }

  modified(name: string): string {
    return (
      this.withFile(name, 'read', handle => {
        const ticks = this.api.modified(handle);
        return new Date(Number((ticks - 116444736000000000n) / 10000n)).toISOString();
      }) ?? fail()
    );
  }

  read(name: string, limit: number, prefix = false): string | undefined {
    return this.withFile(name, 'read', handle => {
      if (!prefix && this.api.stat(handle).size > limit) return fail();
      const bytes = this.api.read(handle, limit + 1);
      if (!prefix && bytes.length > limit) return fail();
      return new TextDecoder('utf-8', {fatal: !prefix}).decode(bytes);
    });
  }

  names(cleanTemporaryFiles = false): string[] {
    return storage(() => {
      const names: string[] = [];
      let visited = 0;
      for (const name of this.api.names(this.directory)) {
        if (++visited > 4096) return fail();
        if (cleanTemporaryFiles && temporaryName.test(name)) {
          this.delete(name);
          continue;
        }
        names.push(name);
        if (names.length > 264) return fail();
      }
      return names.sort();
    });
  }

  lock(name = '.lock', waitMs = 250): boolean {
    if (!/^\.[a-z][a-z0-9.-]*$/.test(name) || this.lockHandle !== undefined) return fail();
    return storage(() => {
      let handle: WindowsHandle | undefined;
      try {
        handle = this.api.file(this.directory, name, 'lock');
      } catch (error) {
        if (error instanceof WindowsFileError && error.reason === 'directory') {
          const legacy = new FutrynError('STORAGE');
          legacy.message =
            'Legacy memory .lock directory has no verifiable owner. Stop all Cosmew processes using this memory directory, then remove only the empty .lock directory and retry. Never remove a regular .lock file.';
          throw legacy;
        }
        throw error;
      }
      if (handle === undefined) return fail();
      try {
        this.checkFile(handle, name);
        const identity = this.fileIdentity(handle);
        // Bên giữ khóa trên chính luồng JS này không thể tiến triển khi store đồng bộ đang chờ.
        if (heldLocks.has(identity)) {
          if (waitMs === 0) return false;
          return fail();
        }
        const deadline = performance.now() + waitMs;
        while (!this.api.tryLock(handle)) {
          const remaining = deadline - performance.now();
          if (remaining <= 0) {
            if (waitMs === 0) return false;
            return fail();
          }
          Atomics.wait(lockWait, 0, 0, Math.min(10, remaining));
        }
        // Handle khóa bỏ qua FILE_SHARE_DELETE để mục thư mục của nó luôn được ghim chặt.
        heldLocks.add(identity);
        this.lockIdentity = identity;
        this.lockHandle = handle;
        return true;
      } finally {
        if (this.lockHandle !== handle) this.api.close(handle);
      }
    });
  }

  unlock(): void {
    const handle = this.lockHandle;
    if (handle === undefined) return;
    this.lockHandle = undefined;
    heldLocks.delete(this.lockIdentity!);
    this.lockIdentity = undefined;
    storage(() => {
      try {
        this.api.unlock(handle);
      } finally {
        this.api.close(handle);
      }
    });
  }

  delete(name: string): void {
    this.withFile(name, 'delete', handle => this.api.delete(handle));
  }

  private fileIdentity(handle: WindowsHandle): string {
    const {dev, ino} = this.api.identity(handle);
    return `${dev}:${ino}`;
  }

  atomic(name: string, text: string): void {
    storage(() => {
      const identity = this.withFile(name, 'read', handle => this.fileIdentity(handle));
      const handle = this.api.file(this.directory, `.${crypto.randomUUID()}.tmp`, 'temp');
      if (handle === undefined) return fail();
      let renamed = false;
      try {
        this.api.writeAndFlush(handle, Buffer.from(text));
        if (this.api.stat(handle).links !== 1) return fail();
        const current = this.withFile(name, 'read', handle => this.fileIdentity(handle));
        if (current !== identity) return fail();
        this.api.rename(handle, this.directory, name, identity !== undefined);
        renamed = true;
      } finally {
        try {
          if (!renamed) this.api.delete(handle);
        } finally {
          this.api.close(handle);
        }
      }
    });
  }
}
