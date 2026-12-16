import {join} from 'node:path';
import type {PluginManagementAction, PluginMarketplaceView, PluginSnapshot} from '@cosmew/contracts';
import type {LoadedPluginEntry, PluginManagerContext, PluginManagerOptions} from '../types';
import * as dispatch from './dispatch';
import {runPluginDoctorAsync} from './doctor/main';
import {installPluginAsync} from './ops/install-ops';
import {importLocalPlugin, installLocalPlugin, uninstallPlugin} from './ops/local-install';
import {addMarketplaceOp, refreshMarketplacesOp, removeMarketplaceOp} from './ops/marketplace-ops';
import {revokePluginTrust, setPluginEnabled, trustPlugin} from './ops/trust-ops';
import {updatePluginsAsync} from './ops/update-ops';
import * as projections from './projections';
import {readStoredRegistry} from './storage/registry-io';
import {rollbackPlugin} from './storage/rollback-store';
import {loadPluginState} from './storage/state-loader';

/**
 * Trình quản lý plugin phía host ở phạm vi người dùng (ADR 0125, ADR 0167).
 * Lưu gói đã cài tại `<stateDirectory>/plugins/<id>`, marketplace tại `<stateDirectory>/marketplaces/`,
 * và sổ đăng ký nguồn gốc/tin cậy tại `<stateDirectory>/plugins.json` (khóa SHA-256 cho hooks/MCP/LSP).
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

  private ctx(): PluginManagerContext {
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
      notifyChanged: () => dispatch.notifyPluginChanged(this.options, this.registryPath),
    };
  }

  /** Quét lại `<stateDirectory>/plugins/` và xác minh lại mã băm nội dung SHA-256 của từng plugin. */
  reload(): PluginSnapshot {
    const loaded = loadPluginState(this.pluginsDir, this.registryPath, this.redact);
    this.entries = loaded.entries;
    this.marketplaces = loaded.marketplaces;
    this.globalDiagnostics = loaded.globalDiagnostics;
    return this.snapshot();
  }
  snapshot(): PluginSnapshot {
    return projections.buildPluginSnapshot(this.pluginsDir, this.entries, this.marketplaces, this.globalDiagnostics);
  }
  activeSkillRoots() {
    return projections.collectActiveRoots(this.entries, 'skillDirs');
  }
  activeCommandRoots() {
    return projections.collectActiveRoots(this.entries, 'commandDirs');
  }
  activeAgentRoots() {
    return projections.collectActiveRoots(this.entries, 'agentDirs');
  }
  activeHooks() {
    return projections.collectActiveHooks(this.entries);
  }
  untrustedHooksCount() {
    return projections.countUntrustedHooks(this.entries);
  }
  installedHooksByEvent() {
    return projections.collectInstalledHooksByEvent(this.entries);
  }
  hookDiagnostics() {
    return projections.collectHookDiagnostics(this.entries, this.redact);
  }
  activeMcpSpecs() {
    return projections.collectActiveMcpSpecs(this.entries);
  }
  allPluginHooks() {
    return projections.collectAllPluginHooks(this.entries);
  }
  pluginMcpServerNames(id: string) {
    return projections.getPluginMcpServerNames(this.entries, id);
  }
  install(sourcePath: string, options?: {subpath?: string}) {
    return installLocalPlugin(this.ctx(), sourcePath, options);
  }
  addMarketplace(rawSource: string, ref?: string, signal?: AbortSignal) {
    return addMarketplaceOp(this.ctx(), rawSource, ref, signal);
  }
  removeMarketplace(name: string) {
    return removeMarketplaceOp(this.ctx(), name);
  }
  refreshMarketplaces(name?: string, signal?: AbortSignal) {
    return refreshMarketplacesOp(this.ctx(), name, signal);
  }
  installAsync(rawSpec: string, options?: {ref?: string; subpath?: string; signal?: AbortSignal}) {
    return installPluginAsync(this.ctx(), rawSpec, options);
  }
  updateAsync(id?: string, signal?: AbortSignal) {
    return updatePluginsAsync(this.ctx(), id, signal);
  }
  uninstall(id: string) {
    return uninstallPlugin(this.ctx(), id);
  }
  rollback(id: string) {
    return rollbackPlugin(this.ctx(), id);
  }
  recommended() {
    return dispatch.listRecommendedPlugins(this.entries, this.snapshot());
  }
  searchAsync(action: dispatch.PluginSearchInput, signal?: AbortSignal) {
    return dispatch.searchPluginsCatalogAsync(this.ctx(), this.marketplaces, action, signal);
  }
  importScan() {
    return dispatch.scanPluginImports(this.entries, this.marketplaces, this.options, this.snapshot());
  }
  importPlugin(sourcePath: string, expectedId?: string) {
    return importLocalPlugin(this.ctx(), sourcePath, expectedId);
  }
  doctorAsync(id?: string) {
    return runPluginDoctorAsync(this.ctx(), id);
  }
  setEnabled(id: string, enabled: boolean) {
    return setPluginEnabled(this.ctx(), id, enabled);
  }
  trust(id: string, expectedHash: string) {
    return trustPlugin(this.ctx(), id, expectedHash);
  }
  revokeTrust(id: string) {
    return revokePluginTrust(this.ctx(), id);
  }
  manage(action: PluginManagementAction) {
    return dispatch.dispatchPluginAction(this, action, () => this.options.onChange?.());
  }
  manageAsync(action: PluginManagementAction, signal?: AbortSignal) {
    return dispatch.dispatchPluginActionAsync(this, action, signal, () => this.options.onChange?.());
  }
}
