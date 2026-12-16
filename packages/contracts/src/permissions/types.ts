import {z} from 'zod';
import type {HookEventName} from '../hooks/events';
import type {ConfiguredHook, HookHandlerDefinition} from '../hooks/types';

/**
 * Cách trả lời một prompt (ADR 0055, Codex `ReviewDecision`): `once` = Approved, `session` =
 * ApprovedForSession, `always` = rule allow bền vững cấp dự án (sửa đổi execpolicy của Codex).
 * `always` chỉ hợp lệ khi request có cung cấp tùy chọn này (`decisions`).
 */
export const permissionScopeSchema = z.enum(['once', 'session', 'always', 'deny']);
export type PermissionResolutionScope = z.infer<typeof permissionScopeSchema>;
export const permissionDecisionKindSchema = z.enum(['once', 'session', 'always']);
export type PermissionDecisionKind = z.infer<typeof permissionDecisionKindSchema>;

export const permissionPromptRequestSchema = z.strictObject({
  approvalId: z.string().uuid(),
  capability: z.enum([
    'fs.read',
    'fs.write',
    'agent.state.write',
    'agent.spawn',
    'process.execute',
    'network.connect',
    'network.search',
    'mcp.call',
    'extension.service',
    'settings.read',
    'settings.trust',
  ]),
  action: z.string().min(1).max(200),
  target: z.string().min(1).max(1024),
  riskLevel: z.enum(['low', 'medium', 'high']),
  reason: z.string().max(400),
  /** Sandbox chạy shell hiệu dụng để hiển thị. Phạm vi duyệt và policy được đánh giá riêng. */
  commandSandbox: z.enum(['disabled', 'escape', 'excluded', 'sandboxed']).optional(),
  /** Chi tiết kiểm duyệt đã redact. Đích cấp quyền và phạm vi vẫn giữ tách biệt. */
  review: z
    .strictObject({
      target: z.string().max(8192).optional(),
      cwd: z.string().max(4096).optional(),
      justification: z.string().max(2048).optional(),
      arguments: z.string().max(4096).optional(),
      outsideWorkspace: z.boolean().optional(),
    })
    .optional(),
  scopeHash: z.string().min(8).max(128),
  createdAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  diffPreview: z.string().optional(),
  /** Subagent đã kích hoạt prompt xin quyền này, khi được yêu cầu từ hội thoại con (Wave 2 S5). */
  subagent: z
    .strictObject({
      agentId: z.string().min(1).max(100),
      agentType: z.string().min(1).max(64),
      description: z.string().min(1).max(200),
    })
    .optional(),
  /** Các mức duyệt có thể dùng để trả lời prompt này, theo thứ tự hiển thị (Codex `available_decisions`). */
  decisions: z.array(permissionDecisionKindSchema).min(1).max(3).default(['once', 'session']),
  /** Rule Allow cấp dự án mà `always` sẽ lưu; chỉ có mặt đúng lúc `decisions` bao gồm `always`. */
  alwaysRule: z.string().max(520).optional(),
  status: z
    .enum(['pending', 'approved_once', 'approved_session', 'approved_always', 'denied', 'expired'])
    .default('pending'),
});
export type PermissionPromptRequest = z.infer<typeof permissionPromptRequestSchema>;

export const permissionPromptResolutionSchema = z.strictObject({
  approvalId: z.string().uuid(),
  scopeHash: z.string().min(8).max(128),
  decision: permissionScopeSchema,
  resolvedAt: z.string().datetime(),
});
export type PermissionPromptResolution = z.infer<typeof permissionPromptResolutionSchema>;

/**
 * Chế độ quyền của session (ADR 0061, thay mô hình Codex của ADR 0040/0053/0055). Bốn chế độ
 * theo Claude Code: Shift+Tab xoay vòng, `/permissions` hiển thị, `--permission-mode`
 * và `permissions.defaultMode` chọn chế độ khởi đầu.
 * - default: sửa file phải hỏi; lệnh phải hỏi trừ khi có rule cho phép hoặc chạy trong OS
 *   sandbox với `sandbox.autoAllowBashIfSandboxed`; đọc file thường được tự do.
 * - acceptEdits: sửa trong thư mục làm việc (và `additionalDirectories`) được duyệt sẵn;
 *   lệnh theo chế độ `default`.
 * - plan: tra cứu chỉ đọc; sửa đổi, lệnh thường và mạng bị từ chối.
 * - bypassPermissions: bỏ qua các prompt thường (`--dangerously-skip-permissions`). Thư mục
 *   làm việc bên ngoài của lệnh vẫn cần duyệt. OS sandbox và các chặn cứng vẫn áp dụng.
 * Chế độ chỉ quyết định phần policy và rule để lại là `ask`; deny rule (và đường dẫn bảo vệ) luôn thắng.
 */
