import {lstatSync, readFileSync, realpathSync} from 'node:fs';
import {join, sep} from 'node:path';
import {
  inferMarketplaceProvides,
  normalizeMarketplaceSubpath,
  parseMarketplacePluginSource,
} from './marketplace-sources';
import {
  clonePlainData,
  extractAuthor,
  isPlainObject,
  isRealEntry,
  isValidPluginId,
  sanitizeHomepageUrl,
  sanitizeOneLine,
  sanitizeTags,
} from './scanner';
import {
  FORBIDDEN_KEYS,
  MARKETPLACE_CANDIDATES,
  MAX_MARKETPLACE_MANIFEST_BYTES,
  MAX_MARKETPLACE_PLUGINS,
  MAX_OVERLAY_SKILL_PATHS,
  MAX_PLUGIN_LSP_SERVERS,
  MAX_PLUGIN_MCP_SERVERS,
  type MarketplacePluginOverlay,
  type ParsedMarketplaceCatalog,
  type ParsedMarketplacePluginEntry,
} from './types';

function sanitizeRelativeOverlayPaths(raw: unknown): string[] | undefined {
  const list = typeof raw === 'string' ? [raw] : Array.isArray(raw) ? raw : undefined;
  if (!list) return undefined;
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const normalized = normalizeMarketplaceSubpath(item);
    if (!normalized) continue;
    const relPath = normalized === '.' ? '.' : `./${normalized}`;
    if (!out.includes(relPath)) out.push(relPath);
    if (out.length >= MAX_OVERLAY_SKILL_PATHS) break;
  }
  return out.length > 0 ? out : undefined;
}

function sanitizeOverlayServerMap(raw: unknown, maxServers: number): Record<string, unknown> | undefined {
  if (!isPlainObject(raw)) return undefined;
  const out: Record<string, unknown> = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    if (count >= maxServers) break;
    const cloned = clonePlainData(value);
    if (cloned !== undefined) {
      out[key] = cloned;
      count++;
    }
  }
  return count > 0 ? out : undefined;
}

function extractMarketplaceOverlay(rawEntry: Record<string, unknown>): MarketplacePluginOverlay | undefined {
  const skills = sanitizeRelativeOverlayPaths(rawEntry.skills);
  let hooks: unknown;
  if (typeof rawEntry.hooks === 'string') {
    const normalized = normalizeMarketplaceSubpath(rawEntry.hooks);
    if (normalized) hooks = normalized === '.' ? '.' : `./${normalized}`;
  } else if (isPlainObject(rawEntry.hooks)) {
    const cloned = clonePlainData(rawEntry.hooks);
    if (isPlainObject(cloned) && Object.keys(cloned).length > 0) hooks = cloned;
  }
  const mcpServers = sanitizeOverlayServerMap(rawEntry.mcpServers ?? rawEntry.mcp_servers, MAX_PLUGIN_MCP_SERVERS);
  const lspServers = sanitizeOverlayServerMap(rawEntry.lspServers ?? rawEntry.lsp_servers, MAX_PLUGIN_LSP_SERVERS);
  if (!skills && hooks === undefined && !mcpServers && !lspServers) return undefined;
  return {
    ...(skills ? {skills} : {}),
    ...(hooks !== undefined ? {hooks} : {}),
    ...(mcpServers ? {mcpServers} : {}),
    ...(lspServers ? {lspServers} : {}),
  };
}

/**
 * Bộ phân tích thuần cho giá trị JSON manifest marketplace đã giải mã (`marketplace.json`).
 * Dùng được cho cả `parseMarketplaceDirectory()` lẫn bộ tải danh mục HTTP trực tiếp mà không cần clone repo.
 */
