import {createHash} from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
} from 'node:fs';
import {dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {
  PLUGIN_ID_PATTERN,
  describeHookFlags,
  normalizeHookEventName,
  normalizeHookMatcherEntry,
  parseHookHandlerDefinition,
  type ConfiguredHook,
  type PluginAssetCounts,
  type PluginFormatKind,
  type PluginGrantSummary,
  type PluginManifest,
} from '@cosmew/contracts';

export const MAX_PLUGIN_FILE_BYTES = 256 * 1024;
export const MAX_PLUGIN_TOTAL_BYTES = 4 * 1024 * 1024;
export const MAX_PLUGIN_FILES = 256;
export const MAX_INSTALLED_PLUGINS = 64;
export const MAX_MARKETPLACE_MANIFEST_BYTES = 4 * 1024 * 1024;
export const MAX_MARKETPLACE_PLUGINS = 2048;

const MAX_HOOK_COMMAND_CHARS = 2048;
const MAX_PLUGIN_HOOKS = 64;
const MAX_PLUGIN_MCP_SERVERS = 32;

const MANIFEST_CANDIDATES: ReadonlyArray<{rel: string; format: PluginFormatKind; parser: 'json' | 'toml'}> = [
  {rel: 'plugin.json', format: 'cosmew', parser: 'json'},
  {rel: join('.cosmew-plugin', 'plugin.json'), format: 'cosmew', parser: 'json'},
  {rel: join('.claude-plugin', 'plugin.json'), format: 'claude', parser: 'json'},
  {rel: join('.codex-plugin', 'plugin.json'), format: 'codex-json', parser: 'json'},
  {rel: join('.codex-plugin', 'plugin.toml'), format: 'codex-toml', parser: 'toml'},
  {rel: 'plugin.toml', format: 'codex-toml', parser: 'toml'},
];

const MARKETPLACE_CANDIDATES: ReadonlyArray<{rel: string; format: 'cosmew' | 'claude' | 'codex'}> = [
  {rel: join('.cosmew-plugin', 'marketplace.json'), format: 'cosmew'},
  {rel: join('.claude-plugin', 'marketplace.json'), format: 'claude'},
  {rel: join('.agents', 'plugins', 'marketplace.json'), format: 'codex'},
  {rel: 'marketplace.json', format: 'cosmew'},
];

export type MarketplacePluginSourceSpec =
  | {kind: 'local-subdir'; subpath: string}
  | {kind: 'git-subdir'; url?: string; subpath: string; ref?: string; sha?: string}
  | {kind: 'git-url'; url: string; ref?: string; subpath?: string; sha?: string};

export interface ParsedMarketplacePluginEntry {
  name: string;
  version?: string;
  description: string;
  category?: string;
  source: MarketplacePluginSourceSpec;
  sourceSummary: string;
}

export interface ParsedMarketplaceCatalog {
  name: string;
  description: string;
  format: 'cosmew' | 'claude' | 'codex';
  manifestRelPath: string;
  plugins: ParsedMarketplacePluginEntry[];
  diagnostics: string[];
}

export interface ParsedPluginPackage {
  manifest: PluginManifest;
  format: PluginFormatKind;
  contentHash: string;
  skillDirs: string[];
  commandDirs: string[];
  agentDirs: string[];
  hooks: ConfiguredHook[];
  rawMcpServers: Record<string, unknown>;
  grants: PluginGrantSummary[];
  counts: PluginAssetCounts;
  diagnostics: string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeRel(root: string, target: string): string {
  return relative(root, target).split(sep).join('/');
}

/** Resolves a safe relative subpath inside a plugin/repository root without allowing escape or symlinks. */
export function resolveSafePluginSubpath(rootDir: string, rawPath: string): string | undefined {
  if (!rawPath || typeof rawPath !== 'string' || rawPath.includes('\0') || isAbsolute(rawPath)) return undefined;
  const canonicalRoot = realpathSync(rootDir);
  const candidate = resolve(canonicalRoot, rawPath);
  if (candidate !== canonicalRoot && !candidate.startsWith(canonicalRoot + sep)) return undefined;
  return candidate;
}

function expandPluginRoot(value: string, pluginRoot: string): string {
  return value
    .replaceAll('${COSMEW_PLUGIN_ROOT}', pluginRoot)
    .replaceAll('${CLAUDE_PLUGIN_ROOT}', pluginRoot)
    .replaceAll('${CODEX_PLUGIN_ROOT}', pluginRoot)
    .replaceAll('${PLUGIN_ROOT}', pluginRoot);
}

function expandPluginRootDeep(value: unknown, pluginRoot: string, depth = 0): unknown {
  if (depth > 8) return value;
  if (typeof value === 'string') return expandPluginRoot(value, pluginRoot);
  if (Array.isArray(value)) return value.map(item => expandPluginRootDeep(item, pluginRoot, depth + 1));
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      out[key] = expandPluginRootDeep(item, pluginRoot, depth + 1);
    }
    return out;
  }
  return value;
}

