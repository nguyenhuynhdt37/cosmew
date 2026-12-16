import {randomUUID} from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  type Stats,
} from 'node:fs';
import {dirname, isAbsolute, relative, resolve, sep} from 'node:path';
import {FutrynError, type ErrorCode, type PermissionSettingsScope} from '@cosmew/contracts';

export const MAX_SETTINGS_BYTES = 64 * 1024;

export function createCosmewError(code: ErrorCode, message: string): FutrynError {
  const error = new FutrynError(code);
  error.message = message;
  return error;
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isFileIgnoredDiagnostic(line: string): boolean {
  return /; (?:the file is )?ignored$/.test(line);
}

export function isStrictChildOfCanonicalRoot(canonicalCandidate: string, canonicalRoot: string): boolean {
  const rel = relative(canonicalRoot, canonicalCandidate);
  return Boolean(rel) && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep) && !rel.startsWith('../');
}

export type ParentDirValidationResult = {ok: true; dirKey: string} | {ok: false; reason: string};

export function resolveCanonicalParentDirectory(
  workspace: string,
  dir: string,
  dirStat: Stats,
): ParentDirValidationResult {
  let canonicalWorkspace = resolve(workspace);
  try {
    canonicalWorkspace = realpathSync.native(canonicalWorkspace);
  } catch {
    /* workspace có thể là thư mục giả lập trong test */
  }
  let canonicalDir: string;
  try {
    canonicalDir = realpathSync.native(dir);
  } catch {
    return {ok: false, reason: 'project .cosmew could not be resolved; ignored'};
  }
  if (!isStrictChildOfCanonicalRoot(canonicalDir, canonicalWorkspace)) {
    return {ok: false, reason: 'project .cosmew resolves outside the workspace; ignored'};
  }
  return {ok: true, dirKey: `${dirStat.ino}:${dirStat.mtimeMs}`};
}

export function readSettingsFileText(
  scope: PermissionSettingsScope,
  path: string,
  stat: ReturnType<typeof lstatSync> | undefined,
): {ok: true; text: string} | {ok: false; diagnostic?: string} {
  if (!stat) return {ok: false};
  if (stat.isSymbolicLink() || !stat.isFile())
    return {ok: false, diagnostic: 'must be a regular file, not a link; ignored'};
  if (stat.size > MAX_SETTINGS_BYTES) return {ok: false, diagnostic: 'is larger than 64 KiB; ignored'};
  if (scope === 'user' && process.getuid && stat.uid !== process.getuid()) {
    return {ok: false, diagnostic: 'is owned by another user; ignored'};
  }
  let text: string;
  try {
    const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
    const fd = openSync(path, flags);
    try {
      const fdStat = fstatSync(fd);
      if (!fdStat.isFile()) return {ok: false, diagnostic: 'must be a regular file, not a link; ignored'};
      if (fdStat.size > MAX_SETTINGS_BYTES) return {ok: false, diagnostic: 'is larger than 64 KiB; ignored'};
      if (scope === 'user' && process.getuid && fdStat.uid !== process.getuid()) {
        return {ok: false, diagnostic: 'is owned by another user; ignored'};
      }
      text = readFileSync(fd, 'utf8');
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    const code = error && typeof error === 'object' ? (error as {code?: string}).code : undefined;
    if (code === 'ELOOP') return {ok: false, diagnostic: 'must be a regular file, not a link; ignored'};
    return {ok: false, diagnostic: 'could not be read; ignored'};
  }
  if (Buffer.byteLength(text, 'utf8') > MAX_SETTINGS_BYTES) {
    return {ok: false, diagnostic: 'is larger than 64 KiB; ignored'};
  }
  return {ok: true, text};
}

export function parseExistingSettingsObject(
  exists: boolean,
  text: string,
  diagnostics: readonly string[],
): Record<string, unknown> {
  if (!exists) return {};
  if (diagnostics.some(isFileIgnoredDiagnostic)) throw new FutrynError('INVALID_INPUT');
  try {
    const parsed: unknown = text.trim() ? JSON.parse(text) : {};
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('shape');
    return parsed as Record<string, unknown>;
  } catch {
    throw new FutrynError('INVALID_INPUT');
  }
}

export function assertWritableRegularFileIfExists(path: string): void {
  let existingStat: ReturnType<typeof lstatSync> | undefined;
  try {
    existingStat = lstatSync(path);
  } catch {
    existingStat = undefined;
  }
  if (!existingStat) return;
  if (existingStat.isSymbolicLink() || !existingStat.isFile()) {
    throw createCosmewError('POLICY', 'Settings file must be a regular file, not a link.');
  }
  if ((existingStat.mode & 0o222) === 0) throw new FutrynError('POLICY');
}

export function writeSettingsFileAtomically(path: string, text: string, assertParentDir: () => void): void {
  if (Buffer.byteLength(text, 'utf8') > MAX_SETTINGS_BYTES) {
    throw createCosmewError('POLICY', 'Settings file would exceed the 64 KiB size limit.');
  }
  assertParentDir();
  mkdirSync(dirname(path), {recursive: true, mode: 0o700});
  assertParentDir();
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    const tempFlags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW ?? 0);
    const fd = openSync(temporary, tempFlags, 0o600);
    try {
      writeFileSync(fd, text, 'utf8');
    } finally {
      closeSync(fd);
    }
    assertParentDir();
    try {
      const preRenameTarget = lstatSync(path);
      if (preRenameTarget.isSymbolicLink() || !preRenameTarget.isFile()) {
        throw createCosmewError('POLICY', 'Settings file must be a regular file, not a link.');
      }
    } catch (err) {
      if (err instanceof FutrynError) throw err;
    }
    renameSync(temporary, path);
  } catch (error) {
    try {
      unlinkSync(temporary);
    } catch {
      /* bỏ qua lỗi dọn tệp tạm */
    }
    throw error;
  }
}
