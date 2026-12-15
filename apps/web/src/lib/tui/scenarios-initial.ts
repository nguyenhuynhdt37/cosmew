import type {Locale} from '../site-config';
import type {McpDoctorReport, McpServerItem, PendingApproval, TaskItem, TranscriptEntry} from '../tui-types';

export const DEFAULT_POLICY_DIFF = {
  file: 'packages/security/src/tool-policy.ts',
  removed: ['91 - const resolved = resolve(workspaceRoot, targetPath);'],
  added: [
    '91 + const canonical = realpathSync(resolve(workspaceRoot, targetPath));',
    "92 + if (!isWithinRoots(canonical, trustedRoots)) return decision('ask', 'outside-root');",
  ],
} as const;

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
