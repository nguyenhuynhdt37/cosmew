import type {KeyringEntryLike} from './vault-key-file';

export interface LegacyMigrationOptions {
  /** Delete migrated entries from the legacy Keychain after saving them to `vault.v1.enc`. Defaults to false. */
  deleteLegacy?: boolean;
  /** Inspect what is already in `vault.v1.enc` vs pending without touching legacy Keychain entries. */
  dryRun?: boolean;
}

export interface LegacyMigrationReport {
  alreadyInVault: number;
  migrated: number;
  missing: number;
  pending: number;
  failed: number;
  abortedOnKeychainError: boolean;
  deletedLegacyEntries: number;
}

export interface LegacyMigrationContext {
  openLegacy?: (key: string) => Promise<KeyringEntryLike> | KeyringEntryLike;
  loadVaultData: () => Promise<Map<string, string>>;
  saveVaultData: (data: Map<string, string>) => Promise<void>;
  ensureMasterKey: () => Promise<void>;
  vaultExists: () => boolean;
  onLegacyAborted: () => void;
}

const MULTIPART_PATTERN = /^cosmew-multipart v1 ([0-9a-f]{8}) ([1-9][0-9]*) ([0-9a-f]{64})$/;
const MAX_MULTIPART_CHUNKS = 32;

export function parseMultipartChunkKeys(rootKey: string, raw: string): string[] | null {
  const match = MULTIPART_PATTERN.exec(raw);
  if (!match) return null;
  const generation = match[1]!;
  const count = Number(match[2]);
  if (!Number.isSafeInteger(count) || count < 2 || count > MAX_MULTIPART_CHUNKS) return null;
  return Array.from({length: count}, (_, index) => `${rootKey}:p:${generation}:${index}`);
}

async function readLegacyKeyWithChunks(
  openLegacy: (key: string) => Promise<KeyringEntryLike> | KeyringEntryLike,
  existing: ReadonlyMap<string, string>,
  rootKey: string,
  existingRoot: string | undefined,
  onAborted: () => void,
): Promise<
  {status: 'ok'; entries: Array<[string, string]>; legacyKeysRead: string[]} | {status: 'missing'} | {status: 'aborted'}
> {
  const entries: Array<[string, string]> = [];
  const legacyKeysRead: string[] = [];
  let rootValue = existingRoot;

  if (rootValue === undefined) {
    try {
      const fetched = await (await openLegacy(rootKey)).getPassword();
      if (fetched === null || fetched === undefined) return {status: 'missing'};
      rootValue = fetched;
      entries.push([rootKey, fetched]);
      legacyKeysRead.push(rootKey);
    } catch {
      onAborted();
      return {status: 'aborted'};
    }
  }

  const chunkKeys = parseMultipartChunkKeys(rootKey, rootValue);
  if (chunkKeys) {
    for (const chunkKey of chunkKeys) {
      if (existing.has(chunkKey)) continue;
      try {
        const chunk = await (await openLegacy(chunkKey)).getPassword();
        if (chunk === null || chunk === undefined) return {status: 'missing'};
        entries.push([chunkKey, chunk]);
        legacyKeysRead.push(chunkKey);
      } catch {
        onAborted();
        return {status: 'aborted'};
      }
    }
  }

  return {status: 'ok', entries, legacyKeysRead};
}

export async function runVaultLegacyMigration(
  ctx: LegacyMigrationContext,
  keys: readonly string[],
  options: LegacyMigrationOptions = {},
): Promise<LegacyMigrationReport> {
  const report: LegacyMigrationReport = {
    alreadyInVault: 0,
    migrated: 0,
    missing: 0,
    pending: 0,
    failed: 0,
    abortedOnKeychainError: false,
    deletedLegacyEntries: 0,
  };
  const uniqueKeys = [...new Set(keys.filter(Boolean))];
  const dryRun = options.dryRun === true;
  const openLegacy = ctx.openLegacy;
  const data = new Map(await ctx.loadVaultData());

  if (!dryRun && !ctx.vaultExists()) await ctx.ensureMasterKey();

  let dirty = false;
  const keysToDeleteFromLegacy: string[] = [];

  for (const rootKey of uniqueKeys) {
    const existingRoot = data.get(rootKey);
    const existingChunks = existingRoot ? parseMultipartChunkKeys(rootKey, existingRoot) : null;
    const missingExistingChunks = existingChunks ? existingChunks.filter(chunk => !data.has(chunk)) : [];
    if (existingRoot !== undefined && missingExistingChunks.length === 0) {
      report.alreadyInVault += 1;
      continue;
    }
    if (dryRun) {
      report.pending += 1;
      continue;
    }
    if (!openLegacy) {
      report.missing += 1;
      continue;
    }

    const migrated = await readLegacyKeyWithChunks(openLegacy, data, rootKey, existingRoot, ctx.onLegacyAborted);
    if (migrated.status === 'aborted') {
      report.failed += 1;
      report.abortedOnKeychainError = true;
      break;
    }
    if (migrated.status === 'missing') {
      report.missing += 1;
      continue;
    }
    for (const [entryKey, value] of migrated.entries) data.set(entryKey, value);
    dirty = true;
    report.migrated += 1;
    if (options.deleteLegacy) keysToDeleteFromLegacy.push(...migrated.legacyKeysRead);
  }

  if (dirty) await ctx.saveVaultData(data);
  if (options.deleteLegacy && openLegacy) {
    for (const legacyKey of keysToDeleteFromLegacy) {
      const deleted = await (await openLegacy(legacyKey)).deleteCredential().catch(() => false);
      if (deleted) report.deletedLegacyEntries += 1;
    }
  }
  return report;
}
