import type {
  HookConfigChangeSource,
  PendingSettingsTrust,
  PermissionRuleSet,
  PermissionSettingsFileInfo,
  PermissionSettingsScope,
  PermissionSettingsSnapshot,
} from '@cosmew/contracts';
import {
  countSettingsHooks,
  describeLoosening,
  emptySettingsFile,
  mergeSettings,
  type SettingsLayer,
} from '@cosmew/security';
import type {LoadedSettingsFile, SettingsFileLoader} from './settings-loader';

const SCOPE_NAMES: Record<PermissionSettingsScope, string> = {user: 'user', project: 'project', local: 'local'};

export interface PermissionSnapshotState {
  cache?: {key: string; value: PermissionSettingsSnapshot};
  observedFileStates?: Record<string, string>;
}

export interface PermissionSnapshotInputs {
  loader: SettingsFileLoader;
  workspace: string;
  home: string;
  launch?: {allow?: readonly string[]; ask?: readonly string[]; deny?: readonly string[]};
  legacyOverlay?: PermissionRuleSet;
  sessionAdditionalDirectories: readonly string[];
  migration: readonly string[];
  onConfigChange?: (change: {source: HookConfigChangeSource; filePath: string}) => void;
}

function buildSnapshotKey(
  loader: SettingsFileLoader,
  loaded: readonly LoadedSettingsFile[],
  trustFlags: readonly boolean[],
  loadedHooks: readonly LoadedSettingsFile[],
  hooksTrustFlags: readonly boolean[],
  sessionAdditionalDirectories: readonly string[],
  migrationCount: number,
): string {
  return [
    ...loaded.map((item, index) => `${loader.cacheKeyOf(item.path)}:${item.hash}:${trustFlags[index] ? '1' : '0'}`),
    ...loadedHooks.map(
      (item, index) => `${loader.cacheKeyOf(item.path)}:${item.hash}:${hooksTrustFlags[index] ? '1' : '0'}`,
    ),
    sessionAdditionalDirectories.join('\0'),
    String(migrationCount),
  ].join('|');
}

function buildSettingsLayers(
  loaded: readonly LoadedSettingsFile[],
  trustFlags: readonly boolean[],
  loadedHooks: readonly LoadedSettingsFile[],
  hooksTrustFlags: readonly boolean[],
  inputs: Pick<PermissionSnapshotInputs, 'home' | 'workspace' | 'launch' | 'legacyOverlay'>,
): SettingsLayer[] {
  const layers: SettingsLayer[] = [
    ...(loadedHooks[0]!.exists
      ? [{scope: 'user' as const, file: loadedHooks[0]!.file, trusted: true, baseDir: inputs.home}]
      : []),
    {scope: 'user' as const, file: loaded[0]!.file, trusted: trustFlags[0]!, baseDir: inputs.home},
    ...(loadedHooks[1]!.exists
      ? [
          {
            scope: 'project' as const,
            file: loadedHooks[1]!.file,
            trusted: hooksTrustFlags[1]!,
            baseDir: inputs.workspace,
          },
        ]
      : []),
    {scope: 'project' as const, file: loaded[1]!.file, trusted: trustFlags[1]!, baseDir: inputs.workspace},
    {scope: 'local' as const, file: loaded[2]!.file, trusted: trustFlags[2]!, baseDir: inputs.workspace},
  ];
  if (inputs.launch || inputs.legacyOverlay) {
    const file = emptySettingsFile();
    file.permissions.allow = [...(inputs.launch?.allow ?? []), ...(inputs.legacyOverlay?.allow ?? [])];
    file.permissions.ask = [...(inputs.launch?.ask ?? []), ...(inputs.legacyOverlay?.ask ?? [])];
    file.permissions.deny = [...(inputs.launch?.deny ?? []), ...(inputs.legacyOverlay?.deny ?? [])];
    layers.push({scope: 'cli', file, trusted: true, baseDir: inputs.workspace});
  }
  return layers;
}

