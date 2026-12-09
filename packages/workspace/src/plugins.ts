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
  writeFileSync,
} from 'node:fs';
import {basename, dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';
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

export const MAX_PLUGIN_FILE_BYTES = 16 * 1024 * 1024;
export const MAX_PLUGIN_TOTAL_BYTES = 64 * 1024 * 1024;
export const MAX_PLUGIN_FILES = 1500;
export const MAX_INSTALLED_PLUGINS = 64;
export const MAX_MARKETPLACE_MANIFEST_BYTES = 4 * 1024 * 1024;
export const MAX_MARKETPLACE_PLUGINS = 2048;

const MAX_HOOK_COMMAND_CHARS = 2048;
const MAX_PLUGIN_HOOKS = 64;
const MAX_PLUGIN_MCP_SERVERS = 32;
const MAX_PLUGIN_LSP_SERVERS = 16;
const MAX_PLUGIN_TAGS = 16;
const MAX_PLUGIN_TAG_CHARS = 40;
const MAX_OVERLAY_SKILL_PATHS = 32;

const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const NPM_PACKAGE_NAME_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const NPM_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const LSP_SERVER_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const MANIFEST_CANDIDATES: ReadonlyArray<{rel: string; format: PluginFormatKind; parser: 'json' | 'toml'}> = [
  {rel: join('.cosmew-plugin', 'plugin.json'), format: 'cosmew', parser: 'json'},
  {rel: join('.claude-plugin', 'plugin.json'), format: 'claude', parser: 'json'},
  {rel: join('.codex-plugin', 'plugin.json'), format: 'codex-json', parser: 'json'},
  {rel: join('.codex-plugin', 'plugin.toml'), format: 'codex-toml', parser: 'toml'},
  {rel: join('.cursor-plugin', 'plugin.json'), format: 'cursor', parser: 'json'},
  {rel: join('.gemini-plugin', 'plugin.json'), format: 'gemini', parser: 'json'},
  {rel: 'plugin.json', format: 'cosmew', parser: 'json'},
  {rel: 'plugin.toml', format: 'codex-toml', parser: 'toml'},
];

const MARKETPLACE_CANDIDATES: ReadonlyArray<{rel: string; format: 'cosmew' | 'claude' | 'codex'}> = [
  {rel: join('.cosmew-plugin', 'marketplace.json'), format: 'cosmew'},
  {rel: join('.claude-plugin', 'marketplace.json'), format: 'claude'},
  {rel: join('.agents', 'plugins', 'marketplace.json'), format: 'codex'},
  {rel: 'marketplace.json', format: 'cosmew'},
];

const HOOKS_FILE_CANDIDATES = [join('hooks', 'hooks.json'), join('.codex-plugin', 'hooks.json'), 'hooks.json'] as const;
const MCP_FILE_CANDIDATES = ['.mcp.json', 'mcp.json', join('.codex', 'mcp.json')] as const;
const LSP_FILE_CANDIDATES = ['.lsp.json', 'lsp.json'] as const;
const INFERRED_ASSET_DIRS = ['skills', 'commands', 'agents'] as const;
const INFERRED_ASSET_FILES = [
  join('hooks', 'hooks.json'),
  'hooks.json',
  '.mcp.json',
  'mcp.json',
  '.lsp.json',
  'lsp.json',
] as const;

export type MarketplacePluginSourceSpec =
  | {kind: 'local-subdir'; subpath: string}
  | {kind: 'git-subdir'; url?: string; subpath: string; ref?: string; sha?: string}
  | {kind: 'git-url'; url: string; ref?: string; subpath?: string; sha?: string}
  | {kind: 'npm'; packageName: string; version?: string};

export interface MarketplacePluginOverlay {
  skills?: string[];
  hooks?: unknown;
  mcpServers?: Record<string, unknown>;
  lspServers?: Record<string, unknown>;
}

export interface ParsedMarketplacePluginEntry {
  name: string;
  displayName?: string;
  version?: string;
  description: string;
  author?: string;
  homepage?: string;
  category?: string;
  tags?: string[];
  strict?: boolean;
  provides?: string[];
  overlay?: MarketplacePluginOverlay;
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
  rawLspServers: Record<string, unknown>;
  lspServerNames: string[];
  grants: PluginGrantSummary[];
  counts: PluginAssetCounts;
  diagnostics: string[];
}

export interface ParsePluginDirectoryOptions {
  rejectAllSymlinks?: boolean;
}

export interface PluginOverlayManifest {
  name: string;
  version?: string;
  description?: string;
  author?: string;
  homepage?: string;
  tags?: string[];
  strict?: boolean;
  skills?: string[];
  hooks?: unknown;
  mcpServers?: Record<string, unknown>;
  lspServers?: Record<string, unknown>;
}

export interface CopyPluginDirectoryOptions {
  expectedId?: string;
  overlayManifest?: PluginOverlayManifest;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeRel(root: string, target: string): string {
  return relative(root, target).split(sep).join('/');
}

function isInsideRoot(canonicalRoot: string, candidate: string): boolean {
  return candidate === canonicalRoot || candidate.startsWith(canonicalRoot + sep);
}

function isValidPluginId(value: string): boolean {
  return PLUGIN_ID_PATTERN.test(value) && !FORBIDDEN_KEYS.has(value);
}

/** Resolves a safe relative subpath inside a plugin/repository root without allowing escape or symlinks. */
export function resolveSafePluginSubpath(rootDir: string, rawPath: string): string | undefined {
  if (!rawPath || typeof rawPath !== 'string' || rawPath.includes('\0') || isAbsolute(rawPath)) return undefined;
  const canonicalRoot = realpathSync(rootDir);
  const candidate = resolve(canonicalRoot, rawPath);
  if (!isInsideRoot(canonicalRoot, candidate)) return undefined;
  return candidate;
}

function expandPluginRoot(value: string, pluginRoot: string): string {
  return value
    .replaceAll('${COSMEW_PLUGIN_ROOT}', pluginRoot)
    .replaceAll('${CLAUDE_PLUGIN_ROOT}', pluginRoot)
    .replaceAll('${CODEX_PLUGIN_ROOT}', pluginRoot)
    .replaceAll('${CURSOR_PLUGIN_ROOT}', pluginRoot)
    .replaceAll('${GEMINI_PLUGIN_ROOT}', pluginRoot)
    .replaceAll('${PLUGIN_ROOT}', pluginRoot);
}

function expandPluginRootDeep(value: unknown, pluginRoot: string, depth = 0): unknown {
  if (depth > 8) return value;
  if (typeof value === 'string') return expandPluginRoot(value, pluginRoot);
  if (Array.isArray(value)) return value.map(item => expandPluginRootDeep(item, pluginRoot, depth + 1));
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(key)) continue;
      out[key] = expandPluginRootDeep(item, pluginRoot, depth + 1);
    }
    return out;
  }
  return value;
}