interface ScannedFile {
  relPath: string;
  absPath: string;
  size: number;
}

function scanPluginFiles(pluginRoot: string): {files: ScannedFile[]; error?: string} {
  let rootStat;
  try {
    rootStat = lstatSync(pluginRoot);
  } catch {
    return {files: [], error: 'Plugin directory does not exist.'};
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    return {files: [], error: 'Plugin root must be a real directory, not a symlink.'};
  }
  const canonicalRoot = realpathSync(pluginRoot);
  const files: ScannedFile[] = [];
  let totalBytes = 0;

  const walk = (dir: string, depth: number): string | undefined => {
    if (depth > 10) return 'Plugin directory nesting exceeds maximum depth (10).';
    let entries;
    try {
      entries = readdirSync(dir, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return `Unable to read plugin directory: ${normalizeRel(canonicalRoot, dir) || '.'}`;
    }
    for (const entry of entries) {
      if (entry.name === '.DS_Store') continue;
      if (entry.name === '.git' || entry.name === 'node_modules') {
        return `Forbidden directory inside plugin package: ${entry.name}`;
      }
      const abs = join(dir, entry.name);
      let stat;
      try {
        stat = lstatSync(abs);
      } catch {
        return `Unable to inspect plugin entry: ${normalizeRel(canonicalRoot, abs)}`;
      }
      if (stat.isSymbolicLink()) {
        return `Symlinks are forbidden inside plugin packages: ${normalizeRel(canonicalRoot, abs)}`;
      }
      if (stat.isDirectory()) {
        const err = walk(abs, depth + 1);
        if (err) return err;
        continue;
      }
      if (!stat.isFile()) {
        return `Unsupported special file inside plugin package: ${normalizeRel(canonicalRoot, abs)}`;
      }
      if (files.length >= MAX_PLUGIN_FILES) {
        return `Plugin exceeds maximum file count (${MAX_PLUGIN_FILES}).`;
      }
      if (stat.size > MAX_PLUGIN_FILE_BYTES) {
        return `Plugin file exceeds ${MAX_PLUGIN_FILE_BYTES} bytes: ${normalizeRel(canonicalRoot, abs)}`;
      }
      totalBytes += stat.size;
      if (totalBytes > MAX_PLUGIN_TOTAL_BYTES) {
        return `Plugin exceeds maximum total size (${MAX_PLUGIN_TOTAL_BYTES} bytes).`;
      }
      const real = realpathSync(abs);
      if (real !== canonicalRoot && !real.startsWith(canonicalRoot + sep)) {
        return `Plugin file escapes root boundary: ${normalizeRel(canonicalRoot, abs)}`;
      }
      files.push({relPath: normalizeRel(canonicalRoot, abs), absPath: abs, size: stat.size});
    }
    return undefined;
  };

  const err = walk(canonicalRoot, 0);
  if (err) return {files: [], error: err};
  files.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
  return {files};
}

/** Deterministic SHA-256 over the full sorted file tree and file contents of a plugin directory. */
export function computePluginDirectoryHash(pluginRoot: string): {hash?: string; error?: string} {
  const scanned = scanPluginFiles(pluginRoot);
  if (scanned.error) return {error: scanned.error};
  const hasher = createHash('sha256');
  for (const file of scanned.files) {
    hasher.update(file.relPath);
    hasher.update('\0');
    hasher.update(String(file.size));
    hasher.update('\0');
    hasher.update(readFileSync(file.absPath));
    hasher.update('\n');
  }
  return {hash: hasher.digest('hex')};
}

function parseHooksObject(raw: unknown, pluginId: string, pluginRoot: string, diagnostics: string[]): ConfiguredHook[] {
  const source = isPlainObject(raw) && isPlainObject(raw.hooks) ? raw.hooks : raw;
  if (!isPlainObject(source)) {
    diagnostics.push('Plugin hooks definition must be an object.');
    return [];
  }
  const hooks: ConfiguredHook[] = [];
  for (const [eventName, entries] of Object.entries(source)) {
    if (eventName === '$schema' && typeof entries === 'string') continue;
    const event = normalizeHookEventName(eventName);
    if (!event) {
      diagnostics.push(`Unsupported plugin hook event "${eventName}" ignored.`);
      continue;
    }
    if (!Array.isArray(entries)) {
      diagnostics.push(`Plugin hook event "${eventName}" must be an array.`);
      continue;
    }
    for (const rawMatcherEntry of entries) {
      const matcherEntry = normalizeHookMatcherEntry(rawMatcherEntry);
      if (!matcherEntry) {
        diagnostics.push(`Invalid hook matcher entry in "${eventName}" ignored.`);
        continue;
      }
      const matcher =
        typeof matcherEntry.matcher === 'string' && matcherEntry.matcher.trim().length > 0
          ? matcherEntry.matcher.trim().slice(0, 128)
          : undefined;
      for (const hookDef of matcherEntry.hooks) {
        if (hooks.length >= MAX_PLUGIN_HOOKS) {
          diagnostics.push(`Plugin hooks truncated at ${MAX_PLUGIN_HOOKS} entries.`);
          return hooks;
        }
        const parsed = parseHookHandlerDefinition(
          hookDef,
          {
            event,
            scope: 'plugin',
            pluginId,
            pluginRoot,
            matcher,
            maxCommandChars: MAX_HOOK_COMMAND_CHARS,
            timeoutMode: 'clamp',
            labelPrefix: `Plugin hook "${eventName}"`,
            transformString: value => expandPluginRoot(value, pluginRoot),
          },
          diagnostics,
        );
        if (!parsed) continue;
        hooks.push(parsed.configured);
      }
    }
  }
  return hooks;
}

function parseRawMcpServers(raw: unknown, pluginRoot: string, diagnostics: string[]): Record<string, unknown> {
  const source = isPlainObject(raw) && isPlainObject(raw.mcpServers) ? raw.mcpServers : raw;
  if (!isPlainObject(source)) {
    diagnostics.push('Plugin mcpServers definition must be an object.');
    return {};
  }
  const out: Record<string, unknown> = {};
  let count = 0;
  for (const [serverName, spec] of Object.entries(source)) {
    if (count >= MAX_PLUGIN_MCP_SERVERS) {
      diagnostics.push(`Plugin mcpServers truncated at ${MAX_PLUGIN_MCP_SERVERS} servers.`);
      break;
    }
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(serverName) || ['__proto__', 'prototype', 'constructor'].includes(serverName)) {
      diagnostics.push(`Invalid plugin MCP server name "${serverName}" ignored.`);
      continue;
    }
    if (!isPlainObject(spec)) {
      diagnostics.push(`Invalid MCP server definition "${serverName}" ignored.`);
      continue;
    }
    out[serverName] = expandPluginRootDeep(spec, pluginRoot);
    count++;
  }
  return out;
}

