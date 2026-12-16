import type {PermissionModeId} from './cosmew-theme';
import type {ShikiLang} from './shiki-highlight';
import {PUBLIC_SQLITE_SCHEMA_VERSION, type Locale} from './site-config';

export const bi = (en: string, vi: string): Record<Locale, string> => ({en, vi});

export type PolicyScenarioId = 'secret-read' | 'workspace-edit' | 'bash-test' | 'secret-write' | 'untrusted-repo';
export type PolicyVerdict = 'allow' | 'ask' | 'deny';
export type StageStatus = 'pass' | 'ask' | 'deny' | 'skip';

export interface ToolDispatcherStageDef {
  readonly id:
    'validate' | 'normalize' | 'hooks' | 'policy' | 'approval' | 'revalidate' | 'execute' | 'redact' | 'record';
  readonly code: string;
  readonly label: Record<Locale, string>;
  readonly summary: Record<Locale, string>;
}

export const TOOL_DISPATCHER_STAGES: readonly ToolDispatcherStageDef[] = [
  {
    id: 'validate',
    code: '01',
    label: bi('Validate', 'Xác thực'),
    summary: bi(
      'Validates tool name and arguments against strict JSON Schema before touching the filesystem or OS.',
      'Kiểm tra tên công cụ và tham số theo JSON Schema nghiêm ngặt trước khi chạm hệ thống tệp hoặc HĐH.',
    ),
  },
  {
    id: 'normalize',
    code: '02',
    label: bi('Normalize', 'Chuẩn hoá'),
    summary: bi(
      'Resolves symlinks via realpath and checks canonical paths against workspace + trusted additionalDirectories.',
      'Giải mã symlink bằng realpath và đối chiếu đường dẫn chuẩn hoá với workspace + additionalDirectories đã tin cậy.',
    ),
  },
  {
    id: 'hooks',
    code: '03',
    label: bi('Hooks', 'Hooks'),
    summary: bi(
      'Runs trusted PreToolUse hooks (20 lifecycle events); untrusted repository/plugin hooks fail closed.',
      'Chạy PreToolUse hooks đã tin cậy (20 sự kiện vòng đời); hook từ repo/plugin chưa duyệt SHA-256 bị chặn mặc định.',
    ),
  },
  {
    id: 'policy',
    code: '04',
    label: bi('Policy', 'Quy tắc'),
    summary: bi(
      'Evaluates rules strictly in order deny > ask > allow > mode, plus SECRET_FILE_RULES and SHA-256 settings trust.',
      'Đánh giá luật chặt chẽ theo thứ tự deny > ask > allow > mode, kèm SECRET_FILE_RULES và xác thực SHA-256.',
    ),
  },
  {
    id: 'approval',
    code: '05',
    label: bi('Approval', 'Hỏi duyệt'),
    summary: bi(
      'Prompts the user interactively (once / session / always / deny); non-TTY exec denies immediately.',
      'Hỏi xác nhận trực tiếp (1 lần / cả phiên / luôn cho phép / từ chối); chế độ không TTY từ chối ngay.',
    ),
  },
  {
    id: 'revalidate',
    code: '06',
    label: bi('Revalidate', 'Kiểm lại'),
    summary: bi(
      'Re-checks path/symlink, active rules, and abort state right before execution to stop TOCTOU races.',
      'Kiểm tra lại đường dẫn/symlink, quy tắc hiện hành và tín hiệu huỷ ngay trước khi chạy để chống lỗi TOCTOU.',
    ),
  },
  {
    id: 'execute',
    code: '07',
    label: bi('Execute', 'Thực thi'),
    summary: bi(
      'Runs the tool handler; shell commands run inside Seatbelt/Bubblewrap + loopback proxy when sandbox is enabled.',
      'Thực thi công cụ; lệnh shell chạy trong Seatbelt/Bubblewrap + loopback proxy khi người dùng bật sandbox.',
    ),
  },
  {
    id: 'redact',
    code: '08',
    label: bi('Redact', 'Che bí mật'),
    summary: bi(
      'Scrubs registered Vault keys, OAuth tokens, and sensitive env values before returning output to model or UI.',
      'Loại bỏ khóa SecureVault, token OAuth và biến môi trường nhạy cảm trước khi trả kết quả về model hoặc UI.',
    ),
  },
  {
    id: 'record',
    code: '09',
    label: bi('Record', 'Ghi kiểm toán'),
    summary: bi(
      `Writes bounded tool_audit and durable turn checkpoints into SQLite v${PUBLIC_SQLITE_SCHEMA_VERSION} WAL.`,
      `Ghi bản ghi tool_audit có giới hạn và checkpoint bền vững vào SQLite v${PUBLIC_SQLITE_SCHEMA_VERSION} WAL.`,
    ),
  },
];

