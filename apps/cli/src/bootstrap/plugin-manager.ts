import {randomUUID} from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {
  FutrynError,
  PLUGIN_ID_PATTERN,
  type ConfiguredHook,
  type HookEventName,
  type InstalledPluginView,
  type McpManagedServer,
  type PluginCatalogItem,
  type PluginDoctorCheck,
  type PluginDoctorReport,
  type PluginFormatKind,
  type PluginInstallSource,
  type PluginManagementAction,
  type PluginManagementResult,
  type PluginMarketplaceView,
  type PluginSnapshot,
  type PluginTrustState,
} from '@cosmew/contracts';
import {parseMcpConfig, type McpServerSpec} from '@cosmew/mcp';
import {
  MAX_INSTALLED_PLUGINS,
  MAX_MARKETPLACE_PLUGINS,
  copyPluginDirectorySafe,
  parseMarketplaceDirectory,
  parsePluginDirectory,
  resolveSafePluginSubpath,
  type MarketplacePluginOverlay,
  type MarketplacePluginSourceSpec,
  type ParsedMarketplaceCatalog,
  type ParsedMarketplacePluginEntry,
  type ParsedPluginPackage,
  type PluginOverlayManifest,
} from '@cosmew/workspace';
import {
  CURATED_PLUGINS,
  OFFICIAL_CLAUDE_MARKETPLACE_NAME,
  OFFICIAL_CLAUDE_MARKETPLACE_REPO,
  OFFICIAL_CLAUDE_MARKETPLACE_URL,
  fetchMarketplaceManifestFast,
  searchPluginCatalog,
} from './plugin-catalog';
import {discoverPluginImports, isPathInsideWorkspace} from './plugin-import';
import {
  cloneGitRepositoryHardened,
  downloadNpmPluginHardened,
  isBareGitRepoDirectory,
  parseMarketplaceSourceSpec,
  parsePluginInstallSpec,
  validateRemoteGitUrl,
} from './plugin-remote';

const MAX_MARKETPLACES = 32;
const MAX_REGISTRY_BYTES = 8 * 1024 * 1024;
const MAX_ROLLBACK_SNAPSHOTS = 5;
const GIT_SHA_PATTERN = /^[0-9a-f]{40}$/i;
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const VALID_PLUGIN_FORMATS = new Set<PluginFormatKind>([
  'cosmew',
  'claude',
  'codex-json',
  'codex-toml',
  'cursor',
  'gemini',
  'inferred',
]);
const SHELL_BUILTINS = new Set([
  ':',
  '.',
  '[',
  'alias',
  'bg',
  'break',
  'builtin',
  'cd',
  'command',
  'continue',
  'echo',
  'eval',
  'exec',
  'exit',
  'export',
  'false',
  'fc',
  'fg',
  'for',
  'getopts',
  'hash',
  'if',
  'jobs',
  'kill',
  'local',
  'printf',
  'pwd',
  'read',
  'readonly',
  'return',
  'set',
  'shift',
  'source',
  'test',
  'times',
  'trap',
  'true',
  'type',
  'ulimit',
  'umask',
  'unalias',
  'unset',
  'wait',
  'while',
]);

interface PluginRollbackSnapshotMeta {
  id: string;
  version: string;
  contentHash: string;
  installedAt: string;
  format?: PluginFormatKind;
  source?: PluginInstallSource;
  savedAt: string;
}

interface StoredPluginRecord {
  id: string;
  enabled: boolean;
  trustedHash: string | null;
  installedAt: string;
  sourcePath?: string;
  format?: PluginFormatKind;
  source?: PluginInstallSource;
}

type StoredMarketplaceOrigin = {kind: 'local'; path: string} | {kind: 'git'; url: string; ref?: string};

interface StoredMarketplaceRecord {
  name: string;
  description: string;
  format: 'cosmew' | 'claude' | 'codex';
  source: string;
  origin: StoredMarketplaceOrigin;
  updatedAt: string;
  commitSha?: string;
  plugins: ParsedMarketplacePluginEntry[];
}

interface StoredRegistry {
  version: 1;
  plugins: Record<string, StoredPluginRecord>;
  marketplaces: Record<string, StoredMarketplaceRecord>;
}

interface LoadedPluginEntry {
  view: InstalledPluginView;
  parsed?: ParsedPluginPackage;
  mcpSpecs: McpServerSpec[];
  untrustedHookCount: number;
}

export interface PluginManagerOptions {
  /** User state directory (normally `~/.cosmew`). Repository directories are never loaded here. */
  directory: string;
  redact?: (text: string) => string;
  onChange?: () => void;
  /** Invoked when plugin configuration or trust state mutates so `ConfigChange(plugin_settings)` hooks can run. */
  onConfigChange?: (event: {source: 'plugin_settings'; filePath: string}) => void;
  /** Test-only seam allowing local bare Git repositories without network. */
  allowLocalGitPaths?: boolean;
  /** Optional custom fetch implementation (used for HTTP catalog, redirect pre-flight, npm, and GitHub search). */
  fetch?: typeof fetch;
  /** Current workspace root used to prevent importing untrusted workspace plugins. */
  workspace?: string;
  /** Optional live MCP server status provider used by `doctor` checks. */
  mcpServers?: () => Promise<readonly McpManagedServer[]> | readonly McpManagedServer[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fail(code: FutrynError['code'], message: string): never {
  const err = new FutrynError(code);
  err.message = message;
  throw err;
}

const isSafeRegistryId = (id: string): boolean =>
  PLUGIN_ID_PATTERN.test(id) && !['__proto__', 'prototype', 'constructor'].includes(id);

const nonEmptyStr = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined;

const nonBlankStr = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value : undefined;

const optionalStr = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

const optionalSha = (value: unknown): string | undefined =>
  typeof value === 'string' && GIT_SHA_PATTERN.test(value) ? value.toLowerCase() : undefined;

function pickStrings<K extends string>(raw: Record<string, unknown>, keys: readonly K[]): Partial<Record<K, string>> {
  const picked: Partial<Record<K, string>> = {};
  for (const key of keys) {
    const val = nonEmptyStr(raw[key]);
    if (val !== undefined) picked[key] = val;
  }
  return picked;
}

function clonePlainJson(value: unknown, depth = 0): unknown {
  if (depth > 8) return undefined;
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(item => clonePlainJson(item, depth + 1)).filter(item => item !== undefined);
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(key)) continue;
      const cloned = clonePlainJson(item, depth + 1);
      if (cloned !== undefined) out[key] = cloned;
    }
    return out;
  }
  return undefined;
}

function sanitizeStringArray(raw: unknown, maxItems: number): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (!out.includes(trimmed)) out.push(trimmed);
    if (out.length >= maxItems) break;
  }
  return out.length > 0 ? out : undefined;
}

function sanitizeStoredOverlay(raw: unknown): MarketplacePluginOverlay | undefined {
  if (!isPlainObject(raw)) return undefined;
  const skills = sanitizeStringArray(raw.skills, 32);
  let hooks: unknown;
  if (typeof raw.hooks === 'string' && raw.hooks.trim()) {
    hooks = raw.hooks.trim();
  } else if (isPlainObject(raw.hooks)) {
    const cloned = clonePlainJson(raw.hooks);
    if (isPlainObject(cloned) && Object.keys(cloned).length > 0) hooks = cloned;
  }
  const mcpCloned = isPlainObject(raw.mcpServers) ? clonePlainJson(raw.mcpServers) : undefined;
  const mcpServers = isPlainObject(mcpCloned) && Object.keys(mcpCloned).length > 0 ? mcpCloned : undefined;
  const lspCloned = isPlainObject(raw.lspServers) ? clonePlainJson(raw.lspServers) : undefined;
  const lspServers = isPlainObject(lspCloned) && Object.keys(lspCloned).length > 0 ? lspCloned : undefined;
  if (!skills && hooks === undefined && !mcpServers && !lspServers) return undefined;
  return {
    ...(skills ? {skills} : {}),
    ...(hooks !== undefined ? {hooks} : {}),
    ...(mcpServers ? {mcpServers} : {}),
    ...(lspServers ? {lspServers} : {}),
  };
}

function sanitizeStoredPluginSource(raw: unknown): PluginInstallSource | undefined {
  if (!isPlainObject(raw)) return undefined;
  if (raw.kind === 'local') {
    const path = nonBlankStr(raw.path);
    return path ? {kind: 'local', path} : undefined;
  }
  if (raw.kind === 'git') {
    const url = nonBlankStr(raw.url);
    return url ? {kind: 'git', url, ...pickStrings(raw, ['subpath', 'ref', 'commitSha'])} : undefined;
  }
  if (raw.kind === 'npm') {
    const packageName = nonBlankStr(raw.packageName);
    const version = nonBlankStr(raw.version);
    const integrity = nonBlankStr(raw.integrity);
    return packageName && version ? {kind: 'npm', packageName, version, ...(integrity ? {integrity} : {})} : undefined;
  }
  if (
    raw.kind === 'marketplace' &&
    typeof raw.marketplace === 'string' &&
    PLUGIN_ID_PATTERN.test(raw.marketplace) &&
    typeof raw.pluginName === 'string' &&
    PLUGIN_ID_PATTERN.test(raw.pluginName)
  ) {
    return {
      kind: 'marketplace',
      marketplace: raw.marketplace,
      pluginName: raw.pluginName,
      ...pickStrings(raw, ['url', 'subpath', 'ref', 'commitSha']),
    };
  }
  return undefined;
}

function sanitizeStoredMarketplaceSourceSpec(raw: unknown): MarketplacePluginSourceSpec | undefined {
  if (!isPlainObject(raw)) return undefined;
  if (raw.kind === 'local-subdir') {
    const subpath = nonEmptyStr(raw.subpath);
    return subpath ? {kind: 'local-subdir', subpath} : undefined;
  }
  const sha = optionalSha(raw.sha);
  if (raw.kind === 'git-subdir') {
    const subpath = nonEmptyStr(raw.subpath);
    return subpath
      ? {kind: 'git-subdir', subpath, ...pickStrings(raw, ['url', 'ref']), ...(sha ? {sha} : {})}
      : undefined;
  }
  if (raw.kind === 'git-url') {
    const url = nonEmptyStr(raw.url);
    return url ? {kind: 'git-url', url, ...pickStrings(raw, ['subpath', 'ref']), ...(sha ? {sha} : {})} : undefined;
  }
  if (raw.kind === 'npm') {
    const packageName = nonBlankStr(raw.packageName);
    const version = nonBlankStr(raw.version);
    return packageName ? {kind: 'npm', packageName, ...(version ? {version} : {})} : undefined;
  }
  return undefined;
}

