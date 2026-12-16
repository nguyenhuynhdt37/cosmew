import type {Locale} from '../site-config';
import type {
  HistoryDemoItem,
  McpDoctorReport,
  McpServerItem,
  PendingApproval,
  TaskItem,
  TranscriptEntry,
  WebSearchDemoState,
} from '../tui-types';

export const DEFAULT_POLICY_DIFF = {
  file: 'packages/security/src/policy/main.ts',
  removed: ['91 - const resolved = resolve(workspaceRoot, targetPath);'],
  added: [
    '91 + const canonical = realpathSync(resolve(workspaceRoot, targetPath));',
    "92 + if (!isWithinRoots(canonical, trustedRoots)) return decision('ask', 'outside-root');",
  ],
} as const;

export function createInitialWebSearchState(): WebSearchDemoState {
  return {
    preference: 'auto',
    providers: [
      {
        id: 'exa',
        label: 'Exa',
        endpoint: 'https://mcp.exa.ai/mcp',
        envVar: 'EXA_API_KEY',
        keylessFreeTier: true,
        hasVaultKey: false,
        hasEnvKey: false,
      },
      {
        id: 'tavily',
        label: 'Tavily',
        endpoint: 'https://api.tavily.com/search',
        envVar: 'TAVILY_API_KEY',
        keylessFreeTier: false,
        hasVaultKey: true,
        hasEnvKey: false,
      },
      {
        id: 'firecrawl',
        label: 'Firecrawl',
        endpoint: 'https://api.firecrawl.dev/v1/search',
        envVar: 'FIRECRAWL_API_KEY',
        keylessFreeTier: false,
        hasVaultKey: false,
        hasEnvKey: false,
      },
      {
        id: 'parallel',
        label: 'Parallel',
        endpoint: 'https://mcp.parallel.ai/v1/search_mcp',
        envVar: 'PARALLEL_API_KEY',
        keylessFreeTier: false,
        hasVaultKey: false,
        hasEnvKey: false,
      },
    ],
  };
}

export function createInitialHistoryItems(): readonly HistoryDemoItem[] {
  return [
    {
      id: 'h-1',
      text: 'Harden outside-workspace symlink checks in @packages/security/src/policy/main.ts',
      scope: 'session',
      kind: 'prompt',
      age: {en: 'now', vi: 'vừa xong'},
    },
    {
      id: 'h-2',
      text: '/search status',
      scope: 'session',
      kind: 'command',
      age: {en: '2m ago', vi: '2 phút trước'},
    },
    {
      id: 'h-3',
      text: '!bun test tests/security/permission-settings.test.ts',
      scope: 'session',
      kind: 'shell',
      age: {en: '5m ago', vi: '5 phút trước'},
    },
    {
      id: 'h-4',
      text: 'Review DNS rebinding checks in @packages/security/src/policy/network-policy.ts\nand verify private CIDR ranges are blocked before connect()',
      scope: 'project',
      kind: 'prompt',
      age: {en: '18m ago', vi: '18 phút trước'},
    },
    {
      id: 'h-5',
      text: '/sandbox on',
      scope: 'project',
      kind: 'command',
      age: {en: '1h ago', vi: '1 giờ trước'},
    },
    {
      id: 'h-6',
      text: 'Check SQLite v17 WAL compaction threshold in @packages/persistence/src/database.ts',
      scope: 'all',
      kind: 'prompt',
      age: {en: '2d ago', vi: '2 ngày trước'},
    },
  ];
}

