import type {
  InstalledPluginView,
  PluginCatalogItem,
  PluginImportCandidate,
  PluginMarketplaceView,
  PluginSnapshot,
} from '@cosmew/contracts';
import {englishPluginText, type PluginTranslate} from '../presentation';
import type {OpenDialogTabItem} from '../../../ui/dialog/open-dialog';
import type {OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import {OFFICIAL_CLAUDE_MARKETPLACE, type PluginStudioTab, type VisiblePluginTab} from '../types';

function normalizeCatalogKey(item: Pick<PluginCatalogItem, 'id' | 'name' | 'marketplace' | 'installSpec'>): string {
  const spec = item.installSpec.trim().toLowerCase();
  if (spec) return spec;
  if (item.marketplace) return `${item.name.trim().toLowerCase()}@${item.marketplace.trim().toLowerCase()}`;
  return item.id.trim().toLowerCase();
}

export function resolveInitialPluginTab(
  initialTab: PluginStudioTab | undefined,
  initialQuery: string,
  initialSnapshot: PluginSnapshot,
): VisiblePluginTab {
  if (initialTab === 'Install') {
    return initialSnapshot.plugins.length > 0 ? 'Installed' : 'Browse';
  }
  if (initialTab) return initialTab;
  return initialQuery || initialSnapshot.plugins.length === 0 ? 'Browse' : 'Installed';
}

export function buildVisiblePluginTabs(opts: {
  installedCount: number;
  browseTabCount: number;
  recommendedLoaded: boolean;
  importScannedOnce: boolean;
  newPluginCount: number;
  marketplacesCount: number;
  translate: PluginTranslate;
}): readonly OpenDialogTabItem<VisiblePluginTab>[] {
  const {translate} = opts;
  return [
    {
      id: 'Installed',
      label: translate('Installed', 'Đã cài'),
      compactLabel: translate('Mine', 'Đã cài'),
      count: opts.installedCount,
    },
    {
      id: 'Browse',
      label: translate('Browse', 'Khám phá'),
      count: opts.browseTabCount > 0 || opts.recommendedLoaded ? opts.browseTabCount : undefined,
    },
    {
      id: 'Import',
      label: translate('Import', 'Nhập'),
      compactLabel: translate('Imp', 'Nhập'),
      count: opts.importScannedOnce || opts.newPluginCount > 0 ? opts.newPluginCount : undefined,
    },
    {
      id: 'Marketplaces',
      label: translate('Marketplaces', 'Kho plugin'),
      compactLabel: translate('Mkts', 'Kho'),
      count: opts.marketplacesCount,
    },
  ];
}

export function collectInstalledIds(list: readonly InstalledPluginView[]): Set<string> {
  const ids = new Set<string>();
  for (const p of list) {
    ids.add(p.id);
    if (p.source?.kind === 'marketplace') {
      ids.add(`${p.source.pluginName}@${p.source.marketplace}`);
    } else if (p.name && !p.id.includes('@')) {
      ids.add(p.name);
    }
  }
  return ids;
}

export function findInstalledByCatalogItem(
  item: PluginCatalogItem,
  list: readonly InstalledPluginView[],
): InstalledPluginView | undefined {
  const qualified = item.marketplace ? `${item.name}@${item.marketplace}` : '';
  return list.find(p => {
    if (p.id === item.id || p.id === item.installSpec || (qualified && p.id === qualified)) return true;
    if (p.source?.kind === 'marketplace') {
      if (item.marketplace) {
        return p.source.pluginName === item.name && p.source.marketplace === item.marketplace;
      }
      return p.source.pluginName === item.name;
    }
    if (item.marketplace && p.id.includes('@')) return false;
    return p.name === item.name;
  });
}

export function findInstalledByCandidate(
  candidate: PluginImportCandidate,
  list: readonly InstalledPluginView[],
): InstalledPluginView | undefined {
  const qualified = candidate.marketplace ? `${candidate.name}@${candidate.marketplace}` : '';
  return list.find(
    p =>
      p.id === candidate.id ||
      (candidate.installSpec ? p.id === candidate.installSpec : false) ||
      (qualified ? p.id === qualified : false) ||
      p.name === candidate.name,
  );
}

export function buildCatalogItemsFromMarketplaces(
  marketplaces: readonly PluginMarketplaceView[],
  selectedMarketplace?: string,
): PluginCatalogItem[] {
  const filteredMarkets =
    selectedMarketplace && selectedMarketplace !== 'All'
      ? marketplaces.filter(m => m.name === selectedMarketplace)
      : marketplaces;
  const items: PluginCatalogItem[] = [];
  for (const mkt of filteredMarkets) {
    for (const entry of mkt.plugins) {
      const qualified = `${entry.name}@${mkt.name}`;
      items.push({
        id: qualified,
        name: entry.name,
        displayName: entry.displayName,
        description: entry.description,
        category: entry.category,
        author: entry.author,
        version: entry.version,
        homepage: entry.homepage,
        tags: entry.tags,
        provides: entry.provides,
        sourceKind: 'marketplace',
        marketplace: mkt.name,
        installSpec: qualified,
        sourceSummary: entry.sourceSummary,
        tested: false,
      });
    }
  }
  return items;
}

export function mergePluginCatalogItems(
  marketplaceItems: readonly PluginCatalogItem[],
  recommendedItems: readonly PluginCatalogItem[],
  selectedMarketplace: string,
): PluginCatalogItem[] {
  const seen = new Set<string>();
  const merged: PluginCatalogItem[] = [];
  const pushUnique = (item: PluginCatalogItem) => {
    const key = normalizeCatalogKey(item);
    if (seen.has(key)) return;
    seen.add(key);
    merged.push(item);
  };
  for (const item of marketplaceItems) {
    pushUnique(item);
  }
  for (const item of recommendedItems) {
    if (selectedMarketplace !== 'All' && item.marketplace !== selectedMarketplace) continue;
    pushUnique(item);
  }
  return merged;
}

export function isCatalogItemInstalled(item: PluginCatalogItem, installedIds: ReadonlySet<string>): boolean {
  if (item.installed) return true;
  if (installedIds.has(item.id) || installedIds.has(item.installSpec)) return true;
  if (item.marketplace && installedIds.has(`${item.name}@${item.marketplace}`)) return true;
  return installedIds.has(item.name);
}

export function buildBrowseStarterOptions(
  translate: PluginTranslate = englishPluginText,
): OpenDialogSelectOption<string>[] {
  return [
    {
      id: 'starter:official',
      value: '__starter:official',
      title: translate('Add official Claude marketplace', 'Thêm kho plugin chính thức của Claude'),
      description: OFFICIAL_CLAUDE_MARKETPLACE,
      footer: translate('Recommended', 'Đề xuất'),
      footerTone: 'accent',
      detail: [
        translate(
          'Registers anthropics/claude-plugins-official so you can browse and install verified plugins with one click.',
          'Đăng ký anthropics/claude-plugins-official để bạn duyệt và cài plugin đã xác minh.',
        ),
        translate(
          'Executable hooks and MCP servers remain paused until you approve their SHA-256 hash.',
          'Hook có thể thực thi và máy chủ MCP vẫn tạm dừng cho đến khi bạn phê duyệt mã SHA-256.',
        ),
      ],
    },
    {
      id: 'starter:install',
      value: '__starter:install',
      title: translate('Install plugin from spec…', 'Cài plugin từ nguồn…'),
      description: translate(
        'owner/repo, npm:<pkg>, Git URL, or local directory',
        'owner/repo, npm:<pkg>, URL Git hoặc thư mục cục bộ',
      ),
      footer: 'ctrl+a',
      detail: [
        translate(
          'Install any Cosmew, Claude, Codex, or Cursor plugin directly by spec or path.',
          'Cài trực tiếp plugin của Cosmew, Claude, Codex hoặc Cursor từ định danh nguồn hay đường dẫn.',
        ),
      ],
    },
    {
      id: 'starter:github',
      value: '__starter:github',
      title: translate('Search GitHub plugins…', 'Tìm plugin trên GitHub…'),
      description: translate(
        'Search live GitHub repositories for installable plugins',
        'Tìm kho mã GitHub có plugin cài được',
      ),
      footer: 'ctrl+g',
      detail: [
        translate(
          'Runs live GitHub search and lets you install any matching repository with one click.',
          'Tìm trực tiếp trên GitHub rồi chọn một kho mã phù hợp để cài.',
        ),
      ],
    },
  ];
}