function clonePlainData(value: unknown, depth = 0): unknown {
  if (depth > 8) return undefined;
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(item => clonePlainData(item, depth + 1)).filter(item => item !== undefined);
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(key)) continue;
      const cloned = clonePlainData(item, depth + 1);
      if (cloned !== undefined) out[key] = cloned;
    }
    return out;
  }
  return undefined;
}

interface ScannedFile {
  relPath: string;
  absPath: string;
  realPath: string;
  size: number;
}

function scanPluginFiles(
  pluginRoot: string,
  options?: {rejectAllSymlinks?: boolean},
): {files: ScannedFile[]; error?: string} {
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
  const rejectAllSymlinks = options?.rejectAllSymlinks === true;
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
      if (entry.name === '.DS_Store' || entry.name === '.git') continue;
      if (entry.name === 'node_modules') {
        return `Forbidden directory inside plugin package: ${entry.name}`;
      }
      const abs = join(dir, entry.name);
      const rel = normalizeRel(canonicalRoot, abs);
      let stat;
      try {
        stat = lstatSync(abs);
      } catch {
        return `Unable to inspect plugin entry: ${rel}`;
      }
      if (stat.isSymbolicLink()) {
        if (rejectAllSymlinks) {
          return `Symlinks are forbidden inside plugin packages: ${rel}`;
        }
        let real: string;
        let statTarget: ReturnType<typeof lstatSync>;
        try {
          real = realpathSync(abs);
          statTarget = lstatSync(real);
        } catch {
          return `Symlinks are forbidden (escaping plugin root or non-file symlink): ${rel}`;
        }
        if (!isInsideRoot(canonicalRoot, real) || !statTarget.isFile()) {
          return `Symlinks are forbidden (escaping plugin root or non-file symlink): ${rel}`;
        }
        const targetSegments = normalizeRel(canonicalRoot, real).split('/');
        if (targetSegments.includes('.git') || targetSegments.includes('node_modules')) {
          return `Symlinks are forbidden (escaping plugin root or non-file symlink): ${rel}`;
        }
        if (files.length >= MAX_PLUGIN_FILES) {
          return `Plugin exceeds maximum file count (${MAX_PLUGIN_FILES}).`;
        }
        if (statTarget.size > MAX_PLUGIN_FILE_BYTES) {
          return `Plugin file exceeds ${MAX_PLUGIN_FILE_BYTES} bytes: ${rel}`;
        }
        totalBytes += statTarget.size;
        if (totalBytes > MAX_PLUGIN_TOTAL_BYTES) {
          return `Plugin exceeds maximum total size (${MAX_PLUGIN_TOTAL_BYTES} bytes).`;
        }
        files.push({relPath: rel, absPath: abs, realPath: real, size: statTarget.size});
        continue;
      }
      if (stat.isDirectory()) {
        const err = walk(abs, depth + 1);
        if (err) return err;
        continue;
      }
      if (!stat.isFile()) {
        return `Unsupported special file inside plugin package: ${rel}`;
      }
      if (files.length >= MAX_PLUGIN_FILES) {
        return `Plugin exceeds maximum file count (${MAX_PLUGIN_FILES}).`;
      }
      if (stat.size > MAX_PLUGIN_FILE_BYTES) {
        return `Plugin file exceeds ${MAX_PLUGIN_FILE_BYTES} bytes: ${rel}`;
      }
      totalBytes += stat.size;
      if (totalBytes > MAX_PLUGIN_TOTAL_BYTES) {
        return `Plugin exceeds maximum total size (${MAX_PLUGIN_TOTAL_BYTES} bytes).`;
      }
      const real = realpathSync(abs);
      if (!isInsideRoot(canonicalRoot, real)) {
        return `Plugin file escapes root boundary: ${rel}`;
      }
      files.push({relPath: rel, absPath: abs, realPath: real, size: stat.size});
    }
    return undefined;
  };

  const err = walk(canonicalRoot, 0);
  if (err) return {files: [], error: err};
  files.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
  return {files};
}

function isRealEntry(abs: string, kind: 'file' | 'dir'): boolean {
  try {
    const stat = lstatSync(abs);
    return !stat.isSymbolicLink() && (kind === 'file' ? stat.isFile() : stat.isDirectory());
  } catch {
    return false;
  }
}

/**
 * Resolves a plugin file path to its canonical real path if it is a regular file (or an in-root
 * file symlink when `rejectAllSymlinks` is false) staying strictly inside `canonicalRoot`.
 */
function resolveSafePluginFile(canonicalRoot: string, abs: string, rejectAllSymlinks: boolean): string | undefined {
  try {
    const stat = lstatSync(abs);
    if (stat.isSymbolicLink()) {
      if (rejectAllSymlinks) return undefined;
      const real = realpathSync(abs);
      if (!isInsideRoot(canonicalRoot, real)) return undefined;
      const targetStat = lstatSync(real);
      if (!targetStat.isFile()) return undefined;
      const targetSegments = normalizeRel(canonicalRoot, real).split('/');
      if (targetSegments.includes('.git') || targetSegments.includes('node_modules')) return undefined;
      return real;
    }
    if (!stat.isFile()) return undefined;
    const real = realpathSync(abs);
    if (!isInsideRoot(canonicalRoot, real)) return undefined;
    return real;
  } catch {
    return undefined;
  }
}

/** Computes a deterministic SHA-256 digest over sorted scanned plugin files and contents. */
function hashScannedPluginFiles(files: readonly ScannedFile[]): string {
  const hasher = createHash('sha256');
  for (const file of files) {
    hasher.update(file.relPath);
    hasher.update('\0');
    hasher.update(String(file.size));
    hasher.update('\0');
    hasher.update(readFileSync(file.realPath));
    hasher.update('\n');
  }
  return hasher.digest('hex');
}

