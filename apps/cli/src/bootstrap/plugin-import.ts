import {closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename, dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {
  PLUGIN_ID_PATTERN,
  type PluginImportCandidate,
  type PluginImportMarketplaceCandidate,
  type PluginImportSource,
} from '@cosmew/contracts';
import {parsePluginDirectory, type ParsedPluginPackage} from '@cosmew/workspace';

export const MAX_PLUGIN_IMPORT_FILE_BYTES = 2 * 1024 * 1024;
const MAX_SCAN_ENTRIES_PER_LEVEL = 128;
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function inside(root: string, target: string): boolean {
  const suffix = relative(root, target);
  return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith('..' + sep);
}

function canonical(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** True if `target` (either as resolved or canonical realpath) lies inside `workspace`. */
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

function displayHomePath(home: string, absolutePath: string): string {
  return inside(home, absolutePath) ? '~/' + relative(home, absolutePath).split(sep).join('/') : absolutePath;
}

/** Read a bounded regular file while refusing symlinks at the final path component (TOCTOU-hardened). */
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

function resolveRealDirectoryWithin(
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

function tryParsePluginBestEffort(dir: string, fallbackId?: string): ParsedPluginPackage | undefined {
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

function hasExecutables(parsed: ParsedPluginPackage): boolean {
  return (
    parsed.hooks.length > 0 ||
    Object.keys(parsed.rawMcpServers).length > 0 ||
    Object.keys(parsed.rawLspServers).length > 0
  );
}

function compareVersionsDesc(a: string, b: string): number {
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

function listRealSubdirs(dir: string): {name: string; abs: string}[] {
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
      /* ignore */
    }
  }
  return out;
}

function isMissingFsError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

function readSafeJsonInUserDir(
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

function extractMarketplaceSourceString(rawSource: unknown, workspace: string): string | undefined {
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

function scanClaudeCodeSource(
  home: string,
  canonicalHome: string,
  workspace: string,
  existingPluginIds: ReadonlySet<string>,
  existingMarketplaces: ReadonlySet<string>,
): PluginImportSource | undefined {
  const baseDir = join(home, '.claude', 'plugins');
  const installedFile = join(baseDir, 'installed_plugins.json');
  const marketplacesFile = join(baseDir, 'known_marketplaces.json');

  const installedRead = readSafeJsonInUserDir(installedFile, workspace);
  const marketplacesRead = readSafeJsonInUserDir(marketplacesFile, workspace);

  if (!installedRead.found && !marketplacesRead.found) {
    return undefined;
  }

  const problems: string[] = [];
  if (installedRead.problem) problems.push(`installed_plugins.json: ${installedRead.problem}`);
  if (marketplacesRead.problem) problems.push(`known_marketplaces.json: ${marketplacesRead.problem}`);

  const candidates: PluginImportCandidate[] = [];
  const seenIds = new Set<string>();

  if (installedRead.data !== undefined) {
    if (!isPlainObject(installedRead.data)) {
      problems.push('installed_plugins.json must be a JSON object.');
    } else {
      const pluginsMap = isPlainObject(installedRead.data.plugins) ? installedRead.data.plugins : installedRead.data;
      for (const [rawKey, rawValue] of Object.entries(pluginsMap)) {
        if (FORBIDDEN_KEYS.has(rawKey) || rawKey === 'version') continue;
        const atIdx = rawKey.indexOf('@');
        const keyPluginName = (atIdx > 0 ? rawKey.slice(0, atIdx) : rawKey).trim().toLowerCase();
        const keyMarketplace =
          atIdx > 0
            ? rawKey
                .slice(atIdx + 1)
                .trim()
                .toLowerCase() || undefined
            : undefined;

        const recordList = Array.isArray(rawValue)
          ? rawValue.filter(isPlainObject)
          : isPlainObject(rawValue)
            ? [rawValue]
            : [];
        if (recordList.length === 0) continue;

        // Prefer user-scoped record first, otherwise fall back to first valid record with an installPath.
        const orderedRecords = [
          ...recordList.filter(r => r.scope === 'user'),
          ...recordList.filter(r => r.scope !== 'user'),
        ];

        for (const rec of orderedRecords) {
          const rawInstallPath = typeof rec.installPath === 'string' ? rec.installPath.trim() : '';
          if (!rawInstallPath) continue;
          const resolved = resolveRealDirectoryWithin(rawInstallPath, canonicalHome, workspace);
          if (!resolved.realPath) {
            if (resolved.reason && resolved.reason !== 'Directory does not exist.') {
              problems.push(`${rawKey}: ${resolved.reason}`);
            }
            continue;
          }
          const parsed = tryParsePluginBestEffort(resolved.realPath, keyPluginName);
          if (!parsed) {
            problems.push(`${rawKey}: installed path is not a valid plugin package.`);
            continue;
          }
          const id = parsed.manifest.name;
          if (seenIds.has(id)) break;
          seenIds.add(id);

          const recVersion =
            typeof rec.version === 'string' && rec.version.trim().length > 0 ? rec.version.trim() : undefined;
          candidates.push({
            id,
            name: parsed.manifest.name,
            version:
              parsed.manifest.version !== '0.0.0' ? parsed.manifest.version : (recVersion ?? parsed.manifest.version),
            description: parsed.manifest.description,
            sourcePath: resolved.realPath,
            ...(keyMarketplace ? {installSpec: `${id}@${keyMarketplace}`, marketplace: keyMarketplace} : {}),
            format: parsed.format,
            alreadyInstalled: existingPluginIds.has(id),
            hasExecutables: hasExecutables(parsed),
            origin: 'Claude Code',
          });
          break;
        }
      }
    }
  }

  const marketplaces: PluginImportMarketplaceCandidate[] = [];
  if (marketplacesRead.data !== undefined) {
    if (!isPlainObject(marketplacesRead.data)) {
      problems.push('known_marketplaces.json must be a JSON object.');
    } else {
      const mktMap = isPlainObject(marketplacesRead.data.marketplaces)
        ? marketplacesRead.data.marketplaces
        : marketplacesRead.data;
      const seenMkts = new Set<string>();
      for (const [rawName, rawEntry] of Object.entries(mktMap)) {
        if (FORBIDDEN_KEYS.has(rawName)) continue;
        const mktName = rawName.trim().toLowerCase();
        if (!PLUGIN_ID_PATTERN.test(mktName) || seenMkts.has(mktName)) continue;
        const sourceValue = isPlainObject(rawEntry)
          ? extractMarketplaceSourceString(rawEntry.source ?? rawEntry, workspace)
          : extractMarketplaceSourceString(rawEntry, workspace);
        if (!sourceValue) continue;
        seenMkts.add(mktName);
        marketplaces.push({
          name: mktName,
          source: sourceValue,
          alreadyRegistered: existingMarketplaces.has(mktName),
        });
      }
    }
  }

  candidates.sort((a, b) => a.name.localeCompare(b.name));
  marketplaces.sort((a, b) => a.name.localeCompare(b.name));

  return {
    id: 'claude-code',
    label: 'Claude Code',
    path: displayHomePath(home, baseDir),
    candidates,
    ...(marketplaces.length > 0 ? {marketplaces} : {}),
    problems,
  };
}

function scanCodexSource(
  home: string,
  environment: Readonly<Record<string, string | undefined>>,
  workspace: string,
  existingPluginIds: ReadonlySet<string>,
): PluginImportSource | undefined {
  const codexHome = resolve(environment.CODEX_HOME?.trim() || join(home, '.codex'));
  const cacheDir = join(codexHome, 'plugins', 'cache');

  if (isPathInsideWorkspace(workspace, cacheDir)) {
    return {
      id: 'codex',
      label: 'Codex',
      path: displayHomePath(home, cacheDir),
      candidates: [],
      problems: ['Skipped a configuration path inside the workspace.'],
    };
  }

  let cacheStat;
  try {
    cacheStat = lstatSync(cacheDir);
  } catch (error) {
    if (isMissingFsError(error)) return undefined;
    return {
      id: 'codex',
      label: 'Codex',
      path: displayHomePath(home, cacheDir),
      candidates: [],
      problems: ['Codex plugins cache directory could not be read.'],
    };
  }

  if (cacheStat.isSymbolicLink() || !cacheStat.isDirectory()) {
    return {
      id: 'codex',
      label: 'Codex',
      path: displayHomePath(home, cacheDir),
      candidates: [],
      problems: ['Codex plugins cache must be a real directory, not a symlink.'],
    };
  }

  const canonicalCache = canonical(cacheDir);
  if (isPathInsideWorkspace(workspace, canonicalCache)) {
    return {
      id: 'codex',
      label: 'Codex',
      path: displayHomePath(home, cacheDir),
      candidates: [],
      problems: ['Skipped a configuration path inside the workspace.'],
    };
  }

  const candidates: PluginImportCandidate[] = [];
  const problems: string[] = [];
  const seenIds = new Set<string>();

  for (const mktEntry of listRealSubdirs(canonicalCache)) {
    const mktName = mktEntry.name.trim().toLowerCase();
    for (const pluginEntry of listRealSubdirs(mktEntry.abs)) {
      const versionDirs = listRealSubdirs(pluginEntry.abs).sort((a, b) => compareVersionsDesc(a.name, b.name));
      for (const verEntry of versionDirs) {
        const resolved = resolveRealDirectoryWithin(verEntry.abs, canonicalCache, workspace);
        if (!resolved.realPath) continue;
        const parsed = tryParsePluginBestEffort(resolved.realPath, pluginEntry.name.toLowerCase());
        if (!parsed) continue;
        const id = parsed.manifest.name;
        if (seenIds.has(id)) break;
        seenIds.add(id);
        candidates.push({
          id,
          name: parsed.manifest.name,
          version: parsed.manifest.version !== '0.0.0' ? parsed.manifest.version : verEntry.name,
          description: parsed.manifest.description,
          sourcePath: resolved.realPath,
          ...(PLUGIN_ID_PATTERN.test(mktName) ? {marketplace: mktName, installSpec: `${id}@${mktName}`} : {}),
          format: parsed.format,
          alreadyInstalled: existingPluginIds.has(id),
          hasExecutables: hasExecutables(parsed),
          origin: 'Codex',
        });
        break;
      }
    }
  }

  candidates.sort((a, b) => a.name.localeCompare(b.name));
  return {
    id: 'codex',
    label: 'Codex',
    path: displayHomePath(home, cacheDir),
    candidates,
    problems,
  };
}

function scanFlatPluginDirectory(
  sourceId: 'cursor' | 'gemini',
  label: string,
  dirs: readonly string[],
  home: string,
  canonicalHome: string,
  workspace: string,
  existingPluginIds: ReadonlySet<string>,
): PluginImportSource | undefined {
  const existingDirs: string[] = [];
  const problems: string[] = [];

  for (const dir of dirs) {
    if (isPathInsideWorkspace(workspace, dir)) {
      problems.push('Skipped a configuration path inside the workspace.');
      existingDirs.push(dir);
      continue;
    }
    try {
      const stat = lstatSync(dir);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        problems.push(`Skipped non-directory or symlink path ${displayHomePath(home, dir)}.`);
        existingDirs.push(dir);
        continue;
      }
      existingDirs.push(dir);
    } catch (error) {
      if (!isMissingFsError(error)) {
        problems.push(`Directory ${displayHomePath(home, dir)} could not be read.`);
        existingDirs.push(dir);
      }
    }
  }

  if (existingDirs.length === 0) return undefined;

  const candidates: PluginImportCandidate[] = [];
  const seenIds = new Set<string>();

  for (const baseDir of existingDirs) {
    const resolvedBase = resolveRealDirectoryWithin(baseDir, canonicalHome, workspace);
    if (!resolvedBase.realPath) continue;

    for (const child of listRealSubdirs(resolvedBase.realPath)) {
      const resolvedChild = resolveRealDirectoryWithin(child.abs, canonicalHome, workspace);
      if (!resolvedChild.realPath) continue;
      const parsed = tryParsePluginBestEffort(resolvedChild.realPath);
      if (parsed) {
        const id = parsed.manifest.name;
        if (seenIds.has(id)) continue;
        seenIds.add(id);
        candidates.push({
          id,
          name: parsed.manifest.name,
          version: parsed.manifest.version,
          description: parsed.manifest.description,
          sourcePath: resolvedChild.realPath,
          format: parsed.format,
          alreadyInstalled: existingPluginIds.has(id),
          hasExecutables: hasExecutables(parsed),
          origin: label,
        });
        continue;
      }

      // Allow one nested grouping level (e.g. `<org>/<plugin>`) for Cursor/Gemini directories.
      for (const grandChild of listRealSubdirs(resolvedChild.realPath)) {
        const resolvedGrand = resolveRealDirectoryWithin(grandChild.abs, canonicalHome, workspace);
        if (!resolvedGrand.realPath) continue;
        const nestedParsed = tryParsePluginBestEffort(resolvedGrand.realPath);
        if (!nestedParsed) continue;
        const id = nestedParsed.manifest.name;
        if (seenIds.has(id)) continue;
        seenIds.add(id);
        candidates.push({
          id,
          name: nestedParsed.manifest.name,
          version: nestedParsed.manifest.version,
          description: nestedParsed.manifest.description,
          sourcePath: resolvedGrand.realPath,
          format: nestedParsed.format,
          alreadyInstalled: existingPluginIds.has(id),
          hasExecutables: hasExecutables(nestedParsed),
          origin: label,
        });
      }
    }
  }

  candidates.sort((a, b) => a.name.localeCompare(b.name));
  const primaryPath = existingDirs.map(d => displayHomePath(home, d)).join(', ');
  return {
    id: sourceId,
    label,
    path: primaryPath,
    candidates,
    problems,
  };
}

/**
 * Discovers user-installed plugins from Claude Code, Codex, Cursor, and Gemini CLI home directories.
 * Never imports or scans files inside the project workspace, refuses symlinks escaping home,
 * and omits tools that are not present on disk.
 */
export function discoverPluginImports(
  existingPluginIds: ReadonlySet<string>,
  existingMarketplaces: ReadonlySet<string>,
  workspace: string,
  options?: {
    home?: string;
    environment?: Readonly<Record<string, string | undefined>>;
  },
): PluginImportSource[] {
  const environment = options?.environment ?? process.env;
  const home = resolve(
    options?.home ?? (process.platform === 'win32' ? environment.USERPROFILE : environment.HOME) ?? homedir(),
  );
  const canonicalHome = canonical(home);

  const sources: PluginImportSource[] = [];

  const claude = scanClaudeCodeSource(home, canonicalHome, workspace, existingPluginIds, existingMarketplaces);
  if (claude) sources.push(claude);

  const codex = scanCodexSource(home, environment, workspace, existingPluginIds);
  if (codex) sources.push(codex);

  const cursor = scanFlatPluginDirectory(
    'cursor',
    'Cursor',
    [join(home, '.cursor', 'plugins')],
    home,
    canonicalHome,
    workspace,
    existingPluginIds,
  );
  if (cursor) sources.push(cursor);

  const gemini = scanFlatPluginDirectory(
    'gemini',
    'Gemini CLI',
    [join(home, '.gemini', 'plugins'), join(home, '.gemini', 'extensions')],
    home,
    canonicalHome,
    workspace,
    existingPluginIds,
  );
  if (gemini) sources.push(gemini);

  return sources;
}
