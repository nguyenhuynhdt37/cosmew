import {join} from 'node:path';
import {
  PLUGIN_ID_PATTERN,
  type PluginImportCandidate,
  type PluginImportMarketplaceCandidate,
  type PluginImportSource,
} from '@cosmew/contracts';
import {FORBIDDEN_KEYS, isPlainObject} from '../types';
import {
  displayHomePath,
  extractMarketplaceSourceString,
  hasExecutables,
  readSafeJsonInUserDir,
  resolveRealDirectoryWithin,
  tryParsePluginBestEffort,
} from './fs-helpers';

export function scanClaudeCodeSource(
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

        // Ưu tiên bản ghi phạm vi người dùng trước, nếu không thì fallback về bản ghi hợp lệ đầu tiên có installPath.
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
