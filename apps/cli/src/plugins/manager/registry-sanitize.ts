import {lstatSync} from 'node:fs';
import {PLUGIN_ID_PATTERN, type PluginInstallSource} from '@cosmew/contracts';
import {
  MAX_MARKETPLACE_PLUGINS,
  type MarketplacePluginOverlay,
  type MarketplacePluginSourceSpec,
  type ParsedMarketplacePluginEntry,
  type PluginOverlayManifest,
} from '@cosmew/workspace';
import {
  FORBIDDEN_KEYS,
  GIT_SHA_PATTERN,
  isPlainObject,
  type StoredMarketplaceOrigin,
  type StoredMarketplaceRecord,
} from '../types';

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

export const isSafeRegistryId = (id: string): boolean =>
  PLUGIN_ID_PATTERN.test(id) && !['__proto__', 'prototype', 'constructor'].includes(id);

export const nonEmptyStr = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined;

export const nonBlankStr = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value : undefined;

export const optionalStr = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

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

export function clonePlainJson(value: unknown, depth = 0): unknown {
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

export function sanitizeStoredOverlay(raw: unknown): MarketplacePluginOverlay | undefined {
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

export function sanitizeStoredPluginSource(raw: unknown): PluginInstallSource | undefined {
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

export function sanitizeStoredMarketplaceSourceSpec(raw: unknown): MarketplacePluginSourceSpec | undefined {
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

export function sanitizeStoredMarketplaceRecord(id: string, raw: unknown): StoredMarketplaceRecord | undefined {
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

export function buildOverlayManifest(entry: ParsedMarketplacePluginEntry): PluginOverlayManifest | undefined {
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

export function extractCommandBinary(rawCommand: string): string | undefined {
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

export function isBinaryAvailable(binary: string): boolean {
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
