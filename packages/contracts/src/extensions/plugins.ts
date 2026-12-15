import type {HooksConfig} from '../hooks/types';

/** Valid plugin identifier (lowercase kebab/dot/underscore, max 64 chars). */
export const PLUGIN_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export type PluginTrustState = 'no-exec' | 'trusted' | 'untrusted' | 'trust-changed';
export type PluginFormatKind = 'cosmew' | 'claude' | 'codex-json' | 'codex-toml' | 'cursor' | 'gemini' | 'inferred';

export type PluginInstallSource =
  | {kind: 'local'; path: string}
  | {kind: 'git'; url: string; subpath?: string; ref?: string; commitSha?: string}
  | {kind: 'npm'; packageName: string; version: string; integrity?: string}
  | {
      kind: 'marketplace';
      marketplace: string;
      pluginName: string;
      url?: string;
      subpath?: string;
      ref?: string;
      commitSha?: string;
    };

export interface PluginManifest {
  name: string;
  version: string;
  description: string;
  author?: string;
  homepage?: string;
  tags?: string[];
  format?: PluginFormatKind;
  /** Relative paths inside the plugin directory (default: `skills/`). */
  skills?: string[];
  /** Relative paths inside the plugin directory (default: `commands/`). */
  commands?: string[];
  /** Relative paths inside the plugin directory (default: `agents/`). */
  agents?: string[];
  /** Relative path to hooks JSON or inline `HooksConfig`. */
  hooks?: string | HooksConfig;
  /** Relative path to `.mcp.json` / `mcp.json` or inline `mcpServers` map. */
  mcpServers?: string | Record<string, unknown>;
  /** Relative path to `.lsp.json` or inline `lspServers` map (informational / grant metadata). */
  lspServers?: string | Record<string, unknown>;
}

export interface PluginGrantSummary {
  kind: 'hook' | 'mcp' | 'lsp';
  summary: string;
}

export interface PluginAssetCounts {
  skills: number;
  commands: number;
  agents: number;
  hooks: number;
  mcpServers: number;
  lspServers?: number;
}

/** Content-free view of an installed user plugin (ADR 0125, ADR 0167, ADR 0184). Never carries secrets or grants authority directly. */
export interface InstalledPluginView {
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string;
  homepage?: string;
  tags?: string[];
  format?: PluginFormatKind;
  source?: PluginInstallSource;
  path: string;
  enabled: boolean;
  trustState: PluginTrustState;
  /** Deterministic SHA-256 over the plugin manifest, hooks, MCP definitions, and file layout. */
  contentHash: string;
  trustedHash: string | null;
  installedAt: string;
  counts: PluginAssetCounts;
  /** Names of MCP servers declared by this plugin (used for MCP Studio handoff & doctor checks). */
  mcpServerNames?: string[];
  /** Names of LSP servers declared by this plugin. */
  lspServers?: string[];
  /** Number of saved rollback snapshots available for this plugin. */
  rollbackCount?: number;
  /** Version label of the most recent rollback snapshot, if any. */
  previousVersion?: string;
  /** Human-readable description of every hook command / MCP server requiring user SHA-256 trust. */
  grants: PluginGrantSummary[];
  diagnostics: string[];
}

export interface PluginMarketplaceEntryView {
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
  sourceSummary: string;
}

export interface PluginMarketplaceView {
  name: string;
  description: string;
  format: 'cosmew' | 'claude' | 'codex';
  source: string;
  updatedAt: string;
  commitSha?: string;
  plugins: PluginMarketplaceEntryView[];
}

export type PluginCatalogSourceKind = 'curated' | 'marketplace' | 'github' | 'npm';

/** Metadata-only plugin discovery entry returned by `recommended` and `search` (ADR 0184). Never executed automatically. */
export interface PluginCatalogItem {
  id: string;
  name: string;
  displayName?: string;
  description: string;
  category?: string;
  author?: string;
  version?: string;
  homepage?: string;
  tags?: string[];
  provides?: string[];
  sourceKind: PluginCatalogSourceKind;
  marketplace?: string;
  /** Install spec passed directly to `{type: 'install', sourcePath}` (e.g. `github@claude-plugins-official`, `owner/repo`, `npm:pkg`). */
  installSpec: string;
  sourceSummary: string;
  installed?: boolean;
  tested: false;
}

export type PluginImportSourceId = 'claude-code' | 'codex' | 'cursor' | 'gemini';

export interface PluginImportCandidate {
  id: string;
  name: string;
  version?: string;
  description: string;
  sourcePath: string;
  installSpec?: string;
  marketplace?: string;
  format?: PluginFormatKind;
  alreadyInstalled: boolean;
  hasExecutables?: boolean;
  origin: string;
}

export interface PluginImportMarketplaceCandidate {
  name: string;
  source: string;
  alreadyRegistered: boolean;
}

export interface PluginImportSource {
  id: PluginImportSourceId;
  label: string;
  path: string;
  candidates: PluginImportCandidate[];
  marketplaces?: PluginImportMarketplaceCandidate[];
  problems: string[];
}

export interface PluginDoctorCheck {
  id: string;
  kind: 'manifest' | 'trust' | 'hook' | 'mcp' | 'lsp' | 'assets';
  status: 'ok' | 'warn' | 'error';
  summary: string;
  detail?: string;
  quickFix?: 'trust' | 'mcp-env' | 'mcp-auth' | 'reinstall' | 'enable';
  targetServer?: string;
}

export interface PluginDoctorReport {
  pluginId: string;
  status: 'healthy' | 'warning' | 'error';
  checks: PluginDoctorCheck[];
}

export interface PluginSnapshot {
  supported: boolean;
  directory: string;
  plugins: InstalledPluginView[];
  untrustedCount: number;
  marketplaces?: PluginMarketplaceView[];
  diagnostics: string[];
}

export type PluginManagementAction =
  | {type: 'install'; sourcePath: string; ref?: string; subpath?: string}
  | {type: 'update'; id?: string}
  | {type: 'uninstall'; id: string}
  | {type: 'enable'; id: string}
  | {type: 'disable'; id: string}
  | {type: 'trust'; id: string; hash: string}
  | {type: 'revoke'; id: string}
  | {type: 'reload'}
  | {type: 'marketplace_add'; source: string; ref?: string}
  | {type: 'marketplace_remove'; name: string}
  | {type: 'marketplace_refresh'; name?: string}
  | {type: 'recommended'}
  | {type: 'search'; query: string; category?: string; marketplace?: string; includeGitHub?: boolean; cursor?: string}
  | {type: 'import-scan'}
  | {type: 'import'; sourcePath: string; expectedId?: string; marketplace?: string}
  | {type: 'doctor'; id?: string}
  | {type: 'rollback'; id: string};

export interface PluginManagementResult {
  ok: boolean;
  message: string;
  plugin?: InstalledPluginView;
  entries?: PluginCatalogItem[];
  nextCursor?: string;
  importSources?: PluginImportSource[];
  doctor?: PluginDoctorReport[];
  snapshot: PluginSnapshot;
}
