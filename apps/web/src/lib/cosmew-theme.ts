import {
  PUBLIC_AUTO_COMPACT_PCT,
  PUBLIC_CONTRACT_VERSION,
  PUBLIC_SQLITE_SCHEMA_VERSION,
  type Locale,
} from './site-config';

const bi = (en: string, vi: string): Record<Locale, string> => ({en, vi});

/** Half-block 9x8 pixel silhouette synchronized with apps/tui/src/theme/cosmew-mascot.ts. */
export const COSMEW_MASCOT_FRAMES = [
  [' █▄   ▄█ ', '▄███████▄', '██▄███▄██', ' ▀██▄██▀ '],
  [' █▄   ▄█ ', '▄███████▄', '██▄█▀█▄██', ' ▀█████▀ '],
  [' █▄   ▄█ ', '▄███████▄', '██▀███▀██', ' ▀██▄██▀ '],
] as const;

export const COSMEW_MASCOT_FRAME_MS = 520;

export type PermissionModeId = 'default' | 'acceptEdits' | 'plan';

export interface PermissionModeSpec {
  readonly id: PermissionModeId;
  readonly label: string;
  readonly badge: string;
  readonly darkColor: string;
  readonly lightColor: string;
  readonly summary: Record<Locale, string>;
}

export const PERMISSION_MODES: readonly PermissionModeSpec[] = [
  {
    id: 'default',
    label: 'default',
    badge: 'ASK',
    darkColor: '#d7a38d',
    lightColor: '#8d4d3b',
    summary: bi(
      'Prompts before file edits and shell commands without an explicit allow rule.',
      'Hỏi duyệt trước khi sửa file hoặc chạy lệnh shell chưa có rule cho phép.',
    ),
  },
  {
    id: 'acceptEdits',
    label: 'acceptEdits',
    badge: 'EDIT',
    darkColor: '#af87ff',
    lightColor: '#7952b3',
    summary: bi(
      'Auto-approves file edits inside trusted working directories; shell commands still prompt.',
      'Tự duyệt sửa file trong thư mục làm việc tin cậy; các lệnh shell vẫn hỏi quyền.',
    ),
  },
  {
    id: 'plan',
    label: 'plan',
    badge: 'READ ONLY',
    darkColor: '#8abeb7',
    lightColor: '#05727e',
    summary: bi(
      'Strict read-only inspection: denies edits, shell execution, and network mutations.',
      'Chế độ chỉ đọc nghiêm ngặt: từ chối mọi thao tác sửa file, chạy shell và mạng.',
    ),
  },
];

export function nextPermissionModeId(current: PermissionModeId): PermissionModeId {
  const index = PERMISSION_MODES.findIndex(mode => mode.id === current);
  return PERMISSION_MODES[(index + 1) % PERMISSION_MODES.length]!.id;
}

export type TuiThemePresetId = 'cosmew-dark' | 'cosmew-light' | 'github-dark' | 'github-light';

export interface TuiThemePreset {
  readonly id: TuiThemePresetId;
  readonly label: string;
  readonly mode: 'dark' | 'light';
  readonly bg: string;
  readonly panel: string;
  readonly elevated: string;
  readonly fg: string;
  readonly muted: string;
  readonly accent: string;
  readonly border: string;
  readonly diffAdded: string;
  readonly diffRemoved: string;
  readonly info: string;
}

/** Colors mirrored from apps/tui/src/theme/presets.ts and apps/tui/src/theme/github-palettes.ts. */
export const TUI_THEME_PRESETS: readonly TuiThemePreset[] = [
  {
    id: 'cosmew-dark',
    label: 'COSMEW Dark',
    mode: 'dark',
    bg: '#000000',
    panel: '#161616',
    elevated: '#262626',
    fg: '#ffffff',
    muted: '#a9abae',
    accent: '#d7a38d',
    border: '#353940',
    diffAdded: '#a3c7aa',
    diffRemoved: '#d8a7af',
    info: '#afb8d4',
  },
  {
    id: 'cosmew-light',
    label: 'COSMEW Light',
    mode: 'light',
    bg: '#ffffff',
    panel: '#f5f5f5',
    elevated: '#eceeee',
    fg: '#2e3434',
    muted: '#565a5a',
    accent: '#8d4d3b',
    border: '#d0d5d9',
    diffAdded: '#385f44',
    diffRemoved: '#844852',
    info: '#47597a',
  },
  {
    id: 'github-dark',
    label: 'GitHub Dark',
    mode: 'dark',
    bg: '#0d1117',
    panel: '#151b23',
    elevated: '#010409',
    fg: '#f0f6fc',
    muted: '#9198a1',
    accent: '#4493f8',
    border: '#3d444d',
    diffAdded: '#3fb950',
    diffRemoved: '#f85149',
    info: '#79c0ff',
  },
  {
    id: 'github-light',
    label: 'GitHub Light',
    mode: 'light',
    bg: '#ffffff',
    panel: '#f6f8fa',
    elevated: '#eef1f4',
    fg: '#1f2328',
    muted: '#59636e',
    accent: '#0969da',
    border: '#d1d9e0',
    diffAdded: '#1a7f37',
    diffRemoved: '#d1242f',
    info: '#0969da',
  },
];