function summarizeMcpGrant(serverName: string, spec: unknown): string {
  if (!isPlainObject(spec)) return `MCP server "${serverName}"`;
  if (typeof spec.url === 'string' && spec.url.trim()) {
    return `MCP HTTP server "${serverName}" -> ${spec.url.trim().slice(0, 120)}`;
  }
  if (typeof spec.command === 'string' && spec.command.trim()) {
    const args = Array.isArray(spec.args)
      ? spec.args
          .filter((a): a is string => typeof a === 'string')
          .slice(0, 4)
          .join(' ')
      : '';
    return `MCP stdio server "${serverName}" -> ${spec.command.trim()}${args ? ` ${args}` : ''}`.slice(0, 160);
  }
  return `MCP server "${serverName}"`;
}

function countSkillsInDir(dir: string): number {
  let count = 0;
  const walk = (current: string, depth: number): void => {
    if (depth > 6 || !existsSync(current)) return;
    try {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink() || !stat.isDirectory()) return;
      if (existsSync(join(current, 'SKILL.md'))) {
        count++;
        return;
      }
      for (const item of readdirSync(current, {withFileTypes: true})) {
        if (item.isDirectory() && !item.name.startsWith('.')) walk(join(current, item.name), depth + 1);
      }
    } catch {
      /* ignore */
    }
  };
  walk(dir, 0);
  return count;
}

function countMarkdownFiles(dir: string, maxDepth: number): number {
  let count = 0;
  const walk = (current: string, depth: number): void => {
    if (depth > maxDepth || !existsSync(current)) return;
    try {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink() || !stat.isDirectory()) return;
      for (const item of readdirSync(current, {withFileTypes: true})) {
        if (item.name.startsWith('.')) continue;
        const abs = join(current, item.name);
        if (item.isDirectory()) walk(abs, depth + 1);
        else if (item.isFile() && item.name.toLowerCase().endsWith('.md')) count++;
      }
    } catch {
      /* ignore */
    }
  };
  walk(dir, 0);
  return count;
}