/** Deterministic SHA-256 over the full sorted file tree and file contents of a plugin directory. */
export function computePluginDirectoryHash(
  pluginRoot: string,
  options?: ParsePluginDirectoryOptions,
): {hash?: string; error?: string} {
  const scanned = scanPluginFiles(pluginRoot, options);
  if (scanned.error) return {error: scanned.error};
  return {hash: hashScannedPluginFiles(scanned.files)};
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
  const source =
    isPlainObject(raw) && isPlainObject(raw.mcpServers)
      ? raw.mcpServers
      : isPlainObject(raw) && isPlainObject(raw.mcp_servers)
        ? raw.mcp_servers
        : raw;
  if (!isPlainObject(source)) {
    diagnostics.push('Plugin mcpServers definition must be an object.');
    return {};
  }
  const out: Record<string, unknown> = {};
  let count = 0;
  for (const [serverName, spec] of Object.entries(source)) {
    if (serverName === '$schema' && typeof spec === 'string') continue;
    if (count >= MAX_PLUGIN_MCP_SERVERS) {
      diagnostics.push(`Plugin mcpServers truncated at ${MAX_PLUGIN_MCP_SERVERS} servers.`);
      break;
    }
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(serverName) || FORBIDDEN_KEYS.has(serverName)) {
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

function parseRawLspServers(raw: unknown, pluginRoot: string, diagnostics: string[]): Record<string, unknown> {
  const source =
    isPlainObject(raw) && isPlainObject(raw.lspServers)
      ? raw.lspServers
      : isPlainObject(raw) && isPlainObject(raw.lsp_servers)
        ? raw.lsp_servers
        : raw;
  if (!isPlainObject(source)) {
    diagnostics.push('Plugin lspServers definition must be an object.');
    return {};
  }
  const out: Record<string, unknown> = {};
  let count = 0;
  for (const [serverName, spec] of Object.entries(source)) {
    if (serverName === '$schema' && typeof spec === 'string') continue;
    if (count >= MAX_PLUGIN_LSP_SERVERS) {
      diagnostics.push(`Plugin lspServers truncated at ${MAX_PLUGIN_LSP_SERVERS} servers.`);
      break;
    }
    if (!LSP_SERVER_NAME_PATTERN.test(serverName) || FORBIDDEN_KEYS.has(serverName)) {
      diagnostics.push(`Invalid plugin LSP server name "${serverName}" ignored.`);
      continue;
    }
    if (!isPlainObject(spec)) {
      diagnostics.push(`Invalid LSP server definition "${serverName}" ignored.`);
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

function summarizeLspGrant(serverName: string, spec: unknown): string {
  if (!isPlainObject(spec)) return `LSP server "${serverName}"`;
  if (typeof spec.command === 'string' && spec.command.trim()) {
    const args = Array.isArray(spec.args)
      ? spec.args
          .filter((a): a is string => typeof a === 'string')
          .slice(0, 4)
          .join(' ')
      : '';
    return `LSP server "${serverName}" -> ${spec.command.trim()}${args ? ` ${args}` : ''}`.slice(0, 160);
  }
  return `LSP server "${serverName}"`;
}

function countSkillsInDir(pathOrDir: string, canonicalRoot: string, rejectAllSymlinks: boolean): number {
  if (pathOrDir.toLowerCase().endsWith('.md') && resolveSafePluginFile(canonicalRoot, pathOrDir, rejectAllSymlinks)) {
    return 1;
  }
  let count = 0;
  const walk = (current: string, depth: number): void => {
    if (depth > 6 || !existsSync(current)) return;
    try {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink() || !stat.isDirectory()) return;
      if (resolveSafePluginFile(canonicalRoot, join(current, 'SKILL.md'), rejectAllSymlinks)) {
        count++;
        return;
      }
      for (const item of readdirSync(current, {withFileTypes: true})) {
        if (!item.name.startsWith('.') && isRealEntry(join(current, item.name), 'dir')) {
          walk(join(current, item.name), depth + 1);
        }
      }
    } catch {
      /* ignore */
    }
  };
  walk(pathOrDir, 0);
  return count;
}

function countMarkdownFiles(
  pathOrDir: string,
  maxDepth: number,
  canonicalRoot: string,
  rejectAllSymlinks: boolean,
): number {
  if (pathOrDir.toLowerCase().endsWith('.md') && resolveSafePluginFile(canonicalRoot, pathOrDir, rejectAllSymlinks)) {
    return 1;
  }
  let count = 0;
  const walk = (current: string, depth: number): void => {
    if (depth > maxDepth || !existsSync(current)) return;
    try {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink() || !stat.isDirectory()) return;
      for (const item of readdirSync(current, {withFileTypes: true})) {
        if (item.name.startsWith('.')) continue;
        const abs = join(current, item.name);
        if (isRealEntry(abs, 'dir')) walk(abs, depth + 1);
        else if (
          item.name.toLowerCase().endsWith('.md') &&
          resolveSafePluginFile(canonicalRoot, abs, rejectAllSymlinks)
        ) {
          count++;
        }
      }
    } catch {
      /* ignore */
    }
  };
  walk(pathOrDir, 0);
  return count;
}

function normalizePathList(
  raw: unknown,
  defaultRel: string,
  pluginRoot: string,
  diagnostics: string[],
  label: string,
  rejectAllSymlinks: boolean,
): string[] {
  const candidates: string[] = [];
  if (raw === undefined || typeof raw === 'boolean') {
    const def = join(pluginRoot, defaultRel);
    if (isRealEntry(def, 'dir')) candidates.push(def);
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
      diagnostics.push(`Missing path "${item}" in manifest "${label}".`);
      continue;
    }
    const isDir = isRealEntry(resolved, 'dir');
    const isMdFile =
      !isDir &&
      resolved.toLowerCase().endsWith('.md') &&
      resolveSafePluginFile(pluginRoot, resolved, rejectAllSymlinks) !== undefined;
    if (!isDir && !isMdFile) {
      diagnostics.push(`Path "${item}" in manifest "${label}" must be a real directory or .md file.`);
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

function extractAuthor(raw: unknown): string | undefined {
  if (typeof raw === 'string') return sanitizeOneLine(raw, 120) || undefined;
  if (isPlainObject(raw) && typeof raw.name === 'string') return sanitizeOneLine(raw.name, 120) || undefined;
  return undefined;
}

function sanitizeHomepageUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = sanitizeOneLine(value, 500);
  if (!cleaned) return undefined;
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
    if (parsed.username || parsed.password) return undefined;
    return cleaned;
  } catch {
    return undefined;
  }
}

function sanitizeTags(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const cleaned = sanitizeOneLine(item, MAX_PLUGIN_TAG_CHARS);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= MAX_PLUGIN_TAGS) break;
  }
  return out.length > 0 ? out : undefined;
}

function findManifestCandidate(
  canonicalRoot: string,
  rejectAllSymlinks: boolean,
): {abs: string; real: string; format: PluginFormatKind; parser: 'json' | 'toml'} | undefined {
  for (const candidate of MANIFEST_CANDIDATES) {
    const abs = join(canonicalRoot, candidate.rel);
    const real = resolveSafePluginFile(canonicalRoot, abs, rejectAllSymlinks);
    if (real) {
      return {abs, real, format: candidate.format, parser: candidate.parser};
    }
  }
  return undefined;
}

function hasInferredPluginAssets(canonicalRoot: string, rejectAllSymlinks: boolean): boolean {
  for (const dir of INFERRED_ASSET_DIRS) {
    if (isRealEntry(join(canonicalRoot, dir), 'dir')) return true;
  }
  for (const file of INFERRED_ASSET_FILES) {
    if (resolveSafePluginFile(canonicalRoot, join(canonicalRoot, file), rejectAllSymlinks)) return true;
  }
  return false;
}

function normalizeInferredPluginName(raw: string): string | undefined {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/[-._]+$/, '')
    .slice(0, 64);
  if (!normalized || !isValidPluginId(normalized)) return undefined;
  return normalized;
}