export function createInitialScenarioData(locale: Locale): {
  entries: TranscriptEntry[];
  pendingApproval: PendingApproval;
  mcpServers: McpServerItem[];
  mcpDoctorReport: McpDoctorReport;
  tasks: TaskItem[];
  webSearch: WebSearchDemoState;
  historyItems: readonly HistoryDemoItem[];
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
          ? 'Suy luận · effort: high · đang kiểm tra packages/security/src/policy/main.ts'
          : 'Thinking · effort: high · checking packages/security/src/policy/main.ts',
        detail: isVi
          ? 'Xác minh realpathSync() chạy trước khi so sánh với trustedRoots và bảo vệ .git / .cosmew.'
          : 'Verifies realpathSync() runs before trustedRoots prefix boundary checks and .git / .cosmew guards.',
      },
      {
        id: 'init-tool',
        kind: 'tool',
        badge: '[read]',
        summary: isVi
          ? 'packages/security/src/policy/main.ts (dòng 88-96)'
          : 'packages/security/src/policy/main.ts (lines 88-96)',
        latency: '2.1ms',
        dispatcherTrace: 'ToolDispatcher: validate ✓ -> normalize(realpath) ✓ -> policy(allow Read) ✓ -> redact(0) ✓',
      },
      {id: 'init-diff', kind: 'diff', ...DEFAULT_POLICY_DIFF},
    ],
    pendingApproval: {
      id: 'init-gate',
      capability: 'patch+bash',
      baseCapability: 'patch+bash',
      file: 'packages/security/src/policy/main.ts',
      command: 'bun test tests/security/permission-settings.test.ts',
      alwaysRule: 'Bash(bun test tests/security/permission-settings.test.ts)',
      summary: {
        en: 'Verify symlink & rule precedence tests after patching packages/security/src/policy/main.ts',
        vi: 'Chạy kiểm thử symlink & thứ tự luật sau khi vá packages/security/src/policy/main.ts',
      },
      passOutput: {
        en: '$ bun test tests/security/permission-settings.test.ts  ->  38 pass, 0 fail [184ms]',
        vi: '$ bun test tests/security/permission-settings.test.ts  ->  38 đạt, 0 lỗi [184ms]',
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
        ? 'OAuth token hợp lệ · SecureVault (vault.v1.enc) OK · schema giới hạn (<= 8 KiB)'
        : 'OAuth token valid · SecureVault (vault.v1.enc) ok · schema bounded (<= 8 KiB)',
    },
    tasks: [
      {
        id: 'bg-01',
        kind: 'shell',
        label: isVi ? 'shell (nền Ctrl+B)' : 'shell (Ctrl+B)',
        target: 'bun test tests/security/permission-settings.test.ts',
        status: 'running',
        elapsedSec: 1.8,
        logs: isVi
          ? [
              '$ bun test tests/security/permission-settings.test.ts',
              '[ToolDispatcher] capability=exec_command · cwd=~/workspace/api-service',
              'đang chạy: permission-settings.test.ts (24/38)...',
            ]
          : [
              '$ bun test tests/security/permission-settings.test.ts',
              '[ToolDispatcher] capability=exec_command · cwd=~/workspace/api-service',
              'running: permission-settings.test.ts (24/38)...',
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
              '[subagent:ag-01] mode=plan (chỉ đọc) · mục tiêu=packages/security/src/policy',
              '[read] packages/security/src/policy/network-policy.ts (dòng 1-85)',
              'Đang kiểm tra chống DNS rebinding & danh sách chặn CIDR nội bộ...',
            ]
          : [
              '[subagent:ag-01] mode=plan (read-only) · target=packages/security/src/policy',
              '[read] packages/security/src/policy/network-policy.ts (lines 1-85)',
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
              '[subagent:ag-02] mode=plan · đã đối chiếu ADR 0061 & ADR 0201',
              'Kết quả: 0 sai lệch giữa docs/contracts và luật ToolDispatcher.',
            ]
          : [
              '[subagent:ag-02] mode=plan · verified ADR 0061 & ADR 0201',
              'Result: 0 drift between docs/contracts and ToolDispatcher rules.',
            ],
        rawPayload: '{"conversationId":"ag-02","mode":"plan","status":"completed","findings":0}',
      },
    ],
    webSearch: createInitialWebSearchState(),
    historyItems: createInitialHistoryItems(),
  };
}
