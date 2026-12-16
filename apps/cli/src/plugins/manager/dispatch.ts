import type {
  PluginCatalogItem,
  PluginManagementAction,
  PluginManagementResult,
  PluginMarketplaceView,
  PluginSnapshot,
} from '@cosmew/contracts';
import {CURATED_PLUGINS} from '../catalog/curated-plugins';
import {searchPluginCatalog} from '../catalog/search';
import {discoverPluginImports} from '../import/scanners';
import {failPluginError, type LoadedPluginEntry, type PluginManagerContext, type PluginManagerOptions} from '../types';

export interface PluginSearchInput {
  query: string;
  category?: string;
  marketplace?: string;
  includeGitHub?: boolean;
}

export function notifyPluginChanged(options: PluginManagerOptions, registryPath: string): void {
  options.onChange?.();
  try {
    options.onConfigChange?.({source: 'plugin_settings', filePath: registryPath});
  } catch {
    /* các observer theo dõi đổi cấu hình không được làm gián đoạn thao tác plugin */
  }
}

export interface PluginActionTarget {
  reload(): PluginSnapshot;
  install(sourcePath: string, options?: {subpath?: string}): PluginManagementResult;
  installAsync(
    rawSpec: string,
    options?: {ref?: string; subpath?: string; signal?: AbortSignal},
  ): Promise<PluginManagementResult>;
  uninstall(id: string): PluginManagementResult;
  setEnabled(id: string, enabled: boolean): PluginManagementResult;
  trust(id: string, expectedHash: string): PluginManagementResult;
  revokeTrust(id: string): PluginManagementResult;
  updateAsync(id?: string, signal?: AbortSignal): Promise<PluginManagementResult>;
  addMarketplace(rawSource: string, ref?: string, signal?: AbortSignal): Promise<PluginManagementResult>;
  removeMarketplace(name: string): PluginManagementResult;
  refreshMarketplaces(name?: string, signal?: AbortSignal): Promise<PluginManagementResult>;
  recommended(): PluginManagementResult;
  searchAsync(
    action: {query: string; category?: string; marketplace?: string; includeGitHub?: boolean},
    signal?: AbortSignal,
  ): Promise<PluginManagementResult>;
  importScan(): PluginManagementResult;
  importPlugin(sourcePath: string, expectedId?: string): PluginManagementResult;
  rollback(id: string): PluginManagementResult;
  doctorAsync(id?: string): Promise<PluginManagementResult>;
}

export function listRecommendedPlugins(
  entries: ReadonlyMap<string, LoadedPluginEntry>,
  snapshot: PluginSnapshot,
): PluginManagementResult {
  const installedIds = new Set<string>(entries.keys());
  const items: PluginCatalogItem[] = CURATED_PLUGINS.map(item => ({
    ...item,
    installed: installedIds.has(item.name) || installedIds.has(item.id),
  }));
  return {
    ok: true,
    message: `Loaded ${items.length} recommended plugins.`,
    entries: items,
    snapshot,
  };
}

export async function searchPluginsCatalogAsync(
  ctx: PluginManagerContext,
  marketplaces: readonly PluginMarketplaceView[],
  action: {query: string; category?: string; marketplace?: string; includeGitHub?: boolean},
  signal?: AbortSignal,
): Promise<PluginManagementResult> {
  const result = await searchPluginCatalog({
    query: action.query,
    category: action.category,
    marketplace: action.marketplace,
    includeGitHub: action.includeGitHub,
    registeredMarketplaces: [...marketplaces],
    installedIds: new Set<string>(ctx.getEntries().keys()),
    cacheDir: ctx.marketplacesDir,
    fetcher: ctx.options.fetch,
    signal,
  });
  const trimmedQuery = action.query.trim();
  const baseMsg = `Found ${result.entries.length} plugin${result.entries.length === 1 ? '' : 's'}${trimmedQuery ? ` matching "${trimmedQuery}"` : ''}.`;
  return {
    ok: true,
    message: result.notices.length > 0 ? `${baseMsg} ${result.notices.join(' ')}` : baseMsg,
    entries: result.entries,
    snapshot: ctx.snapshot(),
  };
}

export function scanPluginImports(
  entries: ReadonlyMap<string, LoadedPluginEntry>,
  marketplaces: readonly PluginMarketplaceView[],
  options: PluginManagerOptions,
  snapshot: PluginSnapshot,
): PluginManagementResult {
  const existingIds = new Set<string>(entries.keys());
  const existingMarketplaces = new Set<string>(marketplaces.map(m => m.name.toLowerCase()));
  const importSources = discoverPluginImports(existingIds, existingMarketplaces, options.workspace ?? process.cwd());
  const totalCandidates = importSources.reduce((sum, src) => sum + src.candidates.length, 0);
  return {
    ok: true,
    message:
      importSources.length === 0
        ? 'No external plugin installations detected in user home directories.'
        : `Detected ${totalCandidates} plugin candidate${totalCandidates === 1 ? '' : 's'} across ${importSources.length} source${importSources.length === 1 ? '' : 's'}.`,
    importSources,
    snapshot,
  };
}

export function dispatchPluginAction(
  target: PluginActionTarget,
  action: PluginManagementAction,
  onReload?: () => void,
): PluginManagementResult {
  switch (action.type) {
    case 'install':
      return target.install(action.sourcePath, {subpath: action.subpath});
    case 'uninstall':
      return target.uninstall(action.id);
    case 'enable':
      return target.setEnabled(action.id, true);
    case 'disable':
      return target.setEnabled(action.id, false);
    case 'trust':
      return target.trust(action.id, action.hash);
    case 'revoke':
      return target.revokeTrust(action.id);
    case 'marketplace_remove':
      return target.removeMarketplace(action.name);
    case 'recommended':
      return target.recommended();
    case 'import-scan':
      return target.importScan();
    case 'import':
      return target.importPlugin(action.sourcePath, action.expectedId);
    case 'rollback':
      return target.rollback(action.id);
    case 'update':
    case 'marketplace_add':
    case 'marketplace_refresh':
    case 'search':
    case 'doctor':
      failPluginError('UNSUPPORTED', `Action "${action.type}" requires manageAsync().`);
    case 'reload': {
      const snapshot = target.reload();
      onReload?.();
      return {
        ok: true,
        message: `Reloaded ${snapshot.plugins.length} plugin${snapshot.plugins.length === 1 ? '' : 's'}${snapshot.untrustedCount ? ` (${snapshot.untrustedCount} awaiting trust)` : ''}.`,
        snapshot,
      };
    }
  }
}

export async function dispatchPluginActionAsync(
  target: PluginActionTarget,
  action: PluginManagementAction,
  signal?: AbortSignal,
  onReload?: () => void,
): Promise<PluginManagementResult> {
  switch (action.type) {
    case 'install':
      return target.installAsync(action.sourcePath, {ref: action.ref, subpath: action.subpath, signal});
    case 'update':
      return target.updateAsync(action.id, signal);
    case 'marketplace_add':
      return target.addMarketplace(action.source, action.ref, signal);
    case 'marketplace_refresh':
      return target.refreshMarketplaces(action.name, signal);
    case 'marketplace_remove':
      return target.removeMarketplace(action.name);
    case 'search':
      return target.searchAsync(action, signal);
    case 'doctor':
      return target.doctorAsync(action.id);
    case 'recommended':
      return target.recommended();
    case 'import-scan':
      return target.importScan();
    case 'import':
      return target.importPlugin(action.sourcePath, action.expectedId);
    case 'rollback':
      return target.rollback(action.id);
    default:
      return dispatchPluginAction(target, action, onReload);
  }
}