function loadPluginJsonAsset<T>(
  root: string,
  rawField: unknown,
  label: string,
  candidates: readonly string[],
  fallback: T,
  diagnostics: string[],
  parse: (raw: unknown) => T,
  rejectAllSymlinks: boolean,
): T {
  if (typeof rawField === 'string') {
    const resolved = resolveSafePluginSubpath(root, rawField.trim());
    const real = resolved ? resolveSafePluginFile(root, resolved, rejectAllSymlinks) : undefined;
    if (!real) {
      diagnostics.push(`Plugin ${label} file "${rawField}" is missing or unsafe.`);
      return fallback;
    }
    try {
      return parse(JSON.parse(readFileSync(real, 'utf8')));
    } catch {
      diagnostics.push(`Plugin ${label} file "${rawField}" is not valid JSON.`);
      return fallback;
    }
  }
  if (rawField !== undefined && typeof rawField !== 'boolean') return parse(rawField);
  for (const candidate of candidates) {
    const abs = join(root, candidate);
    const real = resolveSafePluginFile(root, abs, rejectAllSymlinks);
    if (!real) continue;
    try {
      return parse(JSON.parse(readFileSync(real, 'utf8')));
    } catch {
      diagnostics.push(`Plugin ${candidate} is not valid JSON.`);
      return fallback;
    }
  }
  return fallback;
}

function parseManifestRawObject(realPath: string, parser: 'json' | 'toml'): Record<string, unknown> {
  let parsedRaw: unknown;
  try {
    const text = readFileSync(realPath, 'utf8');
    parsedRaw = parser === 'toml' ? Bun.TOML.parse(text) : JSON.parse(text);
  } catch {
    throw new Error(`Plugin manifest is not valid ${parser.toUpperCase()}.`);
  }
  if (!isPlainObject(parsedRaw)) {
    throw new Error(`Plugin manifest must be a ${parser.toUpperCase()} object.`);
  }
  // Codex `plugin.toml` may wrap metadata fields inside `[plugin]`.
  if (isPlainObject(parsedRaw.plugin)) {
    const {plugin: nested, ...rest} = parsedRaw;
    return {...rest, ...nested};
  }
  return parsedRaw;
}

/**
 * Validate and parse a plugin directory into normalized metadata, assets, hooks, MCP/LSP specs, and SHA-256 hash.
 * Supports Cosmew (`.cosmew-plugin/plugin.json`, `plugin.json`), Claude Code (`.claude-plugin/plugin.json`),
 * Codex CLI (`.codex-plugin/plugin.{json,toml}`, `plugin.toml`), Cursor (`.cursor-plugin/plugin.json`),
 * Gemini (`.gemini-plugin/plugin.json`), and inferred asset-only plugin layouts.
 * Throws a safe diagnostic Error if the package violates security bounds or has an invalid manifest.
 */
export function parsePluginDirectory(
  pluginDir: string,
  expectedId?: string,
  options?: ParsePluginDirectoryOptions,
): ParsedPluginPackage {
  const rejectAllSymlinks = options?.rejectAllSymlinks === true;
  const scanned = scanPluginFiles(pluginDir, options);
  if (scanned.error) throw new Error(scanned.error);
  const canonicalRoot = realpathSync(pluginDir);

  const contentHash = hashScannedPluginFiles(scanned.files);
  const diagnostics: string[] = [];

  const manifestCandidate = findManifestCandidate(canonicalRoot, rejectAllSymlinks);
  let manifestFormat: PluginFormatKind;
  let rawManifest: Record<string, unknown>;
  let name: string;

  if (manifestCandidate) {
    manifestFormat = manifestCandidate.format;
    rawManifest = parseManifestRawObject(manifestCandidate.real, manifestCandidate.parser);
    name = typeof rawManifest.name === 'string' ? rawManifest.name.trim() : '';
    if (!isValidPluginId(name)) {
      throw new Error('Plugin manifest "name" must match /^[a-z0-9][a-z0-9._-]{0,63}$/.');
    }
    if (expectedId && name !== expectedId) {
      throw new Error(`Plugin manifest name "${name}" does not match installed directory "${expectedId}".`);
    }
  } else {
    const inferredName = expectedId
      ? isValidPluginId(expectedId.trim())
        ? expectedId.trim()
        : undefined
      : normalizeInferredPluginName(basename(canonicalRoot));
    if (!hasInferredPluginAssets(canonicalRoot, rejectAllSymlinks) || !inferredName) {
      throw new Error(
        'Missing plugin manifest (expected .cosmew-plugin/plugin.json, .claude-plugin/plugin.json, .codex-plugin/plugin.{json,toml}, .cursor-plugin/plugin.json, .gemini-plugin/plugin.json, plugin.json, or plugin.toml).',
      );
    }
    manifestFormat = 'inferred';
    rawManifest = {};
    name = inferredName;
    diagnostics.push('No manifest file found; inferred plugin layout from directory assets.');
  }

  const version =
    typeof rawManifest.version === 'string' && rawManifest.version.trim().length > 0
      ? rawManifest.version.trim().slice(0, 64)
      : '0.0.0';
  const description = sanitizeOneLine(rawManifest.description, 500);
  const author = extractAuthor(rawManifest.author);
  const homepage = sanitizeHomepageUrl(rawManifest.homepage);
  const tags = sanitizeTags(rawManifest.tags ?? rawManifest.keywords);

  // Codex manifests may use boolean capability toggles (e.g., `skills = true`); treat booleans as default discovery.
  const skillDirs = normalizePathList(
    rawManifest.skills,
    'skills',
    canonicalRoot,
    diagnostics,
    'skills',
    rejectAllSymlinks,
  );
  const commandDirs = normalizePathList(
    rawManifest.commands,
    'commands',
    canonicalRoot,
    diagnostics,
    'commands',
    rejectAllSymlinks,
  );
  const agentDirs = normalizePathList(
    rawManifest.agents,
    'agents',
    canonicalRoot,
    diagnostics,
    'agents',
    rejectAllSymlinks,
  );

  const hooks = loadPluginJsonAsset<ConfiguredHook[]>(
    canonicalRoot,
    rawManifest.hooks,
    'hooks',
    HOOKS_FILE_CANDIDATES,
    [],
    diagnostics,
    raw => parseHooksObject(raw, name, canonicalRoot, diagnostics),
    rejectAllSymlinks,
  );

  const rawMcpServers = loadPluginJsonAsset<Record<string, unknown>>(
    canonicalRoot,
    rawManifest.mcpServers ?? rawManifest.mcp_servers,
    'MCP',
    MCP_FILE_CANDIDATES,
    {},
    diagnostics,
    raw => parseRawMcpServers(raw, canonicalRoot, diagnostics),
    rejectAllSymlinks,
  );

  const rawLspServers = loadPluginJsonAsset<Record<string, unknown>>(
    canonicalRoot,
    rawManifest.lspServers ?? rawManifest.lsp_servers,
    'LSP',
    LSP_FILE_CANDIDATES,
    {},
    diagnostics,
    raw => parseRawLspServers(raw, canonicalRoot, diagnostics),
    rejectAllSymlinks,
  );
  const lspServerNames = Object.keys(rawLspServers);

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
    ...Object.entries(rawLspServers).map(([serverName, spec]) => ({
      kind: 'lsp' as const,
      summary: summarizeLspGrant(serverName, spec),
    })),
  ];

  const counts: PluginAssetCounts = {
    skills: skillDirs.reduce((sum, entry) => sum + countSkillsInDir(entry, canonicalRoot, rejectAllSymlinks), 0),
    commands: commandDirs.reduce(
      (sum, entry) => sum + countMarkdownFiles(entry, 4, canonicalRoot, rejectAllSymlinks),
      0,
    ),
    agents: agentDirs.reduce((sum, entry) => sum + countMarkdownFiles(entry, 1, canonicalRoot, rejectAllSymlinks), 0),
    hooks: hooks.length,
    mcpServers: Object.keys(rawMcpServers).length,
    ...(lspServerNames.length > 0 ? {lspServers: lspServerNames.length} : {}),
  };

  const manifest: PluginManifest = {
    name,
    version,
    description,
    format: manifestFormat,
    ...(author ? {author} : {}),
    ...(homepage ? {homepage} : {}),
    ...(tags ? {tags} : {}),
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
    rawLspServers,
    lspServerNames,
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
  if (!trimmed || /[\x00-\x1f\x7f\s]/.test(trimmed)) return undefined;
  if (trimmed.startsWith('https://')) return trimmed;
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(trimmed)) return normalizeGithubRepoSpec(trimmed);
  return undefined;
}

