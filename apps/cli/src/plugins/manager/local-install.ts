import {existsSync, lstatSync, realpathSync, rmSync} from 'node:fs';
import {homedir} from 'node:os';
import {join, resolve} from 'node:path';
import {FutrynError, PLUGIN_ID_PATTERN, type PluginInstallSource, type PluginManagementResult} from '@cosmew/contracts';
import {
  MAX_INSTALLED_PLUGINS,
  copyPluginDirectorySafe,
  parsePluginDirectory,
  resolveSafePluginSubpath,
  type ParsedPluginPackage,
  type PluginOverlayManifest,
} from '@cosmew/workspace';
import {isPathInsideWorkspace} from '../import/fs-helpers';
import {cloneGitRepositoryHardened} from '../remote/git-transport';
import {downloadNpmPluginHardened} from '../remote/npm-downloader';
import {parsePluginInstallSpec} from '../remote/spec-parser';
import {failPluginError, type PluginManagerContext} from '../types';
import {writeStoredRegistry} from './registry-io';
import {isSafeRegistryId} from './registry-sanitize';
import {removeRollbackHistory, saveRollbackSnapshot} from './rollback-store';

export interface LocalInstallOptions {
  subpath?: string;
  mode?: 'install' | 'update';
  expectedId?: string;
  preservedEnabled?: boolean;
  keepPreviousTrustOnChange?: boolean;
  overlayManifest?: PluginOverlayManifest;
  forceUntrusted?: boolean;
}

export async function withClonedRepo<T>(
  ctx: PluginManagerContext,
  spec: {url: string; ref?: string; sha?: string; signal?: AbortSignal},
  fn: (cloned: {dir: string; commitSha: string}) => Promise<T> | T,
): Promise<T> {
  const cloned = await cloneGitRepositoryHardened(spec.url, {
    ref: spec.ref,
    sha: spec.sha,
    signal: spec.signal,
    fetcher: ctx.options.fetch,
    allowLocalGitPaths: ctx.options.allowLocalGitPaths,
  });
  try {
    return await fn(cloned);
  } finally {
    cloned.cleanup();
  }
}

export async function withNpmPackage<T>(
  ctx: PluginManagerContext,
  spec: {packageName: string; version?: string; signal?: AbortSignal},
  fn: (pkg: {dir: string; packageName: string; version: string; integrity?: string}) => Promise<T> | T,
): Promise<T> {
  const downloaded = await downloadNpmPluginHardened(spec.packageName, spec.version, {
    fetcher: ctx.options.fetch,
    signal: spec.signal,
  });
  try {
    return await fn(downloaded);
  } finally {
    downloaded.cleanup();
  }
}

