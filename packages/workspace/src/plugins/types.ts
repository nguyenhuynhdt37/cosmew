import {join} from 'node:path';
import type {
  ConfiguredHook,
  PluginAssetCounts,
  PluginFormatKind,
  PluginGrantSummary,
  PluginManifest,
} from '@cosmew/contracts';

export const MAX_PLUGIN_FILE_BYTES = 16 * 1024 * 1024;
export const MAX_PLUGIN_TOTAL_BYTES = 64 * 1024 * 1024;
export const MAX_PLUGIN_FILES = 1500;
export const MAX_INSTALLED_PLUGINS = 64;
export const MAX_MARKETPLACE_MANIFEST_BYTES = 4 * 1024 * 1024;
export const MAX_MARKETPLACE_PLUGINS = 2048;

export const MAX_HOOK_COMMAND_CHARS = 2048;
export const MAX_PLUGIN_HOOKS = 64;
export const MAX_PLUGIN_MCP_SERVERS = 32;
export const MAX_PLUGIN_LSP_SERVERS = 16;
export const MAX_PLUGIN_TAGS = 16;
export const MAX_PLUGIN_TAG_CHARS = 40;
export const MAX_OVERLAY_SKILL_PATHS = 32;

export const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
export const NPM_PACKAGE_NAME_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
export const NPM_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
export const LSP_SERVER_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export const MANIFEST_CANDIDATES: ReadonlyArray<{rel: string; format: PluginFormatKind; parser: 'json' | 'toml'}> = [
  {rel: join('.cosmew-plugin', 'plugin.json'), format: 'cosmew', parser: 'json'},
  {rel: join('.claude-plugin', 'plugin.json'), format: 'claude', parser: 'json'},
  {rel: join('.codex-plugin', 'plugin.json'), format: 'codex-json', parser: 'json'},
  {rel: join('.codex-plugin', 'plugin.toml'), format: 'codex-toml', parser: 'toml'},
  {rel: join('.cursor-plugin', 'plugin.json'), format: 'cursor', parser: 'json'},
  {rel: join('.gemini-plugin', 'plugin.json'), format: 'gemini', parser: 'json'},
  {rel: 'plugin.json', format: 'cosmew', parser: 'json'},
  {rel: 'plugin.toml', format: 'codex-toml', parser: 'toml'},
];

export const MARKETPLACE_CANDIDATES: ReadonlyArray<{rel: string; format: 'cosmew' | 'claude' | 'codex'}> = [
  {rel: join('.cosmew-plugin', 'marketplace.json'), format: 'cosmew'},
  {rel: join('.claude-plugin', 'marketplace.json'), format: 'claude'},
  {rel: join('.agents', 'plugins', 'marketplace.json'), format: 'codex'},
  {rel: 'marketplace.json', format: 'cosmew'},
];

export const HOOKS_FILE_CANDIDATES = [
  join('hooks', 'hooks.json'),
  join('.codex-plugin', 'hooks.json'),
  'hooks.json',
] as const;
export const MCP_FILE_CANDIDATES = ['.mcp.json', 'mcp.json', join('.codex', 'mcp.json')] as const;
export const LSP_FILE_CANDIDATES = ['.lsp.json', 'lsp.json'] as const;
export const INFERRED_ASSET_DIRS = ['skills', 'commands', 'agents'] as const;
export const INFERRED_ASSET_FILES = [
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

export interface ScannedFile {
  relPath: string;
  absPath: string;
  realPath: string;
  size: number;
}

export interface ManifestCandidate {
  abs: string;
  real: string;
  format: PluginFormatKind;
  parser: 'json' | 'toml';
}
