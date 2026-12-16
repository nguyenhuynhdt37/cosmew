import type {Locale} from './site-config';
import {DEFAULT_POLICY_DIFF, createInitialScenarioData} from './tui/scenarios-initial';
import {
  TUI_EFFORTS,
  TUI_MODELS,
  type McpServerItem,
  type QuickTryChip,
  type SlashCommandSpec,
  type TargetScenario,
  type TuiEffortLevel,
  type TuiModelId,
} from './tui-types';

export {
  DEFAULT_POLICY_DIFF,
  TUI_EFFORTS,
  TUI_MODELS,
  createInitialScenarioData,
  type QuickTryChip,
  type SlashCommandSpec,
  type TargetScenario,
  type TuiEffortLevel,
  type TuiModelId,
};

/** Các tệp thực sự tồn tại trong repository Cosmew để gợi ý @file chính xác. */
export const TUI_WORKSPACE_FILES = [
  'packages/security/src/policy/main.ts',
  'packages/security/src/policy/secret-files.ts',
  'packages/security/src/policy/network-policy.ts',
  'packages/tools/src/dispatch/main.ts',
  'packages/tools/src/working-roots.ts',
  'packages/persistence/src/database.ts',
  '.cosmew/settings.json',
] as const;

export const TUI_SKILLS = ['tdd', 'diagnosing-bugs', 'codebase-design'] as const;

const cmd = (name: string, en: string, vi: string, argsHint?: string, requiresArg?: boolean): SlashCommandSpec => ({
  cmd: name,
  ...(argsHint ? {argsHint} : {}),
  ...(requiresArg ? {requiresArg} : {}),
  summary: {en, vi},
});

export const TUI_SLASH_COMMANDS: readonly SlashCommandSpec[] = [
  cmd('/help', 'Show interactive commands and shortcuts', 'Hiển thị lệnh và phím tắt TUI'),
  cmd(
    '/search',
    'Configure Web Search provider & encrypted SecureVault API keys',
    'Cấu hình Web Search và khóa API trong SecureVault',
    '[status|auto|test]',
  ),
  cmd(
    '/sandbox',
    'Toggle OS Seatbelt / Bubblewrap sandbox (OFF by default)',
    'Bật/tắt cô lập Sandbox OS (tắt mặc định)',
    '[on|off]',
  ),
  cmd(
    '/permissions',
    'Inspect rule order and active session grants',
    'Xem luật quyền và grant hiện tại',
    '[default|acceptEdits|plan]',
  ),
  cmd('/model', 'Switch active direct model API', 'Đổi API model đang chạy', '<model-id>', true),
  cmd('/effort', 'Tune reasoning effort budget', 'Chỉnh mức độ suy luận', '<low|medium|high>', true),
  cmd('/theme', 'Switch TUI palette preset', 'Đổi bảng màu TUI', '<preset>', true),
  cmd('/plan', 'Switch immediately to read-only /plan mode', 'Chuyển sang chế độ chỉ đọc /plan'),
  cmd('/chat', 'Return to main transcript & side diff workspace', 'Quay về màn hình hội thoại & bảng diff'),
  cmd('/diff', 'Toggle the live side Diff panel and print current patch', 'Bật/tắt bảng Diff bên phải và xem bản vá'),
  cmd('/review', 'Audit working-tree changes with read-only checks', 'Kiểm tra diff hiện tại trong repo'),
  cmd(
    '/mcp',
    'Manage user MCP servers or run OAuth diagnostics',
    'Mở studio MCP hoặc chạy doctor',
    '[doctor <server>]',
  ),
  cmd(
    '/extensions',
    'Open unified Extensions Hub (MCP, plugins, hooks, skills, agents)',
    'Mở Extensions Hub hợp nhất (MCP, plugin, hook, skill, agent)',
    '[mcp|plugins|hooks|skills|agents]',
  ),
  cmd('/hooks', 'Inspect lifecycle hooks across 20 events', 'Xem và kiểm tra lifecycle hooks trên 20 sự kiện'),
  cmd('/tasks', 'Inspect background shells & subagents', 'Mở studio theo dõi shell nền & subagent'),
  cmd('/agents', 'Spawn a read-only subagent worker into /tasks', 'Phái thêm subagent chỉ đọc vào /tasks'),
  cmd('/compact', 'Compact transcript & reduce prompt footprint', 'Nén ngữ cảnh giảm dung lượng prompt'),
  cmd('/context', 'Show token budget breakdown across subsystems', 'Xem phân bổ token theo thành phần'),
  cmd('/usage', 'Show provider token attribution for this session', 'Xem thống kê token tiêu thụ phiên'),
  cmd('/doctor', 'Run runtime, SecureVault, and dispatcher health check', 'Chẩn đoán hệ thống & bảo mật'),
  cmd('/resume', 'Verify durable SQLite v17 WAL checkpoint readiness', 'Kiểm tra checkpoint SQLite v17 WAL'),
  cmd('/fork', 'Branch a clean checkpoint from current session', 'Tách nhánh hội thoại từ phiên hiện tại'),
  cmd('/login', 'Verify SecureVault credentials & OAuth state', 'Kiểm tra xác thực SecureVault & OAuth'),
  cmd('/clear', 'Clear current chat transcript buffer', 'Xóa sạch nội dung khung chat'),
];

export const REGISTRY_CANDIDATES: readonly McpServerItem[] = [
  {
    id: 'sentry',
    name: 'sentry',
    transport: 'http · oauth',
    toolsCount: 18,
    lazySearch: true,
    enabled: true,
    authKind: 'oauth',
    sampleTools: ['search_issues', 'get_trace', 'resolve_event'],
    installedFromRegistry: true,
  },
  {
    id: 'playwright-mcp',
    name: 'playwright-mcp',
    transport: 'stdio',
    toolsCount: 11,
    enabled: true,
    authKind: 'public',
    sampleTools: ['browser_navigate', 'screenshot_page', 'click_locator'],
    installedFromRegistry: true,
  },
];

