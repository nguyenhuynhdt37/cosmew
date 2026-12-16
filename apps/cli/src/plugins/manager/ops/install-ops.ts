import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import type {PluginManagementResult} from '@cosmew/contracts';
import {
  parseMarketplaceDirectory,
  parsePluginDirectory,
  resolveSafePluginSubpath,
  type ParsedMarketplaceCatalog,
  type ParsedMarketplacePluginEntry,
} from '@cosmew/workspace';
import {
  OFFICIAL_CLAUDE_MARKETPLACE_NAME,
  OFFICIAL_CLAUDE_MARKETPLACE_REPO,
  OFFICIAL_CLAUDE_MARKETPLACE_URL,
} from '../../catalog/curated-plugins';
import {parseMarketplaceSourceSpec, parsePluginInstallSpec} from '../../remote/spec-parser';
import {isBareGitRepoDirectory} from '../../remote/url-guard';
import {
  failPluginError,
  type ParsedPluginInstallSpec,
  type PluginManagerContext,
  type StoredMarketplaceOrigin,
} from '../../types';
import {installFromLocalDirectory, withClonedRepo, withNpmPackage} from './local-install';
import {installMarketplaceEntry} from './marketplace-install';
import {fetchMarketplaceFromOrigin} from './marketplace-ops';

function findMarketplaceEntryOrThrow(
  marketplaceName: string,
  plugins: readonly ParsedMarketplacePluginEntry[],
  pluginName: string,
): ParsedMarketplacePluginEntry {
  const entry = plugins.find(p => p.name === pluginName);
  if (entry) return entry;
  const available = plugins.map(p => p.name).join(', ') || '(none)';
  failPluginError(
    'NOT_FOUND',
    `Plugin "${pluginName}" not found in marketplace "${marketplaceName}". Available: ${available}`,
  );
}

async function fetchAndInstallFromOrigin(
  ctx: PluginManagerContext,
  origin: StoredMarketplaceOrigin,
  displaySource: string,
  pluginName: string,
  signal?: AbortSignal,
): Promise<PluginManagementResult> {
  const fetched = await fetchMarketplaceFromOrigin(ctx, origin, displaySource, signal);
  try {
    const entry = findMarketplaceEntryOrThrow(fetched.record.name, fetched.record.plugins, pluginName);
    return await installMarketplaceEntry(ctx, fetched.record.name, origin, entry, signal, {
      preClonedDir: fetched.clonedDir,
      preClonedCommitSha: fetched.record.commitSha,
    });
  } finally {
    fetched.cleanup?.();
  }
}

async function installFromAtSelector(
  ctx: PluginManagerContext,
  spec: Extract<ParsedPluginInstallSpec, {kind: 'at-selector'}>,
  signal?: AbortSignal,
): Promise<PluginManagementResult> {
  const registry = ctx.readRegistry();
  const targetLower = spec.target.toLowerCase();
  const registered = registry.marketplaces[targetLower];
  if (registered) {
    const entry = findMarketplaceEntryOrThrow(registered.name, registered.plugins, spec.pluginName);
    return installMarketplaceEntry(ctx, registered.name, registered.origin, entry, signal);
  }

  // Phân giải một bước tích hợp sẵn cho `<name>@claude-plugins-official` mà không cần chạy `marketplace add` thủ công.
  if (targetLower === OFFICIAL_CLAUDE_MARKETPLACE_NAME) {
    const officialOrigin: StoredMarketplaceOrigin = {
      kind: 'git',
      url: OFFICIAL_CLAUDE_MARKETPLACE_URL,
      ...(spec.ref ? {ref: spec.ref} : {}),
    };
    return fetchAndInstallFromOrigin(ctx, officialOrigin, OFFICIAL_CLAUDE_MARKETPLACE_REPO, spec.pluginName, signal);
  }

  // Cài trực tiếp `plugin@owner/repo`, `plugin@https://...` hoặc `plugin@/repo.git`
  const mktSpec = parseMarketplaceSourceSpec(spec.target, {
    ref: spec.ref,
    allowLocalGitPaths: ctx.options.allowLocalGitPaths,
  });
  const origin: StoredMarketplaceOrigin =
    mktSpec.kind === 'local'
      ? {kind: 'local', path: resolve(mktSpec.path)}
      : {kind: 'git', url: mktSpec.url, ...(mktSpec.ref ? {ref: mktSpec.ref} : {})};
  return fetchAndInstallFromOrigin(ctx, origin, spec.target, spec.pluginName, signal);
}

function tryParseMarketplaceRoot(dir: string): ParsedMarketplaceCatalog | undefined {
  try {
    return parseMarketplaceDirectory(dir);
  } catch {
    return undefined;
  }
}

async function installFromDirectGit(
  ctx: PluginManagerContext,
  rawSpec: string,
  spec: Extract<ParsedPluginInstallSpec, {kind: 'git'}>,
  signal?: AbortSignal,
): Promise<PluginManagementResult> {
  return withClonedRepo(ctx, {url: spec.url, ref: spec.ref, signal}, async cloned => {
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
      const errorMessage = pluginError instanceof Error ? pluginError.message : 'Invalid plugin package.';
      if (spec.subpath) failPluginError('INVALID_INPUT', errorMessage);
      const catalog = tryParseMarketplaceRoot(cloned.dir);
      if (!catalog) failPluginError('INVALID_INPUT', errorMessage);
      if (catalog.plugins.length === 1) {
        return await installMarketplaceEntry(
          ctx,
          catalog.name,
          {kind: 'git', url: spec.url, ...(spec.ref ? {ref: spec.ref} : {})},
          catalog.plugins[0]!,
          signal,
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
    return installFromAtSelector(ctx, spec, options?.signal);
  }

  return installFromDirectGit(ctx, rawSpec, spec, options?.signal);
}
