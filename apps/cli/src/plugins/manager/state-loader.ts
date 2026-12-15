import {existsSync, lstatSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {
  PLUGIN_ID_PATTERN,
  type PluginInstallSource,
  type PluginMarketplaceView,
  type PluginTrustState,
} from '@cosmew/contracts';
import {parseMcpConfig, type McpServerSpec} from '@cosmew/mcp';
import {MAX_INSTALLED_PLUGINS, parsePluginDirectory} from '@cosmew/workspace';
import type {LoadedPluginEntry, StoredPluginRecord} from '../types';
import {readStoredRegistry} from './registry-io';
import {readRollbackInfo} from './rollback-store';

function redactSource(
  source: PluginInstallSource | undefined,
  redact: (text: string) => string,
): PluginInstallSource | undefined {
  if (!source) return undefined;
  if (source.kind === 'local') return {kind: 'local', path: redact(source.path)};
  return {...source};
}

export interface LoadedPluginState {
  entries: Map<string, LoadedPluginEntry>;
  marketplaces: PluginMarketplaceView[];
  globalDiagnostics: string[];
}

/** Rescans `<stateDirectory>/plugins/` and re-verifies every plugin's SHA-256 content hash. */
export function loadPluginState(
  pluginsDir: string,
  registryPath: string,
  redact: (text: string) => string,
): LoadedPluginState {
  const entries = new Map<string, LoadedPluginEntry>();
  const globalDiagnostics: string[] = [];
  const registry = readStoredRegistry(registryPath, globalDiagnostics);

  const marketplaces: PluginMarketplaceView[] = Object.values(registry.marketplaces)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(record => ({
      name: record.name,
      description: record.description,
      format: record.format,
      source: redact(record.source),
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
        sourceSummary: redact(entry.sourceSummary),
      })),
    }));

  const discoveredIds = new Set<string>(Object.keys(registry.plugins));

  if (existsSync(pluginsDir)) {
    try {
      const dirStat = lstatSync(pluginsDir);
      if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
        globalDiagnostics.push('plugins directory must be a real directory, not a symlink.');
      } else {
        for (const item of readdirSync(pluginsDir, {withFileTypes: true}).sort((a, b) =>
          a.name.localeCompare(b.name),
        )) {
          if (item.name.startsWith('.')) continue;
          if (!PLUGIN_ID_PATTERN.test(item.name)) {
            globalDiagnostics.push(`Ignored invalid plugin directory name "${item.name}".`);
            continue;
          }
          discoveredIds.add(item.name);
        }
      }
    } catch {
      globalDiagnostics.push('Unable to scan plugins directory.');
    }
  }

  const sortedIds = [...discoveredIds].sort((a, b) => a.localeCompare(b));
  if (sortedIds.length > MAX_INSTALLED_PLUGINS) {
    globalDiagnostics.push(`Plugin count truncated at ${MAX_INSTALLED_PLUGINS}.`);
  }

  for (const id of sortedIds.slice(0, MAX_INSTALLED_PLUGINS)) {
    const record: StoredPluginRecord = registry.plugins[id] ?? {
      id,
      enabled: true,
      trustedHash: null,
      installedAt: new Date().toISOString(),
    };
    const pluginPath = join(pluginsDir, id);
    const rollbackInfo = readRollbackInfo(pluginsDir, id);
    if (!existsSync(pluginPath)) {
      entries.set(id, {
        view: {
          id,
          name: id,
          version: '0.0.0',
          description: '',
          ...(record.format ? {format: record.format} : {}),
          ...(record.source ? {source: redactSource(record.source, redact)} : {}),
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

      entries.set(id, {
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
            ? {source: redactSource(record.source, redact)}
            : record.sourcePath
              ? {source: {kind: 'local', path: redact(record.sourcePath)}}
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
            summary: redact(grant.summary),
          })),
          diagnostics,
        },
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Invalid plugin package.';
      entries.set(id, {
        view: {
          id,
          name: id,
          version: '0.0.0',
          description: '',
          ...(record.format ? {format: record.format} : {}),
          ...(record.source ? {source: redactSource(record.source, redact)} : {}),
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

  return {entries, marketplaces, globalDiagnostics};
}
