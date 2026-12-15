import {randomUUID} from 'node:crypto';
import {existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {FutrynError, PLUGIN_ID_PATTERN, type PluginFormatKind, type PluginManagementResult} from '@cosmew/contracts';
import {copyPluginDirectorySafe, parsePluginDirectory, type ParsedPluginPackage} from '@cosmew/workspace';
import {
  MAX_ROLLBACK_SNAPSHOTS,
  VALID_PLUGIN_FORMATS,
  failPluginError,
  isPlainObject,
  type PluginManagerContext,
  type PluginRollbackSnapshotMeta,
  type StoredPluginRecord,
} from '../types';
import {writeStoredRegistry} from './registry-io';
import {isSafeRegistryId, nonBlankStr, sanitizeStoredPluginSource} from './registry-sanitize';

export function historyRootFor(pluginsDir: string, id: string): string {
  return join(pluginsDir, '.history', id);
}

export function listRollbackSnapshots(
  pluginsDir: string,
  id: string,
): Array<{dir: string; packageDir: string; meta: PluginRollbackSnapshotMeta}> {
  if (!isSafeRegistryId(id)) return [];
  const root = historyRootFor(pluginsDir, id);
  if (!existsSync(root)) return [];
  let rootStat;
  try {
    rootStat = lstatSync(root);
  } catch {
    return [];
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return [];

  let dirs: string[];
  try {
    dirs = readdirSync(root, {withFileTypes: true})
      .filter(item => !item.name.startsWith('.') && item.isDirectory())
      .map(item => item.name)
      .sort((a, b) => b.localeCompare(a));
  } catch {
    return [];
  }

  const snapshots: Array<{dir: string; packageDir: string; meta: PluginRollbackSnapshotMeta}> = [];
  for (const name of dirs) {
    const snapDir = join(root, name);
    const pkgDir = join(snapDir, 'package');
    const metaPath = join(snapDir, 'snapshot.json');
    try {
      const snapStat = lstatSync(snapDir);
      const pkgStat = lstatSync(pkgDir);
      const metaStat = lstatSync(metaPath);
      if (
        snapStat.isSymbolicLink() ||
        !snapStat.isDirectory() ||
        pkgStat.isSymbolicLink() ||
        !pkgStat.isDirectory() ||
        metaStat.isSymbolicLink() ||
        !metaStat.isFile() ||
        metaStat.size > 256 * 1024
      ) {
        continue;
      }
      const raw: unknown = JSON.parse(readFileSync(metaPath, 'utf8'));
      if (!isPlainObject(raw)) continue;
      const version = nonBlankStr(raw.version) ?? '0.0.0';
      const contentHash =
        typeof raw.contentHash === 'string' && /^[a-f0-9]{64}$/.test(raw.contentHash) ? raw.contentHash : '';
      const installedAt = nonBlankStr(raw.installedAt) ?? new Date(0).toISOString();
      const savedAt = nonBlankStr(raw.savedAt) ?? new Date(0).toISOString();
      const format =
        typeof raw.format === 'string' && VALID_PLUGIN_FORMATS.has(raw.format as PluginFormatKind)
          ? (raw.format as PluginFormatKind)
          : undefined;
      const source = sanitizeStoredPluginSource(raw.source);
      snapshots.push({
        dir: snapDir,
        packageDir: pkgDir,
        meta: {
          id,
          version,
          contentHash,
          installedAt,
          savedAt,
          ...(format ? {format} : {}),
          ...(source ? {source} : {}),
        },
      });
    } catch {
      /* ignore malformed snapshot entry */
    }
  }
  return snapshots;
}

export function readRollbackInfo(pluginsDir: string, id: string): {rollbackCount: number; previousVersion?: string} {
  const snapshots = listRollbackSnapshots(pluginsDir, id);
  if (snapshots.length === 0) return {rollbackCount: 0};
  return {
    rollbackCount: snapshots.length,
    previousVersion: snapshots[0]!.meta.version,
  };
}

export function pruneRollbackHistory(pluginsDir: string, id: string): void {
  const snapshots = listRollbackSnapshots(pluginsDir, id);
  for (const stale of snapshots.slice(MAX_ROLLBACK_SNAPSHOTS)) {
    try {
      rmSync(stale.dir, {recursive: true, force: true});
    } catch {
      /* best effort */
    }
  }
}

export function saveRollbackSnapshot(
  pluginsDir: string,
  id: string,
  existingDir: string,
  record: StoredPluginRecord | undefined,
  nextSeq: () => number,
): {dir: string; contentHash: string} | undefined {
  if (!isSafeRegistryId(id) || !existsSync(existingDir)) return undefined;
  let parsedOld: ParsedPluginPackage;
  try {
    parsedOld = parsePluginDirectory(existingDir, id);
  } catch {
    // Do not block an update if the currently installed copy on disk is corrupted.
    return undefined;
  }

  const root = historyRootFor(pluginsDir, id);
  const snapName = `${String(Date.now()).padStart(15, '0')}-${String(nextSeq()).padStart(4, '0')}-${randomUUID().slice(0, 8)}`;
  const snapDir = join(root, snapName);
  const pkgDir = join(snapDir, 'package');
  try {
    mkdirSync(snapDir, {recursive: true, mode: 0o700});
    copyPluginDirectorySafe(existingDir, pkgDir, {expectedId: id});
    const meta: PluginRollbackSnapshotMeta = {
      id,
      version: parsedOld.manifest.version,
      contentHash: parsedOld.contentHash,
      installedAt: record?.installedAt ?? new Date().toISOString(),
      savedAt: new Date().toISOString(),
      format: parsedOld.format,
      ...(record?.source ? {source: record.source} : {}),
    };
    const metaPath = join(snapDir, 'snapshot.json');
    const tempMeta = `${metaPath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    writeFileSync(tempMeta, `${JSON.stringify(meta, null, 2)}\n`, {mode: 0o600});
    renameSync(tempMeta, metaPath);
    pruneRollbackHistory(pluginsDir, id);
    return {dir: snapDir, contentHash: parsedOld.contentHash};
  } catch {
    try {
      rmSync(snapDir, {recursive: true, force: true});
    } catch {
      /* best effort */
    }
    return undefined;
  }
}

export function removeRollbackHistory(pluginsDir: string, id: string): void {
  if (!isSafeRegistryId(id)) return;
  const root = historyRootFor(pluginsDir, id);
  if (existsSync(root)) {
    try {
      rmSync(root, {recursive: true, force: true});
    } catch {
      /* best effort */
    }
  }
}

/** Restores the most recent saved rollback snapshot for an installed plugin while preserving SHA-256 trust invariants. */
export function rollbackPlugin(ctx: PluginManagerContext, id: string): PluginManagementResult {
  if (!PLUGIN_ID_PATTERN.test(id)) throw new FutrynError('INVALID_INPUT');
  const snapshots = listRollbackSnapshots(ctx.pluginsDir, id);
  const latest = snapshots[0];
  if (!latest) {
    failPluginError('NOT_FOUND', `No rollback snapshot available for plugin "${id}".`);
  }

  const registry = ctx.readRegistry();
  const previous = registry.plugins[id];
  const destination = join(ctx.pluginsDir, id);

  let restored: ParsedPluginPackage;
  try {
    restored = copyPluginDirectorySafe(latest.packageDir, destination, {expectedId: id});
  } catch (error) {
    failPluginError(
      'INVALID_INPUT',
      error instanceof Error ? error.message : `Failed to restore rollback snapshot for "${id}".`,
    );
  }

  // Security invariant: preserve `previous.trustedHash` so rolling back to content with a different SHA-256
  // transitions to `'trust-changed'` and pauses executable capabilities until explicitly re-trusted.
  const preservedTrustedHash = previous?.trustedHash ?? null;
  const restoredSource = latest.meta.source ?? previous?.source;
  registry.plugins[id] = {
    id,
    enabled: previous?.enabled ?? true,
    trustedHash: preservedTrustedHash,
    installedAt: latest.meta.installedAt || previous?.installedAt || new Date().toISOString(),
    format: restored.format,
    ...(restoredSource ? {source: restoredSource} : {}),
    ...(previous?.sourcePath ? {sourcePath: previous.sourcePath} : {}),
  };
  writeStoredRegistry(ctx.registryPath, registry);

  try {
    rmSync(latest.dir, {recursive: true, force: true});
    const historyDir = historyRootFor(ctx.pluginsDir, id);
    if (existsSync(historyDir) && readdirSync(historyDir).length === 0) {
      rmSync(historyDir, {recursive: true, force: true});
    }
  } catch {
    /* best effort history cleanup */
  }

  const snapshot = ctx.reload();
  ctx.notifyChanged();
  const plugin = snapshot.plugins.find(p => p.id === id);
  const trustChanged = plugin?.trustState === 'trust-changed';
  const needsTrust = plugin && (plugin.trustState === 'untrusted' || trustChanged);
  return {
    ok: true,
    message: trustChanged
      ? `Rolled back plugin "${id}" to ${restored.manifest.version}. Content SHA-256 differs from approved hash; hooks/MCP are paused (${restored.contentHash.slice(0, 12)}…) until re-trusted.`
      : needsTrust
        ? `Rolled back plugin "${id}" to ${restored.manifest.version}. Hooks/MCP are paused until you approve SHA-256 ${restored.contentHash.slice(0, 12)}…`
        : `Rolled back plugin "${id}" to ${restored.manifest.version}.`,
    ...(plugin ? {plugin} : {}),
    snapshot,
  };
}