export const permissionModeSchema = z.enum(['default', 'acceptEdits', 'plan', 'bypassPermissions']);
export type PermissionMode = z.infer<typeof permissionModeSchema>;
export const PERMISSION_MODES: readonly PermissionMode[] = permissionModeSchema.options;
export const DEFAULT_PERMISSION_MODE: PermissionMode = 'default';
/** Thứ tự Shift+Tab giống Claude Code: default -> acceptEdits -> plan -> default (bypass chỉ khi session khởi chạy bằng nó). */
export const PERMISSION_MODE_CYCLE: readonly PermissionMode[] = ['default', 'acceptEdits', 'plan'];
export const PERMISSION_MODE_LABELS: Record<PermissionMode, string> = {
  default: 'default',
  acceptEdits: 'accept edits',
  plan: 'plan mode',
  bypassPermissions: 'bypass permissions',
};
/** Hiển thị mỗi khi vào chế độ bypassPermissions (`--dangerously-skip-permissions`, `/permissions`). */
export const BYPASS_PERMISSIONS_WARNING =
  'WARNING: bypassPermissions auto-approves ordinary file edits, commands and sandbox network requests. External working directories still require approval for commands. The OS sandbox (when enabled), deny rules and the audit trail still apply. Use it only in a disposable environment.';

/**
 * Chế độ thực thi nội bộ của một lệnh (không phải cấu hình người dùng): `read-only` và
 * `workspace-write` là OS sandbox, `danger-full-access` đánh dấu lệnh chạy không có sandbox
 * (tắt sandbox, lệnh thuộc excludedCommands, hoặc đã duyệt `dangerouslyDisableSandbox`).
 * Hồ sơ subagent dùng nó làm mức trần (explorer chỉ đọc không bao giờ nhận `workspace-write`).
 */
export const sandboxModeSchema = z.enum(['read-only', 'workspace-write', 'danger-full-access']);
export type SandboxModeSetting = z.infer<typeof sandboxModeSchema>;
export const SANDBOX_MODES: readonly SandboxModeSetting[] = sandboxModeSchema.options;
/** Thứ tự độ chặt: terminal đang chạy không thể siết chặt thêm, chỉ từ chối (`stdin-policy-tightened`). */
export const SANDBOX_MODE_RANK: Record<SandboxModeSetting, number> = {
  'read-only': 0,
  'workspace-write': 1,
  'danger-full-access': 2,
};

/**
 * Nội dung yêu cầu quyền đang hỏi, xét theo góc độ chế độ quyền:
 * - `read` / `secret`: đọc file; file có tên nhạy cảm phải hỏi;
 * - `edit`: ghi file bên trong các thư mục được phép;
 * - `sandboxed-command`: lệnh chạy trong OS sandbox khi bật `autoAllowBashIfSandboxed`;
 * - `command`: mọi lệnh khác (tắt sandbox hoặc tắt auto-allow, lệnh ngoại lệ, nhập terminal vào lệnh đó);
 * - `escalation`: `dangerouslyDisableSandbox` - chạy một lệnh ngoài sandbox;
 * - `network`: kết nối của lệnh trong sandbox tới domain chưa được phép;
 * - `other`: web, MCP và các loại còn lại.
 */
export type PermissionKind =
  'read' | 'secret' | 'edit' | 'sandboxed-command' | 'command' | 'escalation' | 'network' | 'other';

/** Giải thích một dòng hiển thị khi Shift+Tab hoặc /permissions đổi chế độ. */
export const PERMISSION_MODE_HINTS: Record<PermissionMode, string> = {
  default: 'Asks before file edits and commands that need approval. Known-safe commands can run automatically.',
  acceptEdits: 'File edits in the working directory are approved; commands follow default.',
  plan: 'Read-only. Known-safe commands are available. Edits, other commands and network are refused.',
  bypassPermissions: 'Skips ordinary prompts. Commands in external directories still require approval.',
};

