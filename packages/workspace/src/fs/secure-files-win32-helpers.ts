import {posix} from 'node:path';
import {
  MAX_PATCH_FILE_BYTES,
  WriteBoundaryError,
  contentHash,
  decodeSecureText,
  fail,
  type FileSnapshot,
} from './secure-files-shared';
import {WindowsFileError, type WindowsFiles, type WindowsHandle} from './windows-file-native';

/** Windows kế thừa ACL. Không có bit thực thi hay mode POSIX nào để khôi phục. */
export const WINDOWS_FILE_MODE = 0o644;

export interface WinParent {
  handle: WindowsHandle;
  name: string;
  parents: FileSnapshot['parents'];
  missing: boolean;
}

export function runWindowsBoundary<T>(
  native: WindowsFiles | null,
  operate: (api: WindowsFiles) => T,
  checking = false,
): T {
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

export function checkedEntryName(api: WindowsFiles, handle: WindowsHandle, name: string): string {
  const actual = api.entryName(handle);
  if (actual.toLowerCase() !== name.toLowerCase()) return fail(); // Tên ngắn DOS có thể che giấu đường dẫn bảo vệ.
  return actual;
}

export interface ReadSnapshotAtOptions {
  api: WindowsFiles;
  parent: WinParent;
  path: string;
  base: string;
  workspaceRoot: string;
  exactName?: true;
  opened?: WindowsHandle;
}

export function readSnapshotAt(options: ReadSnapshotAtOptions): FileSnapshot {
  const {api, parent, path, base, workspaceRoot, exactName, opened} = options;
  const empty: FileSnapshot = {
    path,
    content: null,
    hash: null,
    dev: null,
    ino: null,
    mode: WINDOWS_FILE_MODE,
    parents: parent.parents,
    ...(base !== workspaceRoot ? {base} : {}),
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

export function checkSnapshotAt(options: {
  api: WindowsFiles;
  parent: WinParent;
  expected: FileSnapshot;
  workspaceRoot: string;
  opened?: WindowsHandle;
}): void {
  const {api, parent, expected, workspaceRoot, opened} = options;
  const now = readSnapshotAt({
    api,
    parent,
    path: expected.path,
    base: expected.base ?? workspaceRoot,
    workspaceRoot,
    exactName: expected.exactName,
    opened,
  });
  if (
    now.hash !== expected.hash ||
    now.dev !== expected.dev ||
    now.ino !== expected.ino ||
    now.mode !== expected.mode ||
    (now.encoding ?? 'utf-8') !== (expected.encoding ?? 'utf-8')
  )
    fail('STALE_CONTENT');
}

export function readVerifiedExecutionBytes(
  api: WindowsFiles,
  parent: WinParent,
  maxBytes: number,
): {bytes: Buffer; mode: number} {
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
    return {bytes, mode: WINDOWS_FILE_MODE};
  } finally {
    api.close(handle);
  }
}

export function assertRecaseInputsValid(source: FileSnapshot, destination: FileSnapshot): void {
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
    fail('STALE_CONTENT');
}

export function buildRecasedSnapshot(source: FileSnapshot, destination: FileSnapshot): FileSnapshot {
  return {
    ...destination,
    content: source.content,
    hash: source.hash,
    dev: source.dev,
    ino: source.ino,
    mode: source.mode,
    ...(source.encoding ? {encoding: source.encoding} : {}),
  };
}
