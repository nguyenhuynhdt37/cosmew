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
} from '../../types';
import {writeStoredRegistry} from './registry-io';
import {isSafeRegistryId, nonBlankStr, sanitizeStoredPluginSource} from './registry-sanitize';

const MAX_SNAPSHOT_META_BYTES = 256 * 1024;

export interface RollbackSnapshotEntry {
  dir: string;
  packageDir: string;
  meta: PluginRollbackSnapshotMeta;
}

export function historyRootFor(pluginsDir: string, id: string): string {
  return join(pluginsDir, '.history', id);
}

function readRollbackSnapshotEntry(root: string, id: string, name: string): RollbackSnapshotEntry | undefined {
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
      metaStat.size > MAX_SNAPSHOT_META_BYTES
    ) {
      return undefined;
    }
    const raw: unknown = JSON.parse(readFileSync(metaPath, 'utf8'));
    if (!isPlainObject(raw)) return undefined;
    const format =
      typeof raw.format === 'string' && VALID_PLUGIN_FORMATS.has(raw.format as PluginFormatKind)
        ? (raw.format as PluginFormatKind)
        : undefined;
    const source = sanitizeStoredPluginSource(raw.source);
    return {
      dir: snapDir,
      packageDir: pkgDir,
      meta: {
        id,
        version: nonBlankStr(raw.version) ?? '0.0.0',
        contentHash:
          typeof raw.contentHash === 'string' && /^[a-f0-9]{64}$/.test(raw.contentHash) ? raw.contentHash : '',
        installedAt: nonBlankStr(raw.installedAt) ?? new Date(0).toISOString(),
        savedAt: nonBlankStr(raw.savedAt) ?? new Date(0).toISOString(),
        ...(format ? {format} : {}),
        ...(source ? {source} : {}),
      },
    };
  } catch {
    return undefined;
  }
}

export function listRollbackSnapshots(pluginsDir: string, id: string): RollbackSnapshotEntry[] {
  if (!isSafeRegistryId(id)) return [];
  const root = historyRootFor(pluginsDir, id);
  if (!existsSync(root)) return [];
  try {
    const rootStat = lstatSync(root);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return [];
    const dirs = readdirSync(root, {withFileTypes: true})
      .filter(item => !item.name.startsWith('.') && item.isDirectory())
      .map(item => item.name)
      .sort((a, b) => b.localeCompare(a));
    const snapshots: RollbackSnapshotEntry[] = [];
    for (const name of dirs) {
      const entry = readRollbackSnapshotEntry(root, id, name);
      if (entry) snapshots.push(entry);
    }
    return snapshots;
  } catch {
    return [];
  }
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
      /* cố gắng hết mức */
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
    // Không chặn quá trình cập nhật nếu bản cài đặt hiện tại trên đĩa bị hỏng.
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
      /* cố gắng hết mức */
    }
    return undefined;
  }
}

export function discardRollbackSnapshot(snapDir: string): void {
  try {
    rmSync(snapDir, {recursive: true, force: true});
  } catch {
    /* cố gắng hết mức */
  }
}

export function recoverRollbackAfterFailedCopy(destination: string, expectedId: string, snapDir: string): void {
  let destinationIntact = false;
  if (existsSync(destination)) {
    try {
      parsePluginDirectory(destination, expectedId, {rejectAllSymlinks: true});
      destinationIntact = true;
    } catch {
      destinationIntact = false;
    }
  }
  if (!destinationIntact) {
    const snapPackageDir = join(snapDir, 'package');
    if (existsSync(snapPackageDir)) {
      try {
        copyPluginDirectorySafe(snapPackageDir, destination, {expectedId});
        destinationIntact = true;
      } catch {
        /* giữ nguyên snapshot hoàn tác nếu khôi phục tự động thất bại */
      }
    }
  }
  if (destinationIntact) discardRollbackSnapshot(snapDir);
}

export function removeRollbackHistory(pluginsDir: string, id: string): void {
  if (!isSafeRegistryId(id)) return;
  const root = historyRootFor(pluginsDir, id);
  if (!existsSync(root)) return;
  try {
    rmSync(root, {recursive: true, force: true});
  } catch {
    /* cố gắng hết mức */
  }
}

function cleanupConsumedRollbackDir(pluginsDir: string, id: string, snapDir: string): void {
  try {
    rmSync(snapDir, {recursive: true, force: true});
    const historyDir = historyRootFor(pluginsDir, id);
    if (existsSync(historyDir) && readdirSync(historyDir).length === 0) {
      rmSync(historyDir, {recursive: true, force: true});
    }
  } catch {
    /* dọn lịch sử hết mức có thể */
  }
}

/** Khôi phục snapshot hoàn tác mới nhất đã lưu của plugin đang cài trong khi giữ nguyên các bất biến tin cậy SHA-256. */
export function rollbackPlugin(ctx: PluginManagerContext, id: string): PluginManagementResult {
  if (!PLUGIN_ID_PATTERN.test(id)) throw new FutrynError('INVALID_INPUT');
  const latest = listRollbackSnapshots(ctx.pluginsDir, id)[0];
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

  // Bất biến bảo mật: giữ nguyên `previous.trustedHash` để khi hoàn tác về nội dung có SHA-256 khác,
  // trạng thái chuyển sang `'trust-changed'` và tạm dừng năng lực thực thi cho tới khi được tin cậy lại.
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
  cleanupConsumedRollbackDir(ctx.pluginsDir, id, latest.dir);

  const snapshot = ctx.reload();
  ctx.notifyChanged();
  const plugin = snapshot.plugins.find(p => p.id === id);
  const trustChanged = plugin?.trustState === 'trust-changed';
  const needsTrust = plugin && (plugin.trustState === 'untrusted' || trustChanged);
  const version = restored.manifest.version;
  const shortHash = restored.contentHash.slice(0, 12);
  return {
    ok: true,
    message: trustChanged
      ? `Rolled back plugin "${id}" to ${version}. Content SHA-256 differs from approved hash; hooks/MCP are paused (${shortHash}…) until re-trusted.`
      : needsTrust
        ? `Rolled back plugin "${id}" to ${version}. Hooks/MCP are paused until you approve SHA-256 ${shortHash}…`
        : `Rolled back plugin "${id}" to ${version}.`,
    ...(plugin ? {plugin} : {}),
    snapshot,
  };
}