function sanitizeStoredMarketplaceRecord(id: string, raw: unknown): StoredMarketplaceRecord | undefined {
  if (!isSafeRegistryId(id) || !isPlainObject(raw) || !isPlainObject(raw.origin)) return undefined;
  const originRaw = raw.origin;
  const localPath = originRaw.kind === 'local' ? nonEmptyStr(originRaw.path) : undefined;
  const gitUrl = originRaw.kind === 'git' ? nonEmptyStr(originRaw.url) : undefined;
  const gitRef = nonEmptyStr(originRaw.ref);
  const origin: StoredMarketplaceOrigin | undefined = localPath
    ? {kind: 'local', path: localPath}
    : gitUrl
      ? {kind: 'git', url: gitUrl, ...(gitRef ? {ref: gitRef} : {})}
      : undefined;
  if (!origin) return undefined;
  const format = raw.format === 'claude' || raw.format === 'codex' || raw.format === 'cosmew' ? raw.format : 'cosmew';
  const plugins: ParsedMarketplacePluginEntry[] = [];
  if (Array.isArray(raw.plugins)) {
    for (const entry of raw.plugins.slice(0, MAX_MARKETPLACE_PLUGINS)) {
      if (!isPlainObject(entry) || typeof entry.name !== 'string' || !PLUGIN_ID_PATTERN.test(entry.name)) continue;
      const source = sanitizeStoredMarketplaceSourceSpec(entry.source);
      if (!source) continue;
      const displayName = nonBlankStr(entry.displayName);
      const version = optionalStr(entry.version);
      const author = nonBlankStr(entry.author);
      const homepage = nonBlankStr(entry.homepage);
      const category = optionalStr(entry.category);
      const tags = sanitizeStringArray(entry.tags, 16);
      const strict = typeof entry.strict === 'boolean' ? entry.strict : undefined;
      const provides = sanitizeStringArray(entry.provides, 12);
      const overlay = sanitizeStoredOverlay(entry.overlay);
      plugins.push({
        name: entry.name,
        ...(displayName ? {displayName} : {}),
        ...(version !== undefined ? {version} : {}),
        description: optionalStr(entry.description) ?? '',
        ...(author ? {author} : {}),
        ...(homepage ? {homepage} : {}),
        ...(category !== undefined ? {category} : {}),
        ...(tags ? {tags} : {}),
        ...(strict !== undefined ? {strict} : {}),
        ...(provides ? {provides} : {}),
        ...(overlay ? {overlay} : {}),
        source,
        sourceSummary: optionalStr(entry.sourceSummary) ?? '',
      });
    }
  }
  const commitSha = optionalStr(raw.commitSha);
  return {
    name: id,
    description: optionalStr(raw.description) ?? '',
    format,
    source: optionalStr(raw.source) ?? (origin.kind === 'local' ? origin.path : origin.url),
    origin,
    updatedAt: optionalStr(raw.updatedAt) ?? new Date(0).toISOString(),
    ...(commitSha !== undefined ? {commitSha} : {}),
    plugins,
  };
}

function buildOverlayManifest(entry: ParsedMarketplacePluginEntry): PluginOverlayManifest | undefined {
  if (entry.strict !== false && !entry.overlay) return undefined;
  return {
    name: entry.name,
    ...(entry.version ? {version: entry.version} : {}),
    ...(entry.description ? {description: entry.description} : {}),
    ...(entry.author ? {author: entry.author} : {}),
    ...(entry.homepage ? {homepage: entry.homepage} : {}),
    ...(entry.tags ? {tags: [...entry.tags]} : {}),
    ...(entry.strict !== undefined ? {strict: entry.strict} : {}),
    ...(entry.overlay?.skills ? {skills: [...entry.overlay.skills]} : {}),
    ...(entry.overlay?.hooks !== undefined ? {hooks: entry.overlay.hooks} : {}),
    ...(entry.overlay?.mcpServers ? {mcpServers: entry.overlay.mcpServers} : {}),
    ...(entry.overlay?.lspServers ? {lspServers: entry.overlay.lspServers} : {}),
  };
}

function extractCommandBinary(rawCommand: string): string | undefined {
  const trimmed = rawCommand.trim();
  if (!trimmed) return undefined;
  // Tokenize leading tokens respecting single/double quotes and skipping leading VAR=VALUE assignments.
  let idx = 0;
  while (idx < trimmed.length) {
    while (idx < trimmed.length && /\s/.test(trimmed[idx]!)) idx++;
    if (idx >= trimmed.length) return undefined;
    let token = '';
    let quoted = false;
    while (idx < trimmed.length) {
      const ch = trimmed[idx]!;
      if (!quoted && /\s/.test(ch)) break;
      if (ch === '"' || ch === "'") {
        const quote = ch;
        quoted = true;
        idx++;
        while (idx < trimmed.length && trimmed[idx] !== quote) {
          if (quote === '"' && trimmed[idx] === '\\' && idx + 1 < trimmed.length) {
            idx++;
          }
          token += trimmed[idx]!;
          idx++;
        }
        if (idx < trimmed.length && trimmed[idx] === quote) idx++;
        quoted = false;
      } else if (ch === '\\' && idx + 1 < trimmed.length) {
        idx++;
        token += trimmed[idx]!;
        idx++;
      } else {
        token += ch;
        idx++;
      }
    }
    if (!token) continue;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) continue;
    return token;
  }
  return undefined;
}

function isBinaryAvailable(binary: string): boolean {
  if (!binary) return false;
  if (SHELL_BUILTINS.has(binary)) return true;
  if (binary.includes('/') || binary.includes('\\')) {
    try {
      const stat = lstatSync(binary);
      return stat.isFile() || stat.isSymbolicLink();
    } catch {
      return false;
    }
  }
  if (typeof Bun !== 'undefined' && typeof Bun.which === 'function') {
    return Boolean(Bun.which(binary));
  }
  return true;
}

/**
 * User-scoped plugin host manager (ADR 0125, ADR 0167).
 * Stores installed packages under `<stateDirectory>/plugins/<id>`, marketplace metadata under
 * `<stateDirectory>/marketplaces/<name>.json`, and provenance/trust registry in `<stateDirectory>/plugins.json`.
 * Executable capabilities (`hooks` and `mcpServers`) stay disabled until the user approves the exact SHA-256 content hash.
 */
export class PluginManager {
  readonly pluginsDir: string;
  readonly marketplacesDir: string;
  readonly registryPath: string;
  private entries = new Map<string, LoadedPluginEntry>();
  private marketplaces: PluginMarketplaceView[] = [];
  private globalDiagnostics: string[] = [];
  private readonly redact: (text: string) => string;
  private rollbackSeq = 0;

  constructor(private readonly options: PluginManagerOptions) {
    this.pluginsDir = join(options.directory, 'plugins');
    this.marketplacesDir = join(options.directory, 'marketplaces');
    this.registryPath = join(options.directory, 'plugins.json');
    this.redact = options.redact ?? (text => text);
    this.reload();
  }

  private historyRootFor(id: string): string {
    return join(this.pluginsDir, '.history', id);
  }

