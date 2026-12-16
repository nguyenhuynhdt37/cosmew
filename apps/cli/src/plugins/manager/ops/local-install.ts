import {existsSync, lstatSync, realpathSync, rmSync} from 'node:fs';
import {homedir} from 'node:os';
import {join, resolve} from 'node:path';
import {
  FutrynError,
  PLUGIN_ID_PATTERN,
  type InstalledPluginView,
  type PluginInstallSource,
  type PluginManagementResult,
} from '@cosmew/contracts';
import {
  MAX_INSTALLED_PLUGINS,
  copyPluginDirectorySafe,
  parsePluginDirectory,
  resolveSafePluginSubpath,
  type ParsedPluginPackage,
  type PluginOverlayManifest,
} from '@cosmew/workspace';
import {isPathInsideWorkspace} from '../../import/fs-helpers';
import {cloneGitRepositoryHardened} from '../../remote/git-transport';
import {downloadNpmPluginHardened} from '../../remote/npm-downloader';
import {parsePluginInstallSpec} from '../../remote/spec-parser';
import {failPluginError, type PluginManagerContext, type StoredPluginRecord} from '../../types';
import {writeStoredRegistry} from '../storage/registry-io';
import {isSafeRegistryId} from '../storage/registry-sanitize';
import {
  discardRollbackSnapshot,
  recoverRollbackAfterFailedCopy,
  removeRollbackHistory,
  saveRollbackSnapshot,
} from '../storage/rollback-store';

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

function resolveInstallPluginId(resolvedSource: string, options?: LocalInstallOptions): string {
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
    return overlayId;
  }
  try {
    return parsePluginDirectory(resolvedSource, options?.expectedId).manifest.name;
  } catch (error) {
    failPluginError('INVALID_INPUT', error instanceof Error ? error.message : 'Invalid plugin package.');
  }
}

// Khi nhập (`forceUntrusted`), không bao giờ kế thừa trạng thái tin cậy cho plugin có mã thực thi.
// Khi cài mới, không kế thừa tin cậy cũ trừ khi SHA-256 trùng khớp từng byte.
// Khi cập nhật, giữ `previous.trustedHash` để mã băm khác nhau chuyển sang `'trust-changed'` và tạm dừng thực thi!
function computeNextTrustHash(
  previous: StoredPluginRecord | undefined,
  contentHash: string,
  options?: LocalInstallOptions,
): string | null {
  if (options?.forceUntrusted) return null;
  if (options?.keepPreviousTrustOnChange) return previous?.trustedHash ?? null;
  return previous?.trustedHash === contentHash ? previous.trustedHash : null;
}

function formatInstallMessage(
  isUpdate: boolean,
  id: string,
  installed: ParsedPluginPackage,
  plugin: InstalledPluginView | undefined,
): string {
  const verb = isUpdate ? 'Updated' : 'Installed';
  const version = installed.manifest.version;
  const shortHash = installed.contentHash.slice(0, 12);
  if (plugin?.trustState === 'trust-changed') {
    return `${verb} plugin "${id}" (${version}). Content SHA-256 changed; hooks/MCP are paused (${shortHash}…) until re-trusted.`;
  }
  if (plugin?.trustState === 'untrusted') {
    return `${verb} plugin "${id}" (${version}). Hooks/MCP are paused until you approve SHA-256 ${shortHash}…`;
  }
  return `${verb} plugin "${id}" (${version}).`;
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

  const id = resolveInstallPluginId(resolvedSource, options);
  const expectedId = options?.expectedId ?? id;
  const destination = join(ctx.pluginsDir, id);
  const previous = registry.plugins[id];
  const rollbackSnap =
    isUpdate && existsSync(destination)
      ? saveRollbackSnapshot(ctx.pluginsDir, id, destination, previous, ctx.nextRollbackSeq)
      : undefined;

  let installed: ParsedPluginPackage;
  try {
    installed = copyPluginDirectorySafe(resolvedSource, destination, {
      expectedId,
      ...(options?.overlayManifest ? {overlayManifest: options.overlayManifest} : {}),
    });
  } catch (error) {
    if (rollbackSnap) recoverRollbackAfterFailedCopy(destination, expectedId, rollbackSnap.dir);
    failPluginError('INVALID_INPUT', error instanceof Error ? error.message : 'Failed to copy plugin package.');
  }

  // Bỏ qua snapshot thừa không thay đổi khi bản cập nhật cho ra cùng mã băm nội dung.
  if (rollbackSnap && rollbackSnap.contentHash === installed.contentHash) {
    discardRollbackSnapshot(rollbackSnap.dir);
  }

  const nextSourcePath = provenance.kind === 'local' ? provenance.path : previous?.sourcePath;
  registry.plugins[id] = {
    id,
    enabled: options?.preservedEnabled ?? true,
    trustedHash: computeNextTrustHash(previous, installed.contentHash, options),
    installedAt: isUpdate ? (previous?.installedAt ?? new Date().toISOString()) : new Date().toISOString(),
    format: installed.format,
    source: provenance,
    ...(nextSourcePath ? {sourcePath: nextSourcePath} : {}),
  };
  writeStoredRegistry(ctx.registryPath, registry);
  const snapshot = ctx.reload();
  ctx.notifyChanged();
  const plugin = snapshot.plugins.find(p => p.id === id);
  return {
    ok: true,
    message: formatInstallMessage(isUpdate, id, installed, plugin),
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
  if (!trimmed) failPluginError('NOT_FOUND', `Plugin source path not found: ${sourcePath}`);
  const spec = parsePluginInstallSpec(trimmed, {
    subpath: options?.subpath,
    allowLocalGitPaths: ctx.options.allowLocalGitPaths,
  });
  if (spec.kind !== 'local') {
    failPluginError('UNSUPPORTED', 'Remote Git, npm, or marketplace plugins require manageAsync().');
  }
  if (!existsSync(spec.path)) failPluginError('NOT_FOUND', `Plugin source path not found: ${sourcePath}`);
  return installFromLocalDirectory(ctx, spec.path, {kind: 'local', path: resolve(spec.path)}, {subpath: spec.subpath});
}

export function uninstallPlugin(ctx: PluginManagerContext, id: string): PluginManagementResult {
  if (!PLUGIN_ID_PATTERN.test(id)) throw new FutrynError('INVALID_INPUT');
  const registry = ctx.readRegistry();
  const pluginPath = join(ctx.pluginsDir, id);
  if (!registry.plugins[id] && !existsSync(pluginPath)) {
    failPluginError('NOT_FOUND', `Plugin "${id}" is not installed.`);
  }
  delete registry.plugins[id];
  writeStoredRegistry(ctx.registryPath, registry);
  if (existsSync(pluginPath)) rmSync(pluginPath, {recursive: true, force: true});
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
  // Luôn ép `forceUntrusted: true` để plugin được nhập có hooks/MCP/LSP khởi đầu với trustedHash: null.
  return installFromLocalDirectory(
    ctx,
    canonicalPath,
    {kind: 'local', path: canonicalPath},
    {...(expectedId ? {expectedId} : {}), forceUntrusted: true},
  );
}
