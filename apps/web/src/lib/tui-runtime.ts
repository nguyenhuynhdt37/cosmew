import {TUI_THEME_PRESETS, type PermissionModeId, type TuiSceneId, type TuiThemePresetId} from './cosmew-theme';
import type {Locale} from './site-config';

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

export const TUI_SLASH_COMMANDS: readonly SlashCommandSpec[] = [
  {
    cmd: '/help',
    summary: {en: 'Show interactive commands and shortcuts', vi: 'Hiển thị lệnh và phím tắt TUI'},
  },
  {
    cmd: '/sandbox',
    argsHint: '[on|off]',
    summary: {en: 'Toggle OS Seatbelt / Bubblewrap sandbox', vi: 'Bật/tắt cô lập Sandbox OS'},
  },
  {
    cmd: '/permissions',
    argsHint: '[default|acceptEdits|plan]',
    summary: {en: 'Inspect rule order and active session grants', vi: 'Xem luật quyền và grant hiện tại'},
  },
  {
    cmd: '/model',
    argsHint: '<model-id>',
    requiresArg: true,
    summary: {en: 'Switch active direct model API', vi: 'Đổi API model đang chạy'},
  },
  {
    cmd: '/effort',
    argsHint: '<low|medium|high>',
    requiresArg: true,
    summary: {en: 'Tune reasoning effort budget', vi: 'Chỉnh mức độ suy luận'},
  },
  {
    cmd: '/theme',
    argsHint: '<preset>',
    requiresArg: true,
    summary: {en: 'Switch TUI palette preset', vi: 'Đổi bảng màu TUI'},
  },
  {
    cmd: '/plan',
    summary: {en: 'Switch immediately to read-only /plan mode', vi: 'Chuyển sang chế độ chỉ đọc /plan'},
  },
  {
    cmd: '/chat',
    summary: {en: 'Open main transcript & diff workspace', vi: 'Mở tab hội thoại & patch chính'},
  },
  {
    cmd: '/review',
    summary: {en: 'Audit working-tree changes with read-only checks', vi: 'Kiểm tra diff hiện tại trong repo'},
  },
  {
    cmd: '/diff',
    summary: {en: 'Print current security patch diff in transcript', vi: 'In lại bản vá diff hiện tại'},
  },
  {
    cmd: '/mcp',
    argsHint: '[doctor <server>]',
    summary: {en: 'Manage user MCP servers or run OAuth diagnostics', vi: 'Mở tab MCP hoặc chạy doctor'},
  },
  {
    cmd: '/tasks',
    summary: {en: 'Inspect background shells & subagents', vi: 'Mở trình theo dõi shell nền & subagent'},
  },
  {
    cmd: '/agents',
    summary: {en: 'Spawn a read-only subagent worker into /tasks', vi: 'Phái thêm subagent chỉ đọc vào /tasks'},
  },
  {
    cmd: '/compact',
    summary: {en: 'Compact transcript & reduce prompt footprint', vi: 'Nén ngữ cảnh giảm dung lượng prompt'},
  },
  {
    cmd: '/context',
    summary: {en: 'Show token budget breakdown across subsystems', vi: 'Xem phân bổ token theo thành phần'},
  },
  {
    cmd: '/usage',
    summary: {en: 'Show provider token attribution for this session', vi: 'Xem thống kê token tiêu thụ phiên'},
  },
  {
    cmd: '/doctor',
    summary: {en: 'Run runtime, keyring, and dispatcher health check', vi: 'Chẩn đoán hệ thống & bảo mật'},
  },
  {
    cmd: '/resume',
    summary: {en: 'Verify durable SQLite WAL checkpoint readiness', vi: 'Kiểm tra checkpoint SQLite WAL'},
  },
  {
    cmd: '/fork',
    summary: {en: 'Branch a clean checkpoint from current session', vi: 'Tách nhánh hội thoại từ phiên hiện tại'},
  },
  {
    cmd: '/login',
    summary: {en: 'Verify OS Keyring credentials & OAuth state', vi: 'Kiểm tra xác thực Keyring & OAuth'},
  },
  {
    cmd: '/clear',
    summary: {en: 'Clear current chat transcript buffer', vi: 'Xóa sạch nội dung khung chat'},
  },
];

export interface CompletionItem {
  readonly value: string;
  readonly label: string;
  readonly hint: string;
  readonly kind: 'command' | 'arg' | 'file' | 'skill';
}

export type SessionGrant = 'patch+bash' | 'bash';

export type TranscriptEntry =
  | {readonly id: string; readonly kind: 'user'; readonly text: string}
  | {readonly id: string; readonly kind: 'thinking'; readonly summary: string; readonly detail: string}
  | {
      readonly id: string;
      readonly kind: 'tool';
      readonly badge: string;
      readonly summary: string;
      readonly latency: string;
      readonly dispatcherTrace: string;
    }
  | {
      readonly id: string;
      readonly kind: 'diff';
      readonly file: string;
      readonly removed: readonly string[];
      readonly added: readonly string[];
    }
  | {
      readonly id: string;
      readonly kind: 'output';
      readonly tone: 'neutral' | 'success' | 'warn' | 'error';
      readonly lines: readonly string[];
    };

export interface PendingApproval {
  readonly id: string;
  readonly capability: SessionGrant;
  readonly file?: string;
  readonly command: string;
  readonly summary: Record<Locale, string>;
  readonly passOutput: Record<Locale, string>;
}

