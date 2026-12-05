import {randomUUID} from 'node:crypto';
import {existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {
  FutrynError,
  PLUGIN_ID_PATTERN,
  type ConfiguredHook,
  type HookEventName,
  type InstalledPluginView,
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
  type MarketplacePluginSourceSpec,
  type ParsedMarketplaceCatalog,
  type ParsedMarketplacePluginEntry,
  type ParsedPluginPackage,
} from '@cosmew/workspace';
import {
  cloneGitRepositoryHardened,
  isBareGitRepoDirectory,
  parseMarketplaceSourceSpec,
  parsePluginInstallSpec,
  validateRemoteGitUrl,
} from './plugin-remote';

const MAX_MARKETPLACES = 32;
const MAX_REGISTRY_BYTES = 8 * 1024 * 1024;
const GIT_SHA_PATTERN = /^[0-9a-f]{40}$/i;
const VALID_PLUGIN_FORMATS = new Set<PluginFormatKind>(['cosmew', 'claude', 'codex-json', 'codex-toml']);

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
  /** Test-only seam allowing local bare Git repositories without network. */
  allowLocalGitPaths?: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fail(code: FutrynError['code'], message: string): never {
  const err = new FutrynError(code);
  err.message = message;
  throw err;
}

function sanitizeStoredPluginSource(raw: unknown): PluginInstallSource | undefined {
  if (!isPlainObject(raw) || typeof raw.kind !== 'string') return undefined;
  if (raw.kind === 'local' && typeof raw.path === 'string' && raw.path.trim()) {
    return {kind: 'local', path: raw.path};
  }
  if (raw.kind === 'git' && typeof raw.url === 'string' && raw.url.trim()) {
    return {
      kind: 'git',
      url: raw.url,
      ...(typeof raw.subpath === 'string' && raw.subpath ? {subpath: raw.subpath} : {}),
      ...(typeof raw.ref === 'string' && raw.ref ? {ref: raw.ref} : {}),
      ...(typeof raw.commitSha === 'string' && raw.commitSha ? {commitSha: raw.commitSha} : {}),
    };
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
      ...(typeof raw.url === 'string' && raw.url ? {url: raw.url} : {}),
      ...(typeof raw.subpath === 'string' && raw.subpath ? {subpath: raw.subpath} : {}),
      ...(typeof raw.ref === 'string' && raw.ref ? {ref: raw.ref} : {}),
      ...(typeof raw.commitSha === 'string' && raw.commitSha ? {commitSha: raw.commitSha} : {}),
    };
  }
  return undefined;
}

function sanitizeStoredMarketplaceSourceSpec(raw: unknown): MarketplacePluginSourceSpec | undefined {
  if (!isPlainObject(raw) || typeof raw.kind !== 'string') return undefined;
  if (raw.kind === 'local-subdir' && typeof raw.subpath === 'string' && raw.subpath) {
    return {kind: 'local-subdir', subpath: raw.subpath};
  }
  if (raw.kind === 'git-subdir' && typeof raw.subpath === 'string' && raw.subpath) {
    return {
      kind: 'git-subdir',
      subpath: raw.subpath,
      ...(typeof raw.url === 'string' && raw.url ? {url: raw.url} : {}),
      ...(typeof raw.ref === 'string' && raw.ref ? {ref: raw.ref} : {}),
      ...(typeof raw.sha === 'string' && GIT_SHA_PATTERN.test(raw.sha) ? {sha: raw.sha.toLowerCase()} : {}),
    };
  }
  if (raw.kind === 'git-url' && typeof raw.url === 'string' && raw.url) {
    return {
      kind: 'git-url',
      url: raw.url,
      ...(typeof raw.subpath === 'string' && raw.subpath ? {subpath: raw.subpath} : {}),
      ...(typeof raw.ref === 'string' && raw.ref ? {ref: raw.ref} : {}),
      ...(typeof raw.sha === 'string' && GIT_SHA_PATTERN.test(raw.sha) ? {sha: raw.sha.toLowerCase()} : {}),
    };
  }
  return undefined;
}

