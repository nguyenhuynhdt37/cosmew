import {
  FutrynError,
  type InstalledPluginView,
  type McpManagedServer,
  type PluginFormatKind,
  type PluginInstallSource,
  type PluginSnapshot,
} from '@cosmew/contracts';
import type {McpServerSpec} from '@cosmew/mcp';
import type {ParsedMarketplacePluginEntry, ParsedPluginPackage} from '@cosmew/workspace';

export const MAX_MARKETPLACES = 32;
export const MAX_REGISTRY_BYTES = 8 * 1024 * 1024;
export const MAX_ROLLBACK_SNAPSHOTS = 5;
export const GIT_SHA_PATTERN = /^[0-9a-f]{40}$/i;
export const GITHUB_SEGMENT_PATTERN = /^[A-Za-z0-9_.-]+$/;
export const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'prototype', 'constructor']);
export const VALID_PLUGIN_FORMATS: ReadonlySet<PluginFormatKind> = new Set<PluginFormatKind>([
  'cosmew',
  'claude',
  'codex-json',
  'codex-toml',
  'cursor',
  'gemini',
  'inferred',
]);

export type ParsedPluginInstallSpec =
  | {kind: 'local'; path: string; subpath?: string}
  | {kind: 'git'; url: string; subpath?: string; ref?: string}
  | {kind: 'npm'; packageName: string; version?: string}
  | {kind: 'at-selector'; pluginName: string; target: string; ref?: string; subpath?: string};

export type ParsedMarketplaceSourceSpec = {kind: 'local'; path: string} | {kind: 'git'; url: string; ref?: string};

export interface ClonedGitRepository {
  dir: string;
  commitSha: string;
  cleanup: () => void;
}

export interface DownloadedNpmPlugin {
  dir: string;
  packageName: string;
  version: string;
  integrity?: string;
  cleanup: () => void;
}

export interface RemoteGitOptions {
  ref?: string;
  sha?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetcher?: typeof fetch;
  /** Điểm móc chỉ dùng cho test cho phép dùng đường dẫn repo cục bộ / bare repo không cần mạng. Mặc định tắt. */
  allowLocalGitPaths?: boolean;
}

export interface PluginRollbackSnapshotMeta {
  id: string;
  version: string;
  contentHash: string;
  installedAt: string;
  format?: PluginFormatKind;
  source?: PluginInstallSource;
  savedAt: string;
}

export interface StoredPluginRecord {
  id: string;
  enabled: boolean;
  trustedHash: string | null;
  installedAt: string;
  sourcePath?: string;
  format?: PluginFormatKind;
  source?: PluginInstallSource;
}

export type StoredMarketplaceOrigin = {kind: 'local'; path: string} | {kind: 'git'; url: string; ref?: string};

export interface StoredMarketplaceRecord {
  name: string;
  description: string;
  format: 'cosmew' | 'claude' | 'codex';
  source: string;
  origin: StoredMarketplaceOrigin;
  updatedAt: string;
  commitSha?: string;
  plugins: ParsedMarketplacePluginEntry[];
}

export interface StoredRegistry {
  version: 1;
  plugins: Record<string, StoredPluginRecord>;
  marketplaces: Record<string, StoredMarketplaceRecord>;
}

export interface LoadedPluginEntry {
  view: InstalledPluginView;
  parsed?: ParsedPluginPackage;
  mcpSpecs: McpServerSpec[];
  untrustedHookCount: number;
}

export interface PluginManagerOptions {
  /** Thư mục state của người dùng (thường là `~/.cosmew`). Không bao giờ nạp thư mục của repository tại đây. */
  directory: string;
  redact?: (text: string) => string;
  onChange?: () => void;
  /** Được gọi khi cấu hình hoặc trạng thái tin cậy plugin thay đổi để chạy các hook `ConfigChange(plugin_settings)`. */
  onConfigChange?: (event: {source: 'plugin_settings'; filePath: string}) => void;
  /** Điểm móc chỉ dùng cho test cho phép dùng kho Git bare cục bộ không cần mạng. */
  allowLocalGitPaths?: boolean;
  /** Hàm fetch tùy chỉnh tùy chọn (dùng cho danh mục HTTP, kiểm tra chuyển hướng trước, npm và tìm kiếm GitHub). */
  fetch?: typeof fetch;
  /** Thư mục gốc workspace hiện tại dùng để ngăn nhập các plugin không tin cậy từ workspace. */
  workspace?: string;
  /** Nguồn cung cấp trạng thái MCP server trực tiếp tùy chọn dùng cho các kiểm tra `doctor`. */
  mcpServers?: () => Promise<readonly McpManagedServer[]> | readonly McpManagedServer[];
}

export interface PluginManagerContext {
  readonly pluginsDir: string;
  readonly marketplacesDir: string;
  readonly registryPath: string;
  readonly options: PluginManagerOptions;
  readonly redact: (text: string) => string;
  readonly getEntries: () => ReadonlyMap<string, LoadedPluginEntry>;
  readonly nextRollbackSeq: () => number;
  readonly readRegistry: () => StoredRegistry;
  readonly reload: () => PluginSnapshot;
  readonly snapshot: () => PluginSnapshot;
  readonly notifyChanged: () => void;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function failPluginError(code: FutrynError['code'], message: string): never {
  const err = new FutrynError(code);
  err.message = message;
  throw err;
}