  private listRollbackSnapshots(
    id: string,
  ): Array<{dir: string; packageDir: string; meta: PluginRollbackSnapshotMeta}> {
    if (!isSafeRegistryId(id)) return [];
    const root = this.historyRootFor(id);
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

  private readRollbackInfo(id: string): {rollbackCount: number; previousVersion?: string} {
    const snapshots = this.listRollbackSnapshots(id);
    if (snapshots.length === 0) return {rollbackCount: 0};
    return {
      rollbackCount: snapshots.length,
      previousVersion: snapshots[0]!.meta.version,
    };
  }

  private saveRollbackSnapshot(
    id: string,
    existingDir: string,
    record: StoredPluginRecord | undefined,
  ): {dir: string; contentHash: string} | undefined {
    if (!isSafeRegistryId(id) || !existsSync(existingDir)) return undefined;
    let parsedOld: ParsedPluginPackage;
    try {
      parsedOld = parsePluginDirectory(existingDir, id);
    } catch {
      // Do not block an update if the currently installed copy on disk is corrupted.
      return undefined;
    }

    const root = this.historyRootFor(id);
    const snapName = `${String(Date.now()).padStart(15, '0')}-${String(++this.rollbackSeq).padStart(4, '0')}-${randomUUID().slice(0, 8)}`;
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
      this.pruneRollbackHistory(id);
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

  private pruneRollbackHistory(id: string): void {
    const snapshots = this.listRollbackSnapshots(id);
    for (const stale of snapshots.slice(MAX_ROLLBACK_SNAPSHOTS)) {
      try {
        rmSync(stale.dir, {recursive: true, force: true});
      } catch {
        /* best effort */
      }
    }
  }

  private removeRollbackHistory(id: string): void {
    if (!isSafeRegistryId(id)) return;
    const root = this.historyRootFor(id);
    if (existsSync(root)) {
      try {
        rmSync(root, {recursive: true, force: true});
      } catch {
        /* best effort */
      }
    }
  }

  private readRegistry(): StoredRegistry {
    const empty: StoredRegistry = {version: 1, plugins: {}, marketplaces: {}};
    if (!existsSync(this.registryPath)) return empty;
    try {
      const stat = lstatSync(this.registryPath);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_REGISTRY_BYTES) {
        this.globalDiagnostics.push('plugins.json is invalid or oversized; ignored.');
        return empty;
      }
      const raw = JSON.parse(readFileSync(this.registryPath, 'utf8'));
      if (!isPlainObject(raw) || !isPlainObject(raw.plugins)) {
        this.globalDiagnostics.push('plugins.json has an invalid format; ignored.');
        return empty;
      }
      const plugins: Record<string, StoredPluginRecord> = {};
      for (const [id, value] of Object.entries(raw.plugins)) {
        if (!isSafeRegistryId(id) || !isPlainObject(value)) continue;
        const source = sanitizeStoredPluginSource(value.source);
        const sourcePath = optionalStr(value.sourcePath);
        const format =
          typeof value.format === 'string' && VALID_PLUGIN_FORMATS.has(value.format as PluginFormatKind)
            ? (value.format as PluginFormatKind)
            : undefined;
        plugins[id] = {
          id,
          enabled: typeof value.enabled === 'boolean' ? value.enabled : true,
          trustedHash:
            typeof value.trustedHash === 'string' && /^[a-f0-9]{64}$/.test(value.trustedHash)
              ? value.trustedHash
              : null,
          installedAt: optionalStr(value.installedAt) ?? new Date(0).toISOString(),
          ...(sourcePath !== undefined ? {sourcePath} : {}),
          ...(format ? {format} : {}),
          ...(source ? {source} : {}),
        };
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
      this.globalDiagnostics.push('plugins.json could not be parsed; ignored.');
      return empty;
    }
  }

  private writeRegistry(registry: StoredRegistry): void {
    mkdirSync(dirname(this.registryPath), {recursive: true, mode: 0o700});
    const temp = `${this.registryPath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    writeFileSync(temp, `${JSON.stringify(registry, null, 2)}\n`, {mode: 0o600});
    renameSync(temp, this.registryPath);
  }

  private emitConfigChange(filePath = this.registryPath): void {
    try {
      this.options.onConfigChange?.({
        source: 'plugin_settings',
        filePath,
      });
    } catch {
      /* config-change observers must never disrupt plugin operations */
    }
  }

  private writeMarketplaceCacheFile(record: StoredMarketplaceRecord): void {
    mkdirSync(this.marketplacesDir, {recursive: true, mode: 0o700});
    const filePath = join(this.marketplacesDir, `${record.name}.json`);
    const temp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`, {mode: 0o600});
    renameSync(temp, filePath);
  }

  private removeMarketplaceCacheFile(name: string): void {
    if (!PLUGIN_ID_PATTERN.test(name)) return;
    const filePath = join(this.marketplacesDir, `${name}.json`);
    if (existsSync(filePath)) {
      try {
        rmSync(filePath, {force: true});
      } catch {
        /* best effort cache cleanup */
      }
    }
  }

  private redactSource(source: PluginInstallSource | undefined): PluginInstallSource | undefined {
    if (!source) return undefined;
    if (source.kind === 'local') return {kind: 'local', path: this.redact(source.path)};
    return {...source};
  }

  /** Rescan `<stateDirectory>/plugins/` and re-verify every plugin's SHA-256 content hash. */
  reload(): PluginSnapshot {
    this.entries = new Map();
    this.globalDiagnostics = [];
    const registry = this.readRegistry();
    this.marketplaces = Object.values(registry.marketplaces)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(record => ({
        name: record.name,
        description: record.description,
        format: record.format,
        source: this.redact(record.source),
        updatedAt: record.updatedAt,
        ...(record.commitSha ? {commitSha: record.commitSha} : {}),
        plugins: record.plugins.map(entry => ({
          name: entry.name,
          ...(entry.displayName ? {displayName: entry.displayName} : {}),
          ...(entry.version ? {version: entry.version} : {}),
          description: entry.description,
          ...(entry.author ? {author: entry.author} : {}),
          ...(entry.homepage ? {homepage: entry.homepage} : {}),
          ...(entry.category ? {category: entry.category} : {}),
          ...(entry.tags?.length ? {tags: [...entry.tags]} : {}),
          ...(entry.strict !== undefined ? {strict: entry.strict} : {}),
          ...(entry.provides?.length ? {provides: [...entry.provides]} : {}),
          sourceSummary: this.redact(entry.sourceSummary),
        })),
      }));

    const discoveredIds = new Set<string>(Object.keys(registry.plugins));

    if (existsSync(this.pluginsDir)) {
      try {
        const dirStat = lstatSync(this.pluginsDir);
        if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
          this.globalDiagnostics.push('plugins directory must be a real directory, not a symlink.');
        } else {
          for (const item of readdirSync(this.pluginsDir, {withFileTypes: true}).sort((a, b) =>
            a.name.localeCompare(b.name),
          )) {
            if (item.name.startsWith('.')) continue;
            if (!PLUGIN_ID_PATTERN.test(item.name)) {
              this.globalDiagnostics.push(`Ignored invalid plugin directory name "${item.name}".`);
              continue;
            }
            discoveredIds.add(item.name);
          }
        }
      } catch {
        this.globalDiagnostics.push('Unable to scan plugins directory.');
      }
    }

    const sortedIds = [...discoveredIds].sort((a, b) => a.localeCompare(b));
    if (sortedIds.length > MAX_INSTALLED_PLUGINS) {
      this.globalDiagnostics.push(`Plugin count truncated at ${MAX_INSTALLED_PLUGINS}.`);
    }

    for (const id of sortedIds.slice(0, MAX_INSTALLED_PLUGINS)) {
      const record: StoredPluginRecord = registry.plugins[id] ?? {
        id,
        enabled: true,
        trustedHash: null,
        installedAt: new Date().toISOString(),
      };
      const pluginPath = join(this.pluginsDir, id);
      const rollbackInfo = this.readRollbackInfo(id);
      if (!existsSync(pluginPath)) {
        this.entries.set(id, {
          view: {
            id,
            name: id,
            version: '0.0.0',
            description: '',
            ...(record.format ? {format: record.format} : {}),
            ...(record.source ? {source: this.redactSource(record.source)} : {}),
            path: pluginPath,
            enabled: false,
            trustState: 'untrusted',
            contentHash: '',
            trustedHash: record.trustedHash,
            installedAt: record.installedAt,
            counts: {skills: 0, commands: 0, agents: 0, hooks: 0, mcpServers: 0},
            ...(rollbackInfo.rollbackCount > 0 ? {rollbackCount: rollbackInfo.rollbackCount} : {}),
            ...(rollbackInfo.previousVersion ? {previousVersion: rollbackInfo.previousVersion} : {}),
            grants: [],
            diagnostics: ['Plugin directory is missing on disk.'],
          },
          mcpSpecs: [],
          untrustedHookCount: 0,
        });
        continue;
      }

      try {
        const parsed = parsePluginDirectory(pluginPath, id);
        const diagnostics = [...parsed.diagnostics];
        const mcpServerNames = Object.keys(parsed.rawMcpServers);
        const lspServers = parsed.lspServerNames;
        const hasExec =
          parsed.hooks.length > 0 || mcpServerNames.length > 0 || Object.keys(parsed.rawLspServers).length > 0;
        let trustState: PluginTrustState;
        if (!hasExec) {
          trustState = 'no-exec';
        } else if (record.trustedHash === parsed.contentHash) {
          trustState = 'trusted';
        } else if (record.trustedHash) {
          trustState = 'trust-changed';
          diagnostics.push(
            'Plugin content changed since trust approval; hooks and MCP servers are paused until re-trusted.',
          );
        } else {
          trustState = 'untrusted';
        }

        let mcpSpecs: McpServerSpec[] = [];
        if (mcpServerNames.length > 0) {
          const mcpParsed = parseMcpConfig(JSON.stringify({mcpServers: parsed.rawMcpServers}));
          for (const problem of mcpParsed.problems) diagnostics.push(problem);
          if (record.enabled && trustState === 'trusted') {
            mcpSpecs = mcpParsed.servers;
          }
        }

        const untrustedHookCount =
          record.enabled && trustState !== 'trusted' && trustState !== 'no-exec' ? parsed.hooks.length : 0;

        this.entries.set(id, {
          parsed,
          mcpSpecs,
          untrustedHookCount,
          view: {
            id,
            name: parsed.manifest.name,
            version: parsed.manifest.version,
            description: parsed.manifest.description,
            ...(parsed.manifest.author ? {author: parsed.manifest.author} : {}),
            ...(parsed.manifest.homepage ? {homepage: parsed.manifest.homepage} : {}),
            ...(parsed.manifest.tags?.length ? {tags: [...parsed.manifest.tags]} : {}),
            format: parsed.format,
            ...(record.source
              ? {source: this.redactSource(record.source)}
              : record.sourcePath
                ? {source: {kind: 'local', path: this.redact(record.sourcePath)}}
                : {}),
            path: pluginPath,
            enabled: record.enabled,
            trustState,
            contentHash: parsed.contentHash,
            trustedHash: record.trustedHash,
            installedAt: record.installedAt,
            counts: parsed.counts,
            ...(mcpServerNames.length > 0 ? {mcpServerNames} : {}),
            ...(lspServers.length > 0 ? {lspServers} : {}),
            ...(rollbackInfo.rollbackCount > 0 ? {rollbackCount: rollbackInfo.rollbackCount} : {}),
            ...(rollbackInfo.previousVersion ? {previousVersion: rollbackInfo.previousVersion} : {}),
            grants: parsed.grants.map(grant => ({
              kind: grant.kind,
              summary: this.redact(grant.summary),
            })),
            diagnostics,
          },
        });
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Invalid plugin package.';
        this.entries.set(id, {
          view: {
            id,
            name: id,
            version: '0.0.0',
            description: '',
            ...(record.format ? {format: record.format} : {}),
            ...(record.source ? {source: this.redactSource(record.source)} : {}),
            path: pluginPath,
            enabled: false,
            trustState: 'untrusted',
            contentHash: '',
            trustedHash: record.trustedHash,
            installedAt: record.installedAt,
            counts: {skills: 0, commands: 0, agents: 0, hooks: 0, mcpServers: 0},
            ...(rollbackInfo.rollbackCount > 0 ? {rollbackCount: rollbackInfo.rollbackCount} : {}),
            ...(rollbackInfo.previousVersion ? {previousVersion: rollbackInfo.previousVersion} : {}),
            grants: [],
            diagnostics: [msg],
          },
          mcpSpecs: [],
          untrustedHookCount: 0,
        });
      }
    }

    return this.snapshot();
  }

  snapshot(): PluginSnapshot {
    const plugins = [...this.entries.values()].map(entry => structuredClone(entry.view));
    const untrustedCount = plugins.filter(
      plugin => plugin.enabled && (plugin.trustState === 'untrusted' || plugin.trustState === 'trust-changed'),
    ).length;
    return {
      supported: true,
      directory: this.pluginsDir,
      plugins,
      untrustedCount,
      ...(this.marketplaces.length > 0 ? {marketplaces: structuredClone(this.marketplaces)} : {}),
      diagnostics: [...this.globalDiagnostics],
    };
  }

  activeSkillRoots(): {path: string; pluginId: string}[] {
    const roots: {path: string; pluginId: string}[] = [];
    for (const entry of this.entries.values()) {
      if (!entry.view.enabled || !entry.parsed) continue;
      for (const dir of entry.parsed.skillDirs) roots.push({path: dir, pluginId: entry.view.id});
    }
    return roots;
  }

  activeCommandRoots(): {path: string; pluginId: string}[] {
    const roots: {path: string; pluginId: string}[] = [];
    for (const entry of this.entries.values()) {
      if (!entry.view.enabled || !entry.parsed) continue;
      for (const dir of entry.parsed.commandDirs) roots.push({path: dir, pluginId: entry.view.id});
    }
    return roots;
  }

