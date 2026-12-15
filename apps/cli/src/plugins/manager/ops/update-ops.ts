import {existsSync} from 'node:fs';
import {FutrynError, PLUGIN_ID_PATTERN, type PluginInstallSource, type PluginManagementResult} from '@cosmew/contracts';
import {
  OFFICIAL_CLAUDE_MARKETPLACE_NAME,
  OFFICIAL_CLAUDE_MARKETPLACE_REPO,
  OFFICIAL_CLAUDE_MARKETPLACE_URL,
} from '../../catalog/curated-plugins';
import {
  failPluginError,
  type PluginManagerContext,
  type StoredMarketplaceOrigin,
  type StoredRegistry,
} from '../../types';
import {writeMarketplaceCacheFile, writeStoredRegistry} from '../storage/registry-io';
import {installFromLocalDirectory, withClonedRepo, withNpmPackage} from './local-install';
import {installMarketplaceEntry} from './marketplace-install';
import {fetchMarketplaceFromOrigin} from './marketplace-ops';

interface CommonUpdateOptions {
  mode: 'update';
  expectedId: string;
  preservedEnabled: boolean;
  keepPreviousTrustOnChange: true;
}

async function updateMarketplacePlugin(
  ctx: PluginManagerContext,
  registry: StoredRegistry,
  id: string,
  source: Extract<PluginInstallSource, {kind: 'marketplace'}>,
  commonOpts: CommonUpdateOptions,
  signal?: AbortSignal,
): Promise<PluginManagementResult> {
  const mkt = registry.marketplaces[source.marketplace];
  if (mkt) {
    const fetched = await fetchMarketplaceFromOrigin(ctx, mkt.origin, mkt.source, signal);
    try {
      registry.marketplaces[mkt.name] = fetched.record;
      writeMarketplaceCacheFile(ctx.marketplacesDir, fetched.record);
      writeStoredRegistry(ctx.registryPath, registry);
      const entry = fetched.record.plugins.find(p => p.name === source.pluginName);
      if (!entry) {
        failPluginError('NOT_FOUND', `Plugin "${source.pluginName}" is no longer listed in marketplace "${mkt.name}".`);
      }
      return await installMarketplaceEntry(ctx, mkt.name, mkt.origin, entry, signal, {
        ...commonOpts,
        preClonedDir: fetched.clonedDir,
        preClonedCommitSha: fetched.record.commitSha,
      });
    } finally {
      fetched.cleanup?.();
    }
  }

  if (!source.url && source.marketplace === OFFICIAL_CLAUDE_MARKETPLACE_NAME) {
    const officialOrigin: StoredMarketplaceOrigin = {
      kind: 'git',
      url: OFFICIAL_CLAUDE_MARKETPLACE_URL,
      ...(source.ref ? {ref: source.ref} : {}),
    };
    const fetched = await fetchMarketplaceFromOrigin(ctx, officialOrigin, OFFICIAL_CLAUDE_MARKETPLACE_REPO, signal);
    try {
      const entry = fetched.record.plugins.find(p => p.name === source.pluginName);
      if (!entry) {
        failPluginError(
          'NOT_FOUND',
          `Plugin "${source.pluginName}" is no longer listed in marketplace "${OFFICIAL_CLAUDE_MARKETPLACE_NAME}".`,
        );
      }
      return await installMarketplaceEntry(ctx, fetched.record.name, officialOrigin, entry, signal, {
        ...commonOpts,
        preClonedDir: fetched.clonedDir,
        preClonedCommitSha: fetched.record.commitSha,
      });
    } finally {
      fetched.cleanup?.();
    }
  }

  if (!source.url) {
    failPluginError(
      'NOT_FOUND',
      `Marketplace "${source.marketplace}" is not registered and plugin "${id}" has no fallback URL.`,
    );
  }
  return withClonedRepo(ctx, {url: source.url, ref: source.ref, signal}, cloned => {
    const nextSource: PluginInstallSource = {
      kind: 'marketplace',
      marketplace: source.marketplace,
      pluginName: source.pluginName,
      url: source.url,
      ...(source.subpath ? {subpath: source.subpath} : {}),
      ...(source.ref ? {ref: source.ref} : {}),
      commitSha: cloned.commitSha,
    };
    return installFromLocalDirectory(ctx, cloned.dir, nextSource, {...commonOpts, subpath: source.subpath});
  });
}

