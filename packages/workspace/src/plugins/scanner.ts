import {createHash} from 'node:crypto';
import {lstatSync, readdirSync, readFileSync, realpathSync} from 'node:fs';
import {isAbsolute, join, relative, resolve, sep} from 'node:path';
import {PLUGIN_ID_PATTERN} from '@cosmew/contracts';
import {
  FORBIDDEN_KEYS,
  MAX_PLUGIN_FILES,
  MAX_PLUGIN_FILE_BYTES,
  MAX_PLUGIN_TAGS,
  MAX_PLUGIN_TAG_CHARS,
  MAX_PLUGIN_TOTAL_BYTES,
  type ParsePluginDirectoryOptions,
  type ScannedFile,
} from './types';

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizeRel(root: string, target: string): string {
  return relative(root, target).split(sep).join('/');
}

export function isInsideRoot(canonicalRoot: string, candidate: string): boolean {
  return candidate === canonicalRoot || candidate.startsWith(canonicalRoot + sep);
}

export function isValidPluginId(value: string): boolean {
  return PLUGIN_ID_PATTERN.test(value) && !FORBIDDEN_KEYS.has(value);
}

/** Phân giải đường dẫn con tương đối an toàn trong gốc plugin/repository mà không cho phép thoát ra ngoài hay dùng symlink. */
export function resolveSafePluginSubpath(rootDir: string, rawPath: string): string | undefined {
  if (!rawPath || typeof rawPath !== 'string' || rawPath.includes('\0') || isAbsolute(rawPath)) return undefined;
  const canonicalRoot = realpathSync(rootDir);
  const candidate = resolve(canonicalRoot, rawPath);
  if (!isInsideRoot(canonicalRoot, candidate)) return undefined;
  return candidate;
}

export function expandPluginRoot(value: string, pluginRoot: string): string {
  return value
    .replaceAll('${COSMEW_PLUGIN_ROOT}', pluginRoot)
    .replaceAll('${CLAUDE_PLUGIN_ROOT}', pluginRoot)
    .replaceAll('${CODEX_PLUGIN_ROOT}', pluginRoot)
    .replaceAll('${CURSOR_PLUGIN_ROOT}', pluginRoot)
    .replaceAll('${GEMINI_PLUGIN_ROOT}', pluginRoot)
    .replaceAll('${PLUGIN_ROOT}', pluginRoot);
}

export function expandPluginRootDeep(value: unknown, pluginRoot: string, depth = 0): unknown {
  if (depth > 8) return value;
  if (typeof value === 'string') return expandPluginRoot(value, pluginRoot);
  if (Array.isArray(value)) return value.map(item => expandPluginRootDeep(item, pluginRoot, depth + 1));
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(key)) continue;
      out[key] = expandPluginRootDeep(item, pluginRoot, depth + 1);
    }
    return out;
  }
  return value;
}

export function clonePlainData(value: unknown, depth = 0): unknown {
  if (depth > 8) return undefined;
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(item => clonePlainData(item, depth + 1)).filter(item => item !== undefined);
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(key)) continue;
      const cloned = clonePlainData(item, depth + 1);
      if (cloned !== undefined) out[key] = cloned;
    }
    return out;
  }
  return undefined;
}

export function sanitizeOneLine(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\r\n\x00-\x1f\x7f]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function extractAuthor(raw: unknown): string | undefined {
  if (typeof raw === 'string') return sanitizeOneLine(raw, 120) || undefined;
  if (isPlainObject(raw) && typeof raw.name === 'string') return sanitizeOneLine(raw.name, 120) || undefined;
  return undefined;
}

export function sanitizeHomepageUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = sanitizeOneLine(value, 500);
  if (!cleaned) return undefined;
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
    if (parsed.username || parsed.password) return undefined;
    return cleaned;
  } catch {
    return undefined;
  }
}

export function sanitizeTags(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const cleaned = sanitizeOneLine(item, MAX_PLUGIN_TAG_CHARS);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= MAX_PLUGIN_TAGS) break;
  }
  return out.length > 0 ? out : undefined;
}

