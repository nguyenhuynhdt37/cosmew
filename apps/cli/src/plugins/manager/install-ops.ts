import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import type {PluginManagementResult} from '@cosmew/contracts';
import {
  parseMarketplaceDirectory,
  parsePluginDirectory,
  resolveSafePluginSubpath,
  type ParsedMarketplaceCatalog,
} from '@cosmew/workspace';
import {
  OFFICIAL_CLAUDE_MARKETPLACE_NAME,
  OFFICIAL_CLAUDE_MARKETPLACE_REPO,
  OFFICIAL_CLAUDE_MARKETPLACE_URL,
} from '../catalog/curated-plugins';
import {parseMarketplaceSourceSpec, parsePluginInstallSpec} from '../remote/spec-parser';
import {isBareGitRepoDirectory} from '../remote/url-guard';
import {failPluginError, type PluginManagerContext, type StoredMarketplaceOrigin} from '../types';
import {installFromLocalDirectory, withClonedRepo, withNpmPackage} from './local-install';
import {installMarketplaceEntry} from './marketplace-install';
import {fetchMarketplaceFromOrigin} from './marketplace-ops';

export async function installPluginAsync(
  ctx: PluginManagerContext,
  rawSpec: string,
  options?: {ref?: string; subpath?: string; signal?: AbortSignal},
): Promise<PluginManagementResult> {
  const spec = parsePluginInstallSpec(rawSpec, {
    ref: options?.ref,
    subpath: options?.subpath,
    allowLocalGitPaths: ctx.options.allowLocalGitPaths,
  });

  if (spec.kind === 'local') {
    if (!existsSync(spec.path)) {
      failPluginError('NOT_FOUND', `Plugin source path not found: ${rawSpec}`);
    }
    if (isBareGitRepoDirectory(spec.path)) {
      failPluginError('POLICY', 'Bare Git repositories require allowLocalGitPaths or a working-tree directory.');
    }
    return installFromLocalDirectory(
      ctx,
      spec.path,
      {kind: 'local', path: resolve(spec.path)},
      {subpath: spec.subpath},
    );
  }

  if (spec.kind === 'npm') {
    return withNpmPackage(ctx, {packageName: spec.packageName, version: spec.version, signal: options?.signal}, pkg =>
      installFromLocalDirectory(ctx, pkg.dir, {
        kind: 'npm',
        packageName: pkg.packageName,
        version: pkg.version,
        ...(pkg.integrity ? {integrity: pkg.integrity} : {}),
      }),
    );
  }

  if (spec.kind === 'at-selector') {
    const registry = ctx.readRegistry();
    const targetLower = spec.target.toLowerCase();
    const registered = registry.marketplaces[targetLower];
    if (registered) {
      const entry = registered.plugins.find(p => p.name === spec.pluginName);
      if (!entry) {
        const available = registered.plugins.map(p => p.name).join(', ') || '(none)';
        failPluginError(
          'NOT_FOUND',
          `Plugin "${spec.pluginName}" not found in marketplace "${registered.name}". Available: ${available}`,
        );
      }
      return installMarketplaceEntry(ctx, registered.name, registered.origin, entry, options?.signal);
    }

    // Built-in one-step resolution for `<name>@claude-plugins-official` without requiring manual `marketplace add`.
    if (targetLower === OFFICIAL_CLAUDE_MARKETPLACE_NAME) {
      const officialOrigin: StoredMarketplaceOrigin = {
        kind: 'git',
        url: OFFICIAL_CLAUDE_MARKETPLACE_URL,
        ...(spec.ref ? {ref: spec.ref} : {}),
      };
      const fetched = await fetchMarketplaceFromOrigin(
        ctx,
        officialOrigin,
        OFFICIAL_CLAUDE_MARKETPLACE_REPO,
        options?.signal,
      );
      try {
        const entry = fetched.record.plugins.find(p => p.name === spec.pluginName);
        if (!entry) {
          const available = fetched.record.plugins.map(p => p.name).join(', ') || '(none)';
          failPluginError(
            'NOT_FOUND',
            `Plugin "${spec.pluginName}" not found in marketplace "${fetched.record.name}". Available: ${available}`,
          );
        }
        return await installMarketplaceEntry(ctx, fetched.record.name, officialOrigin, entry, options?.signal, {
          preClonedDir: fetched.clonedDir,
          preClonedCommitSha: fetched.record.commitSha,
        });
      } finally {
        fetched.cleanup?.();
      }
    }

    // Ad-hoc `plugin@owner/repo` or `plugin@https://...` or `plugin@/repo.git`
    const mktSpec = parseMarketplaceSourceSpec(spec.target, {
      ref: spec.ref,
      allowLocalGitPaths: ctx.options.allowLocalGitPaths,
    });
    const origin: StoredMarketplaceOrigin =
      mktSpec.kind === 'local'
        ? {kind: 'local', path: resolve(mktSpec.path)}
        : {kind: 'git', url: mktSpec.url, ...(mktSpec.ref ? {ref: mktSpec.ref} : {})};
    const fetched = await fetchMarketplaceFromOrigin(ctx, origin, spec.target, options?.signal);
    try {
      const entry = fetched.record.plugins.find(p => p.name === spec.pluginName);
      if (!entry) {
        const available = fetched.record.plugins.map(p => p.name).join(', ') || '(none)';
        failPluginError(
          'NOT_FOUND',
          `Plugin "${spec.pluginName}" not found in marketplace "${fetched.record.name}". Available: ${available}`,
        );
      }
      return await installMarketplaceEntry(ctx, fetched.record.name, origin, entry, options?.signal, {
        preClonedDir: fetched.clonedDir,
        preClonedCommitSha: fetched.record.commitSha,
      });
    } finally {
      fetched.cleanup?.();
    }
  }

  // Direct Git repository (single plugin or monorepo `--subpath` or single-plugin marketplace repo)
  return withClonedRepo(ctx, {url: spec.url, ref: spec.ref, signal: options?.signal}, async cloned => {
    const candidateDir = spec.subpath ? resolveSafePluginSubpath(cloned.dir, spec.subpath) : cloned.dir;
    if (!candidateDir || !existsSync(candidateDir)) {
      failPluginError('NOT_FOUND', `Subpath "${spec.subpath}" not found in repository.`);
    }
    try {
      parsePluginDirectory(candidateDir);
      return installFromLocalDirectory(ctx, candidateDir, {
        kind: 'git',
        url: spec.url,
        ...(spec.subpath ? {subpath: spec.subpath} : {}),
        ...(spec.ref ? {ref: spec.ref} : {}),
        commitSha: cloned.commitSha,
      });
    } catch (pluginError) {
      if (spec.subpath) {
        failPluginError(
          'INVALID_INPUT',
          pluginError instanceof Error ? pluginError.message : 'Invalid plugin package.',
        );
      }
      // Check if repository root is a marketplace catalog (e.g. `.claude-plugin/marketplace.json` or `.agents/plugins/marketplace.json`)
      let catalog: ParsedMarketplaceCatalog | undefined;
      try {
        catalog = parseMarketplaceDirectory(cloned.dir);
      } catch {
        catalog = undefined;
      }
      if (!catalog) {
        failPluginError(
          'INVALID_INPUT',
          pluginError instanceof Error ? pluginError.message : 'Invalid plugin package.',
        );
      }
      if (catalog.plugins.length === 1) {
        return await installMarketplaceEntry(
          ctx,
          catalog.name,
          {kind: 'git', url: spec.url, ...(spec.ref ? {ref: spec.ref} : {})},
          catalog.plugins[0]!,
          options?.signal,
          {preClonedDir: cloned.dir, preClonedCommitSha: cloned.commitSha},
        );
      }
      const names = catalog.plugins
        .slice(0, 8)
        .map(p => `${p.name}@${rawSpec}`)
        .join(', ');
      failPluginError(
        'INVALID_INPUT',
        `Repository is marketplace "${catalog.name}" (${catalog.plugins.length} plugins: ${names || 'none'}). Add it with "marketplace add ${rawSpec}" or install "<name>@${rawSpec}".`,
      );
    }
  });
}