export function parseMarketplaceManifestJson(
  parsed: unknown,
  meta: {format: 'cosmew' | 'claude' | 'codex'; manifestRelPath: string},
): ParsedMarketplaceCatalog {
  const {format, manifestRelPath} = meta;
  if (!isPlainObject(parsed)) {
    throw new Error(`Marketplace manifest "${manifestRelPath}" must be a JSON object.`);
  }
  const metadata = isPlainObject(parsed.metadata) ? parsed.metadata : undefined;
  const rawName = typeof parsed.name === 'string' ? parsed.name.trim().toLowerCase() : '';
  if (!isValidPluginId(rawName)) {
    throw new Error('Marketplace manifest "name" must match /^[a-z0-9][a-z0-9._-]{0,63}$/.');
  }
  const description = sanitizeOneLine(parsed.description ?? metadata?.description ?? '', 500);
  const diagnostics: string[] = [];

  let pluginRootPrefix: string | undefined;
  if (typeof metadata?.pluginRoot === 'string' && metadata.pluginRoot.trim()) {
    const normalizedRoot = normalizeMarketplaceSubpath(metadata.pluginRoot);
    if (!normalizedRoot) diagnostics.push(`Unsafe marketplace pluginRoot "${metadata.pluginRoot}" ignored.`);
    else if (normalizedRoot !== '.') pluginRootPrefix = normalizedRoot;
  }

  if (!Array.isArray(parsed.plugins)) {
    throw new Error(`Marketplace manifest "${manifestRelPath}" must define a "plugins" array.`);
  }

  const plugins: ParsedMarketplacePluginEntry[] = [];
  const seenNames = new Set<string>();
  const rawEntries = parsed.plugins.slice(0, MAX_MARKETPLACE_PLUGINS);
  if (parsed.plugins.length > MAX_MARKETPLACE_PLUGINS) {
    diagnostics.push(`Marketplace plugins truncated at ${MAX_MARKETPLACE_PLUGINS} entries.`);
  }
  for (const rawEntry of rawEntries) {
    if (!isPlainObject(rawEntry)) {
      diagnostics.push('Ignored non-object marketplace plugin entry.');
      continue;
    }
    const entryName = typeof rawEntry.name === 'string' ? rawEntry.name.trim() : '';
    if (!isValidPluginId(entryName) || seenNames.has(entryName)) {
      diagnostics.push(`Ignored invalid or duplicate marketplace plugin entry "${entryName}".`);
      continue;
    }
    const rawInterface = isPlainObject(rawEntry.interface) ? rawEntry.interface : undefined;
    const entryDisplayName =
      sanitizeOneLine(rawEntry.displayName ?? rawEntry.display_name ?? rawInterface?.displayName, 120) || undefined;
    const entryDescription = sanitizeOneLine(rawEntry.description ?? '', 300);
    const entryVersion = typeof rawEntry.version === 'string' ? rawEntry.version.trim().slice(0, 64) : undefined;
    const entryAuthor = extractAuthor(rawEntry.author);
    const entryHomepage = sanitizeHomepageUrl(rawEntry.homepage);
    const entryCategory = typeof rawEntry.category === 'string' ? rawEntry.category.trim().slice(0, 64) : undefined;
    const entryTags = sanitizeTags(rawEntry.tags ?? rawEntry.keywords);
    const entryStrict = typeof rawEntry.strict === 'boolean' ? rawEntry.strict : undefined;
    const resolvedSource = parseMarketplacePluginSource(rawEntry.source, entryName, pluginRootPrefix, diagnostics);
    if (!resolvedSource) continue;
    const {source, sourceSummary} = resolvedSource;

    const overlay = extractMarketplaceOverlay(rawEntry);
    const provides = inferMarketplaceProvides(rawEntry, entryName, entryCategory, source, overlay);

    seenNames.add(entryName);
    plugins.push({
      name: entryName,
      ...(entryDisplayName ? {displayName: entryDisplayName} : {}),
      ...(entryVersion ? {version: entryVersion} : {}),
      description: entryDescription,
      ...(entryAuthor ? {author: entryAuthor} : {}),
      ...(entryHomepage ? {homepage: entryHomepage} : {}),
      ...(entryCategory ? {category: entryCategory} : {}),
      ...(entryTags ? {tags: entryTags} : {}),
      ...(entryStrict !== undefined ? {strict: entryStrict} : {}),
      ...(provides ? {provides} : {}),
      ...(overlay ? {overlay} : {}),
      source,
      sourceSummary,
    });
  }

  return {
    name: rawName,
    description,
    format,
    manifestRelPath,
    plugins,
    diagnostics,
  };
}

/**
 * Phân tích thư mục repository marketplace plugin, hỗ trợ Cosmew (`.cosmew-plugin/marketplace.json`),
 * Claude Code (`.claude-plugin/marketplace.json`) và OpenAI Codex (`.agents/plugins/marketplace.json`).
 */
export function parseMarketplaceDirectory(repoDir: string): ParsedMarketplaceCatalog {
  const rootStat = lstatSync(repoDir);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error('Marketplace directory must be a real directory, not a symlink.');
  }
  const canonicalRoot = realpathSync(repoDir);
  let manifestAbs: string | undefined;
  let manifestRel = '';
  let format: 'cosmew' | 'claude' | 'codex' = 'cosmew';
  for (const candidate of MARKETPLACE_CANDIDATES) {
    const abs = join(canonicalRoot, candidate.rel);
    if (isRealEntry(abs, 'file')) {
      manifestAbs = abs;
      manifestRel = candidate.rel.split(sep).join('/');
      format = candidate.format;
      break;
    }
  }
  if (!manifestAbs) {
    throw new Error(
      'Missing marketplace manifest (expected .claude-plugin/marketplace.json, .agents/plugins/marketplace.json, or .cosmew-plugin/marketplace.json).',
    );
  }
  const stat = lstatSync(manifestAbs);
  if (stat.size > MAX_MARKETPLACE_MANIFEST_BYTES) {
    throw new Error(`Marketplace manifest exceeds ${MAX_MARKETPLACE_MANIFEST_BYTES} bytes.`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifestAbs, 'utf8'));
  } catch {
    throw new Error(`Marketplace manifest "${manifestRel}" is not valid JSON.`);
  }
  return parseMarketplaceManifestJson(parsed, {format, manifestRelPath: manifestRel});
}
