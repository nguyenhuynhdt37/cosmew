import {randomUUID} from 'node:crypto';
import {posix} from 'node:path';
import type {WorkspaceRoot} from './paths';
import {
  MAX_PATCH_FILE_BYTES,
  WriteBoundaryError,
  contentHash,
  fail,
  writePath,
  type FileSnapshot,
  type SecureFilesBackend,
} from './secure-files-shared';
import {WindowsFileError, WindowsFiles, type WindowsFileIdentity, type WindowsHandle} from './windows-file-native';

export type FileEncoding = 'utf-8' | 'utf-16le' | 'utf-16be';

declare module './secure-files-shared' {
  interface FileSnapshot {
    /** Detected BOM encoding for UTF-16 files; omitted or `'utf-8'` for UTF-8. */
    encoding?: FileEncoding;
  }
}

export function decodeSecureText(bytes: Uint8Array): {content: string; encoding: FileEncoding} | undefined {
  if (bytes.length >= 2) {
    const utf16: 'utf-16le' | 'utf-16be' | undefined =
      bytes[0] === 0xff && bytes[1] === 0xfe
        ? 'utf-16le'
        : bytes[0] === 0xfe && bytes[1] === 0xff
          ? 'utf-16be'
          : undefined;
    if (utf16) {
      if (bytes.length % 2 !== 0) return undefined;
      try {
        const content = new TextDecoder(utf16, {fatal: true, ignoreBOM: true}).decode(bytes.subarray(2));
        if (content.includes('\0')) return undefined;
        return {content, encoding: utf16};
      } catch {
        return undefined;
      }
    }
  }
  if (bytes.includes(0)) return undefined;
  try {
    const content = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);
    return {content, encoding: 'utf-8'};
  } catch {
    return undefined;
  }
}

export function encodeSecureText(content: string, encoding?: FileEncoding): Buffer {
  if (encoding === 'utf-16le') {
    return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(content, 'utf16le')]);
  }
  if (encoding === 'utf-16be') {
    const payload = Buffer.from(content, 'utf16le');
    payload.swap16();
    return Buffer.concat([Buffer.from([0xfe, 0xff]), payload]);
  }
  return Buffer.from(content, 'utf8');
}

const native = WindowsFiles.load();
const fileMode = 0o644; // Windows inherits an ACL. There are no POSIX executable or mode bits to restore.

interface Parent {
  handle: WindowsHandle;
  name: string;
  parents: FileSnapshot['parents'];
  missing: boolean;
}

function boundary<T>(operate: (api: WindowsFiles) => T, checking = false): T {
  if (!native) return fail('WRITE_UNAVAILABLE');
  try {
    return operate(native);
  } catch (error) {
    if (error instanceof WindowsFileError) {
      if (error.reason === 'unsafe' || error.reason === 'directory')
        return fail(checking ? 'STALE_CONTENT' : 'UNSAFE_PATH');
      if (error.reason === 'exists') return fail('STALE_CONTENT');
      return fail('WRITE_FAILED');
    }
    if (checking && error instanceof WriteBoundaryError && error.code === 'UNSAFE_PATH') return fail('STALE_CONTENT');
    throw error;
  }
}

function checkedEntryName(api: WindowsFiles, handle: WindowsHandle, name: string): string {
  const actual = api.entryName(handle);
  if (actual.toLowerCase() !== name.toLowerCase()) return fail(); // A DOS short name can hide a protected path.
  return actual;
}

export class WindowsSecureFiles implements SecureFilesBackend {
  static available(): boolean {
    return native !== null;
  }

  readonly createdDirectories: string[] = [];
  private readonly created = new Map<string, WindowsFileIdentity>();
  constructor(private readonly workspace: WorkspaceRoot) {}

