import {FutrynError, PLUGIN_ID_PATTERN, type PluginManagementResult} from '@cosmew/contracts';
import {failPluginError, type LoadedPluginEntry, type PluginManagerContext} from '../../types';
import {writeStoredRegistry} from '../storage/registry-io';

function persistPluginStateMutation(
  ctx: PluginManagerContext,
  id: string,
  current: LoadedPluginEntry,
  update: {enabled?: boolean; trustedHash?: string | null},
  message: string,
): PluginManagementResult {
  const registry = ctx.readRegistry();
  const existing = registry.plugins[id];
  registry.plugins[id] = {
    id,
    enabled: update.enabled ?? existing?.enabled ?? current.view.enabled,
    trustedHash: update.trustedHash !== undefined ? update.trustedHash : (existing?.trustedHash ?? null),
    installedAt: existing?.installedAt ?? current.view.installedAt,
    ...(existing?.sourcePath ? {sourcePath: existing.sourcePath} : {}),
    ...(existing?.format ? {format: existing.format} : {}),
    ...(existing?.source ? {source: existing.source} : {}),
  };
  writeStoredRegistry(ctx.registryPath, registry);
  const snapshot = ctx.reload();
  ctx.notifyChanged();
  const plugin = snapshot.plugins.find(p => p.id === id);
  return {
    ok: true,
    message,
    ...(plugin ? {plugin} : {}),
    snapshot,
  };
}

export function setPluginEnabled(ctx: PluginManagerContext, id: string, enabled: boolean): PluginManagementResult {
  if (!PLUGIN_ID_PATTERN.test(id)) throw new FutrynError('INVALID_INPUT');
  const current = ctx.getEntries().get(id);
  if (!current) failPluginError('NOT_FOUND', `Plugin "${id}" is not installed.`);
  return persistPluginStateMutation(ctx, id, current, {enabled}, `${enabled ? 'Enabled' : 'Disabled'} plugin "${id}".`);
}

/** Approve executable capabilities (`hooks` / `mcpServers`) for the exact SHA-256 hash shown to the user (TOCTOU-safe). */
export function trustPlugin(ctx: PluginManagerContext, id: string, expectedHash: string): PluginManagementResult {
  if (!PLUGIN_ID_PATTERN.test(id) || !/^[a-f0-9]{64}$/.test(expectedHash)) {
    throw new FutrynError('INVALID_INPUT');
  }
  // Re-read on disk immediately before persisting trust so modifications after display are rejected.
  ctx.reload();
  const current = ctx.getEntries().get(id);
  if (!current) failPluginError('NOT_FOUND', `Plugin "${id}" is not installed.`);
  if (!current.parsed || !current.view.contentHash) {
    failPluginError('POLICY', `Plugin "${id}" has validation errors and cannot be trusted.`);
  }
  if (current.view.contentHash !== expectedHash) {
    failPluginError(
      'POLICY',
      `Plugin "${id}" hash mismatch (content changed before approval). Reload and inspect before trusting.`,
    );
  }
  const existing = ctx.readRegistry().plugins[id];
  return persistPluginStateMutation(
    ctx,
    id,
    current,
    {enabled: existing?.enabled ?? true, trustedHash: expectedHash},
    `Trusted plugin "${id}" (SHA-256 ${expectedHash.slice(0, 12)}…).`,
  );
}

export function revokePluginTrust(ctx: PluginManagerContext, id: string): PluginManagementResult {
  if (!PLUGIN_ID_PATTERN.test(id)) throw new FutrynError('INVALID_INPUT');
  const current = ctx.getEntries().get(id);
  if (!current) failPluginError('NOT_FOUND', `Plugin "${id}" is not installed.`);
  return persistPluginStateMutation(
    ctx,
    id,
    current,
    {trustedHash: null},
    `Revoked execution trust for plugin "${id}".`,
  );
}
