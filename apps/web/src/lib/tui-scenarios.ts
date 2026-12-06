import type {Locale} from './site-config';
import type {McpDoctorReport, McpServerItem, PendingApproval, TaskItem, TranscriptEntry} from './tui-runtime';

export const TUI_MODELS = ['claude-sonnet-4.5', 'gpt-5.2', 'gemini-2.5-pro', 'deepseek-r1'] as const;
export type TuiModelId = (typeof TUI_MODELS)[number];

export const TUI_EFFORTS = ['low', 'medium', 'high'] as const;
export type TuiEffortLevel = (typeof TUI_EFFORTS)[number];

export const TUI_WORKSPACE_FILES = [
  'packages/security/src/tool-policy.ts',
  'packages/core/src/tool-dispatcher.ts',
  'packages/workspace/src/canonical-path.ts',
  'packages/persistence/src/sqlite-wal.ts',
  'packages/security/src/sandbox-proxy.ts',
  'apps/cli/src/exec-command.ts',
  '.cosmew/settings.json',
] as const;

export const TUI_SKILLS = ['tdd', 'diagnosing-bugs', 'codebase-design'] as const;

export interface SlashCommandSpec {
  readonly cmd: string;
  readonly argsHint?: string;
  readonly requiresArg?: boolean;
  readonly summary: Record<Locale, string>;
}

const cmd = (name: string, en: string, vi: string, argsHint?: string, requiresArg?: boolean): SlashCommandSpec => ({
  cmd: name,
  ...(argsHint ? {argsHint} : {}),
  ...(requiresArg ? {requiresArg} : {}),
  summary: {en, vi},
});

