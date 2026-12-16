import type {
  ConfiguredHook,
  HookEventName,
  HookHandlerDefinition,
  HooksConfig,
  PermissionMode,
  PermissionRuleSet,
} from '@cosmew/contracts';

/**
 * Settings theo kiểu Claude Code (ADR 0061): `~/.cosmew/settings.json` (user), `<project>/.cosmew/settings.json`
 * (project, chia sẻ) và `<project>/.cosmew/settings.local.json` (local). Thứ tự ưu tiên là local > project > user
 * (lớp cờ khởi chạy `--permission-mode`/`--allowedTools` cao nhất). Thuần logic: phân tích, gộp, tin cậy
 * và phần sandbox suy từ rule. Truy cập tệp thuộc về composition root.
 *
 * Bổ sung của Cosmew: tệp trong repository là dữ liệu không tin cậy. Trước khi người dùng duyệt đúng nội dung
 * (theo mã băm), tệp chỉ được SIẾT CHẶT: áp dụng rule deny/ask, còn rule allow, chế độ mặc định lỏng hơn,
 * tắt sandbox, lệnh loại trừ, tên miền phụ và thư mục bổ sung đều bị bỏ qua.
 */

export type SettingsScope = 'user' | 'project' | 'local' | 'cli';
export const SETTINGS_SCOPES: readonly SettingsScope[] = ['user', 'project', 'local'];

export interface SettingsFile {
  permissions: {
    allow: string[];
    ask: string[];
    deny: string[];
    defaultMode?: PermissionMode;
    additionalDirectories: string[];
  };
  sandbox: {
    enabled?: boolean;
    autoAllowBashIfSandboxed?: boolean;
    excludedCommands: string[];
    allowUnsandboxedCommands?: boolean;
    allowedDomains: string[];
  };
  hooks: HooksConfig;
}

export const emptySettingsFile = (): SettingsFile => ({
  permissions: {allow: [], ask: [], deny: [], additionalDirectories: []},
  sandbox: {excludedCommands: [], allowedDomains: []},
  hooks: {},
});

export interface ParsedHookSnippetEntry {
  event: HookEventName;
  matcher?: string;
  definition: HookHandlerDefinition;
  configured: ConfiguredHook;
}

export interface ParsedHookSnippetResult {
  entries: ParsedHookSnippetEntry[];
  problems: string[];
}

export interface SettingsLayer {
  scope: SettingsScope;
  file: SettingsFile;
  /** Đầu vào của người dùng (user settings, cờ CLI) hoặc tệp repository đã được người dùng duyệt theo mã băm. */
  trusted: boolean;
  /** Thư mục gốc để phân giải các đường dẫn tương đối trong `additionalDirectories`. */
  baseDir: string;
}

export interface EffectiveSettings {
  rules: PermissionRuleSet;
  defaultMode?: PermissionMode;
  /** Các thư mục tuyệt đối mà lệnh và thao tác sửa được phép thay đổi ngoài thư mục làm việc. */
  additionalDirectories: string[];
  sandbox: {
    enabled: boolean;
    autoAllowBashIfSandboxed: boolean;
    excludedCommands: string[];
    allowUnsandboxedCommands: boolean;
    allowedDomains: string[];
  };
  /** Các lifecycle hook đã tin cậy được gộp theo thứ tự thực thi (user -> project -> local). */
  hooks: ConfiguredHook[];
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
