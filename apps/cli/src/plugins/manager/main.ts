import {join} from 'node:path';
import type {
  ConfiguredHook,
  HookEventName,
  PluginCatalogItem,
  PluginManagementAction,
  PluginManagementResult,
  PluginMarketplaceView,
  PluginSnapshot,
  PluginTrustState,
} from '@cosmew/contracts';
import type {McpServerSpec} from '@cosmew/mcp';
import {CURATED_PLUGINS} from '../catalog/curated-plugins';
import {searchPluginCatalog} from '../catalog/search';
import {discoverPluginImports} from '../import/scanners';
import {failPluginError, type LoadedPluginEntry, type PluginManagerContext, type PluginManagerOptions} from '../types';
import {runPluginDoctorAsync} from './doctor';
import {installPluginAsync} from './install-ops';
import {importLocalPlugin, installLocalPlugin, uninstallPlugin} from './local-install';
import {addMarketplaceOp, refreshMarketplacesOp, removeMarketplaceOp} from './marketplace-ops';
import {
  buildPluginSnapshot,
  collectActiveHooks,
  collectActiveMcpSpecs,
  collectActiveRoots,
  collectAllPluginHooks,
  collectHookDiagnostics,
  collectInstalledHooksByEvent,
  countUntrustedHooks,
  getPluginMcpServerNames,
} from './projections';
import {readStoredRegistry} from './registry-io';
import {rollbackPlugin} from './rollback-store';
import {loadPluginState} from './state-loader';
import {revokePluginTrust, setPluginEnabled, trustPlugin} from './trust-ops';
import {updatePluginsAsync} from './update-ops';

/**
 * User-scoped plugin host manager (ADR 0125, ADR 0167).
 * Stores installed packages under `<stateDirectory>/plugins/<id>`, marketplace metadata under
 * `<stateDirectory>/marketplaces/<name>.json`, and provenance/trust registry in `<stateDirectory>/plugins.json`.
 * Executable capabilities (`hooks` and `mcpServers`) stay disabled until the user approves the exact SHA-256 content hash.
 */
export class PluginManager {
  readonly pluginsDir: string;
  readonly marketplacesDir: string;
  readonly registryPath: string;
  private entries = new Map<string, LoadedPluginEntry>();
  private marketplaces: PluginMarketplaceView[] = [];
  private globalDiagnostics: string[] = [];
  private readonly redact: (text: string) => string;
  private rollbackSeq = 0;

  constructor(private readonly options: PluginManagerOptions) {
    this.pluginsDir = join(options.directory, 'plugins');
    this.marketplacesDir = join(options.directory, 'marketplaces');
    this.registryPath = join(options.directory, 'plugins.json');
    this.redact = options.redact ?? (text => text);
    this.reload();
  }

  private emitConfigChange(filePath = this.registryPath): void {
    try {
      this.options.onConfigChange?.({
        source: 'plugin_settings',
        filePath,
      });
    } catch {
      /* config-change observers must never disrupt plugin operations */
    }
  }

  private createContext(): PluginManagerContext {
    return {
      pluginsDir: this.pluginsDir,
      marketplacesDir: this.marketplacesDir,
      registryPath: this.registryPath,
      options: this.options,
      redact: this.redact,
      getEntries: () => this.entries,
      nextRollbackSeq: () => ++this.rollbackSeq,
      readRegistry: () => readStoredRegistry(this.registryPath, this.globalDiagnostics),
      reload: () => this.reload(),
      snapshot: () => this.snapshot(),
      notifyChanged: () => {
        this.options.onChange?.();
        this.emitConfigChange();
      },
    };
  }

  /** Rescan `<stateDirectory>/plugins/` and re-verify every plugin's SHA-256 content hash. */
  reload(): PluginSnapshot {
    const loaded = loadPluginState(this.pluginsDir, this.registryPath, this.redact);
    this.entries = loaded.entries;
    this.marketplaces = loaded.marketplaces;
    this.globalDiagnostics = loaded.globalDiagnostics;
    return this.snapshot();
  }

  snapshot(): PluginSnapshot {
    return buildPluginSnapshot(this.pluginsDir, this.entries, this.marketplaces, this.globalDiagnostics);
  }

  activeSkillRoots(): {path: string; pluginId: string}[] {
    return collectActiveRoots(this.entries, 'skillDirs');
  }

