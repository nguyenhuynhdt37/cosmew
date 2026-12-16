import {closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync} from 'node:fs';
import {basename, dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {PLUGIN_ID_PATTERN} from '@cosmew/contracts';
import {parsePluginDirectory, type ParsedPluginPackage} from '@cosmew/workspace';
import {FORBIDDEN_KEYS, isPlainObject} from '../types';

export const MAX_PLUGIN_IMPORT_FILE_BYTES = 2 * 1024 * 1024;
const MAX_SCAN_ENTRIES_PER_LEVEL = 128;

export function inside(root: string, target: string): boolean {
  const suffix = relative(root, target);
  return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith('..' + sep);
}

export function canonical(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** Trả về true nếu `target` (dạng đã phân giải hoặc realpath chuẩn hóa) nằm trong `workspace`. */
export function isPathInsideWorkspace(workspace: string, target: string): boolean {
  const wsResolved = resolve(workspace);
  const wsCanonical = canonical(workspace);
  const targetResolved = resolve(target);
  if (inside(wsResolved, targetResolved) || inside(wsCanonical, targetResolved)) {
    return true;
  }
  const targetCanonical = canonical(targetResolved);
  return inside(wsResolved, targetCanonical) || inside(wsCanonical, targetCanonical);
}

export function displayHomePath(home: string, absolutePath: string): string {
  return inside(home, absolutePath) ? '~/' + relative(home, absolutePath).split(sep).join('/') : absolutePath;
}

/** Đọc tệp thường có giới hạn dung lượng đồng thời từ chối symlink ở thành phần đường dẫn cuối (chống TOCTOU). */
export function readBoundedPluginImportFile(path: string, limit = MAX_PLUGIN_IMPORT_FILE_BYTES): string {
  const before = lstatSync(path);
  if (!before.isFile()) {
    throw new Error('Expected a regular file, without a symbolic link.');
  }
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || before.dev !== stat.dev || before.ino !== stat.ino) {
      throw new Error('The file changed during discovery.');
    }
    if (stat.size > limit) {
      throw new Error(`File exceeds ${Math.round(limit / 1024)} KiB.`);
    }
    const buffer = Buffer.alloc(limit + 1);
    let length = 0;
    while (length < buffer.length) {
      const read = readSync(fd, buffer, length, buffer.length - length, null);
      if (!read) break;
      length += read;
    }
    if (length > limit) {
      throw new Error(`File exceeds ${Math.round(limit / 1024)} KiB.`);
    }
    return buffer.subarray(0, length).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

export function resolveRealDirectoryWithin(
  candidatePath: string,
  allowedBaseCanonical: string,
  workspace: string,
): {realPath?: string; reason?: string} {
  if (!candidatePath || candidatePath.includes('\0')) {
    return {reason: 'Invalid plugin path.'};
  }
  const abs = resolve(candidatePath);
  if (isPathInsideWorkspace(workspace, abs)) {
    return {reason: 'Skipped a plugin path inside the workspace.'};
  }
  let stat;
  try {
    stat = lstatSync(abs);
  } catch {
    return {reason: 'Directory does not exist.'};
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    return {reason: 'Skipped symlink or non-directory plugin path.'};
  }
  let real: string;
  try {
    real = realpathSync(abs);
  } catch {
    return {reason: 'Unable to resolve plugin path.'};
  }
  if (isPathInsideWorkspace(workspace, real)) {
    return {reason: 'Skipped a plugin path inside the workspace.'};
  }
  if (!inside(allowedBaseCanonical, real)) {
    return {reason: 'Skipped plugin path resolving outside allowed user home directory.'};
  }
  return {realPath: real};
}

export function tryParsePluginBestEffort(dir: string, fallbackId?: string): ParsedPluginPackage | undefined {
  try {
    return parsePluginDirectory(dir);
  } catch {
    if (fallbackId && PLUGIN_ID_PATTERN.test(fallbackId) && !FORBIDDEN_KEYS.has(fallbackId)) {
      try {
        return parsePluginDirectory(dir, fallbackId);
      } catch {
        return undefined;
      }
    }
    return undefined;
  }
}

export function hasExecutables(parsed: ParsedPluginPackage): boolean {
  return (
    parsed.hooks.length > 0 ||
    Object.keys(parsed.rawMcpServers).length > 0 ||
    Object.keys(parsed.rawLspServers).length > 0
  );
}

export function compareVersionsDesc(a: string, b: string): number {
  const numPattern = /^\d+(?:\.\d+)*$/;
  const cleanA = a.replace(/^v/i, '');
  const cleanB = b.replace(/^v/i, '');
  if (numPattern.test(cleanA) && numPattern.test(cleanB)) {
    const partsA = cleanA.split('.').map(Number);
    const partsB = cleanB.split('.').map(Number);
    const maxLen = Math.max(partsA.length, partsB.length);
    for (let i = 0; i < maxLen; i++) {
      const diff = (partsB[i] ?? 0) - (partsA[i] ?? 0);
      if (diff !== 0) return diff;
    }
  }
  return b.localeCompare(a);
}

export function listRealSubdirs(dir: string): {name: string; abs: string}[] {
  let entries;
  try {
    entries = readdirSync(dir, {withFileTypes: true});
  } catch {
    return [];
  }
  const out: {name: string; abs: string}[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const abs = join(dir, entry.name);
    try {
      const stat = lstatSync(abs);
      if (stat.isSymbolicLink() || !stat.isDirectory()) continue;
      out.push({name: entry.name, abs});
      if (out.length >= MAX_SCAN_ENTRIES_PER_LEVEL) break;
    } catch {
      /* bỏ qua */
    }
  }
  return out;
}

export function isMissingFsError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

export function readSafeJsonInUserDir(
  filePath: string,
  workspace: string,
): {found: boolean; data?: unknown; problem?: string} {
  const abs = resolve(filePath);
  if (isPathInsideWorkspace(workspace, abs)) {
    return {found: true, problem: 'Skipped a configuration path inside the workspace.'};
  }
  let target: string;
  try {
    const parentReal = realpathSync(dirname(abs));
    target = join(parentReal, basename(abs));
  } catch (error) {
    if (isMissingFsError(error)) return {found: false};
    return {found: true, problem: 'User plugin configuration directory could not be read.'};
  }
  if (isPathInsideWorkspace(workspace, target)) {
    return {found: true, problem: 'Skipped a configuration path inside the workspace.'};
  }
  try {
    const text = readBoundedPluginImportFile(target, MAX_PLUGIN_IMPORT_FILE_BYTES);
    return {found: true, data: JSON.parse(text)};
  } catch (error) {
    if (isMissingFsError(error)) return {found: false};
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    return {
      found: true,
      problem: code
        ? 'User plugin configuration file could not be read.'
        : error instanceof Error
          ? error.message
          : 'User plugin configuration file could not be parsed.',
    };
  }
}

export function extractMarketplaceSourceString(rawSource: unknown, workspace: string): string | undefined {
  if (typeof rawSource === 'string') {
    const trimmed = rawSource.trim();
    if (!trimmed) return undefined;
    if (
      (trimmed.startsWith('/') || trimmed.startsWith('./') || trimmed.startsWith('../')) &&
      isPathInsideWorkspace(workspace, trimmed)
    ) {
      return undefined;
    }
    return trimmed;
  }
  if (!isPlainObject(rawSource)) return undefined;
  const kind = typeof rawSource.source === 'string' ? rawSource.source.trim().toLowerCase() : '';
  if (kind === 'github' && typeof rawSource.repo === 'string' && rawSource.repo.trim()) {
    return rawSource.repo.trim();
  }
  if ((kind === 'git' || kind === 'url') && typeof rawSource.url === 'string' && rawSource.url.trim()) {
    return rawSource.url.trim();
  }
  if ((kind === 'directory' || kind === 'local') && typeof rawSource.path === 'string' && rawSource.path.trim()) {
    const pathVal = rawSource.path.trim();
    if (isPathInsideWorkspace(workspace, pathVal)) return undefined;
    return pathVal;
  }
  if (typeof rawSource.repo === 'string' && rawSource.repo.trim()) return rawSource.repo.trim();
  if (typeof rawSource.url === 'string' && rawSource.url.trim()) return rawSource.url.trim();
  return undefined;
}
