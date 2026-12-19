import {z} from 'zod';
import {SKILL_VISIBILITIES} from '../agent/skills';
import {selectionSchema} from '../core/primitives';
import {turnBudgetSchema} from '../telemetry/context-budget';
import {appearanceSchema, partialAppearanceSchema} from '../tui/appearance';
import {accountSchema, cacheSchema, providerSchema} from './provider';

/**
 * Các rule lưu bởi mô hình quyền cũ (ADR 0028/0055) có thể vẫn dùng dạng không còn tồn tại
 * (`Network(...)`, `Unsandboxed(...)`), nên cấu trúc lưu giữ độ lỏng; bước di trú settings
 * (ADR 0061) chuyển chúng sang file settings local và xóa mục cũ.
 */
const legacyRuleList = z.array(z.string().max(520)).max(200);
const legacyPermissionRuleSetSchema = z.strictObject({
  allow: legacyRuleList,
  ask: legacyRuleList,
  deny: legacyRuleList,
});

export const settingsSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    /** Định danh host cục bộ ổn định cho ChatGPT OAuth, không chứa thông tin xác thực (ADR 0050). */
    chatgptHostID: z.string().uuid().optional(),
    providers: z.array(providerSchema).max(100),
    accounts: z.array(accountSchema).max(200),
    activeAccountId: z.string().uuid().nullable(),
    selection: selectionSchema.nullable(),
    projects: z.record(z.string(), selectionSchema),
    catalogs: z.array(cacheSchema).max(200),
    reasoningPreferences: z.record(z.string(), z.string().min(1).max(40)).optional(),
    sessionModes: z.record(z.string().uuid(), z.enum(['chat', 'plan', 'review'])).optional(),
    agentPreferences: z.strictObject({turnBudget: turnBudgetSchema.optional()}).optional(),
    appearance: appearanceSchema.optional(),
    projectSkillOverrides: z
      .record(z.string(), z.record(z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/), z.enum(SKILL_VISIBILITIES)))
      .optional(),
    projectAppearances: z.record(z.string(), partialAppearanceSchema).optional(),
    /** Rule quyền dự án theo đường dẫn workspace (ADR 0028); tùy chọn để các file cũ vẫn nạp được. */
    projectPermissionRules: z.record(z.string(), legacyPermissionRuleSetSchema).optional(),
    /**
     * Mã băm nội dung của các file settings trong repo đã được người dùng duyệt (ADR 0061), theo đường dẫn
     * tuyệt đối. File đổi nội dung sẽ có mã băm khác và quay lại trạng thái không tin cậy.
     */
    trustedProjectSettings: z.record(z.string(), z.array(z.string().regex(/^[0-9a-f]{64}$/)).max(50)).optional(),
    /** Các workspace chuẩn hóa đã được tin cậy tường minh cho truy cập thư mục tương tác (chấp thuận bền vững kiểu Claude). */
    trustedWorkspaces: z.array(z.string().min(1).max(4096)).max(1000).optional(),
    /** Các cặp tài khoản+model được chọn gần nhất, mới nhất trước (ADR 0135, contract 1.76). */
    recentModels: z.array(selectionSchema).max(20).optional(),
    /** Cặp tài khoản+model do người dùng ghim tùy chọn cho tính năng tạo ảnh tích hợp (ADR 0200, contract 1.116). */
    imageSelection: selectionSchema.nullable().optional(),
    /** Cặp tài khoản+model do người dùng ghim tùy chọn cho tính năng phiên âm giọng nói (ADR 0203, contract 1.119). */
    voiceSelection: selectionSchema.nullable().optional(),
  })
  .superRefine((settings, ctx) => {
    const unique = (values: string[]) => new Set(values).size === values.length;
    const validAccount = (id: string) => settings.accounts.some(a => a.id === id && a.status !== 'logged-out');
    if (
      !unique(settings.providers.map(p => p.id)) ||
      !unique(settings.accounts.map(a => a.id)) ||
      !unique(settings.accounts.map(a => a.alias)) ||
      !unique(settings.catalogs.map(c => `${c.accountId}\u0000${c.providerFingerprint}`))
    )
      ctx.addIssue({code: 'custom', message: 'Duplicate identity'});
    const keys = settings.accounts.flatMap(a => (a.credential.kind === 'keyring' ? [a.credential.key] : []));
    if (
      !unique(keys) ||
      settings.accounts.some(a => !settings.providers.some(p => p.id === a.providerId)) ||
      settings.catalogs.some(c => !settings.accounts.some(a => a.id === c.accountId))
    )
      ctx.addIssue({code: 'custom', message: 'Invalid identity reference'});
    if (
      (settings.activeAccountId && !validAccount(settings.activeAccountId)) ||
      (settings.selection && !validAccount(settings.selection.accountId)) ||
      (settings.imageSelection && !validAccount(settings.imageSelection.accountId)) ||
      (settings.voiceSelection && !validAccount(settings.voiceSelection.accountId)) ||
      Object.values(settings.projects).some(p => !validAccount(p.accountId))
    )
      ctx.addIssue({code: 'custom', message: 'Invalid selection'});
  });
export type Settings = z.infer<typeof settingsSchema>;
export const emptySettings = (): Settings => ({
  schemaVersion: 1,
  providers: [],
  accounts: [],
  activeAccountId: null,
  selection: null,
  projects: {},
  catalogs: [],
});
export interface SettingsStore {
  read(): Settings;
  update(change: (settings: Settings) => void): void;
}

/**
 * Bên thực thi coding agent (ADR 0029, 0049). Cosmew luôn nắm vòng lặp và mọi tool dự án;
 * provider chỉ trả lời request API. `chat-only`: chưa cấp quyền thư mục nên không có tool dự án.
 */
export type ExecutionBackendKind = 'hannes' | 'chat-only';
export interface ExecutionBackend {
  kind: ExecutionBackendKind;
  loopOwner: 'hannes';
  toolOwner: 'hannes' | 'none';
  label: string;
}
export function executionBackendFor(options: {toolsEnabled: boolean}): ExecutionBackend {
  return options.toolsEnabled
    ? {kind: 'hannes', loopOwner: 'hannes', toolOwner: 'hannes', label: 'Cosmew agent · Cosmew tools'}
    : {
        kind: 'chat-only',
        loopOwner: 'hannes',
        toolOwner: 'none',
        label: 'Cosmew agent · tools off (no folder consent)',
      };
}