export function installFromLocalDirectory(
  ctx: PluginManagerContext,
  sourceDir: string,
  provenance: PluginInstallSource,
  options?: LocalInstallOptions,
): PluginManagementResult {
  const resolvedSource = options?.subpath ? resolveSafePluginSubpath(sourceDir, options.subpath) : resolve(sourceDir);
  if (!resolvedSource || !existsSync(resolvedSource)) {
    failPluginError('NOT_FOUND', `Plugin source path not found: ${sourceDir}`);
  }
  const registry = ctx.readRegistry();
  const isUpdate = options?.mode === 'update';
  if (!isUpdate && Object.keys(registry.plugins).length >= MAX_INSTALLED_PLUGINS) {
    failPluginError('POLICY', `Maximum installed plugin limit (${MAX_INSTALLED_PLUGINS}) reached.`);
  }

  let id: string;
  if (options?.overlayManifest) {
    const overlayId = options.overlayManifest.name.trim();
    if (!isSafeRegistryId(overlayId)) {
      failPluginError('INVALID_INPUT', 'Plugin overlay manifest "name" must match /^[a-z0-9][a-z0-9._-]{0,63}$/.');
    }
    if (options.expectedId && overlayId !== options.expectedId) {
      failPluginError(
        'INVALID_INPUT',
        `Plugin overlay manifest name "${overlayId}" does not match expected id "${options.expectedId}".`,
      );
    }
    id = overlayId;
  } else {
    let preview: ParsedPluginPackage;
    try {
      preview = parsePluginDirectory(resolvedSource, options?.expectedId);
    } catch (error) {
      failPluginError('INVALID_INPUT', error instanceof Error ? error.message : 'Invalid plugin package.');
    }
    id = preview.manifest.name;
  }

  if (!isUpdate && !registry.plugins[id] && Object.keys(registry.plugins).length >= MAX_INSTALLED_PLUGINS) {
    failPluginError('POLICY', `Maximum installed plugin limit (${MAX_INSTALLED_PLUGINS}) reached.`);
  }
  const destination = join(ctx.pluginsDir, id);
  const previous = registry.plugins[id];
  const rollbackSnap =
    isUpdate && existsSync(destination)
      ? saveRollbackSnapshot(ctx.pluginsDir, id, destination, previous, ctx.nextRollbackSeq)
      : undefined;

  let installed: ParsedPluginPackage;
  try {
    installed = copyPluginDirectorySafe(resolvedSource, destination, {
      expectedId: options?.expectedId ?? id,
      ...(options?.overlayManifest ? {overlayManifest: options.overlayManifest} : {}),
    });
  } catch (error) {
    if (rollbackSnap) {
      let destinationIntact = false;
      if (existsSync(destination)) {
        try {
          parsePluginDirectory(destination, options?.expectedId ?? id, {rejectAllSymlinks: true});
          destinationIntact = true;
        } catch {
          destinationIntact = false;
        }
      }
      if (!destinationIntact) {
        const snapPackageDir = join(rollbackSnap.dir, 'package');
        if (existsSync(snapPackageDir)) {
          try {
            copyPluginDirectorySafe(snapPackageDir, destination, {expectedId: options?.expectedId ?? id});
            destinationIntact = true;
          } catch {
            /* keep rollback snapshot intact if automatic restore fails */
          }
        }
      }
      if (destinationIntact) {
        try {
          rmSync(rollbackSnap.dir, {recursive: true, force: true});
        } catch {
          /* best effort */
        }
      }
    }
    failPluginError('INVALID_INPUT', error instanceof Error ? error.message : 'Failed to copy plugin package.');
  }

  // Drop redundant no-op snapshot when update yielded identical content hash.
  if (rollbackSnap && rollbackSnap.contentHash === installed.contentHash) {
    try {
      rmSync(rollbackSnap.dir, {recursive: true, force: true});
    } catch {
      /* best effort */
    }
  }

  // On import (`forceUntrusted`), never carry forward trust for executable plugins.
  // On fresh install, never carry forward old trust unless SHA-256 is byte-identical.
  // On update, keep `previous.trustedHash` so differing hashes transition to `'trust-changed'` and pause execution!
  const nextTrustHash = options?.forceUntrusted
    ? null
    : options?.keepPreviousTrustOnChange
      ? (previous?.trustedHash ?? null)
      : previous?.trustedHash === installed.contentHash
        ? previous.trustedHash
        : null;

  registry.plugins[id] = {
    id,
    enabled: options?.preservedEnabled ?? true,
    trustedHash: nextTrustHash,
    installedAt: isUpdate ? (previous?.installedAt ?? new Date().toISOString()) : new Date().toISOString(),
    format: installed.format,
    source: provenance,
    ...(provenance.kind === 'local'
      ? {sourcePath: provenance.path}
      : previous?.sourcePath
        ? {sourcePath: previous.sourcePath}
        : {}),
  };
  writeStoredRegistry(ctx.registryPath, registry);
  const snapshot = ctx.reload();
  ctx.notifyChanged();
  const plugin = snapshot.plugins.find(p => p.id === id);
  const trustChanged = plugin?.trustState === 'trust-changed';
  const needsTrust = plugin && (plugin.trustState === 'untrusted' || trustChanged);
  const verb = isUpdate ? 'Updated' : 'Installed';
  return {
    ok: true,
    message: trustChanged
      ? `${verb} plugin "${id}" (${installed.manifest.version}). Content SHA-256 changed; hooks/MCP are paused (${installed.contentHash.slice(0, 12)}…) until re-trusted.`
      : needsTrust
        ? `${verb} plugin "${id}" (${installed.manifest.version}). Hooks/MCP are paused until you approve SHA-256 ${installed.contentHash.slice(0, 12)}…`
        : `${verb} plugin "${id}" (${installed.manifest.version}).`,
    ...(plugin ? {plugin} : {}),
    snapshot,
  };
}