function collectFilesAndPendingTrust(
  loaded: readonly LoadedSettingsFile[],
  trustFlags: readonly boolean[],
  projectHooks: LoadedSettingsFile,
  projectHooksTrusted: boolean,
): {files: PermissionSettingsFileInfo[]; pendingTrust: PendingSettingsTrust[]; untrustedHooksCount: number} {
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
  if (projectHooks.exists && !projectHooksTrusted) {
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
  return {files, pendingTrust, untrustedHooksCount};
}

function observeConfigChanges(
  state: PermissionSnapshotState,
  loaded: readonly LoadedSettingsFile[],
  trustFlags: readonly boolean[],
  loadedHooks: readonly LoadedSettingsFile[],
  hooksTrustFlags: readonly boolean[],
  onConfigChange?: (change: {source: HookConfigChangeSource; filePath: string}) => void,
): void {
  const nextStates: Record<string, string> = {
    user: `${loaded[0]!.exists ? loaded[0]!.hash : 'missing'}:${trustFlags[0] ? '1' : '0'}`,
    project: `${loaded[1]!.exists ? loaded[1]!.hash : 'missing'}:${trustFlags[1] ? '1' : '0'}`,
    local: `${loaded[2]!.exists ? loaded[2]!.hash : 'missing'}:${trustFlags[2] ? '1' : '0'}`,
    user_hooks: `${loadedHooks[0]!.exists ? loadedHooks[0]!.hash : 'missing'}:1`,
    project_hooks: `${loadedHooks[1]!.exists ? loadedHooks[1]!.hash : 'missing'}:${hooksTrustFlags[1] ? '1' : '0'}`,
  };
  const prevStates = state.observedFileStates;
  state.observedFileStates = nextStates;
  if (!prevStates || !onConfigChange) return;
  const checks: Array<{key: string; source: HookConfigChangeSource; path: string}> = [
    {key: 'user', source: 'user_settings', path: loaded[0]!.path},
    {key: 'project', source: 'project_settings', path: loaded[1]!.path},
    {key: 'local', source: 'local_settings', path: loaded[2]!.path},
    {key: 'user_hooks', source: 'user_settings', path: loadedHooks[0]!.path},
    {key: 'project_hooks', source: 'project_settings', path: loadedHooks[1]!.path},
  ];
  for (const check of checks) {
    if (prevStates[check.key] === nextStates[check.key]) continue;
    try {
      onConfigChange({source: check.source, filePath: check.path});
    } catch {
      /* các observer theo dõi đổi cấu hình không được làm gián đoạn việc tải settings */
    }
  }
}

export function buildPermissionSnapshot(
  inputs: PermissionSnapshotInputs,
  state: PermissionSnapshotState,
): PermissionSettingsSnapshot {
  const loaded = (['user', 'project', 'local'] as const).map(scope => inputs.loader.load(scope));
  const loadedHooks = (['user', 'project'] as const).map(scope => inputs.loader.loadHooks(scope));
  const trustFlags = loaded.map(item => inputs.loader.isTrusted(item));
  const hooksTrustFlags = loadedHooks.map(item => inputs.loader.isTrusted(item));
  const snapshotKey = buildSnapshotKey(
    inputs.loader,
    loaded,
    trustFlags,
    loadedHooks,
    hooksTrustFlags,
    inputs.sessionAdditionalDirectories,
    inputs.migration.length,
  );
  if (state.cache && state.cache.key === snapshotKey) return state.cache.value;

  const layers = buildSettingsLayers(loaded, trustFlags, loadedHooks, hooksTrustFlags, inputs);
  const merged = mergeSettings(layers, inputs.home);
  const {files, pendingTrust, untrustedHooksCount} = collectFilesAndPendingTrust(
    loaded,
    trustFlags,
    loadedHooks[1]!,
    hooksTrustFlags[1]!,
  );
  const additionalDirectories = [...new Set([...merged.additionalDirectories, ...inputs.sessionAdditionalDirectories])];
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
      ...inputs.migration,
    ],
  };
  state.cache = {key: snapshotKey, value};
  observeConfigChanges(state, loaded, trustFlags, loadedHooks, hooksTrustFlags, inputs.onConfigChange);
  return value;
}