export interface PolicyScenarioMeta {
  readonly id: PolicyScenarioId;
  readonly toolBadge: string;
  readonly target: string;
  readonly label: Record<Locale, string>;
  readonly adrTag: string;
  readonly lang: ShikiLang;
  readonly snippet: string;
}

export const POLICY_SCENARIOS: readonly PolicyScenarioMeta[] = [
  {
    id: 'secret-read',
    toolBadge: 'read',
    target: '~/.ssh/id_rsa',
    label: bi('Read ~/.ssh/id_rsa', 'Đọc ~/.ssh/id_rsa'),
    adrTag: 'ADR 0061 · SECRET_FILE_RULES',
    lang: 'json',
    snippet: JSON.stringify(
      {tool: 'read', path: '~/.ssh/id_rsa', matchedRule: 'SECRET_FILE_RULES (~/.ssh/**)', decision: 'deny'},
      null,
      2,
    ),
  },
  {
    id: 'workspace-edit',
    toolBadge: 'edit',
    target: 'packages/security/src/policy/main.ts',
    label: bi('Edit project file', 'Sửa tệp trong dự án'),
    adrTag: 'ADR 0038 · ReadLedger',
    lang: 'typescript',
    snippet: [
      '// packages/security/src/policy/main.ts',
      'const canonical = realpathSync(resolve(cwd, targetPath));',
      "if (!isWithinRoots(canonical, trustedRoots)) return {effect: 'ask', reason: 'outside-root'};",
    ].join('\n'),
  },
  {
    id: 'bash-test',
    toolBadge: 'exec_command',
    target: 'bun test packages/security',
    label: bi('Run shell command', 'Chạy lệnh shell'),
    adrTag: 'ADR 0081 · Optional Sandbox',
    lang: 'bash',
    snippet: [
      '# Default: sandbox.enabled = false (regular permission prompt)',
      '# With /sandbox ON: Seatbelt (macOS) / Bubblewrap (Linux) + loopback domain proxy',
      'bun test packages/security',
    ].join('\n'),
  },
  {
    id: 'secret-write',
    toolBadge: 'write',
    target: '.env.local',
    label: bi('Write .env.local', 'Ghi tệp bí mật .env.local'),
    adrTag: 'ADR 0191 · secret-file-write',
    lang: 'typescript',
    snippet: [
      '// ADR 0191: secret-named writes inside workspace always prompt',
      "if (isSecretFilename(canonical)) return {effect: 'ask', reason: 'secret-file-write', bypassAcceptEdits: false};",
    ].join('\n'),
  },
  {
    id: 'untrusted-repo',
    toolBadge: 'settings',
    target: '.cosmew/settings.json',
    label: bi('Untrusted repo allow rule', 'Luật nới quyền từ repo lạ'),
    adrTag: 'ADR 0061 · SHA-256 Trust Gate',
    lang: 'json',
    snippet: JSON.stringify(
      {
        file: '.cosmew/settings.json',
        permissions: {allow: ['Bash(*)']},
        trustStatus: 'unapproved-sha256',
        effective: 'widening rules ignored; tightening deny/ask rules still apply',
      },
      null,
      2,
    ),
  },
];

export interface EvaluatedStage {
  readonly stage: ToolDispatcherStageDef;
  readonly status: StageStatus;
  readonly detail: Record<Locale, string>;
}

export interface PolicyEvaluation {
  readonly scenario: PolicyScenarioMeta;
  readonly mode: PermissionModeId;
  readonly sandboxEnabled: boolean;
  readonly verdict: PolicyVerdict;
  readonly headline: Record<Locale, string>;
  readonly explanation: Record<Locale, string>;
  readonly steps: readonly EvaluatedStage[];
}
