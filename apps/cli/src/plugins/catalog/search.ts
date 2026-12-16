import type {PluginCatalogItem, PluginMarketplaceView} from '@cosmew/contracts';
import {CURATED_PLUGINS, OFFICIAL_CLAUDE_MARKETPLACE_NAME, OFFICIAL_CLAUDE_MARKETPLACE_REPO} from './curated-plugins';
import {searchGithubPluginRepositories} from './github-search';
import {loadOfficialMarketplaceCatalogSoft} from './marketplace-fetch';

function formatProvidesLabel(raw: string): string {
  const lower = raw.trim().toLowerCase();
  if (lower === 'mcp') return 'MCP';
  if (lower === 'lsp') return 'LSP';
  if (lower === 'skills') return 'Skills';
  if (lower === 'commands') return 'Commands';
  if (lower === 'agents') return 'Agents';
  if (lower === 'hooks') return 'Hooks';
  return raw.trim();
}

function normalizeProvidesList(list: readonly string[] | undefined): string[] | undefined {
  if (!list || list.length === 0) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    const formatted = formatProvidesLabel(item);
    if (!formatted) continue;
    const key = formatted.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(formatted);
  }
  return out.length > 0 ? out : undefined;
}

function mergeCatalogItem(existing: PluginCatalogItem, incoming: PluginCatalogItem): PluginCatalogItem {
  return {
    ...existing,
    displayName: existing.displayName ?? incoming.displayName,
    description: existing.description || incoming.description,
    category: existing.category ?? incoming.category,
    author: existing.author ?? incoming.author,
    version: existing.version ?? incoming.version,
    homepage: existing.homepage ?? incoming.homepage,
    tags: existing.tags?.length ? existing.tags : incoming.tags,
    provides: existing.provides?.length ? existing.provides : incoming.provides,
  };
}

function matchesSearchQuery(item: PluginCatalogItem, queryLower: string, tokens: readonly string[]): boolean {
  if (!queryLower) return true;
  const haystack = [
    item.name,
    item.displayName ?? '',
    item.description,
    item.category ?? '',
    item.author ?? '',
    item.marketplace ?? '',
    ...(item.tags ?? []),
    ...(item.provides ?? []),
  ]
    .join(' ')
    .toLowerCase();
  if (haystack.includes(queryLower)) return true;
  return tokens.every(token => haystack.includes(token));
}

function scoreCatalogItem(
  item: PluginCatalogItem,
  queryLower: string,
  curatedRank: ReadonlyMap<string, number>,
): number {
  const curatedIdx = curatedRank.get(item.name.toLowerCase());
  const isCurated = curatedIdx !== undefined;

  if (!queryLower) {
    if (isCurated) return 10_000 - curatedIdx;
    return item.sourceKind === 'marketplace' ? 500 : 100;
  }

  let score = 0;
  const nameLower = item.name.toLowerCase();
  const displayLower = (item.displayName ?? '').toLowerCase();
  const descLower = item.description.toLowerCase();
  const catLower = (item.category ?? '').toLowerCase();
  const tagsLower = (item.tags ?? []).map(t => t.toLowerCase());

  if (nameLower === queryLower || displayLower === queryLower) score += 120;
  else if (nameLower.startsWith(queryLower) || displayLower.startsWith(queryLower)) score += 70;
  else if (nameLower.includes(queryLower) || displayLower.includes(queryLower)) score += 45;

  if (tagsLower.some(t => t === queryLower || t.includes(queryLower)) || catLower.includes(queryLower)) {
    score += 25;
  }
  if (descLower.includes(queryLower)) score += 10;
  if (isCurated) score += 30 - Math.min(curatedIdx, 20) * 0.5;
  return score;
}

/**
 * Tìm kiếm và lọc trùng plugin trên các marketplace đã đăng ký, marketplace chính thức của Claude
 * (tải mềm kèm cache bộ nhớ + đĩa và fallback an toàn khi ngoại tuyến), danh mục tuyển chọn,
 * và tùy chọn tìm trên các kho GitHub công khai gắn nhãn plugin.
 */
