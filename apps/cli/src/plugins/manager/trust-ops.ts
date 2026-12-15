import {FutrynError, PLUGIN_ID_PATTERN, type PluginManagementResult} from '@cosmew/contracts';
import {failPluginError, type PluginManagerContext} from '../types';
import {writeStoredRegistry} from './registry-io';

export function setPluginEnabled(ctx: PluginManagerContext, id: string, enabled: boolean): PluginManagementResult {
  if (!PLUGIN_ID_PATTERN.test(id)) throw new FutrynError('INVALID_INPUT');
  const current = ctx.getEntries().get(id);
  if (!current) failPluginError('NOT_FOUND', `Plugin "${id}" is not installed.`);

  const registry = ctx.readRegistry();
  const existing = registry.plugins[id];
  registry.plugins[id] = {
    id,
    enabled,
    trustedHash: existing?.trustedHash ?? null,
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
    message: `${enabled ? 'Enabled' : 'Disabled'} plugin "${id}".`,
    ...(plugin ? {plugin} : {}),
    snapshot,
  };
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

  const registry = ctx.readRegistry();
  const existing = registry.plugins[id];
  registry.plugins[id] = {
    id,
    enabled: existing?.enabled ?? true,
    trustedHash: expectedHash,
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
    message: `Trusted plugin "${id}" (SHA-256 ${expectedHash.slice(0, 12)}…).`,
    ...(plugin ? {plugin} : {}),
    snapshot,
  };
}

export function revokePluginTrust(ctx: PluginManagerContext, id: string): PluginManagementResult {
  if (!PLUGIN_ID_PATTERN.test(id)) throw new FutrynError('INVALID_INPUT');
  const current = ctx.getEntries().get(id);
  if (!current) failPluginError('NOT_FOUND', `Plugin "${id}" is not installed.`);

  const registry = ctx.readRegistry();
  const existing = registry.plugins[id];
  registry.plugins[id] = {
    id,
    enabled: existing?.enabled ?? current.view.enabled,
    trustedHash: null,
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
    message: `Revoked execution trust for plugin "${id}".`,
    ...(plugin ? {plugin} : {}),
    snapshot,
  };
}
