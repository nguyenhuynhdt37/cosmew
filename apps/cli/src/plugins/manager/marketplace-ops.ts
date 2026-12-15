import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {FutrynError, PLUGIN_ID_PATTERN, type PluginManagementResult} from '@cosmew/contracts';
import {parseMarketplaceDirectory, type ParsedMarketplaceCatalog} from '@cosmew/workspace';
import {fetchMarketplaceManifestFast} from '../catalog/marketplace-fetch';
import {cloneGitRepositoryHardened} from '../remote/git-transport';
import {parseMarketplaceSourceSpec} from '../remote/spec-parser';
import {
  MAX_MARKETPLACES,
  failPluginError,
  type PluginManagerContext,
  type StoredMarketplaceOrigin,
  type StoredMarketplaceRecord,
} from '../types';
import {removeMarketplaceCacheFile, writeMarketplaceCacheFile, writeStoredRegistry} from './registry-io';

export async function fetchMarketplaceFromOrigin(
  ctx: PluginManagerContext,
  origin: StoredMarketplaceOrigin,
  displaySource: string,
  signal?: AbortSignal,
): Promise<{record: StoredMarketplaceRecord; clonedDir?: string; cleanup?: () => void}> {
  if (origin.kind === 'local') {
    if (!existsSync(origin.path)) {
      failPluginError('NOT_FOUND', `Marketplace directory not found: ${origin.path}`);
    }
    const catalog: ParsedMarketplaceCatalog = parseMarketplaceDirectory(origin.path);
    const record: StoredMarketplaceRecord = {
      name: catalog.name,
      description: catalog.description,
      format: catalog.format,
      source: displaySource,
      origin,
      updatedAt: new Date().toISOString(),
      plugins: catalog.plugins,
    };
    return {record};
  }

  // Fast path for public GitHub repositories: fetch `marketplace.json` over HTTPS without running `git clone`.
  if (!ctx.options.allowLocalGitPaths) {
    const fast = await fetchMarketplaceManifestFast(origin.url, {
      ref: origin.ref,
      fetcher: ctx.options.fetch,
      signal,
    });
    if (fast) {
      const record: StoredMarketplaceRecord = {
        name: fast.catalog.name,
        description: fast.catalog.description,
        format: fast.catalog.format,
        source: displaySource,
        origin,
        updatedAt: new Date().toISOString(),
        plugins: fast.catalog.plugins,
      };
      return {record};
    }
  }

  const cloned = await cloneGitRepositoryHardened(origin.url, {
    ref: origin.ref,
    signal,
    fetcher: ctx.options.fetch,
    allowLocalGitPaths: ctx.options.allowLocalGitPaths,
  });
  try {
    const catalog = parseMarketplaceDirectory(cloned.dir);
    const record: StoredMarketplaceRecord = {
      name: catalog.name,
      description: catalog.description,
      format: catalog.format,
      source: displaySource,
      origin,
      updatedAt: new Date().toISOString(),
      commitSha: cloned.commitSha,
      plugins: catalog.plugins,
    };
    return {record, clonedDir: cloned.dir, cleanup: cloned.cleanup};
  } catch (error) {
    cloned.cleanup();
    throw error;
  }
}

