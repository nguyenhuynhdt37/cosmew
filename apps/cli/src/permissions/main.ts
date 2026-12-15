import {homedir} from 'node:os';
import type {
  HookConfigChangeSource,
  HookEventName,
  HookHandlerDefinition,
  PendingSettingsTrust,
  PermissionRuleEffect,
  PermissionRuleSet,
  PermissionSettingsFileInfo,
  PermissionSettingsPort,
  PermissionSettingsScope,
  PermissionSettingsSnapshot,
  SandboxSettingsPatch,
  SettingsStore,
  StoredSettingsHookEntry,
} from '@cosmew/contracts';
import {
  countSettingsHooks,
  describeLoosening,
  emptySettingsFile,
  mergeSettings,
  parseSettings,
  type SettingsLayer,
} from '@cosmew/security';
import {addStoredHook, listStoredHooks, removeStoredHook, setStoredHookEnabled, updateStoredHook} from './hook-crud';
import {SettingsFileLoader} from './settings-loader';
import {
  addAllowedSandboxDomain,
  addPermissionRule,
  addWorkingAdditionalDirectory,
  migrateLegacyPermissionRules,
  removePermissionRule,
  updateSandboxSettings,
} from './settings-rules';

/**
 * The Claude Code style settings files (ADR 0061), owned by the composition root:
 * `<state directory>/settings.json` (user), `<project>/.cosmew/settings.json` and
 * `<project>/.cosmew/settings.local.json`. A project `.futryn` or `.hannes` directory is renamed to
 * `.cosmew` once when `.cosmew` is absent. Precedence local > project > user; deny and ask rules of
 * every file apply, but a repository file (project/local) can loosen anything only after the user
 * approved its exact content (hash). Reads are cached by mtime/size so `status()` stays cheap.
 */

export interface FilePermissionSettingsOptions {
  /** Canonical working directory (project root). */
  workspace: string;
  /** Cosmew state directory; holds the user `settings.json`. */
  stateDirectory: string;
  store: SettingsStore;
  home?: string;
  /** ACP keeps legacy rules as a trusted overlay. Startup notice inspection skips them entirely. */
  migrateLegacyRules?: boolean | 'overlay';
  /** `--allowedTools` / `--disallowedTools` of this launch: a trusted, unstored overlay. */
  launch?: {allow?: readonly string[]; ask?: readonly string[]; deny?: readonly string[]};
  /** Invoked when a settings file's content hash or repository trust state changes after startup. */
  onConfigChange?: (change: {source: HookConfigChangeSource; filePath: string}) => void;
}

const SCOPE_NAMES: Record<PermissionSettingsScope, string> = {user: 'user', project: 'project', local: 'local'};

export class FilePermissionSettings implements PermissionSettingsPort {
  private readonly home: string;
  private readonly loader: SettingsFileLoader;
  private snapshotCache?: {key: string; value: PermissionSettingsSnapshot};
  private observedFileStates?: Record<string, string>;
  /** Directories explicitly added via `/add-dir` for this session. */
  private readonly sessionAdditionalDirectories: string[] = [];
  /** Notes about the legacy-rule migration, shown once as diagnostics. */
  private migration: string[] = [];
  private legacyOverlay: PermissionRuleSet | undefined;

