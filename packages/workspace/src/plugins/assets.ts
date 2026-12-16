import {existsSync, lstatSync, readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {
  normalizeHookEventName,
  normalizeHookMatcherEntry,
  parseHookHandlerDefinition,
  type ConfiguredHook,
} from '@cosmew/contracts';
import {
  expandPluginRoot,
  expandPluginRootDeep,
  isPlainObject,
  isRealEntry,
  resolveSafePluginFile,
  resolveSafePluginSubpath,
} from './scanner';
import {
  FORBIDDEN_KEYS,
  LSP_SERVER_NAME_PATTERN,
  MAX_HOOK_COMMAND_CHARS,
  MAX_PLUGIN_HOOKS,
  MAX_PLUGIN_LSP_SERVERS,
  MAX_PLUGIN_MCP_SERVERS,
} from './types';

export function parseHooksObject(
  raw: unknown,
  pluginId: string,
  pluginRoot: string,
  diagnostics: string[],
): ConfiguredHook[] {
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

interface ParseRawServerMapOptions {
  raw: unknown;
  pluginRoot: string;
  diagnostics: string[];
  keys: readonly [string, string];
  fieldLabel: string;
  kindLabel: string;
  maxServers: number;
  namePattern: RegExp;
}

function parseRawServerMap(options: ParseRawServerMapOptions): Record<string, unknown> {
  const {raw, pluginRoot, diagnostics, keys, fieldLabel, kindLabel, maxServers, namePattern} = options;
  const [camelKey, snakeKey] = keys;
  const source =
    isPlainObject(raw) && isPlainObject(raw[camelKey])
      ? raw[camelKey]
      : isPlainObject(raw) && isPlainObject(raw[snakeKey])
        ? raw[snakeKey]
        : raw;
  if (!isPlainObject(source)) {
    diagnostics.push(`Plugin ${fieldLabel} definition must be an object.`);
    return {};
  }
  const out: Record<string, unknown> = {};
  let count = 0;
  for (const [serverName, spec] of Object.entries(source)) {
    if (serverName === '$schema' && typeof spec === 'string') continue;
    if (count >= maxServers) {
      diagnostics.push(`Plugin ${fieldLabel} truncated at ${maxServers} servers.`);
      break;
    }
    if (!namePattern.test(serverName) || FORBIDDEN_KEYS.has(serverName)) {
      diagnostics.push(`Invalid plugin ${kindLabel} server name "${serverName}" ignored.`);
      continue;
    }
    if (!isPlainObject(spec)) {
      diagnostics.push(`Invalid ${kindLabel} server definition "${serverName}" ignored.`);
      continue;
    }
    out[serverName] = expandPluginRootDeep(spec, pluginRoot);
    count++;
  }
  return out;
}

export function parseRawMcpServers(raw: unknown, pluginRoot: string, diagnostics: string[]): Record<string, unknown> {
  return parseRawServerMap({
    raw,
    pluginRoot,
    diagnostics,
    keys: ['mcpServers', 'mcp_servers'],
    fieldLabel: 'mcpServers',
    kindLabel: 'MCP',
    maxServers: MAX_PLUGIN_MCP_SERVERS,
    namePattern: /^[A-Za-z0-9_-]{1,32}$/,
  });
}

export function parseRawLspServers(raw: unknown, pluginRoot: string, diagnostics: string[]): Record<string, unknown> {
  return parseRawServerMap({
    raw,
    pluginRoot,
    diagnostics,
    keys: ['lspServers', 'lsp_servers'],
    fieldLabel: 'lspServers',
    kindLabel: 'LSP',
    maxServers: MAX_PLUGIN_LSP_SERVERS,
    namePattern: LSP_SERVER_NAME_PATTERN,
  });
}

export function summarizeMcpGrant(serverName: string, spec: unknown): string {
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

export function summarizeLspGrant(serverName: string, spec: unknown): string {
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

export function countSkillsInDir(pathOrDir: string, canonicalRoot: string, rejectAllSymlinks: boolean): number {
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
      /* bỏ qua */
    }
  };
  walk(pathOrDir, 0);
  return count;
}

export function countMarkdownFiles(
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
      /* bỏ qua */
    }
  };
  walk(pathOrDir, 0);
  return count;
}

export interface NormalizePathListOptions {
  raw: unknown;
  defaultRel: string;
  pluginRoot: string;
  diagnostics: string[];
  label: string;
  rejectAllSymlinks: boolean;
}

export function normalizePathList(options: NormalizePathListOptions): string[] {
  const {raw, defaultRel, pluginRoot, diagnostics, label, rejectAllSymlinks} = options;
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

export interface LoadPluginJsonAssetOptions<T> {
  root: string;
  rawField: unknown;
  label: string;
  candidates: readonly string[];
  fallback: T;
  diagnostics: string[];
  parse: (raw: unknown) => T;
  rejectAllSymlinks: boolean;
}

export function loadPluginJsonAsset<T>(options: LoadPluginJsonAssetOptions<T>): T {
  const {root, rawField, label, candidates, fallback, diagnostics, parse, rejectAllSymlinks} = options;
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
