import {
  PLUGIN_ID_PATTERN,
  type ConfiguredHook,
  type HookEventName,
  type PluginMarketplaceView,
  type PluginSnapshot,
  type PluginTrustState,
} from '@cosmew/contracts';
import type {McpServerSpec} from '@cosmew/mcp';
import type {LoadedPluginEntry} from '../types';

export function buildPluginSnapshot(
  pluginsDir: string,
  entries: ReadonlyMap<string, LoadedPluginEntry>,
  marketplaces: readonly PluginMarketplaceView[],
  globalDiagnostics: readonly string[],
): PluginSnapshot {
  const plugins = [...entries.values()].map(entry => structuredClone(entry.view));
  const untrustedCount = plugins.filter(
    plugin => plugin.enabled && (plugin.trustState === 'untrusted' || plugin.trustState === 'trust-changed'),
  ).length;
  return {
    supported: true,
    directory: pluginsDir,
    plugins,
    untrustedCount,
    ...(marketplaces.length > 0 ? {marketplaces: structuredClone([...marketplaces])} : {}),
    diagnostics: [...globalDiagnostics],
  };
}

export function collectActiveRoots(
  entries: ReadonlyMap<string, LoadedPluginEntry>,
  kind: 'skillDirs' | 'commandDirs' | 'agentDirs',
): {path: string; pluginId: string}[] {
  const roots: {path: string; pluginId: string}[] = [];
  for (const entry of entries.values()) {
    if (!entry.view.enabled || !entry.parsed) continue;
    for (const dir of entry.parsed[kind]) roots.push({path: dir, pluginId: entry.view.id});
  }
  return roots;
}

export function collectActiveHooks(entries: ReadonlyMap<string, LoadedPluginEntry>): ConfiguredHook[] {
  const hooks: ConfiguredHook[] = [];
  for (const entry of entries.values()) {
    if (!entry.view.enabled || entry.view.trustState !== 'trusted' || !entry.parsed) continue;
    hooks.push(...entry.parsed.hooks);
  }
  return hooks;
}

export function countUntrustedHooks(entries: ReadonlyMap<string, LoadedPluginEntry>): number {
  let total = 0;
  for (const entry of entries.values()) total += entry.untrustedHookCount;
  return total;
}

export function collectInstalledHooksByEvent(
  entries: ReadonlyMap<string, LoadedPluginEntry>,
): Partial<Record<HookEventName, number>> {
  const counts: Partial<Record<HookEventName, number>> = {};
  for (const entry of entries.values()) {
    if (!entry.parsed) continue;
    for (const hook of entry.parsed.hooks) {
      counts[hook.event] = (counts[hook.event] ?? 0) + 1;
    }
  }
  return counts;
}

export function collectHookDiagnostics(
  entries: ReadonlyMap<string, LoadedPluginEntry>,
  redact: (text: string) => string,
): string[] {
  const out: string[] = [];
  for (const entry of entries.values()) {
    for (const diag of entry.view.diagnostics) {
      if (!/hook/i.test(diag)) continue;
      out.push(redact(`[plugin:${entry.view.id}] ${diag}`));
      if (out.length >= 12) return out;
    }
  }
  return out;
}

export function collectActiveMcpSpecs(entries: ReadonlyMap<string, LoadedPluginEntry>): McpServerSpec[] {
  const specs: McpServerSpec[] = [];
  for (const entry of entries.values()) {
    if (!entry.view.enabled || entry.view.trustState !== 'trusted') continue;
    specs.push(...entry.mcpSpecs);
  }
  return specs;
}

export function collectAllPluginHooks(entries: ReadonlyMap<string, LoadedPluginEntry>): Array<{
  pluginId: string;
  enabled: boolean;
  trustState: PluginTrustState;
  hooks: ConfiguredHook[];
}> {
  const groups: Array<{
    pluginId: string;
    enabled: boolean;
    trustState: PluginTrustState;
    hooks: ConfiguredHook[];
  }> = [];
  for (const entry of entries.values()) {
    if (!entry.parsed || entry.parsed.hooks.length === 0) continue;
    groups.push({
      pluginId: entry.view.id,
      enabled: entry.view.enabled,
      trustState: entry.view.trustState,
      hooks: [...entry.parsed.hooks],
    });
  }
  return groups;
}

export function getPluginMcpServerNames(entries: ReadonlyMap<string, LoadedPluginEntry>, id: string): string[] {
  if (!PLUGIN_ID_PATTERN.test(id)) return [];
  const entry = entries.get(id);
  return entry?.parsed ? Object.keys(entry.parsed.rawMcpServers) : [];
}