function normalizePathList(
  raw: unknown,
  defaultRel: string,
  pluginRoot: string,
  diagnostics: string[],
  label: string,
): string[] {
  const candidates: string[] = [];
  if (raw === undefined) {
    const def = join(pluginRoot, defaultRel);
    if (existsSync(def) && !lstatSync(def).isSymbolicLink() && lstatSync(def).isDirectory()) {
      candidates.push(def);
    }
    return candidates;
  }
  const list = typeof raw === 'string' ? [raw] : Array.isArray(raw) ? raw : undefined;
  if (!list) {
    diagnostics.push(`Manifest field "${label}" must be a path string or string array.`);
    return candidates;
  }
  for (const item of list) {
    if (typeof item !== 'string') {
      diagnostics.push(`Invalid entry in manifest "${label}" ignored.`);
      continue;
    }
    const resolved = resolveSafePluginSubpath(pluginRoot, item.trim());
    if (!resolved) {
      diagnostics.push(`Unsafe path "${item}" in manifest "${label}" ignored.`);
      continue;
    }
    if (!existsSync(resolved)) {
      diagnostics.push(`Missing directory "${item}" in manifest "${label}".`);
      continue;
    }
    const stat = lstatSync(resolved);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      diagnostics.push(`Path "${item}" in manifest "${label}" must be a real directory.`);
      continue;
    }
    if (!candidates.includes(resolved)) candidates.push(resolved);
  }
  return candidates;
}

function sanitizeOneLine(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\r\n\x00-\x1f\x7f]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Validate and parse a plugin directory into normalized metadata, assets, hooks, MCP specs, and SHA-256 hash.
 * Supports Cosmew (`plugin.json`, `.cosmew-plugin/plugin.json`), Claude Code (`.claude-plugin/plugin.json`),
 * and Codex CLI (`.codex-plugin/plugin.json`, `.codex-plugin/plugin.toml`, `plugin.toml`).
 * Throws a safe diagnostic Error if the package violates security bounds or has an invalid manifest.
 */