  activeCommandRoots(): {path: string; pluginId: string}[] {
    return collectActiveRoots(this.entries, 'commandDirs');
  }

  activeAgentRoots(): {path: string; pluginId: string}[] {
    return collectActiveRoots(this.entries, 'agentDirs');
  }

  /** Only hooks from enabled plugins whose current SHA-256 matches the user's explicit trust approval. */
  activeHooks(): ConfiguredHook[] {
    return collectActiveHooks(this.entries);
  }

  untrustedHooksCount(): number {
    return countUntrustedHooks(this.entries);
  }

  /** Counts parsed plugin hooks grouped by event (including disabled or untrusted plugins). */
  installedHooksByEvent(): Partial<Record<HookEventName, number>> {
    return collectInstalledHooksByEvent(this.entries);
  }

  /** Collects concise hook-related diagnostics across loaded plugins for HooksSnapshot surfacing. */
  hookDiagnostics(): string[] {
    return collectHookDiagnostics(this.entries, this.redact);
  }

  /** Only MCP server specs from enabled, SHA-256 trusted plugins. User `mcp.json` still takes precedence in McpManager. */
  activeMcpSpecs(): McpServerSpec[] {
    return collectActiveMcpSpecs(this.entries);
  }

  /** Returns parsed hooks for every installed plugin that defines hooks (regardless of enabled/trust state). */
  allPluginHooks(): Array<{
    pluginId: string;
    enabled: boolean;
    trustState: PluginTrustState;
    hooks: ConfiguredHook[];
  }> {
    return collectAllPluginHooks(this.entries);
  }

  /** Returns MCP server names declared by an installed plugin (or an empty array if not found). */
  pluginMcpServerNames(id: string): string[] {
    return getPluginMcpServerNames(this.entries, id);
  }

  install(sourcePath: string, options?: {subpath?: string}): PluginManagementResult {
    return installLocalPlugin(this.createContext(), sourcePath, options);
  }

  async addMarketplace(rawSource: string, ref?: string, signal?: AbortSignal): Promise<PluginManagementResult> {
    return addMarketplaceOp(this.createContext(), rawSource, ref, signal);
  }

  removeMarketplace(name: string): PluginManagementResult {
    return removeMarketplaceOp(this.createContext(), name);
  }

  async refreshMarketplaces(name?: string, signal?: AbortSignal): Promise<PluginManagementResult> {
    return refreshMarketplacesOp(this.createContext(), name, signal);
  }

  async installAsync(
    rawSpec: string,
    options?: {ref?: string; subpath?: string; signal?: AbortSignal},
  ): Promise<PluginManagementResult> {
    return installPluginAsync(this.createContext(), rawSpec, options);
  }

  async updateAsync(id?: string, signal?: AbortSignal): Promise<PluginManagementResult> {
    return updatePluginsAsync(this.createContext(), id, signal);
  }

  uninstall(id: string): PluginManagementResult {
    return uninstallPlugin(this.createContext(), id);
  }

  /** Restores the most recent saved rollback snapshot for an installed plugin while preserving SHA-256 trust invariants. */
  rollback(id: string): PluginManagementResult {
    return rollbackPlugin(this.createContext(), id);
  }

  recommended(): PluginManagementResult {
    const installedIds = new Set<string>(this.entries.keys());
    const entries: PluginCatalogItem[] = CURATED_PLUGINS.map(item => ({
      ...item,
      installed: installedIds.has(item.name) || installedIds.has(item.id),
    }));
    return {
      ok: true,
      message: `Loaded ${entries.length} recommended plugins.`,
      entries,
      snapshot: this.snapshot(),
    };
  }

  async searchAsync(
    action: {query: string; category?: string; marketplace?: string; includeGitHub?: boolean},
    signal?: AbortSignal,
  ): Promise<PluginManagementResult> {
    const installedIds = new Set<string>(this.entries.keys());
    const result = await searchPluginCatalog({
      query: action.query,
      category: action.category,
      marketplace: action.marketplace,
      includeGitHub: action.includeGitHub,
      registeredMarketplaces: this.marketplaces,
      installedIds,
      cacheDir: this.marketplacesDir,
      fetcher: this.options.fetch,
      signal,
    });
    const baseMsg = `Found ${result.entries.length} plugin${result.entries.length === 1 ? '' : 's'}${action.query.trim() ? ` matching "${action.query.trim()}"` : ''}.`;
    const message = result.notices.length > 0 ? `${baseMsg} ${result.notices.join(' ')}` : baseMsg;
    return {
      ok: true,
      message,
      entries: result.entries,
      snapshot: this.snapshot(),
    };
  }