export function installLocalPlugin(
  ctx: PluginManagerContext,
  sourcePath: string,
  options?: {subpath?: string},
): PluginManagementResult {
  const trimmed = sourcePath.trim();
  if (!trimmed) {
    failPluginError('NOT_FOUND', `Plugin source path not found: ${sourcePath}`);
  }
  const spec = parsePluginInstallSpec(trimmed, {
    subpath: options?.subpath,
    allowLocalGitPaths: ctx.options.allowLocalGitPaths,
  });
  if (spec.kind !== 'local') {
    failPluginError('UNSUPPORTED', 'Remote Git, npm, or marketplace plugins require manageAsync().');
  }
  if (!existsSync(spec.path)) {
    failPluginError('NOT_FOUND', `Plugin source path not found: ${sourcePath}`);
  }
  return installFromLocalDirectory(ctx, spec.path, {kind: 'local', path: resolve(spec.path)}, {subpath: spec.subpath});
}

export function uninstallPlugin(ctx: PluginManagerContext, id: string): PluginManagementResult {
  if (!PLUGIN_ID_PATTERN.test(id)) throw new FutrynError('INVALID_INPUT');
  const registry = ctx.readRegistry();
  const pluginPath = join(ctx.pluginsDir, id);
  const existed = Boolean(registry.plugins[id]) || existsSync(pluginPath);
  if (!existed) failPluginError('NOT_FOUND', `Plugin "${id}" is not installed.`);

  delete registry.plugins[id];
  writeStoredRegistry(ctx.registryPath, registry);
  if (existsSync(pluginPath)) {
    rmSync(pluginPath, {recursive: true, force: true});
  }
  removeRollbackHistory(ctx.pluginsDir, id);
  const snapshot = ctx.reload();
  ctx.notifyChanged();
  return {ok: true, message: `Uninstalled plugin "${id}".`, snapshot};
}

export function importLocalPlugin(
  ctx: PluginManagerContext,
  sourcePath: string,
  expectedId?: string,
): PluginManagementResult {
  const trimmed = sourcePath.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    failPluginError('INVALID_INPUT', 'Import source path cannot be empty.');
  }
  if (expectedId !== undefined && !isSafeRegistryId(expectedId)) {
    failPluginError('INVALID_INPUT', `Invalid expected plugin id "${expectedId}".`);
  }
  const expanded =
    trimmed === '~' ? homedir() : trimmed.startsWith('~/') ? resolve(homedir(), trimmed.slice(2)) : resolve(trimmed);
  const workspace = ctx.options.workspace;
  if (workspace && isPathInsideWorkspace(workspace, expanded)) {
    failPluginError('POLICY', 'Refused to import a plugin located inside the project workspace.');
  }
  let stat;
  try {
    stat = lstatSync(expanded);
  } catch {
    failPluginError('NOT_FOUND', `Plugin import source not found: ${sourcePath}`);
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    failPluginError('POLICY', 'Plugin import source must be a real directory, not a symlink.');
  }
  const canonicalPath = realpathSync(expanded);
  if (workspace && isPathInsideWorkspace(workspace, canonicalPath)) {
    failPluginError('POLICY', 'Refused to import a plugin resolving inside the project workspace.');
  }
  // Always enforce `forceUntrusted: true` so imported plugins with hooks/MCP/LSP start with trustedHash: null.
  return installFromLocalDirectory(
    ctx,
    canonicalPath,
    {kind: 'local', path: canonicalPath},
    {
      ...(expectedId ? {expectedId} : {}),
      forceUntrusted: true,
    },
  );
}