export function parsePluginDirectory(pluginDir: string, expectedId?: string): ParsedPluginPackage {
  const canonicalRoot = realpathSync(pluginDir);
  const scanned = scanPluginFiles(canonicalRoot);
  if (scanned.error) throw new Error(scanned.error);

  const hasher = createHash('sha256');
  for (const file of scanned.files) {
    hasher.update(file.relPath);
    hasher.update('\0');
    hasher.update(String(file.size));
    hasher.update('\0');
    hasher.update(readFileSync(file.absPath));
    hasher.update('\n');
  }
  const contentHash = hasher.digest('hex');

  let manifestPath: string | undefined;
  let manifestFormat: PluginFormatKind = 'cosmew';
  let manifestParser: 'json' | 'toml' = 'json';
  for (const candidate of MANIFEST_CANDIDATES) {
    const abs = join(canonicalRoot, candidate.rel);
    if (existsSync(abs) && !lstatSync(abs).isSymbolicLink() && lstatSync(abs).isFile()) {
      manifestPath = abs;
      manifestFormat = candidate.format;
      manifestParser = candidate.parser;
      break;
    }
  }
  if (!manifestPath) {
    throw new Error(
      'Missing plugin manifest (expected plugin.json, plugin.toml, .cosmew-plugin/plugin.json, .claude-plugin/plugin.json, or .codex-plugin/plugin.{json,toml}).',
    );
  }

  let parsedRaw: unknown;
  try {
    const text = readFileSync(manifestPath, 'utf8');
    parsedRaw = manifestParser === 'toml' ? Bun.TOML.parse(text) : JSON.parse(text);
  } catch {
    throw new Error(`Plugin manifest is not valid ${manifestParser.toUpperCase()}.`);
  }
  if (!isPlainObject(parsedRaw)) {
    throw new Error(`Plugin manifest must be a ${manifestParser.toUpperCase()} object.`);
  }
  // Codex `plugin.toml` may wrap metadata fields inside `[plugin]`.
  const rawManifest: Record<string, unknown> = isPlainObject(parsedRaw.plugin)
    ? {...parsedRaw, ...parsedRaw.plugin}
    : parsedRaw;

  const name = typeof rawManifest.name === 'string' ? rawManifest.name.trim() : '';
  if (!PLUGIN_ID_PATTERN.test(name) || ['__proto__', 'prototype', 'constructor'].includes(name)) {
    throw new Error('Plugin manifest "name" must match /^[a-z0-9][a-z0-9._-]{0,63}$/.');
  }
  if (expectedId && name !== expectedId) {
    throw new Error(`Plugin manifest name "${name}" does not match installed directory "${expectedId}".`);
  }
  const version =
    typeof rawManifest.version === 'string' && rawManifest.version.trim().length > 0
      ? rawManifest.version.trim().slice(0, 64)
      : '0.0.0';
  const description = sanitizeOneLine(rawManifest.description, 500);
  const author =
    typeof rawManifest.author === 'string'
      ? sanitizeOneLine(rawManifest.author, 120) || undefined
      : isPlainObject(rawManifest.author) && typeof rawManifest.author.name === 'string'
        ? sanitizeOneLine(rawManifest.author.name, 120) || undefined
        : undefined;

  const diagnostics: string[] = [];
  // Codex manifests may use boolean capability toggles (e.g., `skills = true`); treat booleans as default discovery.
  const skillsField = typeof rawManifest.skills === 'boolean' ? undefined : rawManifest.skills;
  const commandsField = typeof rawManifest.commands === 'boolean' ? undefined : rawManifest.commands;
  const agentsField = typeof rawManifest.agents === 'boolean' ? undefined : rawManifest.agents;
  const skillDirs = normalizePathList(skillsField, 'skills', canonicalRoot, diagnostics, 'skills');
  const commandDirs = normalizePathList(commandsField, 'commands', canonicalRoot, diagnostics, 'commands');
  const agentDirs = normalizePathList(agentsField, 'agents', canonicalRoot, diagnostics, 'agents');

  let hooks: ConfiguredHook[] = [];
  const rawHooksField = typeof rawManifest.hooks === 'boolean' ? undefined : rawManifest.hooks;
  if (typeof rawHooksField === 'string') {
    const hooksPath = resolveSafePluginSubpath(canonicalRoot, rawHooksField.trim());
    if (
      !hooksPath ||
      !existsSync(hooksPath) ||
      lstatSync(hooksPath).isSymbolicLink() ||
      !lstatSync(hooksPath).isFile()
    ) {
      diagnostics.push(`Plugin hooks file "${rawHooksField}" is missing or unsafe.`);
    } else {
      try {
        hooks = parseHooksObject(JSON.parse(readFileSync(hooksPath, 'utf8')), name, canonicalRoot, diagnostics);
      } catch {
        diagnostics.push(`Plugin hooks file "${rawHooksField}" is not valid JSON.`);
      }
    }
  } else if (rawHooksField !== undefined) {
    hooks = parseHooksObject(rawHooksField, name, canonicalRoot, diagnostics);
  } else {
    for (const candidate of [join('hooks', 'hooks.json'), join('.codex-plugin', 'hooks.json'), 'hooks.json']) {
      const abs = join(canonicalRoot, candidate);
      if (existsSync(abs) && !lstatSync(abs).isSymbolicLink() && lstatSync(abs).isFile()) {
        try {
          hooks = parseHooksObject(JSON.parse(readFileSync(abs, 'utf8')), name, canonicalRoot, diagnostics);
        } catch {
          diagnostics.push(`Plugin ${candidate} is not valid JSON.`);
        }
        break;
      }
    }
  }

  let rawMcpServers: Record<string, unknown> = {};
  const rawMcpField = rawManifest.mcpServers ?? rawManifest.mcp_servers;
  if (typeof rawMcpField === 'string') {
    const mcpPath = resolveSafePluginSubpath(canonicalRoot, rawMcpField.trim());
    if (!mcpPath || !existsSync(mcpPath) || lstatSync(mcpPath).isSymbolicLink() || !lstatSync(mcpPath).isFile()) {
      diagnostics.push(`Plugin MCP file "${rawMcpField}" is missing or unsafe.`);
    } else {
      try {
        rawMcpServers = parseRawMcpServers(JSON.parse(readFileSync(mcpPath, 'utf8')), canonicalRoot, diagnostics);
      } catch {
        diagnostics.push(`Plugin MCP file "${rawMcpField}" is not valid JSON.`);
      }
    }
  } else if (rawMcpField !== undefined && typeof rawMcpField !== 'boolean') {
    rawMcpServers = parseRawMcpServers(rawMcpField, canonicalRoot, diagnostics);
  } else {
    for (const candidate of ['.mcp.json', 'mcp.json', join('.codex', 'mcp.json')]) {
      const abs = join(canonicalRoot, candidate);
      if (existsSync(abs) && !lstatSync(abs).isSymbolicLink() && lstatSync(abs).isFile()) {
        try {
          rawMcpServers = parseRawMcpServers(JSON.parse(readFileSync(abs, 'utf8')), canonicalRoot, diagnostics);
        } catch {
          diagnostics.push(`Plugin ${candidate} is not valid JSON.`);
        }
        break;
      }
    }
  }

  const grants: PluginGrantSummary[] = [
    ...hooks.map(hook => {
      const flags = describeHookFlags(hook);
      const flagSuffix = flags.length ? ` [${flags.join(', ')}]` : '';
      const preview = hook.command.length > 160 ? hook.command.slice(0, 157) + '...' : hook.command;
      return {
        kind: 'hook' as const,
        summary: `${hook.event}${hook.matcher ? `(${hook.matcher})` : ''}${flagSuffix}: ${preview}`,
      };
    }),
    ...Object.entries(rawMcpServers).map(([serverName, spec]) => ({
      kind: 'mcp' as const,
      summary: summarizeMcpGrant(serverName, spec),
    })),
  ];

  const counts: PluginAssetCounts = {
    skills: skillDirs.reduce((sum, dir) => sum + countSkillsInDir(dir), 0),
    commands: commandDirs.reduce((sum, dir) => sum + countMarkdownFiles(dir, 4), 0),
    agents: agentDirs.reduce((sum, dir) => sum + countMarkdownFiles(dir, 1), 0),
    hooks: hooks.length,
    mcpServers: Object.keys(rawMcpServers).length,
  };

  const manifest: PluginManifest = {
    name,
    version,
    description,
    format: manifestFormat,
    ...(author ? {author} : {}),
  };

  return {
    manifest,
    format: manifestFormat,
    contentHash,
    skillDirs,
    commandDirs,
    agentDirs,
    hooks,
    rawMcpServers,
    grants,
    counts,
    diagnostics,
  };
}

