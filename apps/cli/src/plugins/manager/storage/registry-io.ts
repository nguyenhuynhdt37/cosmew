import {randomUUID} from 'node:crypto';
import {existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {PLUGIN_ID_PATTERN, type PluginFormatKind} from '@cosmew/contracts';
import {
  MAX_MARKETPLACES,
  MAX_REGISTRY_BYTES,
  VALID_PLUGIN_FORMATS,
  isPlainObject,
  type StoredMarketplaceRecord,
  type StoredPluginRecord,
  type StoredRegistry,
} from '../../types';
import {
  isSafeRegistryId,
  optionalStr,
  sanitizeStoredMarketplaceRecord,
  sanitizeStoredPluginSource,
} from './registry-sanitize';

function sanitizeStoredPluginRecord(id: string, value: unknown): StoredPluginRecord | undefined {
  if (!isSafeRegistryId(id) || !isPlainObject(value)) return undefined;
  const source = sanitizeStoredPluginSource(value.source);
  const sourcePath = optionalStr(value.sourcePath);
  const format =
    typeof value.format === 'string' && VALID_PLUGIN_FORMATS.has(value.format as PluginFormatKind)
      ? (value.format as PluginFormatKind)
      : undefined;
  return {
    id,
    enabled: typeof value.enabled === 'boolean' ? value.enabled : true,
    trustedHash:
      typeof value.trustedHash === 'string' && /^[a-f0-9]{64}$/.test(value.trustedHash) ? value.trustedHash : null,
    installedAt: optionalStr(value.installedAt) ?? new Date(0).toISOString(),
    ...(sourcePath !== undefined ? {sourcePath} : {}),
    ...(format ? {format} : {}),
    ...(source ? {source} : {}),
  };
}

export function readStoredRegistry(registryPath: string, globalDiagnostics: string[]): StoredRegistry {
  const empty: StoredRegistry = {version: 1, plugins: {}, marketplaces: {}};
  if (!existsSync(registryPath)) return empty;
  try {
    const stat = lstatSync(registryPath);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_REGISTRY_BYTES) {
      globalDiagnostics.push('plugins.json is invalid or oversized; ignored.');
      return empty;
    }
    const raw = JSON.parse(readFileSync(registryPath, 'utf8'));
    if (!isPlainObject(raw) || !isPlainObject(raw.plugins)) {
      globalDiagnostics.push('plugins.json has an invalid format; ignored.');
      return empty;
    }
    const plugins: Record<string, StoredPluginRecord> = {};
    for (const [id, value] of Object.entries(raw.plugins)) {
      const record = sanitizeStoredPluginRecord(id, value);
      if (record) plugins[id] = record;
    }
    const marketplaces: Record<string, StoredMarketplaceRecord> = {};
    if (isPlainObject(raw.marketplaces)) {
      for (const [mktId, value] of Object.entries(raw.marketplaces).slice(0, MAX_MARKETPLACES)) {
        const parsedMkt = sanitizeStoredMarketplaceRecord(mktId, value);
        if (parsedMkt) marketplaces[mktId] = parsedMkt;
      }
    }
    return {version: 1, plugins, marketplaces};
  } catch {
    globalDiagnostics.push('plugins.json could not be parsed; ignored.');
    return empty;
  }
}

export function writeStoredRegistry(registryPath: string, registry: StoredRegistry): void {
  mkdirSync(dirname(registryPath), {recursive: true, mode: 0o700});
  const temp = `${registryPath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(temp, `${JSON.stringify(registry, null, 2)}\n`, {mode: 0o600});
  renameSync(temp, registryPath);
}

export function writeMarketplaceCacheFile(marketplacesDir: string, record: StoredMarketplaceRecord): void {
  mkdirSync(marketplacesDir, {recursive: true, mode: 0o700});
  const filePath = join(marketplacesDir, `${record.name}.json`);
  const temp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`, {mode: 0o600});
  renameSync(temp, filePath);
}

export function removeMarketplaceCacheFile(marketplacesDir: string, name: string): void {
  if (!PLUGIN_ID_PATTERN.test(name)) return;
  const filePath = join(marketplacesDir, `${name}.json`);
  if (!existsSync(filePath)) return;
  try {
    rmSync(filePath, {force: true});
  } catch {
    /* best effort cache cleanup */
  }
}