export type TuiSceneId = 'session' | 'mcp' | 'tasks';

export interface LongTaskStage {
  readonly id: 'intake' | 'orchestrate' | 'parallel' | 'dispatch' | 'verify' | 'commit';
  readonly code: string;
  readonly elapsed: string;
  readonly eventTag: string;
  readonly title: Record<Locale, string>;
  readonly shortLabel: Record<Locale, string>;
  readonly detail: Record<Locale, string>;
  readonly terminalLog: string;
}

export const LONG_TASK_STAGES: readonly LongTaskStage[] = [
  {
    id: 'intake',
    code: '01',
    elapsed: 'T+00:02s',
    eventTag: 'turn.started · @files + /compact',
    title: bi('Prompt & Context', 'Nạp Ngữ cảnh'),
    shortLabel: bi('Context Intake', 'Tiếp nhận Prompt'),
    detail: bi(
      `Parses @file mentions, loads $skills instructions, isolates untrusted repo settings, and aligns ${PUBLIC_AUTO_COMPACT_PCT}% auto-compaction bounds before model streaming.`,
      `Phân giải tệp @file, nạp hướng dẫn từ $skills, cách ly cấu hình repo không tin cậy và đồng bộ ngưỡng tự động nén ${PUBLIC_AUTO_COMPACT_PCT}% trước khi gọi model.`,
    ),
    terminalLog: '[turn.started] loaded 14 @files · $tdd skill · repo settings verified [OK]',
  },
  {
    id: 'orchestrate',
    code: '02',
    elapsed: 'T+00:14s',
    eventTag: 'model.stream · effort: high',
    title: bi('Core Agent Loop', 'Vòng lặp Điều phối'),
    shortLabel: bi('Core Planner', 'Lập kế hoạch Core'),
    detail: bi(
      `Streams directly from your configured model API with typed contract v${PUBLIC_CONTRACT_VERSION} events, decomposing multi-file tasks into verifiable execution steps.`,
      `Kết nối thẳng API model qua luồng sự kiện định kiểu contract v${PUBLIC_CONTRACT_VERSION}, chia nhỏ tác vụ đa tệp thành các bước có thể kiểm chứng.`,
    ),
    terminalLog: '[model.stream] effort=high -> split plan into explorer + coder + bg-test',
  },
  {
    id: 'parallel',
    code: '03',
    elapsed: 'T+00:48s',
    eventTag: 'subagent.spawn · tasks.bg',
    title: bi('Parallel Fan-Out', 'Phân nhánh Song song'),
    shortLabel: bi('Fan-out & /tasks', 'Subagents & Nền'),
    detail: bi(
      'Dispatches read-only /plan subagents, queries user MCP servers via lazy tool_search, and moves heavy suites into Ctrl+B background /tasks.',
      'Phái subagent chỉ đọc /plan chạy song song, gọi máy chủ MCP qua tool_search tải lười và đẩy tác vụ nặng xuống nền bằng Ctrl+B.',
    ),
    terminalLog: '[tasks.active] ag-01 (plan) · mcp:github (tool_search) · bg-01 (Ctrl+B)',
  },
  {
    id: 'dispatch',
    code: '04',
    elapsed: 'T+01:36s',
    eventTag: 'policy.check · ZERO BYPASS',
    title: bi('ToolDispatcher Gate', 'Chốt ToolDispatcher'),
    shortLabel: bi('Zero-Bypass Gate', 'Kiểm duyệt Tập trung'),
    detail: bi(
      'All three parallel branches converge on one mandatory gate: JSON Schema check, symlink canonicalization, deny > ask > allow rules, and scoped grants.',
      'Cả ba nhánh song song đều hội tụ qua một chốt duy nhất: xác thực JSON Schema, chuẩn hoá symlink, luật deny > ask > allow và duyệt theo phạm vi.',
    ),
    terminalLog: '[ToolDispatcher] validate -> realpath -> sha256_policy -> grant=session',
  },
  {
    id: 'verify',
    code: '05',
    elapsed: 'T+02:24s',
    eventTag: 'seatbelt.exec · self-heal -> pass',
    title: bi('Sandbox & Self-Heal', 'Sandbox & Tự sửa lỗi'),
    shortLabel: bi('Verify & Loop', 'Cô lập & Sửa lặp'),
    detail: bi(
      'Runs tests inside macOS Seatbelt or Linux Bubblewrap with Unix socket isolation and loopback proxy filtering. Failures loop back to Core to patch and re-verify until green.',
      'Chạy build/test trong buồng cô lập Seatbelt hoặc Bubblewrap có cách ly Unix socket và proxy lọc domain. Nếu test đỏ, kết quả hồi tiếp về Core để tự sửa tới khi xanh.',
    ),
    terminalLog: '[seatbelt.exec] pass 1 fail (2 tests) -> self-heal loop -> 38/38 pass',
  },
  {
    id: 'commit',
    code: '06',
    elapsed: 'T+02:58s',
    eventTag: `sqlite v${PUBLIC_SQLITE_SCHEMA_VERSION} wal · /resume ready`,
    title: bi(
      `Redacted SQLite v${PUBLIC_SQLITE_SCHEMA_VERSION} WAL`,
      `Lưu SQLite v${PUBLIC_SQLITE_SCHEMA_VERSION} WAL Bền vững`,
    ),
    shortLabel: bi('Durable Commit', 'Lưu & Khôi phục'),
    detail: bi(
      `Redacts secret patterns, records token attribution in /usage, and commits durable SQLite v${PUBLIC_SQLITE_SCHEMA_VERSION} WAL checkpoints so interrupted long tasks /resume cleanly.`,
      `Che mọi mẫu bí mật, ghi nhận chi phí token thực vào /usage và lưu checkpoint SQLite v${PUBLIC_SQLITE_SCHEMA_VERSION} WAL để task dài bị ngắt vẫn /resume nguyên vẹn.`,
    ),
    terminalLog: '[sqlite.wal] redacted 0 secrets · usage committed · /resume checkpoint OK',
  },
];