function normalizeMarketplaceSubpath(raw: string, pluginRootPrefix?: string): string | undefined {
  let trimmed = raw.trim().replace(/\\/g, '/');
  if (!trimmed || trimmed.includes('\0') || trimmed.startsWith('/')) return undefined;
  if (pluginRootPrefix && !trimmed.startsWith('./') && !trimmed.startsWith('../')) {
    trimmed = `${pluginRootPrefix.replace(/\/+$/, '')}/${trimmed}`;
  }
  const parts: string[] = [];
  for (const seg of trimmed.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') return undefined;
    parts.push(seg);
  }
  return parts.length ? parts.join('/') : '.';
}

function normalizeGithubRepoSpec(rawRepo: string): string | undefined {
  const cleaned = rawRepo.trim().replace(/\.git$/i, '');
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(cleaned)) return undefined;
  if (cleaned.includes('..')) return undefined;
  return `https://github.com/${cleaned}.git`;
}

function normalizeMarketplaceGitUrl(rawUrl: string): string | undefined {
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('https://')) return trimmed;
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(trimmed)) return normalizeGithubRepoSpec(trimmed);
  return undefined;
}

/**
 * Parses a plugin marketplace repository directory supporting Cosmew (`.cosmew-plugin/marketplace.json`),
 * Claude Code (`.claude-plugin/marketplace.json`), and OpenAI Codex (`.agents/plugins/marketplace.json`).
 */