  activeAgentRoots(): {path: string; pluginId: string}[] {
    const roots: {path: string; pluginId: string}[] = [];
    for (const entry of this.entries.values()) {
      if (!entry.view.enabled || !entry.parsed) continue;
      for (const dir of entry.parsed.agentDirs) roots.push({path: dir, pluginId: entry.view.id});
    }
    return roots;
  }

  /** Only hooks from enabled plugins whose current SHA-256 matches the user's explicit trust approval. */
  activeHooks(): ConfiguredHook[] {
    const hooks: ConfiguredHook[] = [];
    for (const entry of this.entries.values()) {
      if (!entry.view.enabled || entry.view.trustState !== 'trusted' || !entry.parsed) continue;
      hooks.push(...entry.parsed.hooks);
    }
    return hooks;
  }

  untrustedHooksCount(): number {
    let total = 0;
    for (const entry of this.entries.values()) total += entry.untrustedHookCount;
    return total;
  }

  /** Counts parsed plugin hooks grouped by event (including disabled or untrusted plugins). */
  installedHooksByEvent(): Partial<Record<HookEventName, number>> {
    const counts: Partial<Record<HookEventName, number>> = {};
    for (const entry of this.entries.values()) {
      if (!entry.parsed) continue;
      for (const hook of entry.parsed.hooks) {
        counts[hook.event] = (counts[hook.event] ?? 0) + 1;
      }
    }
    return counts;
  }

  /** Collects concise hook-related diagnostics across loaded plugins for HooksSnapshot surfacing. */
  hookDiagnostics(): string[] {
    const out: string[] = [];
    for (const entry of this.entries.values()) {
      for (const diag of entry.view.diagnostics) {
        if (!/hook/i.test(diag)) continue;
        out.push(this.redact(`[plugin:${entry.view.id}] ${diag}`));
        if (out.length >= 12) return out;
      }
    }
    return out;
  }

  /** Only MCP server specs from enabled, SHA-256 trusted plugins. User `mcp.json` still takes precedence in McpManager. */
  activeMcpSpecs(): McpServerSpec[] {
    const specs: McpServerSpec[] = [];
    for (const entry of this.entries.values()) {
      if (!entry.view.enabled || entry.view.trustState !== 'trusted') continue;
      specs.push(...entry.mcpSpecs);
    }
    return specs;
  }

  /** Returns parsed hooks for every installed plugin that defines hooks (regardless of enabled/trust state). */
  allPluginHooks(): Array<{
    pluginId: string;
    enabled: boolean;
    trustState: PluginTrustState;
    hooks: ConfiguredHook[];
  }> {
    const groups: Array<{
      pluginId: string;
      enabled: boolean;
      trustState: PluginTrustState;
      hooks: ConfiguredHook[];
    }> = [];
    for (const entry of this.entries.values()) {
      if (!entry.parsed || entry.parsed.hooks.length === 0) continue;
      groups.push({
        pluginId: entry.view.id,
        enabled: entry.view.enabled,
        trustState: entry.view.trustState,
        hooks: [...entry.parsed.hooks],
      });
    }
    return groups;
  }

  /** Returns MCP server names declared by an installed plugin (or an empty array if not found). */
  pluginMcpServerNames(id: string): string[] {
    if (!PLUGIN_ID_PATTERN.test(id)) return [];
    const entry = this.entries.get(id);
    return entry?.parsed ? Object.keys(entry.parsed.rawMcpServers) : [];
  }