const DEFAULT_SCENARIO: TargetScenario = {
  ...DEFAULT_POLICY_DIFF,
  command: 'bun test tests/security/permission-settings.test.ts',
  explanation: {
    en: 'packages/security/src/policy/main.ts evaluates rules strictly in order deny > ask > allow > mode and ignores untrusted repo widenings.',
    vi: 'packages/security/src/policy/main.ts đánh giá luật theo thứ tự deny > ask > allow > mode và luôn bỏ qua cài đặt repo tự ý nới quyền.',
  },
};

const SCENARIO_RULES: ReadonlyArray<{keywords: readonly string[]; scenario: TargetScenario}> = [
  {
    keywords: ['network-policy', 'dns', 'proxy', 'seatbelt'],
    scenario: {
      file: 'packages/security/src/policy/network-policy.ts',
      command: 'bun test tests/security/sandbox-proxy.test.ts',
      removed: ['54 - if (ip === "127.0.0.1") return allowLocalhost();'],
      added: [
        '54 + if (isPrivateOrLoopbackIp(resolvedIp) && host !== "localhost")',
        '55 +   return blockSocket("ERR_PRIVATE_DNS_REBINDING");',
      ],
      explanation: {
        en: 'packages/security/src/policy/network-policy.ts enforces HTTP/CONNECT domain checks and drops any hostname resolving to private/ULA IP ranges.',
        vi: 'packages/security/src/policy/network-policy.ts kiểm tra domain cho HTTP/CONNECT proxy và chặn mọi tên miền phân giải về dải IP private.',
      },
    },
  },
  {
    keywords: ['database', 'sqlite', 'wal', 'persistence'],
    scenario: {
      file: 'packages/persistence/src/database.ts',
      command: 'bun test tests/contracts/phase2-core-compaction.test.ts',
      removed: ['38 - db.exec("PRAGMA synchronous = NORMAL;");'],
      added: [
        '38 + db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;");',
        '39 + writeRedactedCheckpoint(sessionId, redactSecrets(turnPayload));',
      ],
      explanation: {
        en: 'packages/persistence/src/database.ts commits bounded, secret-redacted SQLite v17 WAL checkpoints so interrupted tasks can /resume without re-running tools.',
        vi: 'packages/persistence/src/database.ts ghi checkpoint SQLite v17 WAL đã lọc bỏ bí mật để task bị ngắt vẫn /resume nguyên trạng mà không chạy lại tool.',
      },
    },
  },
  {
    keywords: ['dispatch', 'dispatcher', 'mcp'],
    scenario: {
      file: 'packages/tools/src/dispatch/main.ts',
      command: 'bun test tests/security/tool-architecture.test.ts',
      removed: ['64 - return handler.execute(call.args);'],
      added: [
        '64 + const verdict = await security.evaluate(validateSchema(call), cwd);',
        '65 + return auditAndRedact(await executeWithGrant(verdict, call));',
      ],
      explanation: {
        en: 'packages/tools/src/dispatch/main.ts funnels every built-in, subagent, and MCP tool call through validate -> normalize -> hooks -> policy -> approval -> revalidate -> execute -> redact -> record.',
        vi: 'packages/tools/src/dispatch/main.ts bắt buộc mọi tool nội bộ, subagent lẫn MCP đi qua chuỗi 9 bước validate -> normalize -> hooks -> policy -> approval -> revalidate -> execute -> redact -> record.',
      },
    },
  },
  {
    keywords: ['working-roots', 'canonical', 'workspace', 'root'],
    scenario: {
      file: 'packages/tools/src/working-roots.ts',
      command: 'bun test tests/workspace/working-roots.test.ts',
      removed: ['22 - return path.resolve(cwd, inputPath);'],
      added: [
        '22 + const real = fs.realpathSync.native(path.resolve(cwd, inputPath));',
        '23 + return assertOutsideProtectedDirs(real, [".git", ".cosmew"]);',
      ],
      explanation: {
        en: 'packages/tools/src/working-roots.ts resolves symlinks natively and marks paths outside trustedRoots for per-operation user confirmation.',
        vi: 'packages/tools/src/working-roots.ts giải mã symlink bản địa và đánh dấu đường dẫn ngoài trustedRoots để hỏi quyền từng thao tác.',
      },
    },
  },
];

export function selectTargetScenario(prompt: string): TargetScenario {
  const mentionMatch = prompt.match(/@([^\s]+)/);
  const hinted = mentionMatch?.[1]?.toLowerCase() ?? '';
  const lower = `${hinted} ${prompt.toLowerCase()}`;
  return SCENARIO_RULES.find(rule => rule.keywords.some(k => lower.includes(k)))?.scenario ?? DEFAULT_SCENARIO;
}

export function getQuickTryChips(locale: Locale): readonly QuickTryChip[] {
  const isVi = locale === 'vi';
  return [
    {label: '/search', value: '/search', runNow: true},
    {label: '/sandbox', value: '/sandbox', runNow: true},
    {label: '/diff', value: '/diff', runNow: true},
    {label: '/review', value: '/review', runNow: true},
    {label: '/doctor', value: '/doctor', runNow: true},
    {
      label: isVi ? 'Vá DNS proxy sandbox' : 'Patch DNS rebinding check',
      value: isVi
        ? 'Vá kiểm tra DNS rebinding trong @packages/security/src/policy/network-policy.ts'
        : 'Patch DNS rebinding check in @packages/security/src/policy/network-policy.ts',
      runNow: true,
    },
  ];
}