export function parseMarketplaceDirectory(repoDir: string): ParsedMarketplaceCatalog {
  const rootStat = lstatSync(repoDir);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error('Marketplace directory must be a real directory, not a symlink.');
  }
  const canonicalRoot = realpathSync(repoDir);
  let manifestAbs: string | undefined;
  let manifestRel = '';
  let format: 'cosmew' | 'claude' | 'codex' = 'cosmew';
  for (const candidate of MARKETPLACE_CANDIDATES) {
    const abs = join(canonicalRoot, candidate.rel);
    if (existsSync(abs) && !lstatSync(abs).isSymbolicLink() && lstatSync(abs).isFile()) {
      manifestAbs = abs;
      manifestRel = candidate.rel.split(sep).join('/');
      format = candidate.format;
      break;
    }
  }
  if (!manifestAbs) {
    throw new Error(
      'Missing marketplace manifest (expected .claude-plugin/marketplace.json, .agents/plugins/marketplace.json, or .cosmew-plugin/marketplace.json).',
    );
  }
  const stat = lstatSync(manifestAbs);
  if (stat.size > MAX_MARKETPLACE_MANIFEST_BYTES) {
    throw new Error(`Marketplace manifest exceeds ${MAX_MARKETPLACE_MANIFEST_BYTES} bytes.`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifestAbs, 'utf8'));
  } catch {
    throw new Error(`Marketplace manifest "${manifestRel}" is not valid JSON.`);
  }
  if (!isPlainObject(parsed)) {
    throw new Error(`Marketplace manifest "${manifestRel}" must be a JSON object.`);
  }
  const metadata = isPlainObject(parsed.metadata) ? parsed.metadata : undefined;
  const rawName = typeof parsed.name === 'string' ? parsed.name.trim().toLowerCase() : '';
  if (!PLUGIN_ID_PATTERN.test(rawName) || ['__proto__', 'prototype', 'constructor'].includes(rawName)) {
    throw new Error('Marketplace manifest "name" must match /^[a-z0-9][a-z0-9._-]{0,63}$/.');
  }
  const description = sanitizeOneLine(parsed.description ?? metadata?.description ?? '', 500);
  const diagnostics: string[] = [];

  let pluginRootPrefix: string | undefined;
  if (typeof metadata?.pluginRoot === 'string' && metadata.pluginRoot.trim()) {
    const normalizedRoot = normalizeMarketplaceSubpath(metadata.pluginRoot);
    if (!normalizedRoot) diagnostics.push(`Unsafe marketplace pluginRoot "${metadata.pluginRoot}" ignored.`);
    else if (normalizedRoot !== '.') pluginRootPrefix = normalizedRoot;
  }

  if (!Array.isArray(parsed.plugins)) {
    throw new Error(`Marketplace manifest "${manifestRel}" must define a "plugins" array.`);
  }

  const plugins: ParsedMarketplacePluginEntry[] = [];
  const seenNames = new Set<string>();
  const rawEntries = parsed.plugins.slice(0, MAX_MARKETPLACE_PLUGINS);
  if (parsed.plugins.length > MAX_MARKETPLACE_PLUGINS) {
    diagnostics.push(`Marketplace plugins truncated at ${MAX_MARKETPLACE_PLUGINS} entries.`);
  }
  for (const rawEntry of rawEntries) {
    if (!isPlainObject(rawEntry)) {
      diagnostics.push('Ignored non-object marketplace plugin entry.');
      continue;
    }
    const entryName = typeof rawEntry.name === 'string' ? rawEntry.name.trim() : '';
    if (!PLUGIN_ID_PATTERN.test(entryName) || seenNames.has(entryName)) {
      diagnostics.push(`Ignored invalid or duplicate marketplace plugin entry "${entryName}".`);
      continue;
    }
    const entryDescription = sanitizeOneLine(rawEntry.description ?? '', 300);
    const entryVersion = typeof rawEntry.version === 'string' ? rawEntry.version.trim().slice(0, 64) : undefined;
    const entryCategory = typeof rawEntry.category === 'string' ? rawEntry.category.trim().slice(0, 64) : undefined;
    const rawSource = rawEntry.source;
    let source: MarketplacePluginSourceSpec | undefined;
    let sourceSummary = '';

    if (typeof rawSource === 'string') {
      const trimmed = rawSource.trim();
      if (trimmed.startsWith('https://')) {
        source = {kind: 'git-url', url: trimmed};
        sourceSummary = trimmed;
      } else {
        const subpath = normalizeMarketplaceSubpath(trimmed, pluginRootPrefix);
        if (!subpath) {
          diagnostics.push(`Ignored marketplace entry "${entryName}" with unsafe relative path "${trimmed}".`);
          continue;
        }
        source = {kind: 'local-subdir', subpath};
        sourceSummary = `./${subpath === '.' ? '' : subpath}`;
      }
    } else if (isPlainObject(rawSource)) {
      const kind =
        typeof rawSource.source === 'string'
          ? rawSource.source.trim().toLowerCase()
          : typeof rawSource.type === 'string'
            ? rawSource.type.trim().toLowerCase()
            : '';
      const rawRef = typeof rawSource.ref === 'string' && rawSource.ref.trim() ? rawSource.ref.trim() : undefined;
      const rawSha =
        typeof rawSource.sha === 'string' && /^[0-9a-f]{40}$/i.test(rawSource.sha.trim())
          ? rawSource.sha.trim().toLowerCase()
          : undefined;
      if (kind === 'local' || (!kind && typeof rawSource.path === 'string' && !rawSource.url && !rawSource.repo)) {
        const pathStr = typeof rawSource.path === 'string' ? rawSource.path : '';
        const subpath = normalizeMarketplaceSubpath(pathStr, pluginRootPrefix);
        if (!subpath) {
          diagnostics.push(`Ignored marketplace entry "${entryName}" with unsafe local path.`);
          continue;
        }
        source = {kind: 'local-subdir', subpath};
        sourceSummary = `./${subpath === '.' ? '' : subpath}`;
      } else if (kind === 'git-subdir') {
        const pathStr = typeof rawSource.path === 'string' ? rawSource.path : '';
        const subpath = normalizeMarketplaceSubpath(pathStr);
        if (!subpath) {
          diagnostics.push(`Ignored marketplace entry "${entryName}" with unsafe git-subdir path.`);
          continue;
        }
        let url: string | undefined;
        if (typeof rawSource.url === 'string' && rawSource.url.trim()) {
          url = normalizeMarketplaceGitUrl(rawSource.url);
          if (!url) {
            diagnostics.push(`Ignored marketplace entry "${entryName}" with unsupported git-subdir url.`);
            continue;
          }
        }
        source = {
          kind: 'git-subdir',
          ...(url ? {url} : {}),
          subpath,
          ...(rawRef ? {ref: rawRef} : {}),
          ...(rawSha ? {sha: rawSha} : {}),
        };
        sourceSummary = url ? `${url}#${subpath}` : `./${subpath}`;
      } else if (kind === 'github') {
        const url = typeof rawSource.repo === 'string' ? normalizeGithubRepoSpec(rawSource.repo) : undefined;
        if (!url) {
          diagnostics.push(`Ignored marketplace entry "${entryName}" with invalid github repo.`);
          continue;
        }
        const subpath = typeof rawSource.path === 'string' ? normalizeMarketplaceSubpath(rawSource.path) : undefined;
        if (typeof rawSource.path === 'string' && !subpath) {
          diagnostics.push(`Ignored marketplace entry "${entryName}" with unsafe github subpath.`);
          continue;
        }
        source = {
          kind: 'git-url',
          url,
          ...(subpath ? {subpath} : {}),
          ...(rawRef ? {ref: rawRef} : {}),
          ...(rawSha ? {sha: rawSha} : {}),
        };
        sourceSummary = `${rawSource.repo}${subpath ? `/${subpath}` : ''}`;
      } else if (kind === 'url' || kind === 'git') {
        const url = typeof rawSource.url === 'string' ? normalizeMarketplaceGitUrl(rawSource.url) : undefined;
        if (!url) {
          diagnostics.push(`Ignored marketplace entry "${entryName}" with invalid git URL.`);
          continue;
        }
        const subpath = typeof rawSource.path === 'string' ? normalizeMarketplaceSubpath(rawSource.path) : undefined;
        if (typeof rawSource.path === 'string' && !subpath) {
          diagnostics.push(`Ignored marketplace entry "${entryName}" with unsafe subpath.`);
          continue;
        }
        source = {
          kind: 'git-url',
          url,
          ...(subpath ? {subpath} : {}),
          ...(rawRef ? {ref: rawRef} : {}),
          ...(rawSha ? {sha: rawSha} : {}),
        };
        sourceSummary = `${url}${subpath ? `#${subpath}` : ''}`;
      } else {
        diagnostics.push(`Ignored marketplace entry "${entryName}" with unsupported source kind "${kind}".`);
        continue;
      }
    } else {
      diagnostics.push(`Ignored marketplace entry "${entryName}" without a valid source.`);
      continue;
    }

    seenNames.add(entryName);
    plugins.push({
      name: entryName,
      ...(entryVersion ? {version: entryVersion} : {}),
      description: entryDescription,
      ...(entryCategory ? {category: entryCategory} : {}),
      source,
      sourceSummary,
    });
  }

  return {
    name: rawName,
    description,
    format,
    manifestRelPath: manifestRel,
    plugins,
    diagnostics,
  };
}