  private installFromLocalDirectory(
    sourceDir: string,
    provenance: PluginInstallSource,
    options?: {
      subpath?: string;
      mode?: 'install' | 'update';
      expectedId?: string;
      preservedEnabled?: boolean;
      keepPreviousTrustOnChange?: boolean;
      overlayManifest?: PluginOverlayManifest;
      forceUntrusted?: boolean;
    },
  ): PluginManagementResult {
    const resolvedSource = options?.subpath ? resolveSafePluginSubpath(sourceDir, options.subpath) : resolve(sourceDir);
    if (!resolvedSource || !existsSync(resolvedSource)) {
      fail('NOT_FOUND', `Plugin source path not found: ${sourceDir}`);
    }
    const registry = this.readRegistry();
    const isUpdate = options?.mode === 'update';
    if (!isUpdate && Object.keys(registry.plugins).length >= MAX_INSTALLED_PLUGINS) {
      fail('POLICY', `Maximum installed plugin limit (${MAX_INSTALLED_PLUGINS}) reached.`);
    }

    let id: string;
    if (options?.overlayManifest) {
      const overlayId = options.overlayManifest.name.trim();
      if (!isSafeRegistryId(overlayId)) {
        fail('INVALID_INPUT', 'Plugin overlay manifest "name" must match /^[a-z0-9][a-z0-9._-]{0,63}$/.');
      }
      if (options.expectedId && overlayId !== options.expectedId) {
        fail(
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
        fail('INVALID_INPUT', error instanceof Error ? error.message : 'Invalid plugin package.');
      }
      id = preview.manifest.name;
    }

    if (!isUpdate && !registry.plugins[id] && Object.keys(registry.plugins).length >= MAX_INSTALLED_PLUGINS) {
      fail('POLICY', `Maximum installed plugin limit (${MAX_INSTALLED_PLUGINS}) reached.`);
    }
    const destination = join(this.pluginsDir, id);
    const previous = registry.plugins[id];
    const rollbackSnap =
      isUpdate && existsSync(destination) ? this.saveRollbackSnapshot(id, destination, previous) : undefined;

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
      fail('INVALID_INPUT', error instanceof Error ? error.message : 'Failed to copy plugin package.');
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
    this.writeRegistry(registry);
    const snapshot = this.reload();
    this.options.onChange?.();
    this.emitConfigChange();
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

  install(sourcePath: string, options?: {subpath?: string}): PluginManagementResult {
    const trimmed = sourcePath.trim();
    if (!trimmed) {
      fail('NOT_FOUND', `Plugin source path not found: ${sourcePath}`);
    }
    const spec = parsePluginInstallSpec(trimmed, {
      subpath: options?.subpath,
      allowLocalGitPaths: this.options.allowLocalGitPaths,
    });
    if (spec.kind !== 'local') {
      fail('UNSUPPORTED', 'Remote Git, npm, or marketplace plugins require manageAsync().');
    }
    if (!existsSync(spec.path)) {
      fail('NOT_FOUND', `Plugin source path not found: ${sourcePath}`);
    }
    return this.installFromLocalDirectory(
      spec.path,
      {kind: 'local', path: resolve(spec.path)},
      {subpath: spec.subpath},
    );
  }

  private async withClonedRepo<T>(
    spec: {url: string; ref?: string; sha?: string; signal?: AbortSignal},
    fn: (cloned: {dir: string; commitSha: string}) => Promise<T> | T,
  ): Promise<T> {
    const cloned = await cloneGitRepositoryHardened(spec.url, {
      ref: spec.ref,
      sha: spec.sha,
      signal: spec.signal,
      fetcher: this.options.fetch,
      allowLocalGitPaths: this.options.allowLocalGitPaths,
    });
    try {
      return await fn(cloned);
    } finally {
      cloned.cleanup();
    }
  }

  private async withNpmPackage<T>(
    spec: {packageName: string; version?: string; signal?: AbortSignal},
    fn: (pkg: {dir: string; packageName: string; version: string; integrity?: string}) => Promise<T> | T,
  ): Promise<T> {
    const downloaded = await downloadNpmPluginHardened(spec.packageName, spec.version, {
      fetcher: this.options.fetch,
      signal: spec.signal,
    });
    try {
      return await fn(downloaded);
    } finally {
      downloaded.cleanup();
    }
  }

  private async fetchMarketplaceFromOrigin(
    origin: StoredMarketplaceOrigin,
    displaySource: string,
    signal?: AbortSignal,
  ): Promise<{record: StoredMarketplaceRecord; clonedDir?: string; cleanup?: () => void}> {
    if (origin.kind === 'local') {
      if (!existsSync(origin.path)) {
        fail('NOT_FOUND', `Marketplace directory not found: ${origin.path}`);
      }
      const catalog: ParsedMarketplaceCatalog = parseMarketplaceDirectory(origin.path);
      const record: StoredMarketplaceRecord = {
        name: catalog.name,
        description: catalog.description,
        format: catalog.format,
        source: displaySource,
        origin,
        updatedAt: new Date().toISOString(),
        plugins: catalog.plugins,
      };
      return {record};
    }

    // Fast path for public GitHub repositories: fetch `marketplace.json` over HTTPS without running `git clone`.
    if (!this.options.allowLocalGitPaths) {
      const fast = await fetchMarketplaceManifestFast(origin.url, {
        ref: origin.ref,
        fetcher: this.options.fetch,
        signal,
      });
      if (fast) {
        const record: StoredMarketplaceRecord = {
          name: fast.catalog.name,
          description: fast.catalog.description,
          format: fast.catalog.format,
          source: displaySource,
          origin,
          updatedAt: new Date().toISOString(),
          plugins: fast.catalog.plugins,
        };
        return {record};
      }
    }

    const cloned = await cloneGitRepositoryHardened(origin.url, {
      ref: origin.ref,
      signal,
      fetcher: this.options.fetch,
      allowLocalGitPaths: this.options.allowLocalGitPaths,
    });
    try {
      const catalog = parseMarketplaceDirectory(cloned.dir);
      const record: StoredMarketplaceRecord = {
        name: catalog.name,
        description: catalog.description,
        format: catalog.format,
        source: displaySource,
        origin,
        updatedAt: new Date().toISOString(),
        commitSha: cloned.commitSha,
        plugins: catalog.plugins,
      };
      return {record, clonedDir: cloned.dir, cleanup: cloned.cleanup};
    } catch (error) {
      cloned.cleanup();
      throw error;
    }
  }

  async addMarketplace(rawSource: string, ref?: string, signal?: AbortSignal): Promise<PluginManagementResult> {
    const spec = parseMarketplaceSourceSpec(rawSource, {
      ref,
      allowLocalGitPaths: this.options.allowLocalGitPaths,
    });
    const origin: StoredMarketplaceOrigin =
      spec.kind === 'local'
        ? {kind: 'local', path: resolve(spec.path)}
        : {kind: 'git', url: spec.url, ...(spec.ref ? {ref: spec.ref} : {})};
    const fetched = await this.fetchMarketplaceFromOrigin(origin, rawSource.trim(), signal);
    try {
      const latestRegistry = this.readRegistry();
      if (
        !latestRegistry.marketplaces[fetched.record.name] &&
        Object.keys(latestRegistry.marketplaces).length >= MAX_MARKETPLACES
      ) {
        fail('POLICY', `Maximum marketplace limit (${MAX_MARKETPLACES}) reached.`);
      }
      latestRegistry.marketplaces[fetched.record.name] = fetched.record;
      this.writeRegistry(latestRegistry);
      this.writeMarketplaceCacheFile(fetched.record);
      const snapshot = this.reload();
      this.options.onChange?.();
      this.emitConfigChange();
      return {
        ok: true,
        message: `Added marketplace "${fetched.record.name}" (${fetched.record.format}, ${fetched.record.plugins.length} plugin${fetched.record.plugins.length === 1 ? '' : 's'}).`,
        snapshot,
      };
    } finally {
      fetched.cleanup?.();
    }
  }

  removeMarketplace(name: string): PluginManagementResult {
    const normalized = name.trim().toLowerCase();
    if (!PLUGIN_ID_PATTERN.test(normalized)) throw new FutrynError('INVALID_INPUT');
    const registry = this.readRegistry();
    if (!registry.marketplaces[normalized]) {
      fail('NOT_FOUND', `Marketplace "${normalized}" is not registered.`);
    }
    delete registry.marketplaces[normalized];
    this.writeRegistry(registry);
    this.removeMarketplaceCacheFile(normalized);
    const snapshot = this.reload();
    this.options.onChange?.();
    this.emitConfigChange();
    return {
      ok: true,
      message: `Removed marketplace "${normalized}".`,
      snapshot,
    };
  }

  async refreshMarketplaces(name?: string, signal?: AbortSignal): Promise<PluginManagementResult> {
    const registry = this.readRegistry();
    const targetNames = name
      ? [name.trim().toLowerCase()]
      : Object.keys(registry.marketplaces).sort((a, b) => a.localeCompare(b));
    if (name && !PLUGIN_ID_PATTERN.test(targetNames[0]!)) {
      throw new FutrynError('INVALID_INPUT');
    }
    if (name && !registry.marketplaces[targetNames[0]!]) {
      fail('NOT_FOUND', `Marketplace "${targetNames[0]}" is not registered.`);
    }
    if (targetNames.length === 0) {
      return {
        ok: true,
        message: 'No marketplaces registered to refresh.',
        snapshot: this.snapshot(),
      };
    }
    let refreshed = 0;
    const refreshedRecords: {name: string; record: StoredMarketplaceRecord}[] = [];
    for (const mktName of targetNames) {
      const existing = registry.marketplaces[mktName]!;
      const fetched = await this.fetchMarketplaceFromOrigin(existing.origin, existing.source, signal);
      try {
        const updated: StoredMarketplaceRecord = {
          ...fetched.record,
          name: mktName,
        };
        this.writeMarketplaceCacheFile(updated);
        refreshedRecords.push({name: mktName, record: updated});
        refreshed++;
      } finally {
        fetched.cleanup?.();
      }
    }
    const latestRegistry = this.readRegistry();
    for (const item of refreshedRecords) {
      if (latestRegistry.marketplaces[item.name]) {
        latestRegistry.marketplaces[item.name] = item.record;
      }
    }
    this.writeRegistry(latestRegistry);
    const snapshot = this.reload();
    this.options.onChange?.();
    this.emitConfigChange();
    return {
      ok: true,
      message: `Refreshed ${refreshed} marketplace${refreshed === 1 ? '' : 's'}.`,
      snapshot,
    };
  }

  private async installMarketplaceEntry(
    marketplaceName: string,
    origin: StoredMarketplaceOrigin,
    entry: ParsedMarketplacePluginEntry,
    signal?: AbortSignal,
    options?: {
      preClonedDir?: string;
      preClonedCommitSha?: string;
      mode?: 'install' | 'update';
      expectedId?: string;
      preservedEnabled?: boolean;
      keepPreviousTrustOnChange?: boolean;
    },
  ): Promise<PluginManagementResult> {
    const src = entry.source;
    const provenanceBase = {
      kind: 'marketplace' as const,
      marketplace: marketplaceName,
      pluginName: entry.name,
    };
    const overlayManifest = buildOverlayManifest(entry);
    const installOpts = {
      ...options,
      expectedId: options?.expectedId ?? entry.name,
      ...(overlayManifest ? {overlayManifest} : {}),
    };

    if (src.kind === 'npm') {
      return this.withNpmPackage({packageName: src.packageName, version: src.version, signal}, pkg =>
        this.installFromLocalDirectory(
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
      if (origin.kind === 'local') {
        const pluginDir = resolveSafePluginSubpath(origin.path, src.subpath);
        if (!pluginDir || !existsSync(pluginDir)) {
          fail('NOT_FOUND', `Marketplace plugin "${entry.name}" directory "${src.subpath}" not found.`);
        }
        return this.installFromLocalDirectory(pluginDir, {...provenanceBase, subpath: src.subpath}, installOpts);
      }
      if (options?.preClonedDir) {
        return this.installFromLocalDirectory(
          options.preClonedDir,
          {
            ...provenanceBase,
            url: origin.url,
            subpath: src.subpath,
            ...(origin.ref ? {ref: origin.ref} : {}),
            ...(options.preClonedCommitSha ? {commitSha: options.preClonedCommitSha} : {}),
          },
          {...installOpts, subpath: src.subpath},
        );
      }
      return this.withClonedRepo({url: origin.url, ref: origin.ref, signal}, cloned =>
        this.installFromLocalDirectory(
          cloned.dir,
          {
            ...provenanceBase,
            url: origin.url,
            subpath: src.subpath,
            ...(origin.ref ? {ref: origin.ref} : {}),
            commitSha: cloned.commitSha,
          },
          {...installOpts, subpath: src.subpath},
        ),
      );
    }

    if (src.kind === 'git-subdir') {
      const targetUrl = src.url ?? (origin.kind === 'git' ? origin.url : undefined);
      const targetRef = src.ref ?? (origin.kind === 'git' ? origin.ref : undefined);
      if (!targetUrl) {
        if (origin.kind === 'local') {
          return this.installFromLocalDirectory(
            origin.path,
            {...provenanceBase, subpath: src.subpath, ...(targetRef ? {ref: targetRef} : {})},
            {...installOpts, subpath: src.subpath},
          );
        }
        fail('INVALID_INPUT', `Marketplace entry "${entry.name}" has git-subdir without a repository URL.`);
      }
      const validatedUrl = validateRemoteGitUrl(targetUrl, {allowLocalGitPaths: this.options.allowLocalGitPaths});
      const canReuse =
        options?.preClonedDir &&
        origin.kind === 'git' &&
        origin.url === targetUrl &&
        (src.ref ?? origin.ref) === origin.ref &&
        (!src.sha || options.preClonedCommitSha?.toLowerCase() === src.sha.toLowerCase());
      if (canReuse && options?.preClonedDir) {
        return this.installFromLocalDirectory(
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
      return this.withClonedRepo({url: validatedUrl, ref: targetRef, sha: src.sha, signal}, cloned =>
        this.installFromLocalDirectory(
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

    // git-url
    const validatedUrl = validateRemoteGitUrl(src.url, {allowLocalGitPaths: this.options.allowLocalGitPaths});
    return this.withClonedRepo({url: validatedUrl, ref: src.ref, sha: src.sha, signal}, cloned =>
      this.installFromLocalDirectory(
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

  async installAsync(
    rawSpec: string,
    options?: {ref?: string; subpath?: string; signal?: AbortSignal},
  ): Promise<PluginManagementResult> {
    const spec = parsePluginInstallSpec(rawSpec, {
      ref: options?.ref,
      subpath: options?.subpath,
      allowLocalGitPaths: this.options.allowLocalGitPaths,
    });

    if (spec.kind === 'local') {
      if (!existsSync(spec.path)) {
        fail('NOT_FOUND', `Plugin source path not found: ${rawSpec}`);
      }
      if (isBareGitRepoDirectory(spec.path)) {
        fail('POLICY', 'Bare Git repositories require allowLocalGitPaths or a working-tree directory.');
      }
      return this.installFromLocalDirectory(
        spec.path,
        {kind: 'local', path: resolve(spec.path)},
        {subpath: spec.subpath},
      );
    }

    if (spec.kind === 'npm') {
      return this.withNpmPackage({packageName: spec.packageName, version: spec.version, signal: options?.signal}, pkg =>
        this.installFromLocalDirectory(pkg.dir, {
          kind: 'npm',
          packageName: pkg.packageName,
          version: pkg.version,
          ...(pkg.integrity ? {integrity: pkg.integrity} : {}),
        }),
      );
    }

    if (spec.kind === 'at-selector') {
      const registry = this.readRegistry();
      const targetLower = spec.target.toLowerCase();
      const registered = registry.marketplaces[targetLower];
      if (registered) {
        const entry = registered.plugins.find(p => p.name === spec.pluginName);
        if (!entry) {
          const available = registered.plugins.map(p => p.name).join(', ') || '(none)';
          fail(
            'NOT_FOUND',
            `Plugin "${spec.pluginName}" not found in marketplace "${registered.name}". Available: ${available}`,
          );
        }
        return this.installMarketplaceEntry(registered.name, registered.origin, entry, options?.signal);
      }

      // Built-in one-step resolution for `<name>@claude-plugins-official` without requiring manual `marketplace add`.
      if (targetLower === OFFICIAL_CLAUDE_MARKETPLACE_NAME) {
        const officialOrigin: StoredMarketplaceOrigin = {
          kind: 'git',
          url: OFFICIAL_CLAUDE_MARKETPLACE_URL,
          ...(spec.ref ? {ref: spec.ref} : {}),
        };
        const fetched = await this.fetchMarketplaceFromOrigin(
          officialOrigin,
          OFFICIAL_CLAUDE_MARKETPLACE_REPO,
          options?.signal,
        );
        try {
          const entry = fetched.record.plugins.find(p => p.name === spec.pluginName);
          if (!entry) {
            const available = fetched.record.plugins.map(p => p.name).join(', ') || '(none)';
            fail(
              'NOT_FOUND',
              `Plugin "${spec.pluginName}" not found in marketplace "${fetched.record.name}". Available: ${available}`,
            );
          }
          return await this.installMarketplaceEntry(fetched.record.name, officialOrigin, entry, options?.signal, {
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
        allowLocalGitPaths: this.options.allowLocalGitPaths,
      });
      const origin: StoredMarketplaceOrigin =
        mktSpec.kind === 'local'
          ? {kind: 'local', path: resolve(mktSpec.path)}
          : {kind: 'git', url: mktSpec.url, ...(mktSpec.ref ? {ref: mktSpec.ref} : {})};
      const fetched = await this.fetchMarketplaceFromOrigin(origin, spec.target, options?.signal);
      try {
        const entry = fetched.record.plugins.find(p => p.name === spec.pluginName);
        if (!entry) {
          const available = fetched.record.plugins.map(p => p.name).join(', ') || '(none)';
          fail(
            'NOT_FOUND',
            `Plugin "${spec.pluginName}" not found in marketplace "${fetched.record.name}". Available: ${available}`,
          );
        }
        return await this.installMarketplaceEntry(fetched.record.name, origin, entry, options?.signal, {
          preClonedDir: fetched.clonedDir,
          preClonedCommitSha: fetched.record.commitSha,
        });
      } finally {
        fetched.cleanup?.();
      }
    }

    // Direct Git repository (single plugin or monorepo `--subpath` or single-plugin marketplace repo)
    return this.withClonedRepo({url: spec.url, ref: spec.ref, signal: options?.signal}, async cloned => {
      const candidateDir = spec.subpath ? resolveSafePluginSubpath(cloned.dir, spec.subpath) : cloned.dir;
      if (!candidateDir || !existsSync(candidateDir)) {
        fail('NOT_FOUND', `Subpath "${spec.subpath}" not found in repository.`);
      }
      try {
        parsePluginDirectory(candidateDir);
        return this.installFromLocalDirectory(candidateDir, {
          kind: 'git',
          url: spec.url,
          ...(spec.subpath ? {subpath: spec.subpath} : {}),
          ...(spec.ref ? {ref: spec.ref} : {}),
          commitSha: cloned.commitSha,
        });
      } catch (pluginError) {
        if (spec.subpath) {
          fail('INVALID_INPUT', pluginError instanceof Error ? pluginError.message : 'Invalid plugin package.');
        }
        // Check if repository root is a marketplace catalog (e.g. `.claude-plugin/marketplace.json` or `.agents/plugins/marketplace.json`)
        let catalog: ParsedMarketplaceCatalog | undefined;
        try {
          catalog = parseMarketplaceDirectory(cloned.dir);
        } catch {
          catalog = undefined;
        }
        if (!catalog) {
          fail('INVALID_INPUT', pluginError instanceof Error ? pluginError.message : 'Invalid plugin package.');
        }
        if (catalog.plugins.length === 1) {
          return await this.installMarketplaceEntry(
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
        fail(
          'INVALID_INPUT',
          `Repository is marketplace "${catalog.name}" (${catalog.plugins.length} plugins: ${names || 'none'}). Add it with "marketplace add ${rawSpec}" or install "<name>@${rawSpec}".`,
        );
      }
    });
  }

  private async updateOne(registry: StoredRegistry, id: string, signal?: AbortSignal): Promise<PluginManagementResult> {
    if (!PLUGIN_ID_PATTERN.test(id)) throw new FutrynError('INVALID_INPUT');
    const existing = registry.plugins[id];
    if (!existing) {
      fail('NOT_FOUND', `Plugin "${id}" is not installed.`);
    }
    const source: PluginInstallSource | undefined =
      existing.source ?? (existing.sourcePath ? {kind: 'local', path: existing.sourcePath} : undefined);
    if (!source) {
      fail('INVALID_INPUT', `Plugin "${id}" has no tracked install source and cannot be updated.`);
    }

    const commonOpts = {
      mode: 'update' as const,
      expectedId: id,
      preservedEnabled: existing.enabled,
      keepPreviousTrustOnChange: true,
    };

    if (source.kind === 'local') {
      if (!existsSync(source.path)) {
        fail('NOT_FOUND', `Original source path missing for "${id}": ${source.path}`);
      }
      return this.installFromLocalDirectory(source.path, source, commonOpts);
    }

    if (source.kind === 'git') {
      return this.withClonedRepo({url: source.url, ref: source.ref, signal}, cloned => {
        const nextSource: PluginInstallSource = {
          kind: 'git',
          url: source.url,
          ...(source.subpath ? {subpath: source.subpath} : {}),
          ...(source.ref ? {ref: source.ref} : {}),
          commitSha: cloned.commitSha,
        };
        return this.installFromLocalDirectory(cloned.dir, nextSource, {
          ...commonOpts,
          subpath: source.subpath,
        });
      });
    }

    if (source.kind === 'npm') {
      return this.withNpmPackage({packageName: source.packageName, signal}, pkg =>
        this.installFromLocalDirectory(
          pkg.dir,
          {
            kind: 'npm',
            packageName: pkg.packageName,
            version: pkg.version,
            ...(pkg.integrity ? {integrity: pkg.integrity} : {}),
          },
          commonOpts,
        ),
      );
    }

    // Marketplace provenance update
    const mkt = registry.marketplaces[source.marketplace];
    if (mkt) {
      const fetched = await this.fetchMarketplaceFromOrigin(mkt.origin, mkt.source, signal);
      try {
        registry.marketplaces[mkt.name] = fetched.record;
        this.writeMarketplaceCacheFile(fetched.record);
        this.writeRegistry(registry);
        const entry = fetched.record.plugins.find(p => p.name === source.pluginName);
        if (!entry) {
          fail('NOT_FOUND', `Plugin "${source.pluginName}" is no longer listed in marketplace "${mkt.name}".`);
        }
        return await this.installMarketplaceEntry(mkt.name, mkt.origin, entry, signal, {
          ...commonOpts,
          preClonedDir: fetched.clonedDir,
          preClonedCommitSha: fetched.record.commitSha,
        });
      } finally {
        fetched.cleanup?.();
      }
    }

    if (!source.url && source.marketplace === OFFICIAL_CLAUDE_MARKETPLACE_NAME) {
      const officialOrigin: StoredMarketplaceOrigin = {
        kind: 'git',
        url: OFFICIAL_CLAUDE_MARKETPLACE_URL,
        ...(source.ref ? {ref: source.ref} : {}),
      };
      const fetched = await this.fetchMarketplaceFromOrigin(officialOrigin, OFFICIAL_CLAUDE_MARKETPLACE_REPO, signal);
      try {
        const entry = fetched.record.plugins.find(p => p.name === source.pluginName);
        if (!entry) {
          fail(
            'NOT_FOUND',
            `Plugin "${source.pluginName}" is no longer listed in marketplace "${OFFICIAL_CLAUDE_MARKETPLACE_NAME}".`,
          );
        }
        return await this.installMarketplaceEntry(fetched.record.name, officialOrigin, entry, signal, {
          ...commonOpts,
          preClonedDir: fetched.clonedDir,
          preClonedCommitSha: fetched.record.commitSha,
        });
      } finally {
        fetched.cleanup?.();
      }
    }

    if (!source.url) {
      fail(
        'NOT_FOUND',
        `Marketplace "${source.marketplace}" is not registered and plugin "${id}" has no fallback URL.`,
      );
    }
    return this.withClonedRepo({url: source.url, ref: source.ref, signal}, cloned => {
      const nextSource: PluginInstallSource = {
        kind: 'marketplace',
        marketplace: source.marketplace,
        pluginName: source.pluginName,
        url: source.url,
        ...(source.subpath ? {subpath: source.subpath} : {}),
        ...(source.ref ? {ref: source.ref} : {}),
        commitSha: cloned.commitSha,
      };
      return this.installFromLocalDirectory(cloned.dir, nextSource, {
        ...commonOpts,
        subpath: source.subpath,
      });
    });
  }

  async updateAsync(id?: string, signal?: AbortSignal): Promise<PluginManagementResult> {
    const registry = this.readRegistry();
    if (id) {
      return this.updateOne(registry, id, signal);
    }
    const ids = Object.keys(registry.plugins).sort((a, b) => a.localeCompare(b));
    if (ids.length === 0) {
      return {ok: true, message: 'No plugins installed to update.', snapshot: this.snapshot()};
    }
    let updated = 0;
    let trustPaused = 0;
    let skipped = 0;
    const errors: string[] = [];
    for (const pluginId of ids) {
      const record = registry.plugins[pluginId];
      if (!record?.source && !record?.sourcePath) {
        skipped++;
        continue;
      }
      try {
        const res = await this.updateOne(this.readRegistry(), pluginId, signal);
        if (res.ok) {
          updated++;
          if (res.plugin?.trustState === 'trust-changed' || res.plugin?.trustState === 'untrusted') {
            trustPaused++;
          }
        }
      } catch (error) {
        errors.push(`${pluginId}: ${error instanceof Error ? error.message : 'update failed'}`);
      }
    }
    const snapshot = this.reload();
    const parts = [`Updated ${updated} plugin${updated === 1 ? '' : 's'}`];
    if (trustPaused) parts.push(`${trustPaused} paused pending re-trust`);
    if (skipped) parts.push(`${skipped} without source skipped`);
    if (errors.length) parts.push(`errors: ${errors.join('; ')}`);
    return {
      ok: errors.length === 0,
      message: `${parts.join(', ')}.`,
      snapshot,
    };
  }

  uninstall(id: string): PluginManagementResult {
    if (!PLUGIN_ID_PATTERN.test(id)) throw new FutrynError('INVALID_INPUT');
    const registry = this.readRegistry();
    const pluginPath = join(this.pluginsDir, id);
    const existed = Boolean(registry.plugins[id]) || existsSync(pluginPath);
    if (!existed) fail('NOT_FOUND', `Plugin "${id}" is not installed.`);

    delete registry.plugins[id];
    this.writeRegistry(registry);
    if (existsSync(pluginPath)) {
      rmSync(pluginPath, {recursive: true, force: true});
    }
    this.removeRollbackHistory(id);
    const snapshot = this.reload();
    this.options.onChange?.();
    this.emitConfigChange();
    return {ok: true, message: `Uninstalled plugin "${id}".`, snapshot};
  }

  /** Restores the most recent saved rollback snapshot for an installed plugin while preserving SHA-256 trust invariants. */
  rollback(id: string): PluginManagementResult {
    if (!PLUGIN_ID_PATTERN.test(id)) throw new FutrynError('INVALID_INPUT');
    const snapshots = this.listRollbackSnapshots(id);
    const latest = snapshots[0];
    if (!latest) {
      fail('NOT_FOUND', `No rollback snapshot available for plugin "${id}".`);
    }

    const registry = this.readRegistry();
    const previous = registry.plugins[id];
    const destination = join(this.pluginsDir, id);

    let restored: ParsedPluginPackage;
    try {
      restored = copyPluginDirectorySafe(latest.packageDir, destination, {expectedId: id});
    } catch (error) {
      fail(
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
    this.writeRegistry(registry);

    try {
      rmSync(latest.dir, {recursive: true, force: true});
      const historyDir = this.historyRootFor(id);
      if (existsSync(historyDir) && readdirSync(historyDir).length === 0) {
        rmSync(historyDir, {recursive: true, force: true});
      }
    } catch {
      /* best effort history cleanup */
    }

    const snapshot = this.reload();
    this.options.onChange?.();
    this.emitConfigChange();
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

  recommended(): PluginManagementResult {
    const installedIds = new Set<string>(this.entries.keys());
    const entries: PluginCatalogItem[] = CURATED_PLUGINS.map(item => ({
      ...item,
      installed: installedIds.has(item.name) || installedIds.has(item.id),
    }));
    return {
      ok: true,
      message: `Loaded ${entries.length} recommended plugins.`,
      entries,
      snapshot: this.snapshot(),
    };
  }

  async searchAsync(
    action: {query: string; category?: string; marketplace?: string; includeGitHub?: boolean},
    signal?: AbortSignal,
  ): Promise<PluginManagementResult> {
    const installedIds = new Set<string>(this.entries.keys());
    const result = await searchPluginCatalog({
      query: action.query,
      category: action.category,
      marketplace: action.marketplace,
      includeGitHub: action.includeGitHub,
      registeredMarketplaces: this.marketplaces,
      installedIds,
      cacheDir: this.marketplacesDir,
      fetcher: this.options.fetch,
      signal,
    });
    const baseMsg = `Found ${result.entries.length} plugin${result.entries.length === 1 ? '' : 's'}${action.query.trim() ? ` matching "${action.query.trim()}"` : ''}.`;
    const message = result.notices.length > 0 ? `${baseMsg} ${result.notices.join(' ')}` : baseMsg;
    return {
      ok: true,
      message,
      entries: result.entries,
      snapshot: this.snapshot(),
    };
  }

  importScan(): PluginManagementResult {
    const existingIds = new Set<string>(this.entries.keys());
    const existingMarketplaces = new Set<string>(this.marketplaces.map(m => m.name.toLowerCase()));
    const workspace = this.options.workspace ?? process.cwd();
    const importSources = discoverPluginImports(existingIds, existingMarketplaces, workspace);
    const totalCandidates = importSources.reduce((sum, src) => sum + src.candidates.length, 0);
    return {
      ok: true,
      message:
        importSources.length === 0
          ? 'No external plugin installations detected in user home directories.'
          : `Detected ${totalCandidates} plugin candidate${totalCandidates === 1 ? '' : 's'} across ${importSources.length} source${importSources.length === 1 ? '' : 's'}.`,
      importSources,
      snapshot: this.snapshot(),
    };
  }

  importPlugin(sourcePath: string, expectedId?: string): PluginManagementResult {
    const trimmed = sourcePath.trim();
    if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) {
      fail('INVALID_INPUT', 'Import source path cannot be empty.');
    }
    if (expectedId !== undefined && !isSafeRegistryId(expectedId)) {
      fail('INVALID_INPUT', `Invalid expected plugin id "${expectedId}".`);
    }
    const expanded =
      trimmed === '~' ? homedir() : trimmed.startsWith('~/') ? resolve(homedir(), trimmed.slice(2)) : resolve(trimmed);
    const workspace = this.options.workspace;
    if (workspace && isPathInsideWorkspace(workspace, expanded)) {
      fail('POLICY', 'Refused to import a plugin located inside the project workspace.');
    }
    let stat;
    try {
      stat = lstatSync(expanded);
    } catch {
      fail('NOT_FOUND', `Plugin import source not found: ${sourcePath}`);
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      fail('POLICY', 'Plugin import source must be a real directory, not a symlink.');
    }
    const canonicalPath = realpathSync(expanded);
    if (workspace && isPathInsideWorkspace(workspace, canonicalPath)) {
      fail('POLICY', 'Refused to import a plugin resolving inside the project workspace.');
    }
    // Always enforce `forceUntrusted: true` so imported plugins with hooks/MCP/LSP start with trustedHash: null.
    return this.installFromLocalDirectory(
      canonicalPath,
      {kind: 'local', path: canonicalPath},
      {
        ...(expectedId ? {expectedId} : {}),
        forceUntrusted: true,
      },
    );
  }

  async doctorAsync(id?: string): Promise<PluginManagementResult> {
    if (id !== undefined && !PLUGIN_ID_PATTERN.test(id)) {
      throw new FutrynError('INVALID_INPUT');
    }
    const snapshot = this.reload();
    let targets: LoadedPluginEntry[];
    if (id !== undefined) {
      const found = this.entries.get(id);
      if (!found) fail('NOT_FOUND', `Plugin "${id}" is not installed.`);
      targets = [found];
    } else {
      targets = [...this.entries.values()];
    }

    const mcpList = this.options.mcpServers ? await this.options.mcpServers() : undefined;
    const mcpByName = new Map<string, McpManagedServer>();
    if (mcpList) {
      for (const srv of mcpList) mcpByName.set(srv.name, srv);
    }

    const reports: PluginDoctorReport[] = targets.map(entry => {
      const checks: PluginDoctorCheck[] = [];
      const view = entry.view;

      // 1. Manifest & content hash
      if (!entry.parsed || !view.contentHash) {
        checks.push({
          id: 'manifest',
          kind: 'manifest',
          status: 'error',
          summary: 'Plugin manifest or directory layout failed validation.',
          detail: view.diagnostics.join('; ') || 'Unable to parse plugin package.',
          quickFix: 'reinstall',
        });
      } else if (view.diagnostics.length > 0) {
        checks.push({
          id: 'manifest',
          kind: 'manifest',
          status: 'warn',
          summary: `Manifest valid with ${view.diagnostics.length} diagnostic${view.diagnostics.length === 1 ? '' : 's'}.`,
          detail: view.diagnostics.join('; '),
        });
      } else {
        checks.push({
          id: 'manifest',
          kind: 'manifest',
          status: 'ok',
          summary: `Manifest valid (${view.format ?? 'cosmew'} v${view.version}, sha256:${view.contentHash.slice(0, 12)}).`,
        });
      }

      // 2. Trust state
      if (view.trustState === 'trust-changed') {
        checks.push({
          id: 'trust',
          kind: 'trust',
          status: 'warn',
          summary: 'Plugin content changed since trust approval; hooks/MCP/LSP are paused until re-trusted.',
          quickFix: 'trust',
        });
      } else if (view.trustState === 'untrusted') {
        checks.push({
          id: 'trust',
          kind: 'trust',
          status: 'warn',
          summary: 'Executable capabilities (hooks/MCP/LSP) require SHA-256 trust approval.',
          quickFix: 'trust',
        });
      } else if (view.trustState === 'trusted') {
        checks.push({
          id: 'trust',
          kind: 'trust',
          status: 'ok',
          summary: 'SHA-256 execution trust approved.',
        });
      } else {
        checks.push({
          id: 'trust',
          kind: 'trust',
          status: 'ok',
          summary: 'Text-only plugin (no executable capabilities).',
        });
      }

      // 3. Hook binaries in PATH
      const hooks = entry.parsed?.hooks ?? [];
      if (hooks.length > 0) {
        let missingCount = 0;
        hooks.forEach((hook, idx) => {
          if (hook.handlerType && hook.handlerType !== 'command') return;
          const binary = extractCommandBinary(hook.command);
          if (!binary) {
            missingCount++;
            checks.push({
              id: `hook:${idx}`,
              kind: 'hook',
              status: 'error',
              summary: `Hook ${hook.event} has an empty or unparseable command.`,
            });
            return;
          }
          if (!isBinaryAvailable(binary)) {
            missingCount++;
            checks.push({
              id: `hook:${idx}`,
              kind: 'hook',
              status: 'error',
              summary: `Hook ${hook.event}: executable "${binary}" not found in PATH.`,
              detail: this.redact(hook.command.slice(0, 160)),
            });
          }
        });
        if (missingCount === 0) {
          checks.push({
            id: 'hook',
            kind: 'hook',
            status: 'ok',
            summary: `All ${hooks.length} hook executable${hooks.length === 1 ? '' : 's'} available.`,
          });
        }
      }

      // 4. MCP servers cross-referenced with McpManager
      const mcpNames = view.mcpServerNames ?? [];
      for (const serverName of mcpNames) {
        if (mcpList !== undefined) {
          const srv = mcpByName.get(serverName);
          if (!srv) {
            if (!view.enabled) {
              checks.push({
                id: `mcp:${serverName}`,
                kind: 'mcp',
                status: 'warn',
                summary: `MCP server "${serverName}" is inactive because plugin is disabled.`,
                quickFix: 'enable',
                targetServer: serverName,
              });
            } else if (view.trustState !== 'trusted') {
              checks.push({
                id: `mcp:${serverName}`,
                kind: 'mcp',
                status: 'warn',
                summary: `MCP server "${serverName}" is paused awaiting SHA-256 trust approval.`,
                quickFix: 'trust',
                targetServer: serverName,
              });
            } else {
              checks.push({
                id: `mcp:${serverName}`,
                kind: 'mcp',
                status: 'warn',
                summary: `MCP server "${serverName}" is not currently loaded in MCP manager.`,
                targetServer: serverName,
              });
            }
            continue;
          }
          const missingEnv = (srv.env ?? []).filter(v => v.kind === 'missing');
          const missingHeaders = (srv.headers ?? []).filter(v => v.kind === 'missing');
          if (missingEnv.length > 0 || missingHeaders.length > 0) {
            const missingKeys = [...missingEnv, ...missingHeaders].map(v => v.key).join(', ');
            checks.push({
              id: `mcp:${serverName}`,
              kind: 'mcp',
              status: 'error',
              summary: `MCP server "${serverName}" is missing required env/headers: ${missingKeys}.`,
              ...(srv.diagnostic ? {detail: this.redact(srv.diagnostic)} : {}),
              quickFix: 'mcp-env',
              targetServer: serverName,
            });
          } else if (
            srv.connection === 'needs-auth' ||
            srv.auth.state === 'needs-login' ||
            srv.auth.state === 'expired'
          ) {
            checks.push({
              id: `mcp:${serverName}`,
              kind: 'mcp',
              status: 'warn',
              summary: `MCP server "${serverName}" requires authentication.`,
              ...(srv.diagnostic ? {detail: this.redact(srv.diagnostic)} : {}),
              quickFix: 'mcp-auth',
              targetServer: serverName,
            });
          } else if (srv.connection === 'failed') {
            checks.push({
              id: `mcp:${serverName}`,
              kind: 'mcp',
              status: 'error',
              summary: `MCP server "${serverName}" failed to connect.`,
              ...(srv.diagnostic ? {detail: this.redact(srv.diagnostic)} : {}),
              targetServer: serverName,
            });
          } else if (srv.connection === 'disabled' || !srv.enabled) {
            checks.push({
              id: `mcp:${serverName}`,
              kind: 'mcp',
              status: 'warn',
              summary: `MCP server "${serverName}" is disabled.`,
              targetServer: serverName,
            });
          } else {
            checks.push({
              id: `mcp:${serverName}`,
              kind: 'mcp',
              status: 'ok',
              summary: `MCP server "${serverName}" is ${srv.connection} (${srv.toolCount} tool${srv.toolCount === 1 ? '' : 's'}).`,
              targetServer: serverName,
            });
          }
        } else if (!view.enabled) {
          checks.push({
            id: `mcp:${serverName}`,
            kind: 'mcp',
            status: 'warn',
            summary: `MCP server "${serverName}" is inactive because plugin is disabled.`,
            quickFix: 'enable',
            targetServer: serverName,
          });
        } else if (view.trustState !== 'trusted') {
          checks.push({
            id: `mcp:${serverName}`,
            kind: 'mcp',
            status: 'warn',
            summary: `MCP server "${serverName}" is paused awaiting SHA-256 trust approval.`,
            quickFix: 'trust',
            targetServer: serverName,
          });
        } else {
          checks.push({
            id: `mcp:${serverName}`,
            kind: 'mcp',
            status: 'ok',
            summary: `MCP server "${serverName}" configured.`,
            targetServer: serverName,
          });
        }
      }

      // 5. LSP binaries in PATH
      const lspNames = view.lspServers ?? [];
      for (const lspName of lspNames) {
        const spec = entry.parsed?.rawLspServers[lspName];
        const rawCmd = isPlainObject(spec) && typeof spec.command === 'string' ? spec.command.trim() : '';
        if (!rawCmd) {
          checks.push({
            id: `lsp:${lspName}`,
            kind: 'lsp',
            status: 'warn',
            summary: `LSP server "${lspName}" does not specify a command.`,
          });
          continue;
        }
        const binary = extractCommandBinary(rawCmd) ?? rawCmd;
        if (!isBinaryAvailable(binary)) {
          checks.push({
            id: `lsp:${lspName}`,
            kind: 'lsp',
            status: 'error',
            summary: `LSP server "${lspName}": executable "${binary}" not found in PATH.`,
          });
        } else {
          checks.push({
            id: `lsp:${lspName}`,
            kind: 'lsp',
            status: 'ok',
            summary: `LSP server "${lspName}": executable "${binary}" available.`,
          });
        }
      }

      // 6. Asset presence
      const totalAssets =
        view.counts.skills +
        view.counts.commands +
        view.counts.agents +
        view.counts.hooks +
        view.counts.mcpServers +
        (view.counts.lspServers ?? 0);
      if (totalAssets === 0) {
        checks.push({
          id: 'assets',
          kind: 'assets',
          status: 'warn',
          summary: 'Plugin contains no discoverable skills, commands, agents, hooks, MCP, or LSP assets.',
          quickFix: 'reinstall',
        });
      } else {
        checks.push({
          id: 'assets',
          kind: 'assets',
          status: 'ok',
          summary: `Plugin exposes ${totalAssets} asset${totalAssets === 1 ? '' : 's'}.`,
        });
      }

      const status: PluginDoctorReport['status'] = checks.some(c => c.status === 'error')
        ? 'error'
        : checks.some(c => c.status === 'warn')
          ? 'warning'
          : 'healthy';
      return {pluginId: view.id, status, checks};
    });

    const errorCount = reports.filter(r => r.status === 'error').length;
    const warnCount = reports.filter(r => r.status === 'warning').length;
    const message =
      reports.length === 0
        ? 'No plugins installed to diagnose.'
        : `Diagnosed ${reports.length} plugin${reports.length === 1 ? '' : 's'}: ${reports.length - errorCount - warnCount} healthy, ${warnCount} warning, ${errorCount} error.`;

    return {
      ok: true,
      message,
      doctor: reports,
      snapshot,
    };
  }

  setEnabled(id: string, enabled: boolean): PluginManagementResult {
    if (!PLUGIN_ID_PATTERN.test(id)) throw new FutrynError('INVALID_INPUT');
    const current = this.entries.get(id);
    if (!current) fail('NOT_FOUND', `Plugin "${id}" is not installed.`);

    const registry = this.readRegistry();
    const existing = registry.plugins[id];
    registry.plugins[id] = {
      id,
      enabled,
      trustedHash: existing?.trustedHash ?? null,
      installedAt: existing?.installedAt ?? current.view.installedAt,
      ...(existing?.sourcePath ? {sourcePath: existing.sourcePath} : {}),
      ...(existing?.format ? {format: existing.format} : {}),
      ...(existing?.source ? {source: existing.source} : {}),
    };
    this.writeRegistry(registry);
    const snapshot = this.reload();
    this.options.onChange?.();
    this.emitConfigChange();
    const plugin = snapshot.plugins.find(p => p.id === id);
    return {
      ok: true,
      message: `${enabled ? 'Enabled' : 'Disabled'} plugin "${id}".`,
      ...(plugin ? {plugin} : {}),
      snapshot,
    };
  }

  /** Approve executable capabilities (`hooks` / `mcpServers`) for the exact SHA-256 hash shown to the user (TOCTOU-safe). */
  trust(id: string, expectedHash: string): PluginManagementResult {
    if (!PLUGIN_ID_PATTERN.test(id) || !/^[a-f0-9]{64}$/.test(expectedHash)) {
      throw new FutrynError('INVALID_INPUT');
    }
    // Re-read on disk immediately before persisting trust so modifications after display are rejected.
    this.reload();
    const current = this.entries.get(id);
    if (!current) fail('NOT_FOUND', `Plugin "${id}" is not installed.`);
    if (!current.parsed || !current.view.contentHash) {
      fail('POLICY', `Plugin "${id}" has validation errors and cannot be trusted.`);
    }
    if (current.view.contentHash !== expectedHash) {
      fail(
        'POLICY',
        `Plugin "${id}" hash mismatch (content changed before approval). Reload and inspect before trusting.`,
      );
    }

    const registry = this.readRegistry();
    const existing = registry.plugins[id];
    registry.plugins[id] = {
      id,
      enabled: existing?.enabled ?? true,
      trustedHash: expectedHash,
      installedAt: existing?.installedAt ?? current.view.installedAt,
      ...(existing?.sourcePath ? {sourcePath: existing.sourcePath} : {}),
      ...(existing?.format ? {format: existing.format} : {}),
      ...(existing?.source ? {source: existing.source} : {}),
    };
    this.writeRegistry(registry);
    const snapshot = this.reload();
    this.options.onChange?.();
    this.emitConfigChange();
    const plugin = snapshot.plugins.find(p => p.id === id);
    return {
      ok: true,
      message: `Trusted plugin "${id}" (SHA-256 ${expectedHash.slice(0, 12)}…).`,
      ...(plugin ? {plugin} : {}),
      snapshot,
    };
  }

  revokeTrust(id: string): PluginManagementResult {
    if (!PLUGIN_ID_PATTERN.test(id)) throw new FutrynError('INVALID_INPUT');
    const current = this.entries.get(id);
    if (!current) fail('NOT_FOUND', `Plugin "${id}" is not installed.`);

    const registry = this.readRegistry();
    const existing = registry.plugins[id];
    registry.plugins[id] = {
      id,
      enabled: existing?.enabled ?? current.view.enabled,
      trustedHash: null,
      installedAt: existing?.installedAt ?? current.view.installedAt,
      ...(existing?.sourcePath ? {sourcePath: existing.sourcePath} : {}),
      ...(existing?.format ? {format: existing.format} : {}),
      ...(existing?.source ? {source: existing.source} : {}),
    };
    this.writeRegistry(registry);
    const snapshot = this.reload();
    this.options.onChange?.();
    this.emitConfigChange();
    const plugin = snapshot.plugins.find(p => p.id === id);
    return {
      ok: true,
      message: `Revoked execution trust for plugin "${id}".`,
      ...(plugin ? {plugin} : {}),
      snapshot,
    };
  }

  manage(action: PluginManagementAction): PluginManagementResult {
    switch (action.type) {
      case 'install':
        return this.install(action.sourcePath, {subpath: action.subpath});
      case 'uninstall':
        return this.uninstall(action.id);
      case 'enable':
        return this.setEnabled(action.id, true);
      case 'disable':
        return this.setEnabled(action.id, false);
      case 'trust':
        return this.trust(action.id, action.hash);
      case 'revoke':
        return this.revokeTrust(action.id);
      case 'marketplace_remove':
        return this.removeMarketplace(action.name);
      case 'recommended':
        return this.recommended();
      case 'import-scan':
        return this.importScan();
      case 'import':
        return this.importPlugin(action.sourcePath, action.expectedId);
      case 'rollback':
        return this.rollback(action.id);
      case 'update':
      case 'marketplace_add':
      case 'marketplace_refresh':
      case 'search':
      case 'doctor':
        fail('UNSUPPORTED', `Action "${action.type}" requires manageAsync().`);
      case 'reload': {
        const snapshot = this.reload();
        this.options.onChange?.();
        return {
          ok: true,
          message: `Reloaded ${snapshot.plugins.length} plugin${snapshot.plugins.length === 1 ? '' : 's'}${snapshot.untrustedCount ? ` (${snapshot.untrustedCount} awaiting trust)` : ''}.`,
          snapshot,
        };
      }
    }
  }

  async manageAsync(action: PluginManagementAction, signal?: AbortSignal): Promise<PluginManagementResult> {
    switch (action.type) {
      case 'install':
        return this.installAsync(action.sourcePath, {ref: action.ref, subpath: action.subpath, signal});
      case 'update':
        return this.updateAsync(action.id, signal);
      case 'marketplace_add':
        return this.addMarketplace(action.source, action.ref, signal);
      case 'marketplace_refresh':
        return this.refreshMarketplaces(action.name, signal);
      case 'marketplace_remove':
        return this.removeMarketplace(action.name);
      case 'search':
        return this.searchAsync(action, signal);
      case 'doctor':
        return this.doctorAsync(action.id);
      case 'recommended':
        return this.recommended();
      case 'import-scan':
        return this.importScan();
      case 'import':
        return this.importPlugin(action.sourcePath, action.expectedId);
      case 'rollback':
        return this.rollback(action.id);
      default:
        return this.manage(action);
    }
  }
}
