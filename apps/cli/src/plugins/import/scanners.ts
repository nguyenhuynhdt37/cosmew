import {lstatSync} from 'node:fs';
import {homedir} from 'node:os';
import {join, resolve} from 'node:path';
import {PLUGIN_ID_PATTERN, type PluginImportCandidate, type PluginImportSource} from '@cosmew/contracts';
import {scanClaudeCodeSource} from './claude-scanner';
import {
  canonical,
  compareVersionsDesc,
  displayHomePath,
  hasExecutables,
  isMissingFsError,
  isPathInsideWorkspace,
  listRealSubdirs,
  resolveRealDirectoryWithin,
  tryParsePluginBestEffort,
} from './fs-helpers';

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

      // Cho phép một cấp gom nhóm lồng nhau (vd `<org>/<plugin>`) đối với thư mục của Cursor/Gemini.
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
 * Tìm các plugin người dùng đã cài trong thư mục home của Claude Code, Codex, Cursor và Gemini CLI.
 * Không bao giờ nhập hay quét tệp bên trong workspace dự án, từ chối symlink trỏ ra ngoài home,
 * và bỏ qua các công cụ không có trên đĩa.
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