async function updateOnePlugin(
  ctx: PluginManagerContext,
  registry: StoredRegistry,
  id: string,
  signal?: AbortSignal,
): Promise<PluginManagementResult> {
  if (!PLUGIN_ID_PATTERN.test(id)) throw new FutrynError('INVALID_INPUT');
  const existing = registry.plugins[id];
  if (!existing) failPluginError('NOT_FOUND', `Plugin "${id}" is not installed.`);

  const source: PluginInstallSource | undefined =
    existing.source ?? (existing.sourcePath ? {kind: 'local', path: existing.sourcePath} : undefined);
  if (!source) {
    failPluginError('INVALID_INPUT', `Plugin "${id}" has no tracked install source and cannot be updated.`);
  }

  const commonOpts: CommonUpdateOptions = {
    mode: 'update',
    expectedId: id,
    preservedEnabled: existing.enabled,
    keepPreviousTrustOnChange: true,
  };

  if (source.kind === 'local') {
    if (!existsSync(source.path)) {
      failPluginError('NOT_FOUND', `Original source path missing for "${id}": ${source.path}`);
    }
    return installFromLocalDirectory(ctx, source.path, source, commonOpts);
  }

  if (source.kind === 'git') {
    return withClonedRepo(ctx, {url: source.url, ref: source.ref, signal}, cloned => {
      const nextSource: PluginInstallSource = {
        kind: 'git',
        url: source.url,
        ...(source.subpath ? {subpath: source.subpath} : {}),
        ...(source.ref ? {ref: source.ref} : {}),
        commitSha: cloned.commitSha,
      };
      return installFromLocalDirectory(ctx, cloned.dir, nextSource, {...commonOpts, subpath: source.subpath});
    });
  }

  if (source.kind === 'npm') {
    return withNpmPackage(ctx, {packageName: source.packageName, signal}, pkg =>
      installFromLocalDirectory(
        ctx,
        pkg.dir,
        {
          kind: 'npm',
          packageName: pkg.packageName,
          version: pkg.version,
          ...(pkg.integrity ? {integrity: pkg.integrity} : {}),
        },
        commonOpts,
      ),
    );
  }

  return updateMarketplacePlugin(ctx, registry, id, source, commonOpts, signal);
}

export async function updatePluginsAsync(
  ctx: PluginManagerContext,
  id?: string,
  signal?: AbortSignal,
): Promise<PluginManagementResult> {
  const registry = ctx.readRegistry();
  if (id) return updateOnePlugin(ctx, registry, id, signal);

  const ids = Object.keys(registry.plugins).sort((a, b) => a.localeCompare(b));
  if (ids.length === 0) {
    return {ok: true, message: 'No plugins installed to update.', snapshot: ctx.snapshot()};
  }

  let updated = 0;
  let trustPaused = 0;
  let skipped = 0;
  const errors: string[] = [];
  for (const pluginId of ids) {
    const record = registry.plugins[pluginId];
    if (!record?.source && !record?.sourcePath) {
      skipped++;
      continue;
    }
    try {
      const res = await updateOnePlugin(ctx, ctx.readRegistry(), pluginId, signal);
      if (res.ok) {
        updated++;
        if (res.plugin?.trustState === 'trust-changed' || res.plugin?.trustState === 'untrusted') {
          trustPaused++;
        }
      }
    } catch (error) {
      errors.push(`${pluginId}: ${error instanceof Error ? error.message : 'update failed'}`);
    }
  }

  const snapshot = ctx.reload();
  const parts = [`Updated ${updated} plugin${updated === 1 ? '' : 's'}`];
  if (trustPaused) parts.push(`${trustPaused} paused pending re-trust`);
  if (skipped) parts.push(`${skipped} without source skipped`);
  if (errors.length) parts.push(`errors: ${errors.join('; ')}`);
  return {
    ok: errors.length === 0,
    message: `${parts.join(', ')}.`,
    snapshot,
  };
}