export interface McpServerItem {
  readonly id: string;
  readonly name: string;
  readonly transport: string;
  readonly toolsCount: number;
  readonly lazySearch?: boolean;
  readonly enabled: boolean;
  readonly authKind: 'public' | 'oauth' | 'env';
  readonly sampleTools: readonly string[];
  readonly installedFromRegistry?: boolean;
}

export interface TaskItem {
  readonly id: string;
  readonly kind: 'shell' | 'subagent';
  readonly label: string;
  readonly target: string;
  readonly status: 'running' | 'inspecting' | 'completed' | 'stopped';
  readonly elapsedSec: number;
  readonly logs: readonly string[];
  readonly rawPayload: string;
}

export interface McpDoctorReport {
  readonly server: string;
  readonly ok: boolean;
  readonly line: string;
}

export interface TuiRuntimeState {
  readonly modelId: TuiModelId;
  readonly effort: TuiEffortLevel;
  readonly sandboxEnabled: boolean;
  readonly detailsOpen: boolean;
  readonly promptKb: number;
  readonly turnCount: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly sessionGrants: readonly SessionGrant[];
  readonly entries: readonly TranscriptEntry[];
  readonly pendingApproval: PendingApproval | null;
  readonly mcpServers: readonly McpServerItem[];
  readonly mcpDoctorReport: McpDoctorReport;
  readonly tasks: readonly TaskItem[];
}

export interface CommandExecutionContext {
  readonly state: TuiRuntimeState;
  readonly modeId: PermissionModeId;
  readonly themeId: TuiThemePresetId;
  readonly scene: TuiSceneId;
}

export interface CommandExecutionResult {
  readonly nextEntries: readonly TranscriptEntry[];
  readonly clearEntries?: boolean;
  readonly nextModeId?: PermissionModeId;
  readonly nextThemeId?: TuiThemePresetId;
  readonly nextScene?: TuiSceneId;
  readonly nextModelId?: TuiModelId;
  readonly nextEffort?: TuiEffortLevel;
  readonly nextSandboxEnabled?: boolean;
  readonly nextDetailsOpen?: boolean;
  readonly nextPromptKb?: number;
  readonly clearSessionGrants?: boolean;
  readonly pendingApproval?: PendingApproval | null;
  readonly addTasks?: readonly TaskItem[];
  readonly mcpDoctorReport?: McpDoctorReport;
  readonly toastMessage?: string;
}

export interface PromptTurnPlan {
  readonly userEntry: TranscriptEntry;
  readonly thinkingEntry: TranscriptEntry;
  readonly toolEntry: TranscriptEntry;
  readonly diffEntry?: TranscriptEntry;
  readonly outcomeEntry?: TranscriptEntry;
  readonly nextPendingApproval?: PendingApproval | null;
  readonly nextPromptKb: number;
  readonly tokenDelta: {readonly input: number; readonly output: number};
}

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

let uidCounter = 10;
export function nextTuiEntryId(prefix: string): string {
  uidCounter += 1;
  return `${prefix}-${uidCounter}`;
}

export function getTuiCompletions(input: string, locale: Locale): CompletionItem[] {
  const trimmedLeft = input.replace(/^\s+/, '');
  if (!trimmedLeft) return [];

  if (trimmedLeft.startsWith('/')) {
    const spaceIdx = trimmedLeft.search(/\s/);
    if (spaceIdx === -1) {
      const needle = trimmedLeft.toLowerCase();
      return TUI_SLASH_COMMANDS.filter(item => item.cmd.startsWith(needle))
        .slice(0, 8)
        .map(item => ({
          value: item.cmd,
          label: item.argsHint ? `${item.cmd} ${item.argsHint}` : item.cmd,
          hint: item.summary[locale],
          kind: 'command',
        }));
    }

    const cmd = trimmedLeft.slice(0, spaceIdx).toLowerCase();
    const argNeedle = trimmedLeft
      .slice(spaceIdx + 1)
      .trim()
      .toLowerCase();

    if (cmd === '/model') {
      return TUI_MODELS.filter(m => m.toLowerCase().includes(argNeedle)).map(m => ({
        value: m,
        label: m,
        hint: locale === 'vi' ? 'API model trực tiếp' : 'Direct provider API',
        kind: 'arg',
      }));
    }
    if (cmd === '/effort') {
      return TUI_EFFORTS.filter(e => e.includes(argNeedle)).map(e => ({
        value: e,
        label: e,
        hint: locale === 'vi' ? 'mức suy luận' : 'reasoning effort',
        kind: 'arg',
      }));
    }
    if (cmd === '/theme') {
      return TUI_THEME_PRESETS.filter(p => p.id.includes(argNeedle)).map(p => ({
        value: p.id,
        label: p.id,
        hint: p.label,
        kind: 'arg',
      }));
    }
    if (cmd === '/permissions') {
      return (['default', 'acceptEdits', 'plan'] as const)
        .filter(m => m.toLowerCase().includes(argNeedle))
        .map(m => ({
          value: m,
          label: m,
          hint: locale === 'vi' ? 'chế độ quyền' : 'permission mode',
          kind: 'arg',
        }));
    }
    if (cmd === '/sandbox') {
      return (['on', 'off'] as const)
        .filter(v => v.includes(argNeedle))
        .map(v => ({
          value: v,
          label: v,
          hint: locale === 'vi' ? 'trạng thái Sandbox OS' : 'OS sandbox toggle',
          kind: 'arg',
        }));
    }
    return [];
  }

  const tokenMatch = input.match(/(?:^|\s)([@$][^\s]*)$/);
  if (!tokenMatch) return [];
  const token = tokenMatch[1]!;

  if (token.startsWith('@')) {
    const query = token.slice(1).toLowerCase();
    return TUI_WORKSPACE_FILES.filter(f => f.toLowerCase().includes(query))
      .slice(0, 7)
      .map(f => ({
        value: `@${f}`,
        label: `@${f}`,
        hint: locale === 'vi' ? 'tệp workspace' : 'workspace file',
        kind: 'file',
      }));
  }

  if (token.startsWith('$')) {
    const query = token.slice(1).toLowerCase();
    return TUI_SKILLS.filter(s => s.toLowerCase().includes(query)).map(s => ({
      value: `$${s}`,
      label: `$${s}`,
      hint: locale === 'vi' ? 'skill hướng dẫn' : 'workspace skill',
      kind: 'skill',
    }));
  }

  return [];
}

