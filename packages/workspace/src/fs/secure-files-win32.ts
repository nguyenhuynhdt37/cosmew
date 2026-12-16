import {randomUUID} from 'node:crypto';
import {posix} from 'node:path';
import type {WorkspaceRoot} from './paths';
import {
  encodeSecureText,
  fail,
  writePath,
  type FileEncoding,
  type FileSnapshot,
  type SecureFilesBackend,
} from './secure-files-shared';
import {
  assertRecaseInputsValid,
  buildRecasedSnapshot,
  checkSnapshotAt,
  checkedEntryName,
  readSnapshotAt,
  readVerifiedExecutionBytes,
  runWindowsBoundary,
  type WinParent,
} from './secure-files-win32-helpers';
import {WindowsFiles, type WindowsFileIdentity} from './windows-file-native';

export type {FileEncoding};

const native = WindowsFiles.load();

interface WithParentOptions<T> {
  api: WindowsFiles;
  path: string;
  base: string;
  operate: (parent: WinParent) => T;
  expected?: FileSnapshot;
  create?: boolean;
  list?: boolean;
}

export class WindowsSecureFiles implements SecureFilesBackend {
  static available(): boolean {
    return native !== null;
  }

  readonly createdDirectories: string[] = [];
  private readonly created = new Map<string, WindowsFileIdentity>();
  constructor(private readonly workspace: WorkspaceRoot) {}

  private withParent<T>(options: WithParentOptions<T>): T {
    const {api, path, base, operate, expected, create = false, list = false} = options;
    const parts = writePath(path).split('/');
    const name = parts.pop()!;
    const handles = api.openPath(base, [], Infinity, list && !parts.length);
    if (!handles) return fail(expected ? 'STALE_CONTENT' : 'WRITE_FAILED');
    const parents: FileSnapshot['parents'] = [];
    let handle = handles.at(-1)!;
    let prefix = '';
    try {
      const record = (identity: WindowsFileIdentity) => {
        const previous = expected?.parents.find(p => p.path === prefix) ?? this.created.get(base + '\0' + prefix);
        if (previous && (identity.dev !== previous.dev || identity.ino !== previous.ino)) fail('STALE_CONTENT');
        parents.push({path: prefix, ...identity});
      };
      record(api.identity(handle));
      for (const [index, part] of parts.entries()) {
        prefix = prefix ? prefix + '/' + part : part;
        const key = base + '\0' + prefix;
        const listChild = list && index === parts.length - 1;
        let next = api.directory(handle, part, listChild);
        let created = false;
        if (next === undefined) {
          if (expected?.parents.some(parent => parent.path === prefix) || this.created.has(key)) fail('STALE_CONTENT');
          if (!create) return operate({handle, name, parents, missing: true});
          next = api.directory(handle, part, listChild, 'create');
          if (next === undefined) return fail('WRITE_FAILED');
          this.createdDirectories.push(prefix);
          created = true;
        }
        handles.push(next);
        handle = next;
        checkedEntryName(api, handle, part);
        const identity = api.identity(handle);
        if (created) this.created.set(key, identity);
        record(identity);
      }
      return operate({handle, name, parents, missing: false});
    } finally {
      api.closeChain(handles);
    }
  }

  snapshot(path: string, base = this.workspace.root, exactName?: true): FileSnapshot {
    return runWindowsBoundary(native, api =>
      this.withParent({
        api,
        path,
        base,
        operate: parent => readSnapshotAt({api, parent, path, base, workspaceRoot: this.workspace.root, exactName}),
      }),
    );
  }

  revalidate(snapshot: FileSnapshot): void {
    runWindowsBoundary(
      native,
      api =>
        this.withParent({
          api,
          path: snapshot.path,
          base: snapshot.base ?? this.workspace.root,
          expected: snapshot,
          operate: parent => {
            checkSnapshotAt({api, parent, expected: snapshot, workspaceRoot: this.workspace.root});
          },
        }),
      true,
    );
  }