export const TUI_SLASH_COMMANDS: readonly SlashCommandSpec[] = [
  cmd('/help', 'Show interactive commands and shortcuts', 'Hiển thị lệnh và phím tắt TUI'),
  cmd('/sandbox', 'Toggle OS Seatbelt / Bubblewrap sandbox', 'Bật/tắt cô lập Sandbox OS', '[on|off]'),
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
  cmd('/chat', 'Open main transcript & diff workspace', 'Mở tab hội thoại & patch chính'),
  cmd('/review', 'Audit working-tree changes with read-only checks', 'Kiểm tra diff hiện tại trong repo'),
  cmd('/diff', 'Print current security patch diff in transcript', 'In lại bản vá diff hiện tại'),
  cmd('/mcp', 'Manage user MCP servers or run OAuth diagnostics', 'Mở tab MCP hoặc chạy doctor', '[doctor <server>]'),
  cmd('/tasks', 'Inspect background shells & subagents', 'Mở trình theo dõi shell nền & subagent'),
  cmd('/agents', 'Spawn a read-only subagent worker into /tasks', 'Phái thêm subagent chỉ đọc vào /tasks'),
  cmd('/compact', 'Compact transcript & reduce prompt footprint', 'Nén ngữ cảnh giảm dung lượng prompt'),
  cmd('/context', 'Show token budget breakdown across subsystems', 'Xem phân bổ token theo thành phần'),
  cmd('/usage', 'Show provider token attribution for this session', 'Xem thống kê token tiêu thụ phiên'),
  cmd('/doctor', 'Run runtime, keyring, and dispatcher health check', 'Chẩn đoán hệ thống & bảo mật'),
  cmd('/resume', 'Verify durable SQLite WAL checkpoint readiness', 'Kiểm tra checkpoint SQLite WAL'),
  cmd('/fork', 'Branch a clean checkpoint from current session', 'Tách nhánh hội thoại từ phiên hiện tại'),
  cmd('/login', 'Verify OS Keyring credentials & OAuth state', 'Kiểm tra xác thực Keyring & OAuth'),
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

export const DEFAULT_POLICY_DIFF = {
  file: 'packages/security/src/tool-policy.ts',
  removed: ['91 - const resolved = resolve(workspaceRoot, targetPath);'],
  added: [
    '91 + const canonical = realpathSync(resolve(workspaceRoot, targetPath));',
    "92 + if (!isWithinRoots(canonical, trustedRoots)) return decision('ask', 'outside-root');",
  ],
} as const;

export interface TargetScenario {
  readonly file: string;
  readonly command: string;
  readonly removed: readonly string[];
  readonly added: readonly string[];
  readonly explanation: Record<Locale, string>;
}

const DEFAULT_SCENARIO: TargetScenario = {
  ...DEFAULT_POLICY_DIFF,
  command: 'bun test packages/security',
  explanation: {
    en: 'packages/security/src/tool-policy.ts evaluates rules strictly in order deny > ask > allow > mode and ignores untrusted repo widenings.',
    vi: 'packages/security/src/tool-policy.ts đánh giá luật theo thứ tự deny > ask > allow > mode và luôn bỏ qua cài đặt repo tự ý nới quyền.',
  },
};

const SCENARIO_RULES: ReadonlyArray<{keywords: readonly string[]; scenario: TargetScenario}> = [
  {
    keywords: ['sandbox-proxy', 'dns', 'proxy', 'seatbelt'],
    scenario: {
      file: 'packages/security/src/sandbox-proxy.ts',
      command: 'bun test packages/security',
      removed: ['54 - if (ip === "127.0.0.1") return allowLocalhost();'],
      added: [
        '54 + if (isPrivateOrLoopbackIp(resolvedIp) && host !== "localhost")',
        '55 +   return blockSocket("ERR_PRIVATE_DNS_REBINDING");',
      ],
      explanation: {
        en: 'packages/security/src/sandbox-proxy.ts enforces HTTP/CONNECT domain checks and drops any hostname resolving to private/ULA IP ranges.',
        vi: 'packages/security/src/sandbox-proxy.ts kiểm tra domain cho HTTP/CONNECT proxy và chặn mọi tên miền phân giải về dải IP private.',
      },
    },
  },
  {
    keywords: ['sqlite', 'wal', 'persistence'],
    scenario: {
      file: 'packages/persistence/src/sqlite-wal.ts',
      command: 'bun test packages/persistence',
      removed: ['38 - db.exec("PRAGMA synchronous = NORMAL;");'],
      added: [
        '38 + db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;");',
        '39 + writeRedactedCheckpoint(sessionId, redactSecrets(turnPayload));',
      ],
      explanation: {
        en: 'packages/persistence/src/sqlite-wal.ts commits bounded, secret-redacted WAL checkpoints so interrupted tasks can /resume without re-running tools.',
        vi: 'packages/persistence/src/sqlite-wal.ts ghi checkpoint WAL đã lọc bỏ bí mật để task bị ngắt vẫn /resume nguyên trạng mà không chạy lại tool.',
      },
    },
  },
  {
    keywords: ['dispatcher', 'mcp'],
    scenario: {
      file: 'packages/core/src/tool-dispatcher.ts',
      command: 'bun test packages/core',
      removed: ['64 - return handler.execute(call.args);'],
      added: [
        '64 + const verdict = await security.evaluate(validateSchema(call), cwd);',
        '65 + return auditAndRedact(await executeWithGrant(verdict, call));',
      ],
      explanation: {
        en: 'packages/core/src/tool-dispatcher.ts funnels every built-in and MCP tool call through validate -> canonicalize -> policy -> approval -> audit.',
        vi: 'packages/core/src/tool-dispatcher.ts bắt buộc mọi tool nội bộ lẫn MCP đi qua chuỗi validate -> canonicalize -> policy -> approval -> audit.',
      },
    },
  },
  {
    keywords: ['canonical', 'workspace', 'root'],
    scenario: {
      file: 'packages/workspace/src/canonical-path.ts',
      command: 'bun test packages/workspace',
      removed: ['22 - return path.resolve(cwd, inputPath);'],
      added: [
        '22 + const real = fs.realpathSync.native(path.resolve(cwd, inputPath));',
        '23 + return assertOutsideProtectedDirs(real, [".git", ".cosmew"]);',
      ],
      explanation: {
        en: 'packages/workspace/src/canonical-path.ts resolves symlinks natively and marks paths outside trustedRoots for isolated user confirmation.',
        vi: 'packages/workspace/src/canonical-path.ts giải mã symlink bản địa và đánh dấu path ngoài trustedRoots để hỏi quyền từng lần.',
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

export interface QuickTryChip {
  readonly label: string;
  readonly value: string;
  readonly runNow: boolean;
}

export function getQuickTryChips(locale: Locale): readonly QuickTryChip[] {
  const isVi = locale === 'vi';
  return [
    {label: '/sandbox', value: '/sandbox', runNow: true},
    {label: '/review', value: '/review', runNow: true},
    {label: '/usage', value: '/usage', runNow: true},
    {label: '/compact', value: '/compact', runNow: true},
    {label: '/doctor', value: '/doctor', runNow: true},
    {label: '@tool-policy.ts', value: '@packages/security/src/tool-policy.ts ', runNow: false},
    {
      label: isVi ? 'Vá DNS proxy sandbox' : 'Patch DNS rebinding check',
      value: isVi
        ? 'Vá kiểm tra DNS rebinding trong @packages/security/src/sandbox-proxy.ts'
        : 'Patch DNS rebinding check in @packages/security/src/sandbox-proxy.ts',
      runNow: true,
    },
  ];
}

export function createInitialScenarioData(locale: Locale): {
  entries: TranscriptEntry[];
  pendingApproval: PendingApproval;
  mcpServers: McpServerItem[];
  mcpDoctorReport: McpDoctorReport;
  tasks: TaskItem[];
} {
  const isVi = locale === 'vi';
  return {
    entries: [
      {
        id: 'init-user',
        kind: 'user',
        text: isVi
          ? 'Siết chặt kiểm tra symlink ngoài workspace trước khi chạy apply_patch.'
          : 'Harden outside-workspace symlink checks before applying patches.',
      },
      {
        id: 'init-think',
        kind: 'thinking',
        summary: isVi
          ? 'Suy luận · effort: high · đang kiểm tra packages/security/src/tool-policy.ts'
          : 'Thinking · effort: high · checking packages/security/src/tool-policy.ts',
        detail: isVi
          ? 'Xác minh realpathSync() chạy trước khi so sánh với trustedRoots và không lộ path .git.'
          : 'Verifies realpathSync() runs before trustedRoots prefix boundary checks and .git guards.',
      },
      {
        id: 'init-tool',
        kind: 'tool',
        badge: '[read]',
        summary: isVi
          ? 'packages/security/src/tool-policy.ts (dòng 88-96)'
          : 'packages/security/src/tool-policy.ts (lines 88-96)',
        latency: '2.1ms',
        dispatcherTrace: 'ToolDispatcher: validate(schema) ✓ -> realpath(cwd) ✓ -> policy(allow Read) ✓ -> redact(0) ✓',
      },
      {id: 'init-diff', kind: 'diff', ...DEFAULT_POLICY_DIFF},
    ],
    pendingApproval: {
      id: 'init-gate',
      capability: 'patch+bash',
      baseCapability: 'patch+bash',
      file: 'packages/security/src/tool-policy.ts',
      command: 'bun test packages/security',
      alwaysRule: 'Edit(packages/security/src/tool-policy.ts)+Bash(bun test packages/security)',
      summary: {
        en: 'Awaiting confirmation for patch + command: bun test packages/security',
        vi: 'Yêu cầu duyệt patch & lệnh: bun test packages/security',
      },
      passOutput: {
        en: '$ bun test packages/security  ->  38 pass, 0 fail [184ms]',
        vi: '$ bun test packages/security  ->  38 đạt, 0 lỗi [184ms]',
      },
    },
    mcpServers: [
      {
        id: 'context7',
        name: 'context7',
        transport: 'http',
        toolsCount: 14,
        enabled: true,
        authKind: 'public',
        sampleTools: ['resolve_library_id', 'query_docs'],
      },
      {
        id: 'github',
        name: 'github',
        transport: 'http · oauth',
        toolsCount: 42,
        lazySearch: true,
        enabled: true,
        authKind: 'oauth',
        sampleTools: ['get_pull_request', 'list_commits', 'create_review_comment'],
      },
      {
        id: 'postgres-ro',
        name: 'postgres-ro',
        transport: 'stdio',
        toolsCount: 6,
        enabled: false,
        authKind: 'env',
        sampleTools: ['query_readonly', 'describe_table'],
      },
    ],
    mcpDoctorReport: {
      server: 'github',
      ok: true,
      line: isVi
        ? 'OAuth token hợp lệ · OS Keyring OK · schema giới hạn (<= 8 KiB)'
        : 'OAuth token valid · keyring backend ok · schema bounded (<= 8 KiB)',
    },
    tasks: [
      {
        id: 'bg-01',
        kind: 'shell',
        label: isVi ? 'shell (nền Ctrl+B)' : 'shell (Ctrl+B)',
        target: 'bun test packages/security',
        status: 'running',
        elapsedSec: 1.8,
        logs: isVi
          ? [
              '$ bun test packages/security',
              '[ToolDispatcher] capability=exec_command · cwd=~/workspace/api-service',
              'đang chạy: tool-policy.test.ts (24/38)...',
            ]
          : [
              '$ bun test packages/security',
              '[ToolDispatcher] capability=exec_command · cwd=~/workspace/api-service',
              'running: tool-policy.test.ts (24/38)...',
            ],
        rawPayload: '{"tool":"exec_command","background":true,"cwd":"/Users/dev/workspace/api-service"}',
      },
      {
        id: 'ag-01',
        kind: 'subagent',
        label: 'subagent',
        target: isVi ? 'security-auditor (chế độ plan)' : 'security-auditor (plan)',
        status: 'inspecting',
        elapsedSec: 4.2,
        logs: isVi
          ? [
              '[subagent:ag-01] mode=plan (chỉ đọc) · mục tiêu=packages/security',
              '[read] packages/security/src/sandbox-proxy.ts (dòng 1-85)',
              'Đang kiểm tra chống DNS rebinding & danh sách chặn CIDR nội bộ...',
            ]
          : [
              '[subagent:ag-01] mode=plan (read-only) · target=packages/security',
              '[read] packages/security/src/sandbox-proxy.ts (lines 1-85)',
              'Checking DNS rebinding protection & private CIDR blacklist...',
            ],
        rawPayload: '{"conversationId":"ag-01","mode":"plan","tools":["Read","Grep","Glob"]}',
      },
      {
        id: 'ag-02',
        kind: 'subagent',
        label: 'subagent',
        target: isVi ? 'docs-verifier (chế độ plan)' : 'docs-verifier (plan)',
        status: 'completed',
        elapsedSec: 2.6,
        logs: isVi
          ? [
              '[subagent:ag-02] mode=plan · đã đối chiếu ADR-0061 & bảng phân quyền CLI',
              'Kết quả: 0 sai lệch giữa docs/contracts và luật ToolDispatcher.',
            ]
          : [
              '[subagent:ag-02] mode=plan · verified ADR-0061 & CLI permissions table',
              'Result: 0 drift between docs/contracts and ToolDispatcher rules.',
            ],
        rawPayload: '{"conversationId":"ag-02","mode":"plan","status":"completed","findings":0}',
      },
    ],
  };
}