export function applyTuiCompletion(input: string, item: CompletionItem): string {
  if (item.kind === 'command') {
    const spec = TUI_SLASH_COMMANDS.find(s => s.cmd === item.value);
    return spec?.requiresArg ? `${item.value} ` : item.value;
  }

  if (item.kind === 'arg') {
    const leadingSpaces = input.match(/^\s*/)?.[0] ?? '';
    const trimmedLeft = input.slice(leadingSpaces.length);
    const spaceIdx = trimmedLeft.search(/\s/);
    if (spaceIdx === -1) return `${leadingSpaces}${trimmedLeft} ${item.value}`;
    const cmd = trimmedLeft.slice(0, spaceIdx);
    return `${leadingSpaces}${cmd} ${item.value}`;
  }

  return input.replace(/([@$][^\s]*)$/, `${item.value} `);
}

export function createInitialTuiState(locale: Locale): TuiRuntimeState {
  const isVi = locale === 'vi';
  return {
    modelId: 'claude-sonnet-4.5',
    effort: 'high',
    sandboxEnabled: false,
    detailsOpen: false,
    promptKb: 14.5,
    turnCount: 1,
    inputTokens: 3840,
    outputTokens: 620,
    sessionGrants: [],
    entries: [
      {
        id: 'init-user',
        kind: 'user',
        text: isVi
          ? 'Harden kiểm tra symlink ngoài workspace trước khi chạy apply_patch.'
          : 'Harden outside-workspace symlink checks before applying patches.',
      },
      {
        id: 'init-think',
        kind: 'thinking',
        summary: isVi
          ? 'Thinking · effort: high · đang kiểm tra packages/security/src/tool-policy.ts'
          : 'Thinking · effort: high · checking packages/security/src/tool-policy.ts',
        detail: isVi
          ? 'Xác minh realpathSync() chạy trước khi so sánh với trustedRoots và không lộ path .git.'
          : 'Verifies realpathSync() runs before trustedRoots prefix boundary checks and .git guards.',
      },
      {
        id: 'init-tool',
        kind: 'tool',
        badge: '[read]',
        summary: 'packages/security/src/tool-policy.ts (lines 88-96)',
        latency: '2.1ms',
        dispatcherTrace: 'ToolDispatcher: validate(schema) ✓ -> realpath(cwd) ✓ -> policy(allow Read) ✓ -> redact(0) ✓',
      },
      {
        id: 'init-diff',
        kind: 'diff',
        file: 'packages/security/src/tool-policy.ts',
        removed: ['91 - const resolved = resolve(workspaceRoot, targetPath);'],
        added: [
          '91 + const canonical = realpathSync(resolve(workspaceRoot, targetPath));',
          "92 + if (!isWithinRoots(canonical, trustedRoots)) return decision('ask', 'outside-root');",
        ],
      },
    ],
    pendingApproval: {
      id: 'init-gate',
      capability: 'patch+bash',
      file: 'packages/security/src/tool-policy.ts',
      command: 'bun test packages/security',
      summary: {
        en: 'Awaiting confirmation for patch + command: bun test packages/security',
        vi: 'Yêu cầu duyệt patch & lệnh: bun test packages/security',
      },
      passOutput: {
        en: '$ bun test packages/security  ->  38 pass, 0 fail [184ms]',
        vi: '$ bun test packages/security  ->  38 pass, 0 fail [184ms]',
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
        label: 'shell (Ctrl+B)',
        target: 'bun test packages/security',
        status: 'running',
        elapsedSec: 1.8,
        logs: [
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
        target: 'security-auditor (plan)',
        status: 'inspecting',
        elapsedSec: 4.2,
        logs: [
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
        target: 'docs-verifier (plan)',
        status: 'completed',
        elapsedSec: 2.6,
        logs: [
          '[subagent:ag-02] mode=plan · verified ADR-0061 & CLI permissions table',
          'Result: 0 drift between docs/contracts and ToolDispatcher rules.',
        ],
        rawPayload: '{"conversationId":"ag-02","mode":"plan","status":"completed","findings":0}',
      },
    ],
  };
}

export function resolvePendingApproval(
  approval: PendingApproval,
  action: 'once' | 'session' | 'deny',
  sandboxEnabled: boolean,
  locale: Locale,
): {entry: TranscriptEntry; granted?: SessionGrant; tokenOut: number} {
  const isVi = locale === 'vi';
  const sandboxTag = sandboxEnabled ? '[Seatbelt Sandbox · loopback proxy] ' : '';

  if (action === 'deny') {
    return {
      entry: {
        id: nextTuiEntryId('out'),
        kind: 'output',
        tone: 'warn',
        lines: [
          isVi
            ? `✕ Đã từ chối thao tác (${approval.command}). Không sửa file hoặc chạy lệnh.`
            : `✕ Denied by user (${approval.command}). No file or command executed.`,
        ],
      },
      tokenOut: 18,
    };
  }

  const grantNote =
    action === 'session'
      ? isVi
        ? ` · đã cấp grant '${approval.capability}' cho cả phiên`
        : ` · granted '${approval.capability}' for session`
      : isVi
        ? ' · duyệt 1 lần (once)'
        : ' · approved once';

  return {
    entry: {
      id: nextTuiEntryId('out'),
      kind: 'output',
      tone: 'success',
      lines: [
        `${sandboxTag}${approval.passOutput[locale]}`,
        `${isVi ? '✓ ToolDispatcher xác nhận' : '✓ ToolDispatcher recorded'}${grantNote}`,
      ],
    },
    granted: action === 'session' ? approval.capability : undefined,
    tokenOut: 42,
  };
}

export function executeSlashCommand(
  rawInput: string,
  ctx: CommandExecutionContext,
  locale: Locale,
): CommandExecutionResult {
  const isVi = locale === 'vi';
  const trimmed = rawInput.trim();
  const [rawCmd = '', ...rest] = trimmed.split(/\s+/);
  const cmd = rawCmd.toLowerCase();
  const argStr = rest.join(' ').trim();
  const argLower = argStr.toLowerCase();
  const userEntry: TranscriptEntry = {id: nextTuiEntryId('usr'), kind: 'user', text: trimmed};

  if (cmd === '/clear') {
    return {
      clearEntries: true,
      pendingApproval: null,
      nextEntries: [
        {
          id: nextTuiEntryId('out'),
          kind: 'output',
          tone: 'neutral',
          lines: [
            isVi
              ? 'Đã xóa lịch sử hiển thị. Checkpoint SQLite WAL vẫn giữ nguyên.'
              : 'Cleared viewport transcript. Durable SQLite WAL checkpoint preserved.',
          ],
        },
      ],
      toastMessage: isVi ? 'Đã làm sạch transcript' : 'Transcript cleared',
    };
  }

  if (cmd === '/help') {
    return {
      nextEntries: [
        userEntry,
        {
          id: nextTuiEntryId('out'),
          kind: 'output',
          tone: 'neutral',
          lines: [
            isVi
              ? 'Lệnh nhanh: /sandbox · /permissions · /model · /effort · /theme · /plan · /review · /mcp · /tasks · /agents · /compact · /usage · /doctor · /clear'
              : 'Commands: /sandbox · /permissions · /model · /effort · /theme · /plan · /review · /mcp · /tasks · /agents · /compact · /usage · /doctor · /clear',
            isVi
              ? 'Phím tắt: Tab gợi ý · Shift+Tab đổi mode · Ctrl+O trace · Ctrl+B nền · Ctrl+L xóa · 1/2/3 duyệt · @file · $skill'
              : 'Shortcuts: Tab complete · Shift+Tab mode · Ctrl+O details · Ctrl+B background · Ctrl+L clear · 1/2/3 gate · @file · $skill',
          ],
        },
      ],
    };
  }

  if (cmd === '/sandbox') {
    const targetOn = argLower === 'on' ? true : argLower === 'off' ? false : !ctx.state.sandboxEnabled;
    return {
      nextSandboxEnabled: targetOn,
      nextEntries: [
        userEntry,
        {
          id: nextTuiEntryId('out'),
          kind: 'output',
          tone: targetOn ? 'success' : 'warn',
          lines: [
            targetOn
              ? isVi
                ? '✓ Đã BẬT OS Sandbox (macOS Seatbelt / Linux Bubblewrap): chặn ghi ngoài workspace, chặn đọc ~/.ssh và lọc domain qua loopback proxy.'
                : '✓ OS Sandbox ENABLED (macOS Seatbelt / Linux Bubblewrap): workspace-only writes, ~/.ssh blocked, loopback proxy domain gate active.'
              : isVi
                ? 'Sandbox OS đang TẮT (mặc định). Các lệnh shell vẫn đi qua cổng hỏi quyền ToolDispatcher.'
                : 'OS Sandbox DISABLED (default). Shell commands still require ToolDispatcher permission approval.',
          ],
        },
      ],
      toastMessage: targetOn
        ? isVi
          ? 'Đã bật Sandbox Seatbelt'
          : 'OS Sandbox enabled'
        : isVi
          ? 'Đã tắt Sandbox OS'
          : 'OS Sandbox disabled',
    };
  }

  if (cmd === '/plan') {
    return {
      nextModeId: 'plan',
      clearSessionGrants: true,
      pendingApproval: null,
      nextEntries: [
        userEntry,
        {
          id: nextTuiEntryId('out'),
          kind: 'output',
          tone: 'warn',
          lines: [
            isVi
              ? 'Đã chuyển sang chế độ chỉ đọc /plan: thu hồi toàn bộ grant phiên và chặn sửa file / chạy shell.'
              : 'Switched to /plan read-only mode: revoked session grants and blocked edits/shell mutations.',
          ],
        },
      ],
      toastMessage: isVi ? 'Đã chuyển sang mode: plan' : 'Switched to mode: plan',
    };
  }

  if (cmd === '/permissions') {
    if (argLower === 'default' || argLower === 'acceptedits' || argLower === 'plan') {
      const targetMode: PermissionModeId =
        argLower === 'acceptedits' ? 'acceptEdits' : argLower === 'plan' ? 'plan' : 'default';
      return {
        nextModeId: targetMode,
        clearSessionGrants: true,
        pendingApproval: targetMode === 'plan' ? null : ctx.state.pendingApproval,
        nextEntries: [
          userEntry,
          {
            id: nextTuiEntryId('out'),
            kind: 'output',
            tone: 'neutral',
            lines: [
              isVi
                ? `Đã đặt mode = ${targetMode} · đã thu hồi grant phiên trước đó.`
                : `Permission mode set to ${targetMode} · prior session grants revoked.`,
            ],
          },
        ],
      };
    }

    const grantsText =
      ctx.state.sessionGrants.length > 0 ? ctx.state.sessionGrants.join(', ') : isVi ? 'chưa có' : 'none';
    return {
      nextEntries: [
        userEntry,
        {
          id: nextTuiEntryId('out'),
          kind: 'output',
          tone: 'neutral',
          lines: [
            `mode=${ctx.modeId} · sandbox=${ctx.state.sandboxEnabled ? 'ON' : 'OFF'} · sessionGrants=[${grantsText}]`,
            isVi
              ? 'Thứ tự ưu tiên: deny > ask > allow > mode · file .cosmew/settings.json trong repo không tự nới quyền khi chưa duyệt SHA-256.'
              : 'Precedence: deny > ask > allow > mode · untrusted repo .cosmew/settings.json cannot widen access without SHA-256 trust.',
          ],
        },
      ],
    };
  }

  if (cmd === '/model') {
    const matched = TUI_MODELS.find(m => m.toLowerCase() === argLower || m.toLowerCase().includes(argLower));
    if (!argStr || !matched) {
      return {
        nextEntries: [
          userEntry,
          {
            id: nextTuiEntryId('out'),
            kind: 'output',
            tone: 'neutral',
            lines: [`active=${ctx.state.modelId} · available: ${TUI_MODELS.join(' | ')}`],
          },
        ],
      };
    }
    return {
      nextModelId: matched,
      nextEntries: [
        userEntry,
        {
          id: nextTuiEntryId('out'),
          kind: 'output',
          tone: 'success',
          lines: [
            isVi
              ? `✓ Đã chuyển sang API trực tiếp: ${matched} (không qua CLI/agent bọc ngoài).`
              : `✓ Switched direct provider API to ${matched} (zero external CLI runtime).`,
          ],
        },
      ],
      toastMessage: `model: ${matched}`,
    };
  }

  if (cmd === '/effort') {
    if (argLower === 'low' || argLower === 'medium' || argLower === 'high') {
      return {
        nextEffort: argLower,
        nextEntries: [
          userEntry,
          {
            id: nextTuiEntryId('out'),
            kind: 'output',
            tone: 'success',
            lines: [`effort = ${argLower}`],
          },
        ],
      };
    }
    return {
      nextEntries: [
        userEntry,
        {
          id: nextTuiEntryId('out'),
          kind: 'output',
          tone: 'neutral',
          lines: [`active=${ctx.state.effort} · choose: low | medium | high`],
        },
      ],
    };
  }

  if (cmd === '/theme') {
    const preset = TUI_THEME_PRESETS.find(p => p.id === argLower || p.label.toLowerCase() === argLower);
    if (!preset) {
      return {
        nextEntries: [
          userEntry,
          {
            id: nextTuiEntryId('out'),
            kind: 'output',
            tone: 'neutral',
            lines: [`themes: ${TUI_THEME_PRESETS.map(p => p.id).join(' | ')}`],
          },
        ],
      };
    }
    return {
      nextThemeId: preset.id,
      nextEntries: [
        userEntry,
        {
          id: nextTuiEntryId('out'),
          kind: 'output',
          tone: 'success',
          lines: [`theme = ${preset.label}`],
        },
      ],
    };
  }

  if (cmd === '/chat') {
    return {
      nextScene: 'session',
      nextEntries: [
        userEntry,
        {
          id: nextTuiEntryId('out'),
          kind: 'output',
          tone: 'neutral',
          lines: [isVi ? 'Đang mở tab /chat · Sửa & Diff.' : 'Switched to /chat · Patch & Diff tab.'],
        },
      ],
    };
  }

  if (cmd === '/tasks') {
    return {
      nextScene: 'tasks',
      nextEntries: [
        userEntry,
        {
          id: nextTuiEntryId('out'),
          kind: 'output',
          tone: 'neutral',
          lines: [
            isVi
              ? `Đang theo dõi ${ctx.state.tasks.length} tiến trình (/tasks).`
              : `Inspecting ${ctx.state.tasks.length} background shells & subagents in /tasks.`,
          ],
        },
      ],
    };
  }

  if (cmd === '/agents') {
    const newId = `ag-0${ctx.state.tasks.filter(t => t.kind === 'subagent').length + 1}`;
    const newAgent: TaskItem = {
      id: newId,
      kind: 'subagent',
      label: 'subagent',
      target: 'code-reviewer (plan)',
      status: 'running',
      elapsedSec: 0.2,
      logs: [
        `[subagent:${newId}] spawned with read-only plan workspace`,
        'Reviewing packages/security/src/tool-policy.ts & dispatcher invariants...',
      ],
      rawPayload: `{"conversationId":"${newId}","mode":"plan","parentTurn":${ctx.state.turnCount}}`,
    };
    return {
      addTasks: [newAgent],
      nextEntries: [
        userEntry,
        {
          id: nextTuiEntryId('out'),
          kind: 'output',
          tone: 'success',
          lines: [
            isVi
              ? `✓ Đã phái subagent ${newId} (code-reviewer, chế độ chỉ đọc). Mở tab /tasks để theo dõi.`
              : `✓ Spawned read-only subagent ${newId} (code-reviewer). Switch to /tasks to inspect.`,
          ],
        },
      ],
      toastMessage: `${newId} spawned`,
    };
  }

  if (cmd === '/mcp') {
    if (argLower.startsWith('doctor')) {
      const targetName = rest.slice(1).join(' ').trim() || 'github';
      const server = ctx.state.mcpServers.find(s => s.name === targetName);
      const line = server
        ? server.enabled
          ? isVi
            ? `${server.name}: trạng thái OK · ${server.toolsCount} tools · ${server.authKind === 'oauth' ? 'OAuth token hợp lệ' : 'transport sẵn sàng'}`
            : `${server.name}: status OK · ${server.toolsCount} tools · ${server.authKind === 'oauth' ? 'OAuth token valid' : 'transport ready'}`
          : isVi
            ? `${server.name}: đang tắt — bật lại trong tab /mcp để kết nối`
            : `${server.name}: currently disabled — enable it in /mcp tab`
        : isVi
          ? `Không tìm thấy server '${targetName}' trong ~/.cosmew/mcp.json`
          : `Server '${targetName}' not configured in ~/.cosmew/mcp.json`;
      return {
        mcpDoctorReport: {server: targetName, ok: Boolean(server?.enabled), line},
        nextEntries: [
          userEntry,
          {
            id: nextTuiEntryId('out'),
            kind: 'output',
            tone: server?.enabled ? 'success' : 'warn',
            lines: [`$ cosmew mcp doctor ${targetName}`, line],
          },
        ],
      };
    }

    const enabledCount = ctx.state.mcpServers.filter(s => s.enabled).length;
    return {
      nextScene: 'mcp',
      nextEntries: [
        userEntry,
        {
          id: nextTuiEntryId('out'),
          kind: 'output',
          tone: 'neutral',
          lines: [
            isVi
              ? `Mở tab /mcp · ${enabledCount}/${ctx.state.mcpServers.length} máy chủ ~/.cosmew/mcp.json đang bật.`
              : `Opened /mcp tab · ${enabledCount}/${ctx.state.mcpServers.length} ~/.cosmew/mcp.json servers enabled.`,
          ],
        },
      ],
    };
  }

  if (cmd === '/compact') {
    const compacted = Math.max(4.2, Number((ctx.state.promptKb * 0.45).toFixed(1)));
    return {
      nextPromptKb: compacted,
      nextEntries: [
        userEntry,
        {
          id: nextTuiEntryId('out'),
          kind: 'output',
          tone: 'success',
          lines: [
            isVi
              ? `✓ Đã nén ngữ cảnh: ${ctx.state.promptKb.toFixed(1)} KB -> ${compacted.toFixed(1)} KB (giữ nguyên diff & quy tắc bất biến).`
              : `✓ Context compacted: ${ctx.state.promptKb.toFixed(1)} KB -> ${compacted.toFixed(1)} KB (diffs and policy invariants preserved).`,
          ],
        },
      ],
      toastMessage: `/compact -> ${compacted.toFixed(1)} KB`,
    };
  }

  if (cmd === '/context') {
    return {
      nextEntries: [
        userEntry,
        {
          id: nextTuiEntryId('out'),
          kind: 'output',
          tone: 'neutral',
          lines: [
            `prompt_budget=${ctx.state.promptKb.toFixed(1)} KB · system+rules=5.1 KB · @files=4.8 KB · lazy_mcp(tool_search)=0.9 KB · transcript=${Math.max(1.2, ctx.state.promptKb - 10.8).toFixed(1)} KB`,
          ],
        },
      ],
    };
  }

  if (cmd === '/usage') {
    const estCost = ((ctx.state.inputTokens * 3 + ctx.state.outputTokens * 15) / 1_000_000).toFixed(4);
    return {
      nextEntries: [
        userEntry,
        {
          id: nextTuiEntryId('out'),
          kind: 'output',
          tone: 'neutral',
          lines: [
            `model=${ctx.state.modelId} · turns=${ctx.state.turnCount} · input=${ctx.state.inputTokens.toLocaleString()} tok · output=${ctx.state.outputTokens.toLocaleString()} tok · est=$${estCost}`,
          ],
        },
      ],
    };
  }

  if (cmd === '/doctor') {
    return {
      nextEntries: [
        userEntry,
        {
          id: nextTuiEntryId('out'),
          kind: 'output',
          tone: 'success',
          lines: [
            '✓ Runtime: Bun 1.4.4 · Contract v1.108',
            '✓ Keyring: OS Keyring locked secrets verified (0 plaintext keys)',
            `✓ Security: ToolDispatcher ZERO BYPASS · mode=${ctx.modeId} · sandbox=${ctx.state.sandboxEnabled ? 'ON' : 'OFF'}`,
          ],
        },
      ],
    };
  }

  if (cmd === '/review') {
    return {
      nextEntries: [
        userEntry,
        {
          id: nextTuiEntryId('tool'),
          kind: 'tool',
          badge: '[git diff]',
          summary: 'packages/security/src/tool-policy.ts (+2 / -1)',
          latency: '4.4ms',
          dispatcherTrace: 'ToolDispatcher: read-only git status + diff check · 0 unredacted tokens',
        },
        {
          id: nextTuiEntryId('out'),
          kind: 'output',
          tone: 'success',
          lines: [
            isVi
              ? '✓ Đánh giá code: realpathSync() đã chặn symlink thoát workspace; thiếu 0 test edge-case.'
              : '✓ Code review: realpathSync() closes workspace symlink escape; no unguarded path boundary left.',
          ],
        },
      ],
    };
  }

  if (cmd === '/diff') {
    return {
      nextEntries: [
        userEntry,
        {
          id: nextTuiEntryId('diff'),
          kind: 'diff',
          file: 'packages/security/src/tool-policy.ts',
          removed: ['91 - const resolved = resolve(workspaceRoot, targetPath);'],
          added: [
            '91 + const canonical = realpathSync(resolve(workspaceRoot, targetPath));',
            "92 + if (!isWithinRoots(canonical, trustedRoots)) return decision('ask', 'outside-root');",
          ],
        },
      ],
    };
  }

  if (cmd === '/resume' || cmd === '/fork') {
    return {
      nextEntries: [
        userEntry,
        {
          id: nextTuiEntryId('out'),
          kind: 'output',
          tone: 'success',
          lines: [
            cmd === '/resume'
              ? isVi
                ? `✓ SQLite WAL checkpoint (turn ${ctx.state.turnCount}) hợp lệ — sẵn sàng khôi phục tức thì.`
                : `✓ SQLite WAL checkpoint (turn ${ctx.state.turnCount}) verified — deterministic /resume ready.`
              : isVi
                ? `✓ Đã tạo nhánh hội thoại fork-t${ctx.state.turnCount} từ lịch sử hiện tại (không re-run side-effect).`
                : `✓ Forked branch fork-t${ctx.state.turnCount} from current WAL state without replaying side effects.`,
          ],
        },
      ],
    };
  }

  if (cmd === '/login') {
    return {
      nextEntries: [
        userEntry,
        {
          id: nextTuiEntryId('out'),
          kind: 'output',
          tone: 'success',
          lines: [
            isVi
              ? `✓ Keyring Vault hoạt động · nhà cung cấp ${ctx.state.modelId} đã xác thực qua API trực tiếp.`
              : `✓ OS Keyring active · direct API auth verified for ${ctx.state.modelId}.`,
          ],
        },
      ],
    };
  }

  return {
    nextEntries: [
      userEntry,
      {
        id: nextTuiEntryId('out'),
        kind: 'output',
        tone: 'warn',
        lines: [
          isVi
            ? `Lệnh chưa hỗ trợ trong bản mô phỏng: ${rawCmd}. Gõ /help để xem danh sách lệnh.`
            : `Unknown command: ${rawCmd}. Type /help for supported commands.`,
        ],
      },
    ],
  };
}

interface TargetScenario {
  readonly file: string;
  readonly command: string;
  readonly removed: readonly string[];
  readonly added: readonly string[];
  readonly explanation: Record<Locale, string>;
}

function selectTargetScenario(prompt: string): TargetScenario {
  const mentionMatch = prompt.match(/@([^\s]+)/);
  const hinted = mentionMatch?.[1]?.toLowerCase() ?? '';
  const lower = `${hinted} ${prompt.toLowerCase()}`;

  if (
    lower.includes('sandbox-proxy') ||
    lower.includes('dns') ||
    lower.includes('proxy') ||
    lower.includes('seatbelt')
  ) {
    return {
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
    };
  }

  if (lower.includes('sqlite') || lower.includes('wal') || lower.includes('persistence')) {
    return {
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
    };
  }

  if (lower.includes('dispatcher') || lower.includes('mcp')) {
    return {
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
    };
  }

  if (lower.includes('canonical') || lower.includes('workspace') || lower.includes('root')) {
    return {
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
    };
  }

  return {
    file: 'packages/security/src/tool-policy.ts',
    command: 'bun test packages/security',
    removed: ['91 - const resolved = resolve(workspaceRoot, targetPath);'],
    added: [
      '91 + const canonical = realpathSync(resolve(workspaceRoot, targetPath));',
      "92 + if (!isWithinRoots(canonical, trustedRoots)) return decision('ask', 'outside-root');",
    ],
    explanation: {
      en: 'packages/security/src/tool-policy.ts evaluates rules strictly in order deny > ask > allow > mode and ignores untrusted repo widenings.',
      vi: 'packages/security/src/tool-policy.ts đánh giá luật theo thứ tự deny > ask > allow > mode và luôn bỏ qua cài đặt repo tự ý nới quyền.',
    },
  };
}

function isReadOnlyPrompt(prompt: string): boolean {
  const lower = prompt.trim().toLowerCase();
  const hasMutationVerb =
    /\b(fix|patch|add|edit|update|write|refactor|harden|run|test|implement|create|vá|sửa|thêm|viết|chạy|kiểm tra|cập nhật|tạo|bật|tắt)\b/.test(
      lower,
    );
  if (hasMutationVerb) return false;
  const startsQuestion =
    /^(explain|what|why|how|show|list|inspect|read|describe|giải thích|tại sao|làm sao|là gì|xem|đọc|phân tích)\b/.test(
      lower,
    );
  return startsQuestion || lower.endsWith('?');
}

export function buildPromptTurn(prompt: string, ctx: CommandExecutionContext, locale: Locale): PromptTurnPlan {
  const isVi = locale === 'vi';
  const scenario = selectTargetScenario(prompt);
  const readOnly = isReadOnlyPrompt(prompt);
  const nextPromptKb = Number((ctx.state.promptKb + (readOnly ? 0.6 : 1.2)).toFixed(1));
  const sandboxTag = ctx.state.sandboxEnabled ? '[Seatbelt Sandbox · loopback proxy] ' : '';

  const userEntry: TranscriptEntry = {id: nextTuiEntryId('usr'), kind: 'user', text: prompt};
  const thinkingEntry: TranscriptEntry = {
    id: nextTuiEntryId('thk'),
    kind: 'thinking',
    summary: isVi
      ? `Thinking (${ctx.state.modelId} · effort: ${ctx.state.effort}) · kiểm tra ${scenario.file}`
      : `Thinking (${ctx.state.modelId} · effort: ${ctx.state.effort}) · inspecting ${scenario.file}`,
    detail: isVi
      ? `Đánh giá độ phức tạp theo ${ctx.modeId} mode và kiểm tra ràng buộc ToolDispatcher trước khi gọi tool.`
      : `Evaluating scope under ${ctx.modeId} policy and ToolDispatcher invariants before dispatch.`,
  };
  const toolEntry: TranscriptEntry = {
    id: nextTuiEntryId('tl'),
    kind: 'tool',
    badge: '[read]',
    summary: `${scenario.file} (lines 1-96)`,
    latency: '1.9ms',
    dispatcherTrace: `ToolDispatcher: validate ✓ -> realpath(${scenario.file}) ✓ -> policy(allow Read) ✓ -> redact ✓`,
  };

  if (readOnly) {
    return {
      userEntry,
      thinkingEntry,
      toolEntry,
      outcomeEntry: {
        id: nextTuiEntryId('out'),
        kind: 'output',
        tone: 'neutral',
        lines: [scenario.explanation[locale]],
      },
      nextPendingApproval: ctx.state.pendingApproval,
      nextPromptKb,
      tokenDelta: {input: 640, output: 190},
    };
  }

  if (ctx.modeId === 'plan') {
    return {
      userEntry,
      thinkingEntry,
      toolEntry,
      outcomeEntry: {
        id: nextTuiEntryId('out'),
        kind: 'output',
        tone: 'error',
        lines: [
          isVi
            ? `✕ ToolDispatcher từ chối sửa ${scenario.file} và chạy '${scenario.command}' vì đang ở chế độ chỉ đọc /plan.`
            : `✕ ToolDispatcher denied editing ${scenario.file} and running '${scenario.command}' under /plan read-only mode.`,
          isVi
            ? 'Nhấn [Shift+Tab] để chuyển về default hoặc acceptEdits.'
            : 'Press [Shift+Tab] to switch back to default or acceptEdits.',
        ],
      },
      nextPendingApproval: null,
      nextPromptKb,
      tokenDelta: {input: 520, output: 110},
    };
  }

  const diffEntry: TranscriptEntry = {
    id: nextTuiEntryId('diff'),
    kind: 'diff',
    file: scenario.file,
    removed: scenario.removed,
    added: scenario.added,
  };

  if (ctx.modeId === 'acceptEdits') {
    if (ctx.state.sessionGrants.includes('bash')) {
      return {
        userEntry,
        thinkingEntry,
        toolEntry,
        diffEntry,
        outcomeEntry: {
          id: nextTuiEntryId('out'),
          kind: 'output',
          tone: 'success',
          lines: [
            isVi
              ? '✓ Đã tự duyệt patch theo acceptEdits + session bash grant.'
              : '✓ Patch auto-approved (acceptEdits) + session bash grant.',
            `${sandboxTag}$ ${scenario.command}  ->  24 pass, 0 fail [142ms]`,
          ],
        },
        nextPendingApproval: null,
        nextPromptKb,
        tokenDelta: {input: 920, output: 310},
      };
    }

    return {
      userEntry,
      thinkingEntry,
      toolEntry,
      diffEntry,
      nextPendingApproval: {
        id: nextTuiEntryId('gate'),
        capability: 'bash',
        file: scenario.file,
        command: scenario.command,
        summary: {
          en: `Workspace edit auto-approved (acceptEdits) · confirm command: ${scenario.command}`,
          vi: `Đã tự duyệt sửa file (acceptEdits) · chỉ hỏi duyệt lệnh: ${scenario.command}`,
        },
        passOutput: {
          en: `$ ${scenario.command}  ->  24 pass, 0 fail [142ms]`,
          vi: `$ ${scenario.command}  ->  24 pass, 0 fail [142ms]`,
        },
      },
      nextPromptKb,
      tokenDelta: {input: 920, output: 280},
    };
  }

  if (ctx.state.sessionGrants.includes('patch+bash')) {
    return {
      userEntry,
      thinkingEntry,
      toolEntry,
      diffEntry,
      outcomeEntry: {
        id: nextTuiEntryId('out'),
        kind: 'output',
        tone: 'success',
        lines: [
          isVi
            ? '✓ Tự động áp dụng patch & chạy test nhờ quyền phiên (patch+bash).'
            : '✓ Auto-approved via active session grant (patch+bash).',
          `${sandboxTag}$ ${scenario.command}  ->  24 pass, 0 fail [138ms]`,
        ],
      },
      nextPendingApproval: null,
      nextPromptKb,
      tokenDelta: {input: 940, output: 320},
    };
  }

  return {
    userEntry,
    thinkingEntry,
    toolEntry,
    diffEntry,
    nextPendingApproval: {
      id: nextTuiEntryId('gate'),
      capability: 'patch+bash',
      file: scenario.file,
      command: scenario.command,
      summary: {
        en: `Awaiting confirmation for patch + command: ${scenario.command}`,
        vi: `Yêu cầu duyệt patch & lệnh: ${scenario.command}`,
      },
      passOutput: {
        en: `$ ${scenario.command}  ->  24 pass, 0 fail [138ms]`,
        vi: `$ ${scenario.command}  ->  24 pass, 0 fail [138ms]`,
      },
    },
    nextPromptKb,
    tokenDelta: {input: 940, output: 290},
  };
}