  apply(snapshot: FileSnapshot, content: string | null): void {
    this.revalidate(snapshot);
    runWindowsBoundary(
      native,
      api =>
        this.withParent({
          api,
          path: snapshot.path,
          base: snapshot.base ?? this.workspace.root,
          expected: snapshot,
          create: content !== null,
          operate: parent => {
            if (parent.missing) return fail('STALE_CONTENT');
            if (content === null) {
              const handle = api.file(parent.handle, parent.name, 'delete');
              if (handle === undefined) return fail('STALE_CONTENT');
              try {
                checkSnapshotAt({api, parent, expected: snapshot, workspaceRoot: this.workspace.root, opened: handle});
                api.delete(handle);
              } finally {
                api.close(handle);
              }
              return;
            }
            const handle = api.file(parent.handle, '.cosmew-patch-' + randomUUID(), 'temp');
            if (handle === undefined) return fail('WRITE_FAILED');
            let renamed = false;
            try {
              api.writeAndFlush(handle, encodeSecureText(content, snapshot.encoding));
              if (api.stat(handle).links !== 1) return fail();
              checkSnapshotAt({api, parent, expected: snapshot, workspaceRoot: this.workspace.root});
              // Thao tác thêm không được ghi đè đích đang tranh chấp. Thay thế chỉ tác động lên mục thư mục, không lên đích của nó.
              api.rename(handle, parent.handle, parent.name, snapshot.content !== null);
              renamed = true;
            } finally {
              try {
                if (!renamed) api.delete(handle);
              } finally {
                api.close(handle);
              }
            }
          },
        }),
      true,
    );
  }

  recase(source: FileSnapshot, destination: FileSnapshot): FileSnapshot {
    assertRecaseInputsValid(source, destination);
    const base = source.base ?? this.workspace.root;
    this.revalidate(destination);
    return runWindowsBoundary(
      native,
      api =>
        this.withParent({
          api,
          path: source.path,
          base,
          expected: source,
          operate: parent => {
            if (parent.missing) return fail('STALE_CONTENT');
            const name = posix.basename(destination.path);
            const alias = readSnapshotAt({
              api,
              parent: {...parent, name},
              path: destination.path,
              base,
              workspaceRoot: this.workspace.root,
            });
            if (alias.content !== null && (alias.dev !== source.dev || alias.ino !== source.ino))
              return fail('STALE_CONTENT');
            const handle = api.file(parent.handle, parent.name, 'delete');
            if (handle === undefined) return fail('STALE_CONTENT');
            try {
              checkSnapshotAt({api, parent, expected: source, workspaceRoot: this.workspace.root, opened: handle});
              const temporary = '.cosmew-patch-' + randomUUID();
              api.rename(handle, parent.handle, temporary, false);
              try {
                api.rename(handle, parent.handle, name, false);
              } catch (error) {
                // Chỉ khôi phục tên gốc nếu vị trí đó vẫn đang trống.
                api.rename(handle, parent.handle, parent.name, false);
                throw error;
              }
            } finally {
              api.close(handle);
            }
            return buildRecasedSnapshot(source, destination);
          },
        }),
      true,
    );
  }

  executionBytes(path: string, maxBytes: number): {bytes: Buffer; mode: number} {
    return runWindowsBoundary(native, api =>
      this.withParent({
        api,
        path,
        base: this.workspace.root,
        operate: parent => readVerifiedExecutionBytes(api, parent, maxBytes),
      }),
    );
  }

  removeEmpty(path: string, expectedIdentity: string): void {
    runWindowsBoundary(
      native,
      api =>
        this.withParent({
          api,
          path,
          base: this.workspace.root,
          operate: parent => {
            if (parent.missing) fail('STALE_CONTENT');
            const handle = api.directoryForDeletion(parent.handle, parent.name);
            if (handle === undefined) return fail('STALE_CONTENT');
            try {
              checkedEntryName(api, handle, parent.name);
              const {dev, ino} = api.identity(handle);
              if (`${dev}:${ino}` !== expectedIdentity) fail('STALE_CONTENT');
              // Windows từ chối xoá nếu một mục xuất hiện trước khi áp dụng trạng thái disposition.
              if (!api.names(handle).next().done) fail('STALE_CONTENT');
              api.delete(handle);
              this.created.delete(this.workspace.root + '\0' + path);
            } finally {
              api.close(handle);
            }
          },
        }),
      true,
    );
  }

  executionDirectory(path: string): {names: string[]; identity: string} {
    const entry = path === '.' ? '.snapshot-entry' : path + '/.snapshot-entry';
    return runWindowsBoundary(native, api =>
      this.withParent({
        api,
        path: entry,
        base: this.workspace.root,
        list: true,
        operate: parent => {
          if (parent.missing) return fail();
          const {dev, ino} = api.identity(parent.handle);
          const time = api.modified(parent.handle);
          const names: string[] = [];
          for (const name of api.names(parent.handle)) {
            names.push(name);
            if (names.length > 30000) return fail('SNAPSHOT_LIMIT');
          }
          if (api.modified(parent.handle) !== time) return fail('STALE_CONTENT');
          return {names: names.sort(), identity: `${dev}:${ino}`};
        },
      }),
    );
  }
}