export async function searchPluginCatalog(options: {
  query: string;
  category?: string;
  marketplace?: string;
  includeGitHub?: boolean;
  registeredMarketplaces: readonly PluginMarketplaceView[];
  installedIds: ReadonlySet<string>;
  cacheDir: string;
  fetcher?: typeof fetch;
  signal?: AbortSignal;
}): Promise<{entries: PluginCatalogItem[]; notices: string[]}> {
  const notices: string[] = [];
  const merged = new Map<string, PluginCatalogItem>();
  const curatedRank = new Map<string, number>();
  CURATED_PLUGINS.forEach((item, idx) => curatedRank.set(item.name.toLowerCase(), idx));

  const putItem = (item: PluginCatalogItem) => {
    const key = item.marketplace
      ? `${item.marketplace.toLowerCase()}::${item.name.toLowerCase()}`
      : `id::${item.id.toLowerCase()}`;
    const existing = merged.get(key);
    if (existing) {
      merged.set(key, mergeCatalogItem(existing, item));
    } else {
      merged.set(key, {...item});
    }
  };

  // 1. Các marketplace đã đăng ký
  const registeredNames = new Set<string>();
  for (const mkt of options.registeredMarketplaces) {
    registeredNames.add(mkt.name.toLowerCase());
    for (const entry of mkt.plugins) {
      const provides = normalizeProvidesList(entry.provides);
      putItem({
        id: entry.name,
        name: entry.name,
        ...(entry.displayName ? {displayName: entry.displayName} : {}),
        description: entry.description,
        ...(entry.category ? {category: entry.category} : {}),
        ...(entry.author ? {author: entry.author} : {}),
        ...(entry.version ? {version: entry.version} : {}),
        ...(entry.homepage ? {homepage: entry.homepage} : {}),
        ...(entry.tags?.length ? {tags: [...entry.tags]} : {}),
        ...(provides ? {provides} : {}),
        sourceKind: 'marketplace',
        marketplace: mkt.name,
        installSpec: `${entry.name}@${mkt.name}`,
        sourceSummary: entry.sourceSummary,
        tested: false,
      });
    }
  }

  // 2. Tự động tải mềm `anthropics/claude-plugins-official` khi chưa được đăng ký
  const mktFilter = options.marketplace?.trim().toLowerCase();
  const shouldFetchOfficial =
    !registeredNames.has(OFFICIAL_CLAUDE_MARKETPLACE_NAME) &&
    (!mktFilter || mktFilter === OFFICIAL_CLAUDE_MARKETPLACE_NAME);

  if (shouldFetchOfficial) {
    const official = await loadOfficialMarketplaceCatalogSoft({
      cacheDir: options.cacheDir,
      fetcher: options.fetcher,
      signal: options.signal,
    });
    if (official.notice) notices.push(official.notice);
    if (official.catalog) {
      const officialName = official.catalog.name || OFFICIAL_CLAUDE_MARKETPLACE_NAME;
      for (const entry of official.catalog.plugins) {
        const provides = normalizeProvidesList(entry.provides);
        putItem({
          id: entry.name,
          name: entry.name,
          ...(entry.displayName ? {displayName: entry.displayName} : {}),
          description: entry.description,
          ...(entry.category ? {category: entry.category} : {}),
          ...(entry.author ? {author: entry.author} : {}),
          ...(entry.version ? {version: entry.version} : {}),
          ...(entry.homepage ? {homepage: entry.homepage} : {}),
          ...(entry.tags?.length ? {tags: [...entry.tags]} : {}),
          ...(provides ? {provides} : {}),
          sourceKind: 'marketplace',
          marketplace: officialName,
          installSpec: `${entry.name}@${OFFICIAL_CLAUDE_MARKETPLACE_REPO}`,
          sourceSummary: entry.sourceSummary || OFFICIAL_CLAUDE_MARKETPLACE_REPO,
          tested: false,
        });
      }
    }
  }

  // 3. Danh mục tuyển chọn (luôn bổ sung chi tiết cho các mục chính thức khớp & làm fallback ngoại tuyến)
  for (const curated of CURATED_PLUGINS) {
    putItem(curated);
  }

  // 4. Tùy chọn tìm kiếm trực tiếp kho GitHub (chỉ đọc metadata, không bao giờ thực thi)
  const trimmedQuery = options.query.trim();
  if (options.includeGitHub === true && trimmedQuery.length >= 2 && !mktFilter) {
    const gh = await searchGithubPluginRepositories(trimmedQuery, {
      fetcher: options.fetcher,
      signal: options.signal,
    });
    if (gh.notice) notices.push(gh.notice);
    for (const item of gh.items) {
      const alreadyExists = [...merged.values()].some(
        existing =>
          existing.id.toLowerCase() === item.id.toLowerCase() ||
          existing.installSpec.toLowerCase() === item.installSpec.toLowerCase(),
      );
      if (!alreadyExists) {
        putItem(item);
      }
    }
  }

  // Lọc, gắn trạng thái đã cài đặt và xếp hạng
  const queryLower = trimmedQuery.toLowerCase();
  const queryTokens = queryLower ? queryLower.split(/\s+/).filter(Boolean) : [];
  const catFilter = options.category?.trim().toLowerCase();

  const filtered: PluginCatalogItem[] = [];
  for (const item of merged.values()) {
    if (mktFilter && (item.marketplace ?? '').toLowerCase() !== mktFilter) continue;
    if (catFilter && catFilter !== 'all' && (item.category ?? '').toLowerCase() !== catFilter) continue;
    if (!matchesSearchQuery(item, queryLower, queryTokens)) continue;
    filtered.push({
      ...item,
      installed: options.installedIds.has(item.name) || options.installedIds.has(item.id),
    });
  }

  filtered.sort((a, b) => {
    const scoreDiff = scoreCatalogItem(b, queryLower, curatedRank) - scoreCatalogItem(a, queryLower, curatedRank);
    if (scoreDiff !== 0) return scoreDiff;
    return a.name.localeCompare(b.name);
  });

  return {entries: filtered, notices};
}