  importScan(): PluginManagementResult {
    const existingIds = new Set<string>(this.entries.keys());
    const existingMarketplaces = new Set<string>(this.marketplaces.map(m => m.name.toLowerCase()));
    const workspace = this.options.workspace ?? process.cwd();
    const importSources = discoverPluginImports(existingIds, existingMarketplaces, workspace);
    const totalCandidates = importSources.reduce((sum, src) => sum + src.candidates.length, 0);
    return {
      ok: true,
      message:
        importSources.length === 0
          ? 'No external plugin installations detected in user home directories.'
          : `Detected ${totalCandidates} plugin candidate${totalCandidates === 1 ? '' : 's'} across ${importSources.length} source${importSources.length === 1 ? '' : 's'}.`,
      importSources,
      snapshot: this.snapshot(),
    };
  }

  importPlugin(sourcePath: string, expectedId?: string): PluginManagementResult {
    return importLocalPlugin(this.createContext(), sourcePath, expectedId);
  }

  async doctorAsync(id?: string): Promise<PluginManagementResult> {
    return runPluginDoctorAsync(this.createContext(), id);
  }

  setEnabled(id: string, enabled: boolean): PluginManagementResult {
    return setPluginEnabled(this.createContext(), id, enabled);
  }

  /** Approve executable capabilities (`hooks` / `mcpServers`) for the exact SHA-256 hash shown to the user (TOCTOU-safe). */
  trust(id: string, expectedHash: string): PluginManagementResult {
    return trustPlugin(this.createContext(), id, expectedHash);
  }

  revokeTrust(id: string): PluginManagementResult {
    return revokePluginTrust(this.createContext(), id);
  }

  manage(action: PluginManagementAction): PluginManagementResult {
    switch (action.type) {
      case 'install':
        return this.install(action.sourcePath, {subpath: action.subpath});
      case 'uninstall':
        return this.uninstall(action.id);
      case 'enable':
        return this.setEnabled(action.id, true);
      case 'disable':
        return this.setEnabled(action.id, false);
      case 'trust':
        return this.trust(action.id, action.hash);
      case 'revoke':
        return this.revokeTrust(action.id);
      case 'marketplace_remove':
        return this.removeMarketplace(action.name);
      case 'recommended':
        return this.recommended();
      case 'import-scan':
        return this.importScan();
      case 'import':
        return this.importPlugin(action.sourcePath, action.expectedId);
      case 'rollback':
        return this.rollback(action.id);
      case 'update':
      case 'marketplace_add':
      case 'marketplace_refresh':
      case 'search':
      case 'doctor':
        failPluginError('UNSUPPORTED', `Action "${action.type}" requires manageAsync().`);
      case 'reload': {
        const snapshot = this.reload();
        this.options.onChange?.();
        return {
          ok: true,
          message: `Reloaded ${snapshot.plugins.length} plugin${snapshot.plugins.length === 1 ? '' : 's'}${snapshot.untrustedCount ? ` (${snapshot.untrustedCount} awaiting trust)` : ''}.`,
          snapshot,
        };
      }
    }
  }

  async manageAsync(action: PluginManagementAction, signal?: AbortSignal): Promise<PluginManagementResult> {
    switch (action.type) {
      case 'install':
        return this.installAsync(action.sourcePath, {ref: action.ref, subpath: action.subpath, signal});
      case 'update':
        return this.updateAsync(action.id, signal);
      case 'marketplace_add':
        return this.addMarketplace(action.source, action.ref, signal);
      case 'marketplace_refresh':
        return this.refreshMarketplaces(action.name, signal);
      case 'marketplace_remove':
        return this.removeMarketplace(action.name);
      case 'search':
        return this.searchAsync(action, signal);
      case 'doctor':
        return this.doctorAsync(action.id);
      case 'recommended':
        return this.recommended();
      case 'import-scan':
        return this.importScan();
      case 'import':
        return this.importPlugin(action.sourcePath, action.expectedId);
      case 'rollback':
        return this.rollback(action.id);
      default:
        return this.manage(action);
    }
  }
}