function normalizeNpmPackageName(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 214) return undefined;
  if (/[\x00-\x1f\x7f\s]/.test(trimmed) || trimmed.includes('..')) return undefined;
  if (!NPM_PACKAGE_NAME_PATTERN.test(trimmed)) return undefined;
  return trimmed;
}

function normalizeNpmVersion(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || /[\x00-\x1f\x7f\s]/.test(trimmed) || trimmed.includes('..')) return undefined;
  if (!NPM_VERSION_PATTERN.test(trimmed)) return undefined;
  return trimmed;
}

function parseNpmSpecString(rawSpec: string): {packageName: string; version?: string} | undefined {
  const spec = rawSpec.trim();
  if (!spec) return undefined;
  let pkgRaw = spec;
  let verRaw: string | undefined;
  if (spec.startsWith('@')) {
    const slashIdx = spec.indexOf('/');
    const atIdx = slashIdx > 0 ? spec.indexOf('@', slashIdx + 1) : -1;
    if (atIdx > 0) {
      pkgRaw = spec.slice(0, atIdx);
      verRaw = spec.slice(atIdx + 1);
    }
  } else {
    const atIdx = spec.indexOf('@');
    if (atIdx > 0) {
      pkgRaw = spec.slice(0, atIdx);
      verRaw = spec.slice(atIdx + 1);
    }
  }
  const packageName = normalizeNpmPackageName(pkgRaw);
  if (!packageName) return undefined;
  if (verRaw !== undefined) {
    const version = normalizeNpmVersion(verRaw);
    if (!version) return undefined;
    return {packageName, version};
  }
  return {packageName};
}

function sanitizeRelativeOverlayPaths(raw: unknown): string[] | undefined {
  const list = typeof raw === 'string' ? [raw] : Array.isArray(raw) ? raw : undefined;
  if (!list) return undefined;
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const normalized = normalizeMarketplaceSubpath(item);
    if (!normalized) continue;
    const relPath = normalized === '.' ? '.' : `./${normalized}`;
    if (!out.includes(relPath)) out.push(relPath);
    if (out.length >= MAX_OVERLAY_SKILL_PATHS) break;
  }
  return out.length > 0 ? out : undefined;
}

function sanitizeOverlayServerMap(raw: unknown, maxServers: number): Record<string, unknown> | undefined {
  if (!isPlainObject(raw)) return undefined;
  const out: Record<string, unknown> = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    if (count >= maxServers) break;
    const cloned = clonePlainData(value);
    if (cloned !== undefined) {
      out[key] = cloned;
      count++;
    }
  }
  return count > 0 ? out : undefined;
}

function extractMarketplaceOverlay(rawEntry: Record<string, unknown>): MarketplacePluginOverlay | undefined {
  const skills = sanitizeRelativeOverlayPaths(rawEntry.skills);
  let hooks: unknown;
  if (typeof rawEntry.hooks === 'string') {
    const normalized = normalizeMarketplaceSubpath(rawEntry.hooks);
    if (normalized) hooks = normalized === '.' ? '.' : `./${normalized}`;
  } else if (isPlainObject(rawEntry.hooks)) {
    const cloned = clonePlainData(rawEntry.hooks);
    if (isPlainObject(cloned) && Object.keys(cloned).length > 0) hooks = cloned;
  }
  const mcpServers = sanitizeOverlayServerMap(rawEntry.mcpServers ?? rawEntry.mcp_servers, MAX_PLUGIN_MCP_SERVERS);
  const lspServers = sanitizeOverlayServerMap(rawEntry.lspServers ?? rawEntry.lsp_servers, MAX_PLUGIN_LSP_SERVERS);
  if (!skills && hooks === undefined && !mcpServers && !lspServers) return undefined;
  return {
    ...(skills ? {skills} : {}),
    ...(hooks !== undefined ? {hooks} : {}),
    ...(mcpServers ? {mcpServers} : {}),
    ...(lspServers ? {lspServers} : {}),
  };
}

