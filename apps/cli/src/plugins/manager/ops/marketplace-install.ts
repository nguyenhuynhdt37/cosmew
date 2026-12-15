import {existsSync} from 'node:fs';
import type {PluginManagementResult} from '@cosmew/contracts';
import {
  resolveSafePluginSubpath,
  type MarketplacePluginSourceSpec,
  type ParsedMarketplacePluginEntry,
} from '@cosmew/workspace';
import {validateRemoteGitUrl} from '../../remote/url-guard';
import {failPluginError, type PluginManagerContext, type StoredMarketplaceOrigin} from '../../types';
import {buildOverlayManifest} from '../storage/registry-sanitize';
import {installFromLocalDirectory, withClonedRepo, withNpmPackage, type LocalInstallOptions} from './local-install';

interface MarketplaceInstallOptions {
  preClonedDir?: string;
  preClonedCommitSha?: string;
  mode?: 'install' | 'update';
  expectedId?: string;
  preservedEnabled?: boolean;
  keepPreviousTrustOnChange?: boolean;
}

interface MarketplaceProvenanceBase {
  kind: 'marketplace';
  marketplace: string;
  pluginName: string;
}

function installMarketplaceLocalSubdir(
  ctx: PluginManagerContext,
  origin: StoredMarketplaceOrigin,
  entryName: string,
  subpath: string,
  provenanceBase: MarketplaceProvenanceBase,
  installOpts: LocalInstallOptions,
  options: MarketplaceInstallOptions | undefined,
  signal?: AbortSignal,
): Promise<PluginManagementResult> | PluginManagementResult {
  if (origin.kind === 'local') {
    const pluginDir = resolveSafePluginSubpath(origin.path, subpath);
    if (!pluginDir || !existsSync(pluginDir)) {
      failPluginError('NOT_FOUND', `Marketplace plugin "${entryName}" directory "${subpath}" not found.`);
    }
    return installFromLocalDirectory(ctx, pluginDir, {...provenanceBase, subpath}, installOpts);
  }
  if (options?.preClonedDir) {
    return installFromLocalDirectory(
      ctx,
      options.preClonedDir,
      {
        ...provenanceBase,
        url: origin.url,
        subpath,
        ...(origin.ref ? {ref: origin.ref} : {}),
        ...(options.preClonedCommitSha ? {commitSha: options.preClonedCommitSha} : {}),
      },
      {...installOpts, subpath},
    );
  }
  return withClonedRepo(ctx, {url: origin.url, ref: origin.ref, signal}, cloned =>
    installFromLocalDirectory(
      ctx,
      cloned.dir,
      {
        ...provenanceBase,
        url: origin.url,
        subpath,
        ...(origin.ref ? {ref: origin.ref} : {}),
        commitSha: cloned.commitSha,
      },
      {...installOpts, subpath},
    ),
  );
}

function installMarketplaceGitSubdir(
  ctx: PluginManagerContext,
  origin: StoredMarketplaceOrigin,
  entryName: string,
  src: Extract<MarketplacePluginSourceSpec, {kind: 'git-subdir'}>,
  provenanceBase: MarketplaceProvenanceBase,
  installOpts: LocalInstallOptions,
  options: MarketplaceInstallOptions | undefined,
  signal?: AbortSignal,
): Promise<PluginManagementResult> | PluginManagementResult {
  const targetUrl = src.url ?? (origin.kind === 'git' ? origin.url : undefined);
  const targetRef = src.ref ?? (origin.kind === 'git' ? origin.ref : undefined);
  if (!targetUrl) {
    if (origin.kind === 'local') {
      return installFromLocalDirectory(
        ctx,
        origin.path,
        {...provenanceBase, subpath: src.subpath, ...(targetRef ? {ref: targetRef} : {})},
        {...installOpts, subpath: src.subpath},
      );
    }
    failPluginError('INVALID_INPUT', `Marketplace entry "${entryName}" has git-subdir without a repository URL.`);
  }
  const validatedUrl = validateRemoteGitUrl(targetUrl, {allowLocalGitPaths: ctx.options.allowLocalGitPaths});
  const canReuse =
    options?.preClonedDir &&
    origin.kind === 'git' &&
    origin.url === targetUrl &&
    (src.ref ?? origin.ref) === origin.ref &&
    (!src.sha || options.preClonedCommitSha?.toLowerCase() === src.sha.toLowerCase());
  if (canReuse && options?.preClonedDir) {
    return installFromLocalDirectory(
      ctx,
      options.preClonedDir,
      {
        ...provenanceBase,
        url: validatedUrl,
        subpath: src.subpath,
        ...(targetRef ? {ref: targetRef} : {}),
        ...(options.preClonedCommitSha ? {commitSha: options.preClonedCommitSha} : {}),
      },
      {...installOpts, subpath: src.subpath},
    );
  }
  return withClonedRepo(ctx, {url: validatedUrl, ref: targetRef, sha: src.sha, signal}, cloned =>
    installFromLocalDirectory(
      ctx,
      cloned.dir,
      {
        ...provenanceBase,
        url: validatedUrl,
        subpath: src.subpath,
        ...(targetRef ? {ref: targetRef} : {}),
        commitSha: cloned.commitSha,
      },
      {...installOpts, subpath: src.subpath},
    ),
  );
}

export async function installMarketplaceEntry(
  ctx: PluginManagerContext,
  marketplaceName: string,
  origin: StoredMarketplaceOrigin,
  entry: ParsedMarketplacePluginEntry,
  signal?: AbortSignal,
  options?: MarketplaceInstallOptions,
): Promise<PluginManagementResult> {
  const src = entry.source;
  const provenanceBase: MarketplaceProvenanceBase = {
    kind: 'marketplace',
    marketplace: marketplaceName,
    pluginName: entry.name,
  };
  const overlayManifest = buildOverlayManifest(entry);
  const installOpts: LocalInstallOptions = {
    ...options,
    expectedId: options?.expectedId ?? entry.name,
    ...(overlayManifest ? {overlayManifest} : {}),
  };

  if (src.kind === 'npm') {
    return withNpmPackage(ctx, {packageName: src.packageName, version: src.version, signal}, pkg =>
      installFromLocalDirectory(
        ctx,
        pkg.dir,
        {
          kind: 'npm',
          packageName: pkg.packageName,
          version: pkg.version,
          ...(pkg.integrity ? {integrity: pkg.integrity} : {}),
        },
        installOpts,
      ),
    );
  }

  if (src.kind === 'local-subdir') {
    return installMarketplaceLocalSubdir(
      ctx,
      origin,
      entry.name,
      src.subpath,
      provenanceBase,
      installOpts,
      options,
      signal,
    );
  }

  if (src.kind === 'git-subdir') {
    return installMarketplaceGitSubdir(ctx, origin, entry.name, src, provenanceBase, installOpts, options, signal);
  }

  const validatedUrl = validateRemoteGitUrl(src.url, {allowLocalGitPaths: ctx.options.allowLocalGitPaths});
  return withClonedRepo(ctx, {url: validatedUrl, ref: src.ref, sha: src.sha, signal}, cloned =>
    installFromLocalDirectory(
      ctx,
      cloned.dir,
      {
        ...provenanceBase,
        url: validatedUrl,
        ...(src.subpath ? {subpath: src.subpath} : {}),
        ...(src.ref ? {ref: src.ref} : {}),
        commitSha: cloned.commitSha,
      },
      {...installOpts, subpath: src.subpath},
    ),
  );
}