  constructor(private readonly options: FilePermissionSettingsOptions) {
    this.home = options.home ?? homedir();
    this.loader = new SettingsFileLoader({
      workspace: options.workspace,
      stateDirectory: options.stateDirectory,
      store: options.store,
      onInvalidate: () => {
        this.snapshotCache = undefined;
      },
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

  /** Record before displaying, so successful startup never repeats the upgrade notice. */
  defaultsNotice(): string | undefined {
    const loaded = this.loader.load('user');
    if (loaded.diagnostics.length) return undefined;
    const raw = parseSettings(loaded.text).raw;
    if (Object.hasOwn(raw, 'sandbox') || raw.sandboxDefaultsNoticeVersion === 1) return undefined;
    try {
      this.loader.mutate('user', value => {
        value.sandboxDefaultsNoticeVersion = 1;
      });
    } catch {
      return undefined; // Do not claim a one-time notice was recorded when persistence failed.
    }
    return 'Sandbox is now off by default; shell commands use regular permissions. Run /sandbox to turn it on.';
  }

  pathOf(scope: PermissionSettingsScope): string {
    return this.loader.pathOf(scope);
  }

  settingsPaths(): Readonly<Record<PermissionSettingsScope, string>> {
    return this.loader.settingsPaths();
  }

  snapshot(): PermissionSettingsSnapshot {
    const loaded = (['user', 'project', 'local'] as const).map(scope => this.loader.load(scope));
    const loadedHooks = (['user', 'project'] as const).map(scope => this.loader.loadHooks(scope));
    const trustFlags = loaded.map(item => this.loader.isTrusted(item));
    const hooksTrustFlags = loadedHooks.map(item => this.loader.isTrusted(item));
    const snapshotKey = [
      ...loaded.map(
        (item, index) => `${this.loader.cacheKeyOf(item.path)}:${item.hash}:${trustFlags[index] ? '1' : '0'}`,
      ),
      ...loadedHooks.map(
        (item, index) => `${this.loader.cacheKeyOf(item.path)}:${item.hash}:${hooksTrustFlags[index] ? '1' : '0'}`,
      ),
      this.sessionAdditionalDirectories.join('\0'),
      String(this.migration.length),
    ].join('|');
    if (this.snapshotCache && this.snapshotCache.key === snapshotKey) return this.snapshotCache.value;
    const layers: SettingsLayer[] = [
      ...(loadedHooks[0]!.exists
        ? [
            {
              scope: 'user' as const,
              file: loadedHooks[0]!.file,
              trusted: true,
              baseDir: this.home,
            },
          ]
        : []),
      {
        scope: 'user' as const,
        file: loaded[0]!.file,
        trusted: trustFlags[0]!,
        baseDir: this.home,
      },
      ...(loadedHooks[1]!.exists
        ? [
            {
              scope: 'project' as const,
              file: loadedHooks[1]!.file,
              trusted: hooksTrustFlags[1]!,
              baseDir: this.options.workspace,
            },
          ]
        : []),
      {
        scope: 'project' as const,
        file: loaded[1]!.file,
        trusted: trustFlags[1]!,
        baseDir: this.options.workspace,
      },
      {
        scope: 'local' as const,
        file: loaded[2]!.file,
        trusted: trustFlags[2]!,
        baseDir: this.options.workspace,
      },
    ];
    const launch = this.options.launch;
    if (launch || this.legacyOverlay) {
      const file = emptySettingsFile();
      file.permissions.allow = [...(launch?.allow ?? []), ...(this.legacyOverlay?.allow ?? [])];
      file.permissions.ask = [...(launch?.ask ?? []), ...(this.legacyOverlay?.ask ?? [])];
      file.permissions.deny = [...(launch?.deny ?? []), ...(this.legacyOverlay?.deny ?? [])];
      layers.push({scope: 'cli', file, trusted: true, baseDir: this.options.workspace});
    }
    const merged = mergeSettings(layers, this.home);
    const pendingTrust: PendingSettingsTrust[] = [];
    let untrustedHooksCount = 0;
    const files: PermissionSettingsFileInfo[] = loaded.map((item, index) => {
      const trusted = trustFlags[index]!;
      if (!trusted && item.scope !== 'user') {
        untrustedHooksCount += countSettingsHooks(item.file);
        pendingTrust.push({
          scope: item.scope,
          path: item.path,
          hash: item.hash,
          grants: describeLoosening(item.file),
        });
      }
      return {
        scope: item.scope,
        path: item.path,
        exists: item.exists,
        trusted,
        rules: {
          allow: [...item.file.permissions.allow],
          ask: [...item.file.permissions.ask],
          deny: [...item.file.permissions.deny],
        },
        ...(item.file.permissions.defaultMode ? {defaultMode: item.file.permissions.defaultMode} : {}),
        allowedDomains: [...item.file.sandbox.allowedDomains],
        diagnostics: item.diagnostics,
      };
    });
    const projectHooks = loadedHooks[1]!;
    if (projectHooks.exists && !hooksTrustFlags[1]!) {
      const grants = describeLoosening(projectHooks.file);
      if (grants.length > 0) {
        untrustedHooksCount += countSettingsHooks(projectHooks.file);
        pendingTrust.push({
          scope: 'project',
          path: projectHooks.path,
          hash: projectHooks.hash,
          grants,
        });
      }
    }
    const additionalDirectories = [...new Set([...merged.additionalDirectories, ...this.sessionAdditionalDirectories])];
    const value: PermissionSettingsSnapshot = {
      rules: merged.rules,
      ...(merged.defaultMode ? {defaultMode: merged.defaultMode} : {}),
      additionalDirectories,
      sandbox: merged.sandbox,
      hooks: merged.hooks,
      untrustedHooksCount,
      files,
      pendingTrust,
      diagnostics: [
        ...loaded.flatMap(item => item.diagnostics.map(line => `${SCOPE_NAMES[item.scope]} settings: ${line}`)),
        ...loadedHooks.flatMap(item => item.diagnostics.map(line => `${SCOPE_NAMES[item.scope]} hooks: ${line}`)),
        ...this.migration,
      ],
    };
    this.snapshotCache = {key: snapshotKey, value};
    const nextStates: Record<string, string> = {
      user: `${loaded[0]!.exists ? loaded[0]!.hash : 'missing'}:${trustFlags[0] ? '1' : '0'}`,
      project: `${loaded[1]!.exists ? loaded[1]!.hash : 'missing'}:${trustFlags[1] ? '1' : '0'}`,
      local: `${loaded[2]!.exists ? loaded[2]!.hash : 'missing'}:${trustFlags[2] ? '1' : '0'}`,
      user_hooks: `${loadedHooks[0]!.exists ? loadedHooks[0]!.hash : 'missing'}:1`,
      project_hooks: `${loadedHooks[1]!.exists ? loadedHooks[1]!.hash : 'missing'}:${hooksTrustFlags[1] ? '1' : '0'}`,
    };
    const prevStates = this.observedFileStates;
    this.observedFileStates = nextStates;
    if (prevStates && this.options.onConfigChange) {
      const checks: Array<{key: string; source: HookConfigChangeSource; path: string}> = [
        {key: 'user', source: 'user_settings', path: loaded[0]!.path},
        {key: 'project', source: 'project_settings', path: loaded[1]!.path},
        {key: 'local', source: 'local_settings', path: loaded[2]!.path},
        {key: 'user_hooks', source: 'user_settings', path: loadedHooks[0]!.path},
        {key: 'project_hooks', source: 'project_settings', path: loadedHooks[1]!.path},
      ];
      for (const check of checks) {
        if (prevStates[check.key] !== nextStates[check.key]) {
          try {
            this.options.onConfigChange({
              source: check.source,
              filePath: check.path,
            });
          } catch {
            /* config-change observers must never disrupt settings loading */
          }
        }
      }
    }
    return value;
  }

  trust(path: string, hash: string, persist: boolean): void {
    this.loader.trust(path, hash, persist);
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
        onInvalidate: () => {
          this.snapshotCache = undefined;
        },
      },
      directory,
      options,
    );
  }
}