export interface SecurityStep {
  readonly id: string;
  readonly code: string;
  readonly title: Record<Locale, string>;
  readonly detail: Record<Locale, string>;
}

export const SECURITY_PIPELINE_STEPS: readonly SecurityStep[] = [
  {
    id: 'validate',
    code: '01',
    title: bi('Schema Validate', 'Kiểm tra Schema'),
    detail: bi(
      'Every built-in and MCP tool call is parsed synchronously against bounded JSON Schema rules before any path or shell evaluation.',
      'Mọi lời gọi tool nội bộ và MCP đều được xác thực đồng bộ theo JSON Schema giới hạn trước khi chạm vào đường dẫn hay shell.',
    ),
  },
  {
    id: 'normalize',
    code: '02',
    title: bi('Path Canonicalize', 'Chuẩn hoá Đường dẫn'),
    detail: bi(
      'Symlinks and relative targets are resolved against trusted working roots; external paths trigger scoped approval and never leak .git or OS secrets.',
      'Liên kết tượng trưng và path tương đối được chuẩn hoá theo thư mục làm việc tin cậy; path ngoài vùng sẽ hỏi quyền riêng và luôn bảo vệ .git cùng file nhạy cảm.',
    ),
  },
  {
    id: 'policy',
    code: '03',
    title: bi('Rule Precedence', 'Thứ tự Luật Policy'),
    detail: bi(
      'Evaluates strictly in order: deny > ask > allow > mode. Repository settings cannot loosen security without explicit SHA-256 content trust.',
      'Đánh giá nghiêm ngặt theo thứ tự: deny > ask > allow > mode. File cấu hình trong repo không thể nới quyền khi chưa được người dùng duyệt đúng mã SHA-256.',
    ),
  },
  {
    id: 'approval',
    code: '04',
    title: bi('Scoped Grant', 'Duyệt theo Phạm vi'),
    detail: bi(
      'Interactive approvals bind to capability, target, command, cwd, and sandbox state — revoked immediately if mode tightens.',
      'Quyền duyệt (once / session / always) gắn chặt với đúng năng lực, mục tiêu, lệnh, thư mục và trạng thái sandbox; tự thu hồi ngay khi siết chế độ.',
    ),
  },
  {
    id: 'sandbox',
    code: '05',
    title: bi('OS Containment', 'Cô lập Sandbox OS'),
    detail: bi(
      'Optional macOS Seatbelt / Linux Bubblewrap sandbox with loopback HTTP/CONNECT network proxy filtering allowed domains; fails closed on error.',
      'Hỗ trợ cô lập macOS Seatbelt / Linux Bubblewrap kèm proxy loopback kiểm soát domain; tuyệt đối không tự hạ cấp chạy trần nếu sandbox lỗi.',
    ),
  },
  {
    id: 'audit',
    code: '06',
    title: bi('Redacted Audit', 'Nhật ký Che bí mật'),
    detail: bi(
      'Outputs and durable SQLite session records redact environment secret patterns and stay bounded before entering model context.',
      'Kết quả trả về và lịch sử SQLite được lọc bỏ các mẫu bí mật môi trường và giới hạn dung lượng trước khi đưa lại vào ngữ cảnh model.',
    ),
  },
];