export async function addMarketplaceOp(
  ctx: PluginManagerContext,
  rawSource: string,
  ref?: string,
  signal?: AbortSignal,
): Promise<PluginManagementResult> {
  const spec = parseMarketplaceSourceSpec(rawSource, {
    ref,
    allowLocalGitPaths: ctx.options.allowLocalGitPaths,
  });
  const origin: StoredMarketplaceOrigin =
    spec.kind === 'local'
      ? {kind: 'local', path: resolve(spec.path)}
      : {kind: 'git', url: spec.url, ...(spec.ref ? {ref: spec.ref} : {})};
  const fetched = await fetchMarketplaceFromOrigin(ctx, origin, rawSource.trim(), signal);
  try {
    const latestRegistry = ctx.readRegistry();
    if (
      !latestRegistry.marketplaces[fetched.record.name] &&
      Object.keys(latestRegistry.marketplaces).length >= MAX_MARKETPLACES
    ) {
      failPluginError('POLICY', `Maximum marketplace limit (${MAX_MARKETPLACES}) reached.`);
    }
    latestRegistry.marketplaces[fetched.record.name] = fetched.record;
    writeStoredRegistry(ctx.registryPath, latestRegistry);
    writeMarketplaceCacheFile(ctx.marketplacesDir, fetched.record);
    const snapshot = ctx.reload();
    ctx.notifyChanged();
    return {
      ok: true,
      message: `Added marketplace "${fetched.record.name}" (${fetched.record.format}, ${fetched.record.plugins.length} plugin${fetched.record.plugins.length === 1 ? '' : 's'}).`,
      snapshot,
    };
  } finally {
    fetched.cleanup?.();
  }
}

export function removeMarketplaceOp(ctx: PluginManagerContext, name: string): PluginManagementResult {
  const normalized = name.trim().toLowerCase();
  if (!PLUGIN_ID_PATTERN.test(normalized)) throw new FutrynError('INVALID_INPUT');
  const registry = ctx.readRegistry();
  if (!registry.marketplaces[normalized]) {
    failPluginError('NOT_FOUND', `Marketplace "${normalized}" is not registered.`);
  }
  delete registry.marketplaces[normalized];
  writeStoredRegistry(ctx.registryPath, registry);
  removeMarketplaceCacheFile(ctx.marketplacesDir, normalized);
  const snapshot = ctx.reload();
  ctx.notifyChanged();
  return {
    ok: true,
    message: `Removed marketplace "${normalized}".`,
    snapshot,
  };
}

export async function refreshMarketplacesOp(
  ctx: PluginManagerContext,
  name?: string,
  signal?: AbortSignal,
): Promise<PluginManagementResult> {
  const registry = ctx.readRegistry();
  const targetNames = name
    ? [name.trim().toLowerCase()]
    : Object.keys(registry.marketplaces).sort((a, b) => a.localeCompare(b));
  if (name && !PLUGIN_ID_PATTERN.test(targetNames[0]!)) {
    throw new FutrynError('INVALID_INPUT');
  }
  if (name && !registry.marketplaces[targetNames[0]!]) {
    failPluginError('NOT_FOUND', `Marketplace "${targetNames[0]}" is not registered.`);
  }
  if (targetNames.length === 0) {
    return {
      ok: true,
      message: 'No marketplaces registered to refresh.',
      snapshot: ctx.snapshot(),
    };
  }
  let refreshed = 0;
  const refreshedRecords: {name: string; record: StoredMarketplaceRecord}[] = [];
  for (const mktName of targetNames) {
    const existing = registry.marketplaces[mktName]!;
    const fetched = await fetchMarketplaceFromOrigin(ctx, existing.origin, existing.source, signal);
    try {
      const updated: StoredMarketplaceRecord = {
        ...fetched.record,
        name: mktName,
      };
      writeMarketplaceCacheFile(ctx.marketplacesDir, updated);
      refreshedRecords.push({name: mktName, record: updated});
      refreshed++;
    } finally {
      fetched.cleanup?.();
    }
  }
  const latestRegistry = ctx.readRegistry();
  for (const item of refreshedRecords) {
    if (latestRegistry.marketplaces[item.name]) {
      latestRegistry.marketplaces[item.name] = item.record;
    }
  }
  writeStoredRegistry(ctx.registryPath, latestRegistry);
  const snapshot = ctx.reload();
  ctx.notifyChanged();
  return {
    ok: true,
    message: `Refreshed ${refreshed} marketplace${refreshed === 1 ? '' : 's'}.`,
    snapshot,
  };
}
