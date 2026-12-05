import type {Locale} from './site-config';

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
    lightColor: '#995b49',
    summary: {
      en: 'Prompts before file edits and shell commands without an explicit allow rule.',
      vi: 'Hỏi duyệt trước khi sửa file hoặc chạy lệnh shell chưa có rule cho phép.',
    },
  },
  {
    id: 'acceptEdits',
    label: 'acceptEdits',
    badge: 'EDIT',
    darkColor: '#af87ff',
    lightColor: '#7952b3',
    summary: {
      en: 'Auto-approves file edits inside trusted working directories; shell commands still prompt.',
      vi: 'Tự duyệt sửa file trong thư mục làm việc tin cậy; các lệnh shell vẫn hỏi quyền.',
    },
  },
  {
    id: 'plan',
    label: 'plan',
    badge: 'READ ONLY',
    darkColor: '#8abeb7',
    lightColor: '#05727e',
    summary: {
      en: 'Strict read-only inspection: denies edits, shell execution, and network mutations.',
      vi: 'Chế độ chỉ đọc nghiêm ngặt: từ chối mọi thao tác sửa file, chạy shell và mạng.',
    },
  },
];

export function nextPermissionModeId(current: PermissionModeId): PermissionModeId {
  const index = PERMISSION_MODES.findIndex(mode => mode.id === current);
  const nextIndex = index === -1 ? 0 : (index + 1) % PERMISSION_MODES.length;
  return PERMISSION_MODES[nextIndex]!.id;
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
    muted: '#6e7171',
    accent: '#995b49',
    border: '#d0d5d9',
    diffAdded: '#42694e',
    diffRemoved: '#89515a',
    info: '#526486',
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
    title: {en: 'Prompt & Context', vi: 'Nạp Ngữ cảnh'},
    shortLabel: {en: 'Context Intake', vi: 'Tiếp nhận Prompt'},
    detail: {
      en: 'Parses @file mentions, loads $skills instructions, isolates untrusted repo settings, and prepares /compact budget bounds before model streaming.',
      vi: 'Phân giải tệp @file, nạp hướng dẫn từ $skills, cách ly cấu hình repo không tin cậy và chuẩn bị giới hạn nén /compact trước khi gọi model.',
    },
    terminalLog: '[turn.started] loaded 14 @files · $tdd skill · repo settings verified [OK]',
  },
  {
    id: 'orchestrate',
    code: '02',
    elapsed: 'T+00:14s',
    eventTag: 'model.stream · effort: high',
    title: {en: 'Core Agent Loop', vi: 'Vòng lặp Điều phối'},
    shortLabel: {en: 'Core Planner', vi: 'Lập kế hoạch Core'},
    detail: {
      en: 'Streams directly from your configured model API with typed contract v1.108 events, decomposing multi-file tasks into verifiable execution steps.',
      vi: 'Kết nối thẳng API model qua luồng sự kiện định kiểu contract v1.108, chia nhỏ tác vụ đa tệp thành các bước có thể kiểm chứng.',
    },
    terminalLog: '[model.stream] effort=high -> split plan into explorer + coder + bg-test',
  },
  {
    id: 'parallel',
    code: '03',
    elapsed: 'T+00:48s',
    eventTag: 'subagent.spawn · tasks.bg',
    title: {en: 'Parallel Fan-Out', vi: 'Phân nhánh Song song'},
    shortLabel: {en: 'Fan-out & /tasks', vi: 'Subagents & Nền'},
    detail: {
      en: 'Dispatches read-only /plan subagents, queries user MCP servers via lazy tool_search, and moves heavy suites into Ctrl+B background /tasks.',
      vi: 'Phái subagent chỉ đọc /plan chạy song song, gọi máy chủ MCP qua tool_search tải lười và đẩy tác vụ nặng xuống nền bằng Ctrl+B.',
    },
    terminalLog: '[tasks.active] ag-01 (plan) · mcp:github (tool_search) · bg-01 (Ctrl+B)',
  },
  {
    id: 'dispatch',
    code: '04',
    elapsed: 'T+01:36s',
    eventTag: 'policy.check · ZERO BYPASS',
    title: {en: 'ToolDispatcher Gate', vi: 'Chốt ToolDispatcher'},
    shortLabel: {en: 'Zero-Bypass Gate', vi: 'Kiểm duyệt Tập trung'},
    detail: {
      en: 'All three parallel branches converge on one mandatory gate: JSON Schema check, symlink canonicalization, deny > ask > allow rules, and scoped grants.',
      vi: 'Cả ba nhánh song song đều hội tụ qua một chốt duy nhất: xác thực JSON Schema, chuẩn hoá symlink, luật deny > ask > allow và duyệt theo phạm vi.',
    },
    terminalLog: '[ToolDispatcher] validate -> realpath -> sha256_policy -> grant=session',
  },
  {
    id: 'verify',
    code: '05',
    elapsed: 'T+02:24s',
    eventTag: 'seatbelt.exec · self-heal -> pass',
    title: {en: 'Sandbox & Self-Heal', vi: 'Sandbox & Tự sửa lỗi'},
    shortLabel: {en: 'Verify & Loop', vi: 'Cô lập & Sửa lặp'},
    detail: {
      en: 'Runs tests inside macOS Seatbelt or Linux Bubblewrap with loopback proxy filtering. Failures loop back to Core to patch and re-verify until green.',
      vi: 'Chạy build/test trong buồng cô lập Seatbelt hoặc Bubblewrap kèm proxy lọc domain. Nếu test đỏ, kết quả hồi tiếp về Core để tự sửa tới khi xanh.',
    },
    terminalLog: '[seatbelt.exec] pass 1 fail (2 tests) -> self-heal loop -> 38/38 pass',
  },
  {
    id: 'commit',
    code: '06',
    elapsed: 'T+02:58s',
    eventTag: 'wal.commit · /resume ready',
    title: {en: 'Redacted SQLite WAL', vi: 'Lưu SQLite WAL Bền vững'},
    shortLabel: {en: 'Durable Commit', vi: 'Lưu & Khôi phục'},
    detail: {
      en: 'Redacts secret patterns, records token attribution in /usage, and commits durable WAL checkpoints so interrupted long tasks /resume cleanly.',
      vi: 'Che mọi mẫu bí mật, ghi nhận chi phí token thực vào /usage và lưu checkpoint SQLite WAL để task dài bị ngắt vẫn /resume nguyên vẹn.',
    },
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
    title: {en: 'Schema Validate', vi: 'Kiểm tra Schema'},
    detail: {
      en: 'Every built-in and MCP tool call is parsed synchronously against bounded JSON Schema rules before any path or shell evaluation.',
      vi: 'Mọi lời gọi tool nội bộ và MCP đều được xác thực đồng bộ theo JSON Schema giới hạn trước khi chạm vào đường dẫn hay shell.',
    },
  },
  {
    id: 'normalize',
    code: '02',
    title: {en: 'Path Canonicalize', vi: 'Chuẩn hoá Đường dẫn'},
    detail: {
      en: 'Symlinks and relative targets are resolved against trusted working roots; external paths trigger scoped approval and never leak .git or OS secrets.',
      vi: 'Liên kết tượng trưng và path tương đối được chuẩn hoá theo thư mục làm việc tin cậy; path ngoài vùng sẽ hỏi quyền riêng và luôn bảo vệ .git cùng file nhạy cảm.',
    },
  },
  {
    id: 'policy',
    code: '03',
    title: {en: 'Rule Precedence', vi: 'Thứ tự Luật Policy'},
    detail: {
      en: 'Evaluates strictly in order: deny > ask > allow > mode. Repository settings cannot loosen security without explicit SHA-256 content trust.',
      vi: 'Đánh giá nghiêm ngặt theo thứ tự: deny > ask > allow > mode. File cấu hình trong repo không thể nới quyền khi chưa được người dùng duyệt đúng mã SHA-256.',
    },
  },
  {
    id: 'approval',
    code: '04',
    title: {en: 'Scoped Grant', vi: 'Duyệt theo Phạm vi'},
    detail: {
      en: 'Interactive approvals bind to capability, target, command, cwd, and sandbox state — revoked immediately if mode tightens.',
      vi: 'Quyền duyệt (once / session / always) gắn chặt với đúng năng lực, mục tiêu, lệnh, thư mục và trạng thái sandbox; tự thu hồi ngay khi siết chế độ.',
    },
  },
  {
    id: 'sandbox',
    code: '05',
    title: {en: 'OS Containment', vi: 'Cô lập Sandbox OS'},
    detail: {
      en: 'Optional macOS Seatbelt / Linux Bubblewrap sandbox with loopback HTTP/CONNECT network proxy filtering allowed domains; fails closed on error.',
      vi: 'Hỗ trợ cô lập macOS Seatbelt / Linux Bubblewrap kèm proxy loopback kiểm soát domain; tuyệt đối không tự hạ cấp chạy trần nếu sandbox lỗi.',
    },
  },
  {
    id: 'audit',
    code: '06',
    title: {en: 'Redacted Audit', vi: 'Nhật ký Che bí mật'},
    detail: {
      en: 'Outputs and durable SQLite session records redact environment secret patterns and stay bounded before entering model context.',
      vi: 'Kết quả trả về và lịch sử SQLite được lọc bỏ các mẫu bí mật môi trường và giới hạn dung lượng trước khi đưa lại vào ngữ cảnh model.',
    },
  },
];