  private withParent<T>(
    api: WindowsFiles,
    path: string,
    base: string,
    operate: (parent: Parent) => T,
    expected?: FileSnapshot,
    create = false,
    list = false,
  ): T {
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

  private snapshotAt(
    api: WindowsFiles,
    parent: Parent,
    path: string,
    base: string,
    exactName?: true,
    opened?: WindowsHandle,
  ): FileSnapshot {
    const empty: FileSnapshot = {
      path,
      content: null,
      hash: null,
      dev: null,
      ino: null,
      mode: fileMode,
      parents: parent.parents,
      ...(base !== this.workspace.root ? {base} : {}),
      ...(exactName ? {exactName} : {}),
    };
    if (parent.missing) return empty;
    const handle = opened ?? api.file(parent.handle, parent.name, 'read');
    if (handle === undefined) return empty;
    try {
      const stat = api.stat(handle);
      if (stat.links !== 1) return fail();
      const name = checkedEntryName(api, handle, parent.name);
      if (exactName && name !== parent.name) return empty;
      if (stat.size > MAX_PATCH_FILE_BYTES) return fail('FILE_TOO_LARGE');
      const bytes = api.read(handle, stat.size + 1);
      const after = api.stat(handle);
      if (
        bytes.length !== stat.size ||
        after.links !== 1 ||
        after.size !== stat.size ||
        after.modified !== stat.modified ||
        after.changed !== stat.changed
      )
        return fail('STALE_CONTENT');
      const decoded = decodeSecureText(bytes);
      if (!decoded) return fail('UNSUPPORTED_FILE');
      return {
        ...empty,
        ...api.identity(handle),
        content: decoded.content,
        hash: contentHash(decoded.content),
        ...(decoded.encoding !== 'utf-8' ? {encoding: decoded.encoding} : {}),
      };
    } finally {
      if (opened === undefined) api.close(handle);
    }
  }

  snapshot(path: string, base = this.workspace.root, exactName?: true): FileSnapshot {
    return boundary(api =>
      this.withParent(api, path, base, parent => this.snapshotAt(api, parent, path, base, exactName)),
    );
  }

  private check(api: WindowsFiles, parent: Parent, expected: FileSnapshot, opened?: WindowsHandle): void {
    const now = this.snapshotAt(
      api,
      parent,
      expected.path,
      expected.base ?? this.workspace.root,
      expected.exactName,
      opened,
    );
    if (
      now.hash !== expected.hash ||
      now.dev !== expected.dev ||
      now.ino !== expected.ino ||
      now.mode !== expected.mode ||
      (now.encoding ?? 'utf-8') !== (expected.encoding ?? 'utf-8')
    )
      fail('STALE_CONTENT');
  }

  revalidate(snapshot: FileSnapshot): void {
    boundary(
      api =>
        this.withParent(
          api,
          snapshot.path,
          snapshot.base ?? this.workspace.root,
          parent => {
            this.check(api, parent, snapshot);
          },
          snapshot,
        ),
      true,
    );
  }

  apply(snapshot: FileSnapshot, content: string | null): void {
    this.revalidate(snapshot);
    boundary(
      api =>
        this.withParent(
          api,
          snapshot.path,
          snapshot.base ?? this.workspace.root,
          parent => {
            if (parent.missing) return fail('STALE_CONTENT');
            if (content === null) {
              const handle = api.file(parent.handle, parent.name, 'delete');
              if (handle === undefined) return fail('STALE_CONTENT');
              try {
                this.check(api, parent, snapshot, handle);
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
              this.check(api, parent, snapshot);
              // An add must never clobber a racing destination. Replace acts on the entry, never its target.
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
          snapshot,
          content !== null,
        ),
      true,
    );
  }

  recase(source: FileSnapshot, destination: FileSnapshot): FileSnapshot {
    if (
      !source.exactName ||
      !destination.exactName ||
      source.base !== destination.base ||
      source.path === destination.path ||
      source.path.toLowerCase() !== destination.path.toLowerCase() ||
      posix.dirname(source.path) !== posix.dirname(destination.path) ||
      source.content === null ||
      destination.content !== null
    )
      return fail('STALE_CONTENT');
    const base = source.base ?? this.workspace.root;
    this.revalidate(destination);
    return boundary(
      api =>
        this.withParent(
          api,
          source.path,
          base,
          parent => {
            if (parent.missing) return fail('STALE_CONTENT');
            const name = posix.basename(destination.path);
            const target = {...parent, name};
            const alias = this.snapshotAt(api, target, destination.path, base);
            if (alias.content !== null && (alias.dev !== source.dev || alias.ino !== source.ino))
              return fail('STALE_CONTENT');
            const handle = api.file(parent.handle, parent.name, 'delete');
            if (handle === undefined) return fail('STALE_CONTENT');
            try {
              this.check(api, parent, source, handle);
              const temporary = '.cosmew-patch-' + randomUUID();
              api.rename(handle, parent.handle, temporary, false);
              try {
                api.rename(handle, parent.handle, name, false);
              } catch (error) {
                // Restore the original name only if it is still free.
                api.rename(handle, parent.handle, parent.name, false);
                throw error;
              }
            } finally {
              api.close(handle);
            }
            return {
              ...destination,
              content: source.content,
              hash: source.hash,
              dev: source.dev,
              ino: source.ino,
              mode: source.mode,
              ...(source.encoding ? {encoding: source.encoding} : {}),
            };
          },
          source,
        ),
      true,
    );
  }

  executionBytes(path: string, maxBytes: number): {bytes: Buffer; mode: number} {
    return boundary(api =>
      this.withParent(api, path, this.workspace.root, parent => {
        if (parent.missing) return fail();
        const handle = api.file(parent.handle, parent.name, 'read');
        if (handle === undefined) return fail();
        try {
          checkedEntryName(api, handle, parent.name);
          const stat = api.stat(handle);
          if (stat.links !== 1 || stat.size > maxBytes) return fail('UNSAFE_SNAPSHOT');
          const bytes = api.read(handle, stat.size + 1);
          const after = api.stat(handle);
          if (
            bytes.length !== stat.size ||
            after.links !== 1 ||
            after.size !== stat.size ||
            after.modified !== stat.modified ||
            after.changed !== stat.changed
          )
            return fail('STALE_CONTENT');
          return {bytes, mode: fileMode};
        } finally {
          api.close(handle);
        }
      }),
    );
  }

  removeEmpty(path: string, expectedIdentity: string): void {
    boundary(
      api =>
        this.withParent(api, path, this.workspace.root, parent => {
          if (parent.missing) fail('STALE_CONTENT');
          const handle = api.directoryForDeletion(parent.handle, parent.name);
          if (handle === undefined) return fail('STALE_CONTENT');
          try {
            checkedEntryName(api, handle, parent.name);
            const {dev, ino} = api.identity(handle);
            if (`${dev}:${ino}` !== expectedIdentity) fail('STALE_CONTENT');
            // Windows rejects deletion if an entry appears before the disposition is applied.
            if (!api.names(handle).next().done) fail('STALE_CONTENT');
            api.delete(handle);
            this.created.delete(this.workspace.root + '\0' + path);
          } finally {
            api.close(handle);
          }
        }),
      true,
    );
  }

  executionDirectory(path: string): {names: string[]; identity: string} {
    const entry = path === '.' ? '.snapshot-entry' : path + '/.snapshot-entry';
    return boundary(api =>
      this.withParent(
        api,
        entry,
        this.workspace.root,
        parent => {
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
        undefined,
        false,
        true,
      ),
    );
  }
}
