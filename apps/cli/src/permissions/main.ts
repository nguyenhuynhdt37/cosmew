import {homedir} from 'node:os';
import type {
  HookConfigChangeSource,
  HookEventName,
  HookHandlerDefinition,
  PermissionRuleEffect,
  PermissionRuleSet,
  PermissionSettingsPort,
  PermissionSettingsScope,
  PermissionSettingsSnapshot,
  SandboxSettingsPatch,
  SettingsStore,
  StoredSettingsHookEntry,
} from '@cosmew/contracts';
import {
  addStoredHook,
  listStoredHooks,
  removeStoredHook,
  setStoredHookEnabled,
  updateStoredHook,
} from './hooks-store/crud';
import {SettingsFileLoader} from './settings-loader';
import {
  addAllowedSandboxDomain,
  addPermissionRule,
  addWorkingAdditionalDirectory,
  migrateLegacyPermissionRules,
  recordSandboxDefaultsNotice,
  removePermissionRule,
  updateSandboxSettings,
} from './settings-rules';
import {buildPermissionSnapshot, type PermissionSnapshotState} from './snapshot-builder';

/**
 * Các tệp settings theo chuẩn Claude Code (ADR 0061): `<state>/settings.json` (user),
 * `<project>/.cosmew/settings.json` và `<project>/.cosmew/settings.local.json`.
 * Thứ tự ưu tiên local > project > user; tệp repository chỉ được nới quyền sau khi xác thực đúng SHA-256.
 */
export interface FilePermissionSettingsOptions {
  workspace: string;
  stateDirectory: string;
  store: SettingsStore;
  home?: string;
  migrateLegacyRules?: boolean | 'overlay';
  launch?: {allow?: readonly string[]; ask?: readonly string[]; deny?: readonly string[]};
  onConfigChange?: (change: {source: HookConfigChangeSource; filePath: string}) => void;
}

export class FilePermissionSettings implements PermissionSettingsPort {
  private readonly home: string;
  private readonly loader: SettingsFileLoader;
  private readonly snapshotState: PermissionSnapshotState = {};
  private readonly sessionAdditionalDirectories: string[] = [];
  private migration: string[] = [];
  private legacyOverlay: PermissionRuleSet | undefined;
  private readonly invalidateCache = () => {
    this.snapshotState.cache = undefined;
  };

  constructor(private readonly options: FilePermissionSettingsOptions) {
    this.home = options.home ?? homedir();
    this.loader = new SettingsFileLoader({
      workspace: options.workspace,
      stateDirectory: options.stateDirectory,
      store: options.store,
      onInvalidate: this.invalidateCache,
    });
    if (options.migrateLegacyRules !== false) {
      const migrated = migrateLegacyPermissionRules(this.loader, {
        workspace: options.workspace,
        store: options.store,
        mode: options.migrateLegacyRules,
      });
      this.legacyOverlay = migrated.legacyOverlay;
      this.migration = migrated.migration;
    }
  }

  defaultsNotice(): string | undefined {
    return recordSandboxDefaultsNotice(this.loader);
  }
  pathOf(scope: PermissionSettingsScope): string {
    return this.loader.pathOf(scope);
  }
  settingsPaths(): Readonly<Record<PermissionSettingsScope, string>> {
    return this.loader.settingsPaths();
  }
  trust(path: string, hash: string, persist: boolean): void {
    this.loader.trust(path, hash, persist);
  }

  snapshot(): PermissionSettingsSnapshot {
    return buildPermissionSnapshot(
      {
        loader: this.loader,
        workspace: this.options.workspace,
        home: this.home,
        launch: this.options.launch,
        legacyOverlay: this.legacyOverlay,
        sessionAdditionalDirectories: this.sessionAdditionalDirectories,
        migration: this.migration,
        onConfigChange: this.options.onConfigChange,
      },
      this.snapshotState,
    );
  }

  listHooks(): StoredSettingsHookEntry[] {
    return listStoredHooks(this.loader);
  }
  addHook(
    scope: PermissionSettingsScope,
    event: HookEventName,
    definition: HookHandlerDefinition,
    matcher?: string,
  ): StoredSettingsHookEntry {
    return addStoredHook(this.loader, scope, event, definition, matcher);
  }
  updateHook(
    id: string,
    event: HookEventName,
    definition: HookHandlerDefinition,
    matcher?: string,
    targetScope?: PermissionSettingsScope,
  ): StoredSettingsHookEntry {
    return updateStoredHook(this.loader, id, event, definition, matcher, targetScope);
  }
  removeHook(id: string): boolean {
    return removeStoredHook(this.loader, id);
  }
  setHookEnabled(id: string, enabled: boolean): StoredSettingsHookEntry {
    return setStoredHookEnabled(this.loader, id, enabled);
  }

  addRule(scope: PermissionSettingsScope, effect: PermissionRuleEffect, rule: string): void {
    addPermissionRule(this.loader, scope, effect, rule);
  }
  removeRule(scope: PermissionSettingsScope, effect: PermissionRuleEffect, rule: string): void {
    removePermissionRule(this.loader, scope, effect, rule);
  }
  updateSandbox(patch: SandboxSettingsPatch): void {
    updateSandboxSettings(this.loader, patch);
  }
  addAllowedDomain(scope: PermissionSettingsScope, domain: string): void {
    addAllowedSandboxDomain(this.loader, scope, domain);
  }
  addAdditionalDirectory(directory: string, options: {persist?: boolean} = {}): string {
    return addWorkingAdditionalDirectory(
      this.loader,
      {
        workspace: this.options.workspace,
        stateDirectory: this.options.stateDirectory,
        home: this.home,
        sessionAdditionalDirectories: this.sessionAdditionalDirectories,
        onInvalidate: this.invalidateCache,
      },
      directory,
      options,
    );
  }
}