export function scanPluginFiles(
  pluginRoot: string,
  options?: {rejectAllSymlinks?: boolean},
): {files: ScannedFile[]; error?: string} {
  let rootStat;
  try {
    rootStat = lstatSync(pluginRoot);
  } catch {
    return {files: [], error: 'Plugin directory does not exist.'};
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    return {files: [], error: 'Plugin root must be a real directory, not a symlink.'};
  }
  const canonicalRoot = realpathSync(pluginRoot);
  const rejectAllSymlinks = options?.rejectAllSymlinks === true;
  const files: ScannedFile[] = [];
  let totalBytes = 0;

  const walk = (dir: string, depth: number): string | undefined => {
    if (depth > 10) return 'Plugin directory nesting exceeds maximum depth (10).';
    let entries;
    try {
      entries = readdirSync(dir, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return `Unable to read plugin directory: ${normalizeRel(canonicalRoot, dir) || '.'}`;
    }
    for (const entry of entries) {
      if (entry.name === '.DS_Store' || entry.name === '.git') continue;
      if (entry.name === 'node_modules') {
        return `Forbidden directory inside plugin package: ${entry.name}`;
      }
      const abs = join(dir, entry.name);
      const rel = normalizeRel(canonicalRoot, abs);
      let stat;
      try {
        stat = lstatSync(abs);
      } catch {
        return `Unable to inspect plugin entry: ${rel}`;
      }
      if (stat.isSymbolicLink()) {
        if (rejectAllSymlinks) {
          return `Symlinks are forbidden inside plugin packages: ${rel}`;
        }
        let real: string;
        let statTarget: ReturnType<typeof lstatSync>;
        try {
          real = realpathSync(abs);
          statTarget = lstatSync(real);
        } catch {
          return `Symlinks are forbidden (escaping plugin root or non-file symlink): ${rel}`;
        }
        if (!isInsideRoot(canonicalRoot, real) || !statTarget.isFile()) {
          return `Symlinks are forbidden (escaping plugin root or non-file symlink): ${rel}`;
        }
        const targetSegments = normalizeRel(canonicalRoot, real).split('/');
        if (targetSegments.includes('.git') || targetSegments.includes('node_modules')) {
          return `Symlinks are forbidden (escaping plugin root or non-file symlink): ${rel}`;
        }
        if (files.length >= MAX_PLUGIN_FILES) {
          return `Plugin exceeds maximum file count (${MAX_PLUGIN_FILES}).`;
        }
        if (statTarget.size > MAX_PLUGIN_FILE_BYTES) {
          return `Plugin file exceeds ${MAX_PLUGIN_FILE_BYTES} bytes: ${rel}`;
        }
        totalBytes += statTarget.size;
        if (totalBytes > MAX_PLUGIN_TOTAL_BYTES) {
          return `Plugin exceeds maximum total size (${MAX_PLUGIN_TOTAL_BYTES} bytes).`;
        }
        files.push({relPath: rel, absPath: abs, realPath: real, size: statTarget.size});
        continue;
      }
      if (stat.isDirectory()) {
        const err = walk(abs, depth + 1);
        if (err) return err;
        continue;
      }
      if (!stat.isFile()) {
        return `Unsupported special file inside plugin package: ${rel}`;
      }
      if (files.length >= MAX_PLUGIN_FILES) {
        return `Plugin exceeds maximum file count (${MAX_PLUGIN_FILES}).`;
      }
      if (stat.size > MAX_PLUGIN_FILE_BYTES) {
        return `Plugin file exceeds ${MAX_PLUGIN_FILE_BYTES} bytes: ${rel}`;
      }
      totalBytes += stat.size;
      if (totalBytes > MAX_PLUGIN_TOTAL_BYTES) {
        return `Plugin exceeds maximum total size (${MAX_PLUGIN_TOTAL_BYTES} bytes).`;
      }
      const real = realpathSync(abs);
      if (!isInsideRoot(canonicalRoot, real)) {
        return `Plugin file escapes root boundary: ${rel}`;
      }
      files.push({relPath: rel, absPath: abs, realPath: real, size: stat.size});
    }
    return undefined;
  };

  const err = walk(canonicalRoot, 0);
  if (err) return {files: [], error: err};
  files.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
  return {files};
}

export function isRealEntry(abs: string, kind: 'file' | 'dir'): boolean {
  try {
    const stat = lstatSync(abs);
    return !stat.isSymbolicLink() && (kind === 'file' ? stat.isFile() : stat.isDirectory());
  } catch {
    return false;
  }
}

/**
 * Phân giải đường dẫn file plugin sang đường dẫn thực chuẩn hoá nếu là file thường (hoặc symlink
 * file trong gốc khi `rejectAllSymlinks` là false) nằm chặt bên trong `canonicalRoot`.
 */
export function resolveSafePluginFile(
  canonicalRoot: string,
  abs: string,
  rejectAllSymlinks: boolean,
): string | undefined {
  try {
    const stat = lstatSync(abs);
    if (stat.isSymbolicLink()) {
      if (rejectAllSymlinks) return undefined;
      const real = realpathSync(abs);
      if (!isInsideRoot(canonicalRoot, real)) return undefined;
      const targetStat = lstatSync(real);
      if (!targetStat.isFile()) return undefined;
      const targetSegments = normalizeRel(canonicalRoot, real).split('/');
      if (targetSegments.includes('.git') || targetSegments.includes('node_modules')) return undefined;
      return real;
    }
    if (!stat.isFile()) return undefined;
    const real = realpathSync(abs);
    if (!isInsideRoot(canonicalRoot, real)) return undefined;
    return real;
  } catch {
    return undefined;
  }
}

/** Tính digest SHA-256 tất định trên danh sách file plugin đã quét và nội dung đã sắp xếp. */
export function hashScannedPluginFiles(files: readonly ScannedFile[]): string {
  const hasher = createHash('sha256');
  for (const file of files) {
    hasher.update(file.relPath);
    hasher.update('\0');
    hasher.update(String(file.size));
    hasher.update('\0');
    hasher.update(readFileSync(file.realPath));
    hasher.update('\n');
  }
  return hasher.digest('hex');
}

/** Hash SHA-256 tất định trên toàn bộ cây file đã sắp xếp và nội dung file của thư mục plugin. */
export function computePluginDirectoryHash(
  pluginRoot: string,
  options?: ParsePluginDirectoryOptions,
): {hash?: string; error?: string} {
  const scanned = scanPluginFiles(pluginRoot, options);
  if (scanned.error) return {error: scanned.error};
  return {hash: hashScannedPluginFiles(scanned.files)};
}