function hasNonEmptyCapabilityField(raw: unknown): boolean {
  if (raw === true) return true;
  if (typeof raw === 'string') return raw.trim().length > 0;
  if (Array.isArray(raw)) return raw.length > 0;
  if (isPlainObject(raw)) return Object.keys(raw).length > 0;
  return false;
}

function inferMarketplaceProvides(
  rawEntry: Record<string, unknown>,
  entryName: string,
  entryCategory: string | undefined,
  source: MarketplacePluginSourceSpec,
  overlay: MarketplacePluginOverlay | undefined,
): string[] | undefined {
  const provides = new Set<string>();
  if (Array.isArray(rawEntry.provides)) {
    for (const item of rawEntry.provides) {
      if (typeof item !== 'string') continue;
      const cleaned = sanitizeOneLine(item, 32).toLowerCase();
      if (cleaned) provides.add(cleaned);
      if (provides.size >= 12) break;
    }
  }
  if (overlay?.mcpServers || hasNonEmptyCapabilityField(rawEntry.mcpServers ?? rawEntry.mcp_servers)) {
    provides.add('mcp');
  }
  if (overlay?.hooks !== undefined || hasNonEmptyCapabilityField(rawEntry.hooks)) {
    provides.add('hooks');
  }
  if (overlay?.lspServers || hasNonEmptyCapabilityField(rawEntry.lspServers ?? rawEntry.lsp_servers)) {
    provides.add('lsp');
  }
  if (overlay?.skills || hasNonEmptyCapabilityField(rawEntry.skills)) {
    provides.add('skills');
  }
  if (hasNonEmptyCapabilityField(rawEntry.commands)) {
    provides.add('commands');
  }
  if (hasNonEmptyCapabilityField(rawEntry.agents)) {
    provides.add('agents');
  }
  const subpath =
    source.kind === 'local-subdir' || source.kind === 'git-subdir'
      ? source.subpath
      : source.kind === 'git-url'
        ? source.subpath
        : undefined;
  if (subpath) {
    const segments = subpath.split('/');
    if (segments.includes('external_plugins')) {
      provides.add('mcp');
    }
  }
  if (entryCategory?.toLowerCase() === 'lsp' || entryName.endsWith('-lsp')) {
    provides.add('lsp');
  }
  return provides.size > 0 ? [...provides] : undefined;
}

/**
 * Pure parser for a decoded marketplace manifest JSON value (`marketplace.json`).
 * Usable both by `parseMarketplaceDirectory()` and direct HTTP catalog fetchers without cloning a repo.
 */