/**
 * Các rule quyền (ADR 0028, 0061), viết giống Claude Code: `Bash`, `Bash(npm run test:*)`,
 * `Read(./src/**)`, `Edit(**\/*.ts)` (`Write(...)` là bí danh), `WebFetch(domain:example.com)`,
 * `WebSearch`, `mcp__server__tool` và `Tool(name)` riêng của Cosmew. Đường dẫn tương đối với thư mục
 * làm việc (`/x` tương đối gốc dự án, `//x` là tuyệt đối). Chúng chỉ quyết định các yêu cầu
 * vốn sẽ hỏi; các chặn cứng (ngoài workspace, `.git`, state của Cosmew) vẫn giữ nguyên.
 */
export const PERMISSION_RULE_TOOLS = ['Bash', 'Read', 'Edit', 'WebFetch', 'WebSearch', 'Tool', 'Mcp'] as const;
export type PermissionRuleTool = (typeof PERMISSION_RULE_TOOLS)[number];
/** Các tool của rule có đích là lệnh shell. */
export const COMMAND_RULE_TOOLS: readonly PermissionRuleTool[] = ['Bash'];
const RULE_PATTERN =
  /^(?:(?:Bash|Read|Edit|Write|WebFetch|WebSearch|Tool)(?:\([^()\n\u0000-\u001f]{1,500}\))?|mcp__[A-Za-z0-9_-]+(?:__[A-Za-z0-9_*-]+)?)$/;
/** Một rule viết trong settings; `Write(...)` được chuẩn hóa thành `Edit(...)`. */
export const permissionRuleSchema = z
  .string()
  .max(520)
  .regex(RULE_PATTERN)
  .transform(rule => (rule.startsWith('Write') ? 'Edit' + rule.slice(5) : rule));
export const permissionRuleSetSchema = z.strictObject({
  allow: z.array(permissionRuleSchema).max(200),
  ask: z.array(permissionRuleSchema).max(200),
  deny: z.array(permissionRuleSchema).max(200),
});
export type PermissionRuleSet = z.infer<typeof permissionRuleSetSchema>;
export type PermissionRuleEffect = keyof PermissionRuleSet;
export interface PermissionRuleRequest {
  tool: PermissionRuleTool;
  target: string;
  /**
   * Danh sách đường dẫn tường minh tùy chọn cho request Read/Edit nhiều file để tên file chứa `, ` được
   * đánh giá nguyên văn mà không phải tách chuỗi nhập nhằng.
   */
  targets?: readonly string[];
  /**
   * Chỉ dành cho Bash (ADR 0040, Codex `commands_for_exec_policy`): các lệnh con đã parse, hoặc null với
   * script không parse được (coi như lệnh mờ không khớp allow rule nào). Vắng mặt: tách văn bản kiểu cũ.
   */
  segments?: string[] | null;
}

/** Nơi lưu file settings (ADR 0061). `cli` là lớp phủ khi khởi chạy (`--allowedTools`, `--disallowedTools`) và không lưu xuống đĩa. */
export type PermissionSettingsScope = 'user' | 'project' | 'local';
export const PERMISSION_SETTINGS_SCOPES: readonly PermissionSettingsScope[] = ['user', 'project', 'local'];

/** Một file settings theo cách `/permissions` hiển thị. */
export interface PermissionSettingsFileInfo {
  scope: PermissionSettingsScope;
  path: string;
  exists: boolean;
  /** File trong repo chỉ có hiệu lực sau khi người dùng duyệt đúng nội dung; user settings luôn có hiệu lực. */
  trusted: boolean;
  rules: PermissionRuleSet;
  defaultMode?: PermissionMode;
  allowedDomains: string[];
  diagnostics: string[];
}

/** File settings trong repo có nội dung nới lỏng quyền, đang chờ người dùng quyết định. */
export interface PendingSettingsTrust {
  scope: Exclude<PermissionSettingsScope, 'user'>;
  path: string;
  hash: string;
  /** Những quyền sẽ được cấp nếu duyệt, mỗi mục một dòng. */
  grants: string[];
}

