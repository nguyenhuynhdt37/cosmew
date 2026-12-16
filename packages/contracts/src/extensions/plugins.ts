import type {HooksConfig} from '../hooks/types';

/** Định danh plugin hợp lệ (chữ thường dạng kebab/dấu chấm/gạch dưới, tối đa 64 ký tự). */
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
  /** Đường dẫn tương đối bên trong thư mục plugin (mặc định: `skills/`). */
  skills?: string[];
  /** Đường dẫn tương đối bên trong thư mục plugin (mặc định: `commands/`). */
  commands?: string[];
  /** Đường dẫn tương đối bên trong thư mục plugin (mặc định: `agents/`). */
  agents?: string[];
  /** Đường dẫn tương đối tới tệp JSON hooks hoặc cấu hình `HooksConfig` nội tuyến. */
  hooks?: string | HooksConfig;
  /** Đường dẫn tương đối tới `.mcp.json` / `mcp.json` hoặc bảng `mcpServers` nội tuyến. */
  mcpServers?: string | Record<string, unknown>;
  /** Đường dẫn tương đối tới `.lsp.json` hoặc bảng `lspServers` nội tuyến (chỉ mang tính thông tin / metadata cấp quyền). */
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

/** Chế độ xem không chứa nội dung của plugin người dùng đã cài (ADR 0125, ADR 0167, ADR 0184). Không bao giờ mang bí mật hay tự cấp quyền. */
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
  /** Mã băm SHA-256 tất định tính trên manifest plugin, hooks, định nghĩa MCP và cấu trúc tệp. */
  contentHash: string;
  trustedHash: string | null;
  installedAt: string;
  counts: PluginAssetCounts;
  /** Tên các MCP server do plugin này khai báo (dùng cho bàn giao sang MCP Studio và kiểm tra doctor). */
  mcpServerNames?: string[];
  /** Tên các LSP server do plugin này khai báo. */
  lspServers?: string[];
  /** Số lượng snapshot khôi phục đã lưu hiện có cho plugin này. */
  rollbackCount?: number;
  /** Nhãn phiên bản của snapshot khôi phục gần nhất, nếu có. */
  previousVersion?: string;
  /** Mô tả dễ đọc về từng lệnh hook / MCP server yêu cầu người dùng xác nhận tin cậy SHA-256. */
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

/** Mục khám phá plugin chỉ gồm metadata do `recommended` và `search` trả về (ADR 0184). Không bao giờ tự động thực thi. */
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
  /** Đặc tả cài đặt truyền trực tiếp vào `{type: 'install', sourcePath}` (vd `github@claude-plugins-official`, `owner/repo`, `npm:pkg`). */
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
