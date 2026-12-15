import type {Database, Statement} from 'bun:sqlite';
import {
  FutrynError,
  emptySettings,
  settingsSchema,
  type PartialAppearanceConfig,
  type Settings,
  type SettingsStore,
} from '@cosmew/contracts';
import {databasesWithSettingsRevision} from '../database';

function invalidStoredSettings(path: readonly PropertyKey[]): FutrynError {
  const location = path
    .reduce<string>((location, key) => {
      if (location.length >= 256) return location;
      if (typeof key === 'number') return `${location}[${key}]`;
      const name = String(key).slice(0, 256);
      if (/^[a-zA-Z_$][\w$]*$/.test(name)) return `${location}.${name}`;
      const quoted = JSON.stringify(name).replace(
        /[^ -~]/g,
        character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`,
      );
      return `${location}[${quoted}]`;
    }, '$')
    .slice(0, 256);
  const error = new FutrynError('STORAGE');
  error.message = `Stored settings could not be validated at ${location}.`;
  return error;
}

function parseStoredSettings(row: {data: string} | null): Settings {
  if (!row) return emptySettings();
  let data: unknown;
  try {
    data = JSON.parse(row.data);
  } catch {
    throw invalidStoredSettings([]);
  }
  // Strip removed sessionVerificationModes from historical SQLite settings rows (ADR 0186).
  if (data && typeof data === 'object' && !Array.isArray(data) && 'sessionVerificationModes' in data) {
    const {sessionVerificationModes: _legacy, ...rest} = data as Record<string, unknown>;
    data = rest;
  }
  const result = settingsSchema.safeParse(data);
  if (result.success) return result.data;
  // Zod reports unknown keys on the containing object. Include only the first key.
  const issue = result.error.issues[0]!;
  const path = [...issue.path];
  if (issue.code === 'unrecognized_keys' && issue.keys[0] !== undefined) path.push(issue.keys[0]);
  throw invalidStoredSettings(path);
}

export class SqliteSettings implements SettingsStore {
  private cached?: {version: string; value: Settings};
  private readonly revision?: Statement<{revision: number}, []>;
  constructor(private readonly db: Database) {
    if (databasesWithSettingsRevision.has(db))
      this.revision = db.query('SELECT revision FROM settings_revision WHERE id=1');
  }
  /** Changes on settings writes, including commits from another connection. */
  cacheKey(): string {
    if (this.revision && !this.db.inTransaction) {
      const row = this.revision.get();
      if (!row) throw new FutrynError('STORAGE');
      return String(row.revision);
    }
    // Support application-supplied databases with the legacy settings table.
    const dataVersion = (this.db.query('PRAGMA data_version').get() as {data_version: number}).data_version;
    const totalChanges = (this.db.query('SELECT total_changes() AS n').get() as {n: number}).n;
    return `${dataVersion}:${totalChanges}`;
  }
  read(): Settings {
    try {
      const version = this.cacheKey();
      if (this.cached && this.cached.version === version) return this.cached.value;
      const row = this.db.query('SELECT data FROM settings WHERE id=1').get() as {data: string} | null;
      const parsed = parseStoredSettings(row);
      this.cached = {version, value: parsed};
      return parsed;
    } catch (error) {
      if (error instanceof FutrynError) throw error;
      throw new FutrynError('STORAGE');
    }
  }
  update(change: (settings: Settings) => void): void {
    try {
      let validated!: Settings;
      this.db
        .transaction(() => {
          const row = this.db.query('SELECT data FROM settings WHERE id=1').get() as {data: string} | null;
          const settings = parseStoredSettings(row);
          change(settings);
          validated = settingsSchema.parse(settings);
          this.db
            .query(
              `INSERT INTO settings(id,data) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data
              WHERE settings.data IS NOT excluded.data`,
            )
            .run(JSON.stringify(validated));
        })
        .immediate();
      this.cached = {version: this.cacheKey(), value: validated};
    } catch (e) {
      this.cached = undefined;
      if (e instanceof FutrynError) throw e;
      throw new FutrynError('STORAGE');
    }
  }
}

/** Read-only compatibility import. SQLite appearance/project rows are left in place. */
export function importLegacyAppearance(store: SettingsStore): PartialAppearanceConfig {
  return structuredClone(store.read().appearance ?? {});
}