/** Mọi dữ liệu bộ máy quyền đọc từ settings, đã hợp nhất và lọc theo trạng thái tin cậy. */
export interface PermissionSettingsSnapshot {
  rules: PermissionRuleSet;
  defaultMode?: PermissionMode;
  /** Các thư mục tuyệt đối mà lệnh và thao tác sửa được phép ghi ngoài thư mục làm việc. */
  additionalDirectories: string[];
  sandbox: {
    enabled: boolean;
    autoAllowBashIfSandboxed: boolean;
    excludedCommands: string[];
    allowUnsandboxedCommands: boolean;
    allowedDomains: string[];
  };
  /** Các lifecycle hook đáng tin cậy hợp nhất theo thứ tự thực thi (user -> project -> local). */
  hooks?: ConfiguredHook[];
  /** Số lượng hook trong các file settings repo chưa tin cậy đang chờ người dùng duyệt. */
  untrustedHooksCount?: number;
  files: PermissionSettingsFileInfo[];
  pendingTrust: PendingSettingsTrust[];
  diagnostics: string[];
}

/**
 * Port settings mà SDK đọc (do composition root sở hữu các file triển khai).
 * Các thao tác ghi là hành động của người dùng (`/permissions`, trả lời `always`) và được tin cậy ngay.
 */
export type SandboxSettingsPatch = Partial<
  Pick<PermissionSettingsSnapshot['sandbox'], 'enabled' | 'autoAllowBashIfSandboxed' | 'allowUnsandboxedCommands'>
> & {excludeCommand?: string};

export interface StoredSettingsHookEntry {
  id: string;
  scope: PermissionSettingsScope;
  filePath: string;
  trusted: boolean;
  event: HookEventName;
  matcher?: string;
  matcherIndex: number;
  handlerIndex: number;
  definition: HookHandlerDefinition;
  configured: ConfiguredHook;
}

export interface PermissionSettingsPort {
  /** Hành động tường minh của người dùng; chỉ ghi vào user settings. */
  updateSandbox?(patch: SandboxSettingsPatch): void;
  /** Hành động `/add-dir` tường minh của người dùng; mặc định chỉ sống trong phiên trừ khi `persist: true` lưu vào local settings. */
  addAdditionalDirectory?(directory: string, options?: {persist?: boolean}): string;
  snapshot(): PermissionSettingsSnapshot;
  addRule(scope: PermissionSettingsScope, effect: PermissionRuleEffect, rule: string): void;
  removeRule(scope: PermissionSettingsScope, effect: PermissionRuleEffect, rule: string): void;
  addAllowedDomain(scope: PermissionSettingsScope, domain: string): void;
  /** Duyệt đúng nội dung một file: lưu bền vững (`always`) hoặc chỉ cho phiên này. */
  trust(path: string, hash: string, persist: boolean): void;
  /** Liệt kê toàn bộ hook thuộc settings (đang bật, tắt và chưa tin cậy) kèm định vị ổn định cho Hooks Studio. */
  listHooks?(): StoredSettingsHookEntry[];
  /** Thêm một hook handler đã xác thực vào file settings của phạm vi đích (không bao giờ tự tin cậy file repo chưa duyệt). */
  addHook?(
    scope: PermissionSettingsScope,
    event: HookEventName,
    definition: HookHandlerDefinition,
    matcher?: string,
  ): StoredSettingsHookEntry;
  /** Cập nhật một mục hook thuộc settings hiện có dựa trên locator id ổn định. */
  updateHook?(
    id: string,
    event: HookEventName,
    definition: HookHandlerDefinition,
    matcher?: string,
    targetScope?: PermissionSettingsScope,
  ): StoredSettingsHookEntry;
  /** Xóa một mục hook thuộc settings hiện có dựa trên locator id ổn định. */
  removeHook?(id: string): boolean;
  /** Bật/tắt `enabled` trên một mục hook thuộc settings hiện có dựa trên locator id ổn định. */
  setHookEnabled?(id: string, enabled: boolean): StoredSettingsHookEntry;
  /** Trả về đường dẫn chuẩn hóa của các file settings theo từng phạm vi để Studio hiển thị. */
  settingsPaths?(): Readonly<Record<PermissionSettingsScope, string>>;
}