/**
 * Safely copy a validated local plugin directory into a destination directory using atomic staging.
 * Rejects symlinks, forbidden directories, and size/file-count limit violations before touching destination.
 */
export function copyPluginDirectorySafe(sourceDir: string, destinationDir: string): ParsedPluginPackage {
  const parsed = parsePluginDirectory(sourceDir);
  const canonicalSource = realpathSync(sourceDir);
  const scanned = scanPluginFiles(canonicalSource);
  if (scanned.error) throw new Error(scanned.error);

  const parent = dirname(destinationDir);
  mkdirSync(parent, {recursive: true, mode: 0o700});
  const stagingDir = `${destinationDir}.staging-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  mkdirSync(stagingDir, {recursive: true, mode: 0o700});
  try {
    for (const file of scanned.files) {
      const destFile = join(stagingDir, file.relPath);
      mkdirSync(dirname(destFile), {recursive: true, mode: 0o700});
      copyFileSync(file.absPath, destFile);
    }
    if (existsSync(destinationDir)) {
      rmSync(destinationDir, {recursive: true, force: true});
    }
    renameSync(stagingDir, destinationDir);
    return parsePluginDirectory(destinationDir, parsed.manifest.name);
  } catch (error) {
    rmSync(stagingDir, {recursive: true, force: true});
    throw error;
  }
}