function sanitizeStoredMarketplaceRecord(id: string, raw: unknown): StoredMarketplaceRecord | undefined {
  if (!PLUGIN_ID_PATTERN.test(id) || ['__proto__', 'prototype', 'constructor'].includes(id)) return undefined;
  if (!isPlainObject(raw) || !isPlainObject(raw.origin)) return undefined;
  const originRaw = raw.origin;
  let origin: StoredMarketplaceOrigin | undefined;
  if (originRaw.kind === 'local' && typeof originRaw.path === 'string' && originRaw.path) {
    origin = {kind: 'local', path: originRaw.path};
  } else if (originRaw.kind === 'git' && typeof originRaw.url === 'string' && originRaw.url) {
    origin = {
      kind: 'git',
      url: originRaw.url,
      ...(typeof originRaw.ref === 'string' && originRaw.ref ? {ref: originRaw.ref} : {}),
    };
  }
  if (!origin) return undefined;
  const format = raw.format === 'claude' || raw.format === 'codex' || raw.format === 'cosmew' ? raw.format : 'cosmew';
  const plugins: ParsedMarketplacePluginEntry[] = [];
  if (Array.isArray(raw.plugins)) {
    for (const entry of raw.plugins.slice(0, MAX_MARKETPLACE_PLUGINS)) {
      if (!isPlainObject(entry) || typeof entry.name !== 'string' || !PLUGIN_ID_PATTERN.test(entry.name)) continue;
      const source = sanitizeStoredMarketplaceSourceSpec(entry.source);
      if (!source) continue;
      plugins.push({
        name: entry.name,
        ...(typeof entry.version === 'string' ? {version: entry.version} : {}),
        description: typeof entry.description === 'string' ? entry.description : '',
        ...(typeof entry.category === 'string' ? {category: entry.category} : {}),
        source,
        sourceSummary: typeof entry.sourceSummary === 'string' ? entry.sourceSummary : '',
      });
    }
  }
  return {
    name: id,
    description: typeof raw.description === 'string' ? raw.description : '',
    format,
    source: typeof raw.source === 'string' ? raw.source : origin.kind === 'local' ? origin.path : origin.url,
    origin,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date(0).toISOString(),
    ...(typeof raw.commitSha === 'string' ? {commitSha: raw.commitSha} : {}),
    plugins,
  };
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

  constructor(private readonly options: PluginManagerOptions) {
    this.pluginsDir = join(options.directory, 'plugins');
    this.marketplacesDir = join(options.directory, 'marketplaces');
    this.registryPath = join(options.directory, 'plugins.json');
    this.redact = options.redact ?? (text => text);
    this.reload();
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
        if (!PLUGIN_ID_PATTERN.test(id) || ['__proto__', 'prototype', 'constructor'].includes(id)) continue;
        if (!isPlainObject(value)) continue;
        const source = sanitizeStoredPluginSource(value.source);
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
          installedAt: typeof value.installedAt === 'string' ? value.installedAt : new Date(0).toISOString(),
          ...(typeof value.sourcePath === 'string' ? {sourcePath: value.sourcePath} : {}),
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
          ...(entry.version ? {version: entry.version} : {}),
          description: entry.description,
          ...(entry.category ? {category: entry.category} : {}),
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
        const hasExec = parsed.hooks.length > 0 || Object.keys(parsed.rawMcpServers).length > 0;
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
        if (Object.keys(parsed.rawMcpServers).length > 0) {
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

  private installFromLocalDirectory(
    sourceDir: string,
    provenance: PluginInstallSource,
    options?: {
      subpath?: string;
      mode?: 'install' | 'update';
      expectedId?: string;
      preservedEnabled?: boolean;
      keepPreviousTrustOnChange?: boolean;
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

    let preview: ParsedPluginPackage;
    try {
      preview = parsePluginDirectory(resolvedSource, options?.expectedId);
    } catch (error) {
      fail('INVALID_INPUT', error instanceof Error ? error.message : 'Invalid plugin package.');
    }

    const id = preview.manifest.name;
    if (!isUpdate && !registry.plugins[id] && Object.keys(registry.plugins).length >= MAX_INSTALLED_PLUGINS) {
      fail('POLICY', `Maximum installed plugin limit (${MAX_INSTALLED_PLUGINS}) reached.`);
    }
    const destination = join(this.pluginsDir, id);
    let installed: ParsedPluginPackage;
    try {
      installed = copyPluginDirectorySafe(resolvedSource, destination);
    } catch (error) {
      fail('INVALID_INPUT', error instanceof Error ? error.message : 'Failed to copy plugin package.');
    }

    const previous = registry.plugins[id];
    // On fresh install, never carry forward old trust unless SHA-256 is byte-identical.
    // On update, keep `previous.trustedHash` so differing hashes transition to `'trust-changed'` and pause execution!
    const nextTrustHash = options?.keepPreviousTrustOnChange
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
      fail('UNSUPPORTED', 'Remote Git or marketplace plugins require manageAsync().');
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

    const cloned = await cloneGitRepositoryHardened(origin.url, {
      ref: origin.ref,
      signal,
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

    if (src.kind === 'local-subdir') {
      if (origin.kind === 'local') {
        const pluginDir = resolveSafePluginSubpath(origin.path, src.subpath);
        if (!pluginDir || !existsSync(pluginDir)) {
          fail('NOT_FOUND', `Marketplace plugin "${entry.name}" directory "${src.subpath}" not found.`);
        }
        return this.installFromLocalDirectory(pluginDir, {...provenanceBase, subpath: src.subpath}, options);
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
          {...options, subpath: src.subpath},
        );
      }
      const cloned = await cloneGitRepositoryHardened(origin.url, {
        ref: origin.ref,
        signal,
        allowLocalGitPaths: this.options.allowLocalGitPaths,
      });
      try {
        return this.installFromLocalDirectory(
          cloned.dir,
          {
            ...provenanceBase,
            url: origin.url,
            subpath: src.subpath,
            ...(origin.ref ? {ref: origin.ref} : {}),
            commitSha: cloned.commitSha,
          },
          {...options, subpath: src.subpath},
        );
      } finally {
        cloned.cleanup();
      }
    }

    if (src.kind === 'git-subdir') {
      const targetUrl = src.url ?? (origin.kind === 'git' ? origin.url : undefined);
      const targetRef = src.ref ?? (origin.kind === 'git' ? origin.ref : undefined);
      if (!targetUrl) {
        if (origin.kind === 'local') {
          return this.installFromLocalDirectory(
            origin.path,
            {...provenanceBase, subpath: src.subpath, ...(targetRef ? {ref: targetRef} : {})},
            {...options, subpath: src.subpath},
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
          {...options, subpath: src.subpath},
        );
      }
      const cloned = await cloneGitRepositoryHardened(validatedUrl, {
        ref: targetRef,
        sha: src.sha,
        signal,
        allowLocalGitPaths: this.options.allowLocalGitPaths,
      });
      try {
        return this.installFromLocalDirectory(
          cloned.dir,
          {
            ...provenanceBase,
            url: validatedUrl,
            subpath: src.subpath,
            ...(targetRef ? {ref: targetRef} : {}),
            commitSha: cloned.commitSha,
          },
          {...options, subpath: src.subpath},
        );
      } finally {
        cloned.cleanup();
      }
    }

    // git-url
    const validatedUrl = validateRemoteGitUrl(src.url, {allowLocalGitPaths: this.options.allowLocalGitPaths});
    const cloned = await cloneGitRepositoryHardened(validatedUrl, {
      ref: src.ref,
      sha: src.sha,
      signal,
      allowLocalGitPaths: this.options.allowLocalGitPaths,
    });
    try {
      return this.installFromLocalDirectory(
        cloned.dir,
        {
          ...provenanceBase,
          url: validatedUrl,
          ...(src.subpath ? {subpath: src.subpath} : {}),
          ...(src.ref ? {ref: src.ref} : {}),
          commitSha: cloned.commitSha,
        },
        {...options, subpath: src.subpath},
      );
    } finally {
      cloned.cleanup();
    }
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

    if (spec.kind === 'at-selector') {
      const registry = this.readRegistry();
      const registered = registry.marketplaces[spec.target.toLowerCase()];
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
    const cloned = await cloneGitRepositoryHardened(spec.url, {
      ref: spec.ref,
      signal: options?.signal,
      allowLocalGitPaths: this.options.allowLocalGitPaths,
    });
    try {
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
    } finally {
      cloned.cleanup();
    }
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
      const cloned = await cloneGitRepositoryHardened(source.url, {
        ref: source.ref,
        signal,
        allowLocalGitPaths: this.options.allowLocalGitPaths,
      });
      try {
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
      } finally {
        cloned.cleanup();
      }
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

    if (!source.url) {
      fail(
        'NOT_FOUND',
        `Marketplace "${source.marketplace}" is not registered and plugin "${id}" has no fallback URL.`,
      );
    }
    const cloned = await cloneGitRepositoryHardened(source.url, {
      ref: source.ref,
      signal,
      allowLocalGitPaths: this.options.allowLocalGitPaths,
    });
    try {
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
    } finally {
      cloned.cleanup();
    }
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
    const snapshot = this.reload();
    this.options.onChange?.();
    return {ok: true, message: `Uninstalled plugin "${id}".`, snapshot};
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
      case 'update':
      case 'marketplace_add':
      case 'marketplace_refresh':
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
      default:
        return this.manage(action);
    }
  }
}
