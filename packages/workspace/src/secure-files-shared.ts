import {createHash} from 'node:crypto';
import {validWindowsName} from './windows-file-native';

export class WriteBoundaryError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
export const fail = (code = 'UNSAFE_PATH'): never => {
  throw new WriteBoundaryError(code);
};
export type FileEncoding = 'utf-8' | 'utf-16le' | 'utf-16be';

export interface FileSnapshot {
  path: string;
  content: string | null;
  hash: string | null;
  dev: number | string | null;
  ino: number | string | null;
  mode: number;
  parents: {path: string; dev: number | string; ino: number | string}[];
  /** Open root when the file is not in the project. Absent for project snapshots. */
  base?: string;
  /** Ledger and resolve key when it differs from `path` (a granted file's absolute path). */
  identity?: string;
  /** A case-only move distinguishes an absent directory entry from its existing alias. */
  exactName?: true;
  /** Detected BOM encoding for UTF-16 files; omitted or `'utf-8'` for UTF-8. */
  encoding?: FileEncoding;
}
export const contentHash = (s: string) => createHash('sha256').update(s).digest('hex');
export function writePath(path: string): string {
  if (
    !path ||
    path.length > 1024 ||
    /[\x00-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069\\]/.test(path) ||
    path.startsWith('/') ||
    /^[a-z]:/i.test(path) ||
    path.split('/').some(p => p === '..' || p === '' || p === '.') ||
    path.normalize('NFC') !== path ||
    (process.platform === 'win32' && !path.split('/').every(validWindowsName))
  )
    fail();
  return path;
}
export const MAX_PATCH_FILE_BYTES = 1024 * 1024;

export interface SecureFilesBackend {
  readonly createdDirectories: string[];
  executionBytes(path: string, maxBytes: number): {bytes: Buffer; mode: number};
  executionDirectory(path: string): {names: string[]; identity: string};
  snapshot(path: string, base?: string, exactName?: true): FileSnapshot;
  revalidate(snapshot: FileSnapshot): void;
  recase(source: FileSnapshot, destination: FileSnapshot): FileSnapshot;
  removeEmpty?(path: string, expectedIdentity: string): void;
  apply(snapshot: FileSnapshot, content: string | null, mode?: number): void;
}