export function parseMarketplaceManifestJson(
  parsed: unknown,
  meta: {format: 'cosmew' | 'claude' | 'codex'; manifestRelPath: string},
): ParsedMarketplaceCatalog {
  const {format, manifestRelPath} = meta;
  if (!isPlainObject(parsed)) {
    throw new Error(`Marketplace manifest "${manifestRelPath}" must be a JSON object.`);
  }
  const metadata = isPlainObject(parsed.metadata) ? parsed.metadata : undefined;
  const rawName = typeof parsed.name === 'string' ? parsed.name.trim().toLowerCase() : '';
  if (!isValidPluginId(rawName)) {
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
    throw new Error(`Marketplace manifest "${manifestRelPath}" must define a "plugins" array.`);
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
    if (!isValidPluginId(entryName) || seenNames.has(entryName)) {
      diagnostics.push(`Ignored invalid or duplicate marketplace plugin entry "${entryName}".`);
      continue;
    }
    const rawInterface = isPlainObject(rawEntry.interface) ? rawEntry.interface : undefined;
    const entryDisplayName =
      sanitizeOneLine(rawEntry.displayName ?? rawEntry.display_name ?? rawInterface?.displayName, 120) || undefined;
    const entryDescription = sanitizeOneLine(rawEntry.description ?? '', 300);
    const entryVersion = typeof rawEntry.version === 'string' ? rawEntry.version.trim().slice(0, 64) : undefined;
    const entryAuthor = extractAuthor(rawEntry.author);
    const entryHomepage = sanitizeHomepageUrl(rawEntry.homepage);
    const entryCategory = typeof rawEntry.category === 'string' ? rawEntry.category.trim().slice(0, 64) : undefined;
    const entryTags = sanitizeTags(rawEntry.tags ?? rawEntry.keywords);
    const entryStrict = typeof rawEntry.strict === 'boolean' ? rawEntry.strict : undefined;
    const rawSource = rawEntry.source;
    let source: MarketplacePluginSourceSpec | undefined;
    let sourceSummary = '';

    if (typeof rawSource === 'string') {
      const trimmed = rawSource.trim();
      if (trimmed.startsWith('https://')) {
        const safeUrl = normalizeMarketplaceGitUrl(trimmed);
        if (!safeUrl) {
          diagnostics.push(`Ignored marketplace entry "${entryName}" with invalid git URL.`);
          continue;
        }
        source = {kind: 'git-url', url: safeUrl};
        sourceSummary = safeUrl;
      } else if (trimmed.startsWith('npm:')) {
        const npmSpec = parseNpmSpecString(trimmed.slice(4));
        if (!npmSpec) {
          diagnostics.push(`Ignored marketplace entry "${entryName}" with invalid npm package spec.`);
          continue;
        }
        source = {
          kind: 'npm',
          packageName: npmSpec.packageName,
          ...(npmSpec.version ? {version: npmSpec.version} : {}),
        };
        sourceSummary = npmSpec.version
          ? `npm:${npmSpec.packageName}@${npmSpec.version}`
          : `npm:${npmSpec.packageName}`;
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
      if (
        kind === 'local' ||
        (!kind &&
          typeof rawSource.path === 'string' &&
          !rawSource.url &&
          !rawSource.repo &&
          !rawSource.package &&
          !rawSource.packageName)
      ) {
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
      } else if (kind === 'github' || kind === 'url' || kind === 'git') {
        const isGithub = kind === 'github';
        const url = isGithub
          ? typeof rawSource.repo === 'string'
            ? normalizeGithubRepoSpec(rawSource.repo)
            : undefined
          : typeof rawSource.url === 'string'
            ? normalizeMarketplaceGitUrl(rawSource.url)
            : undefined;
        if (!url) {
          diagnostics.push(
            `Ignored marketplace entry "${entryName}" with ${isGithub ? 'invalid github repo' : 'invalid git URL'}.`,
          );
          continue;
        }
        const subpath = typeof rawSource.path === 'string' ? normalizeMarketplaceSubpath(rawSource.path) : undefined;
        if (typeof rawSource.path === 'string' && !subpath) {
          diagnostics.push(
            `Ignored marketplace entry "${entryName}" with ${isGithub ? 'unsafe github subpath' : 'unsafe subpath'}.`,
          );
          continue;
        }
        source = {
          kind: 'git-url',
          url,
          ...(subpath ? {subpath} : {}),
          ...(rawRef ? {ref: rawRef} : {}),
          ...(rawSha ? {sha: rawSha} : {}),
        };
        sourceSummary = isGithub
          ? `${rawSource.repo}${subpath ? `/${subpath}` : ''}`
          : `${url}${subpath ? `#${subpath}` : ''}`;
      } else if (kind === 'npm') {
        const packageName = normalizeNpmPackageName(rawSource.package ?? rawSource.packageName);
        if (!packageName) {
          diagnostics.push(`Ignored marketplace entry "${entryName}" with invalid npm package name.`);
          continue;
        }
        let version: string | undefined;
        if (rawSource.version !== undefined && rawSource.version !== '') {
          version = normalizeNpmVersion(rawSource.version);
          if (!version) {
            diagnostics.push(`Ignored marketplace entry "${entryName}" with invalid npm version.`);
            continue;
          }
        }
        source = {
          kind: 'npm',
          packageName,
          ...(version ? {version} : {}),
        };
        sourceSummary = version ? `npm:${packageName}@${version}` : `npm:${packageName}`;
      } else {
        diagnostics.push(`Ignored marketplace entry "${entryName}" with unsupported source kind "${kind}".`);
        continue;
      }
    } else {
      diagnostics.push(`Ignored marketplace entry "${entryName}" without a valid source.`);
      continue;
    }

    const overlay = extractMarketplaceOverlay(rawEntry);
    const provides = inferMarketplaceProvides(rawEntry, entryName, entryCategory, source, overlay);

    seenNames.add(entryName);
    plugins.push({
      name: entryName,
      ...(entryDisplayName ? {displayName: entryDisplayName} : {}),
      ...(entryVersion ? {version: entryVersion} : {}),
      description: entryDescription,
      ...(entryAuthor ? {author: entryAuthor} : {}),
      ...(entryHomepage ? {homepage: entryHomepage} : {}),
      ...(entryCategory ? {category: entryCategory} : {}),
      ...(entryTags ? {tags: entryTags} : {}),
      ...(entryStrict !== undefined ? {strict: entryStrict} : {}),
      ...(provides ? {provides} : {}),
      ...(overlay ? {overlay} : {}),
      source,
      sourceSummary,
    });
  }

  return {
    name: rawName,
    description,
    format,
    manifestRelPath,
    plugins,
    diagnostics,
  };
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
    if (isRealEntry(abs, 'file')) {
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
  return parseMarketplaceManifestJson(parsed, {format, manifestRelPath: manifestRel});
}

function readJsonObjectFromStaging(
  stagingRoot: string,
  field: unknown,
  candidates: readonly string[],
  unwrapKeys: readonly string[],
): Record<string, unknown> {
  const canonicalStaging = realpathSync(stagingRoot);
  const extract = (raw: unknown): Record<string, unknown> => {
    if (!isPlainObject(raw)) return {};
    for (const key of unwrapKeys) {
      if (isPlainObject(raw[key])) {
        const cloned = clonePlainData(raw[key]);
        return isPlainObject(cloned) ? cloned : {};
      }
    }
    const cloned = clonePlainData(raw);
    return isPlainObject(cloned) ? cloned : {};
  };

  if (typeof field === 'string') {
    const resolved = resolveSafePluginSubpath(canonicalStaging, field.trim());
    const real = resolved ? resolveSafePluginFile(canonicalStaging, resolved, true) : undefined;
    if (!real) return {};
    try {
      return extract(JSON.parse(readFileSync(real, 'utf8')));
    } catch {
      return {};
    }
  }
  if (isPlainObject(field)) return extract(field);
  for (const candidate of candidates) {
    const real = resolveSafePluginFile(canonicalStaging, join(canonicalStaging, candidate), true);
    if (!real) continue;
    try {
      return extract(JSON.parse(readFileSync(real, 'utf8')));
    } catch {
      return {};
    }
  }
  return {};
}

function mergeHookObjects(base: Record<string, unknown>, extra: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = {...base};
  for (const [eventName, entries] of Object.entries(extra)) {
    if (FORBIDDEN_KEYS.has(eventName)) continue;
    const prev = merged[eventName];
    if (Array.isArray(prev) && Array.isArray(entries)) {
      merged[eventName] = [...prev, ...entries];
    } else {
      merged[eventName] = entries;
    }
  }
  return merged;
}

function writeMergedOverlayManifest(
  stagingDir: string,
  existingCandidate: {abs: string; real: string; format: PluginFormatKind; parser: 'json' | 'toml'} | undefined,
  overlay: PluginOverlayManifest,
): void {
  const existingRaw = existingCandidate ? parseManifestRawObject(existingCandidate.real, existingCandidate.parser) : {};
  const clonedBase = clonePlainData(existingRaw);
  const merged: Record<string, unknown> = isPlainObject(clonedBase) ? {...clonedBase} : {};

  merged.name = overlay.name;

  const existingVersion =
    typeof existingRaw.version === 'string' && existingRaw.version.trim().length > 0
      ? existingRaw.version.trim().slice(0, 64)
      : undefined;
  const overlayVersion =
    typeof overlay.version === 'string' && overlay.version.trim().length > 0
      ? overlay.version.trim().slice(0, 64)
      : undefined;
  merged.version = existingVersion ?? overlayVersion ?? '0.0.0';

  const existingDescription = sanitizeOneLine(existingRaw.description, 500);
  const overlayDescription = sanitizeOneLine(overlay.description, 500);
  merged.description = existingDescription || overlayDescription;

  const author = extractAuthor(existingRaw.author) ?? extractAuthor(overlay.author);
  if (author) merged.author = author;

  const homepage = sanitizeHomepageUrl(existingRaw.homepage) ?? sanitizeHomepageUrl(overlay.homepage);
  if (homepage) merged.homepage = homepage;

  const existingTags = sanitizeTags(existingRaw.tags ?? existingRaw.keywords) ?? [];
  const overlayTags = sanitizeTags(overlay.tags) ?? [];
  const combinedTags = sanitizeTags([...existingTags, ...overlayTags]);
  if (combinedTags) merged.tags = combinedTags;

  if (overlay.skills && overlay.skills.length > 0) {
    const existingSkills =
      typeof existingRaw.skills === 'string'
        ? [existingRaw.skills]
        : Array.isArray(existingRaw.skills)
          ? existingRaw.skills.filter((s): s is string => typeof s === 'string')
          : [];
    const combinedSkills: string[] = [];
    for (const item of [...existingSkills, ...overlay.skills]) {
      const trimmed = item.trim();
      if (trimmed && !combinedSkills.includes(trimmed)) combinedSkills.push(trimmed);
    }
    if (combinedSkills.length > 0) merged.skills = combinedSkills;
  }

  if (overlay.hooks !== undefined) {
    const overlayHooksCloned = clonePlainData(overlay.hooks);
    if (isPlainObject(overlayHooksCloned)) {
      const baseHooks = readJsonObjectFromStaging(stagingDir, existingRaw.hooks, HOOKS_FILE_CANDIDATES, ['hooks']);
      const extraHooks = isPlainObject(overlayHooksCloned.hooks)
        ? (overlayHooksCloned.hooks as Record<string, unknown>)
        : overlayHooksCloned;
      merged.hooks = mergeHookObjects(baseHooks, extraHooks);
    } else if (typeof overlayHooksCloned === 'string' && existingRaw.hooks === undefined) {
      merged.hooks = overlayHooksCloned;
    }
  }

  if (overlay.mcpServers && Object.keys(overlay.mcpServers).length > 0) {
    const baseMcp = readJsonObjectFromStaging(
      stagingDir,
      existingRaw.mcpServers ?? existingRaw.mcp_servers,
      MCP_FILE_CANDIDATES,
      ['mcpServers', 'mcp_servers'],
    );
    const overlayMcp = clonePlainData(overlay.mcpServers);
    if (isPlainObject(overlayMcp)) {
      merged.mcpServers = {...baseMcp, ...overlayMcp};
      delete merged.mcp_servers;
    }
  }

  if (overlay.lspServers && Object.keys(overlay.lspServers).length > 0) {
    const baseLsp = readJsonObjectFromStaging(
      stagingDir,
      existingRaw.lspServers ?? existingRaw.lsp_servers,
      LSP_FILE_CANDIDATES,
      ['lspServers', 'lsp_servers'],
    );
    const overlayLsp = clonePlainData(overlay.lspServers);
    if (isPlainObject(overlayLsp)) {
      merged.lspServers = {...baseLsp, ...overlayLsp};
      delete merged.lsp_servers;
    }
  }

  const outDir = join(stagingDir, '.cosmew-plugin');
  mkdirSync(outDir, {recursive: true, mode: 0o700});
  writeFileSync(join(outDir, 'plugin.json'), `${JSON.stringify(merged, null, 2)}\n`, {mode: 0o600});
}

/**
 * Safely copy a validated local plugin directory into a destination directory using atomic staging.
 * Skips `.git` and `.DS_Store`, dereferences safe in-root file symlinks into real regular files,
 * rejects escaping/non-file symlinks, `node_modules`, and size/file-count limit violations before touching destination.
 * Optionally materializes a merged `.cosmew-plugin/plugin.json` when `overlayManifest` is provided and no manifest exists or `strict === false`.
 */
export function copyPluginDirectorySafe(
  sourceDir: string,
  destinationDir: string,
  options?: CopyPluginDirectoryOptions,
): ParsedPluginPackage {
  const scanned = scanPluginFiles(sourceDir);
  if (scanned.error) throw new Error(scanned.error);
  const canonicalSource = realpathSync(sourceDir);

  const overlay = options?.overlayManifest;
  if (overlay) {
    const overlayName = typeof overlay.name === 'string' ? overlay.name.trim() : '';
    if (!isValidPluginId(overlayName)) {
      throw new Error('Plugin overlay manifest "name" must match /^[a-z0-9][a-z0-9._-]{0,63}$/.');
    }
    if (options?.expectedId && overlayName !== options.expectedId) {
      throw new Error(
        `Plugin overlay manifest name "${overlayName}" does not match expected id "${options.expectedId}".`,
      );
    }
  }

  const sourceManifest = findManifestCandidate(canonicalSource, false);
  const willWriteOverlay = Boolean(overlay && (!sourceManifest || overlay.strict === false));

  let expectedFinalId = options?.expectedId;
  if (!willWriteOverlay) {
    const parsed = parsePluginDirectory(canonicalSource, options?.expectedId);
    expectedFinalId = expectedFinalId ?? parsed.manifest.name;
  } else if (overlay) {
    expectedFinalId = expectedFinalId ?? overlay.name.trim();
  }

  const parent = dirname(destinationDir);
  mkdirSync(parent, {recursive: true, mode: 0o700});
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const stagingDir = `${destinationDir}.staging-${suffix}`;
  const backupDir = `${destinationDir}.backup-${suffix}`;
  mkdirSync(stagingDir, {recursive: true, mode: 0o700});
  const pathEntryExists = (targetPath: string): boolean => {
    try {
      lstatSync(targetPath);
      return true;
    } catch {
      return false;
    }
  };
  let movedOldToBackup = false;
  let movedStagingToDest = false;
  try {
    for (const file of scanned.files) {
      const destFile = join(stagingDir, file.relPath);
      mkdirSync(dirname(destFile), {recursive: true, mode: 0o700});
      copyFileSync(file.realPath, destFile);
    }

    if (willWriteOverlay && overlay) {
      const canonicalStaging = realpathSync(stagingDir);
      const stagingManifest = findManifestCandidate(canonicalStaging, true);
      writeMergedOverlayManifest(canonicalStaging, stagingManifest, {...overlay, name: overlay.name.trim()});
    }

    // Validate the materialized staging directory strictly (zero symlinks allowed) before touching destination.
    parsePluginDirectory(stagingDir, expectedFinalId, {rejectAllSymlinks: true});

    if (pathEntryExists(destinationDir)) {
      renameSync(destinationDir, backupDir);
      movedOldToBackup = true;
    }
    renameSync(stagingDir, destinationDir);
    movedStagingToDest = true;

    const finalParsed = parsePluginDirectory(destinationDir, expectedFinalId, {rejectAllSymlinks: true});
    if (movedOldToBackup && pathEntryExists(backupDir)) {
      try {
        rmSync(backupDir, {recursive: true, force: true});
      } catch {
        /* best effort cleanup of backup after verified swap */
      }
    }
    return finalParsed;
  } catch (error) {
    if (movedStagingToDest && pathEntryExists(destinationDir)) {
      try {
        rmSync(destinationDir, {recursive: true, force: true});
      } catch {
        /* best effort cleanup of failed destination */
      }
    }
    if (movedOldToBackup && pathEntryExists(backupDir) && !pathEntryExists(destinationDir)) {
      try {
        renameSync(backupDir, destinationDir);
      } catch {
        /* keep backupDir on disk if restore fails */
      }
    }
    try {
      rmSync(stagingDir, {recursive: true, force: true});
    } catch {
      /* best effort cleanup of staging directory */
    }
    throw error;
  }
}
