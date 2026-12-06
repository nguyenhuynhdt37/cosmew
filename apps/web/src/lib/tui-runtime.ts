import {TUI_THEME_PRESETS, type PermissionModeId, type TuiSceneId, type TuiThemePresetId} from './cosmew-theme';
import type {Locale} from './site-config';
import {
  DEFAULT_POLICY_DIFF,
  REGISTRY_CANDIDATES,
  TUI_EFFORTS,
  TUI_MODELS,
  TUI_SKILLS,
  TUI_SLASH_COMMANDS,
  TUI_WORKSPACE_FILES,
  createInitialScenarioData,
  selectTargetScenario,
  type TuiEffortLevel,
  type TuiModelId,
} from './tui-scenarios';

export {REGISTRY_CANDIDATES, TUI_EFFORTS, TUI_MODELS, type TuiEffortLevel, type TuiModelId};

export interface CompletionItem {
  readonly value: string;
  readonly label: string;
  readonly hint: string;
  readonly kind: 'command' | 'arg' | 'file' | 'skill';
}

export type SessionGrant = 'patch+bash' | 'bash';
export type ApprovalDecision = 'once' | 'session' | 'always' | 'deny';
export type OutputTone = 'neutral' | 'success' | 'warn' | 'error';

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
  | {readonly id: string; readonly kind: 'output'; readonly tone: OutputTone; readonly lines: readonly string[]};

export interface PendingApproval {
  readonly id: string;
  readonly capability: SessionGrant;
  readonly baseCapability?: SessionGrant;
  readonly file?: string;
  readonly command: string;
  readonly alwaysRule?: string;
  readonly allowAlways?: boolean;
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
  readonly status: 'running' | 'inspecting' | 'completed' | 'stopped' | 'cancelled';
  readonly elapsedSec: number;
  readonly logs: readonly string[];
  readonly rawPayload: string;
}

export const TERMINAL_TASK_STATUSES: ReadonlySet<TaskItem['status']> = new Set(['completed', 'stopped', 'cancelled']);

export interface SubagentFollowUpResult {
  readonly accepted: boolean;
  readonly tasks: readonly TaskItem[];
  readonly notice: string;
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
  readonly allowRules: readonly string[];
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

const txt = (locale: Locale, en: string, vi: string): string => (locale === 'vi' ? vi : en);

let uidCounter = 10;
export function nextTuiEntryId(prefix: string): string {
  uidCounter += 1;
  return `${prefix}-${uidCounter}`;
}

export function outEntry(tone: OutputTone, ...lines: string[]): TranscriptEntry {
  return {id: nextTuiEntryId('out'), kind: 'output', tone, lines};
}

export function buildMcpDoctorReport(
  servers: readonly McpServerItem[],
  targetName: string,
  locale: Locale,
): McpDoctorReport {
  const server = servers.find(s => s.name === targetName);
  if (!server) {
    return {
      server: targetName,
      ok: false,
      line: txt(
        locale,
        `Server '${targetName}' not configured in ~/.cosmew/mcp.json`,
        `Không tìm thấy server '${targetName}' trong ~/.cosmew/mcp.json`,
      ),
    };
  }
  if (!server.enabled) {
    return {
      server: server.name,
      ok: false,
      line: txt(
        locale,
        `${server.name}: currently disabled — enable it in /mcp tab`,
        `${server.name}: đang tắt — bật lại trong tab /mcp để kết nối`,
      ),
    };
  }
  const authMsg =
    server.authKind === 'oauth'
      ? txt(locale, 'OAuth token valid (OS Keyring)', 'OAuth token hợp lệ (OS Keyring)')
      : txt(locale, 'transport ready · schema bounded (<= 8 KiB)', 'transport sẵn sàng · schema (<= 8 KiB)');
  return {
    server: server.name,
    ok: true,
    line: `${server.name}: ${txt(locale, 'status OK', 'trạng thái OK')} · ${server.toolsCount} tools · ${authMsg}`,
  };
}

export function createSubagentTask(
  tasks: readonly TaskItem[],
  opts: {
    target: string;
    status: 'running' | 'inspecting';
    elapsedSec: number;
    parentTurn: number;
    logs: (id: string) => readonly string[];
  },
): TaskItem {
  const id = `ag-0${tasks.filter(t => t.kind === 'subagent').length + 1}`;
  return {
    id,
    kind: 'subagent',
    label: 'subagent',
    target: opts.target,
    status: opts.status,
    elapsedSec: opts.elapsedSec,
    logs: opts.logs(id),
    rawPayload: `{"conversationId":"${id}","mode":"plan","parentTurn":${opts.parentTurn}}`,
  };
}

export function createShellTask(
  tasks: readonly TaskItem[],
  target: string,
  sandboxEnabled: boolean,
  locale: Locale = 'en',
): TaskItem {
  const id = `bg-0${tasks.filter(t => t.kind === 'shell').length + 1}`;
  return {
    id,
    kind: 'shell',
    label: txt(locale, 'shell (Ctrl+B)', 'shell (nền Ctrl+B)'),
    target,
    status: 'running',
    elapsedSec: 0.1,
    logs:
      locale === 'vi'
        ? [`$ ${target}`, `[ToolDispatcher] đã đẩy lệnh xuống nền /tasks (${id})`, 'đang chạy các tệp test...']
        : [`$ ${target}`, `[ToolDispatcher] moved command to background /tasks (${id})`, 'running test files...'],
    rawPayload: `{"taskId":"${id}","trigger":"Ctrl+B","sandbox":${sandboxEnabled}}`,
  };
}

const TASK_STATUS_VI: Record<TaskItem['status'], string> = {
  running: 'đang chạy',
  inspecting: 'đang kiểm tra',
  completed: 'hoàn tất',
  stopped: 'đã dừng',
  cancelled: 'đã hủy',
};

export function sendSubagentFollowUp(
  tasks: readonly TaskItem[],
  taskId: string,
  rawInstruction: string,
  locale: Locale,
): SubagentFollowUpResult {
  const instruction = rawInstruction.trim();
  if (!instruction) {
    return {
      accepted: false,
      tasks,
      notice: txt(locale, 'Follow-up instruction cannot be empty.', 'Nội dung chỉ thị không được để trống.'),
    };
  }

  const targetTask = tasks.find(task => task.id === taskId);
  if (!targetTask) {
    return {
      accepted: false,
      tasks,
      notice: txt(locale, `Subagent '${taskId}' was not found.`, `Không tìm thấy subagent '${taskId}'.`),
    };
  }

  if (targetTask.kind !== 'subagent') {
    return {
      accepted: false,
      tasks,
      notice: txt(
        locale,
        `Task '${targetTask.id}' is a shell process and cannot receive subagent instructions.`,
        `Tác vụ '${targetTask.id}' là shell nền, không phải subagent để nhận chỉ thị tiếp.`,
      ),
    };
  }

  if (TERMINAL_TASK_STATUSES.has(targetTask.status)) {
    const statusLabel = locale === 'vi' ? TASK_STATUS_VI[targetTask.status] : targetTask.status;
    return {
      accepted: false,
      tasks,
      notice: txt(
        locale,
        `Follow-up blocked: subagent ${targetTask.id} already terminated (status: ${statusLabel}). Spawn a new subagent instead.`,
        `Đã chặn gửi chỉ thị: subagent ${targetTask.id} đã kết thúc (trạng thái: ${statusLabel}). Hãy phái subagent mới nếu cần tiếp tục.`,
      ),
    };
  }

  const nextTasks = tasks.map(task =>
    task.id === taskId
      ? {
          ...task,
          status: 'completed' as const,
          logs: [
            ...task.logs,
            `[user -> ${task.id}] ${instruction}`,
            txt(
              locale,
              `[${task.id}] Verified follow-up instruction: 0 sandbox/symlink violations, checks green.`,
              `[${task.id}] Đã kiểm tra xong theo chỉ thị: 0 vi phạm sandbox/symlink, mọi test liên quan đạt.`,
            ),
          ],
        }
      : task,
  );

  return {
    accepted: true,
    tasks: nextTasks,
    notice: txt(locale, `Delivered follow-up to ${targetTask.id}.`, `Đã gửi chỉ thị tới ${targetTask.id}.`),
  };
}

const mapArgItems = (items: readonly string[], needle: string, getHint: (value: string) => string): CompletionItem[] =>
  items
    .filter(item => item.toLowerCase().includes(needle))
    .map(item => ({value: item, label: item, hint: getHint(item), kind: 'arg'}));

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
    switch (cmd) {
      case '/model':
        return mapArgItems(TUI_MODELS, argNeedle, () => txt(locale, 'Direct provider API', 'API model trực tiếp'));
      case '/effort':
        return mapArgItems(TUI_EFFORTS, argNeedle, () => txt(locale, 'reasoning effort', 'mức suy luận'));
      case '/theme':
        return TUI_THEME_PRESETS.filter(p => p.id.includes(argNeedle)).map(p => ({
          value: p.id,
          label: p.id,
          hint: p.label,
          kind: 'arg',
        }));
      case '/permissions':
        return mapArgItems(['default', 'acceptEdits', 'plan'], argNeedle, () =>
          txt(locale, 'permission mode', 'chế độ quyền'),
        );
      case '/sandbox':
        return mapArgItems(['on', 'off'], argNeedle, () => txt(locale, 'OS sandbox toggle', 'trạng thái Sandbox OS'));
      default:
        return [];
    }
  }

  const token = input.match(/(?:^|\s)([@$][^\s]*)$/)?.[1];
  if (!token) return [];
  const query = token.slice(1).toLowerCase();

  if (token.startsWith('@')) {
    return TUI_WORKSPACE_FILES.filter(f => f.toLowerCase().includes(query))
      .slice(0, 7)
      .map(f => ({value: `@${f}`, label: `@${f}`, hint: txt(locale, 'workspace file', 'tệp workspace'), kind: 'file'}));
  }
  return TUI_SKILLS.filter(s => s.toLowerCase().includes(query)).map(s => ({
    value: `$${s}`,
    label: `$${s}`,
    hint: txt(locale, 'workspace skill', 'skill hướng dẫn'),
    kind: 'skill',
  }));
}

export function applyTuiCompletion(input: string, item: CompletionItem): string {
  if (item.kind === 'command') {
    const spec = TUI_SLASH_COMMANDS.find(s => s.cmd === item.value);
    return spec?.requiresArg ? `${item.value} ` : item.value;
  }
  if (item.kind === 'arg') {
    const leading = input.match(/^\s*/)?.[0] ?? '';
    const trimmedLeft = input.slice(leading.length);
    const spaceIdx = trimmedLeft.search(/\s/);
    const cmd = spaceIdx === -1 ? trimmedLeft : trimmedLeft.slice(0, spaceIdx);
    return `${leading}${cmd} ${item.value}`;
  }
  return input.replace(/([@$][^\s]*)$/, `${item.value} `);
}

export function createInitialTuiState(locale: Locale): TuiRuntimeState {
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
    allowRules: [],
    ...createInitialScenarioData(locale),
  };
}

export function formatAlwaysRule(
  approval: Pick<PendingApproval, 'capability' | 'file' | 'command' | 'alwaysRule'>,
): string {
  if (approval.alwaysRule) return approval.alwaysRule;
  return approval.capability === 'bash'
    ? `Bash(${approval.command})`
    : `Edit(${approval.file ?? '.'})+Bash(${approval.command})`;
}

function matchesAllowRule(rule: string, capability: SessionGrant, file: string, command: string): boolean {
  const bashRule = `Bash(${command})`;
  const comboRule = `Edit(${file})+Bash(${command})`;
  if (capability === 'bash') {
    return rule === bashRule || rule === comboRule || rule.endsWith(`+${bashRule}`);
  }
  return rule === comboRule;
}

export function adaptPendingApprovalForMode(
  pending: PendingApproval | null,
  nextMode: PermissionModeId,
): PendingApproval | null {
  if (!pending || nextMode === 'plan') return null;
  if (nextMode === 'acceptEdits') {
    const baseCap = pending.baseCapability ?? pending.capability;
    return {
      ...pending,
      capability: 'bash',
      baseCapability: baseCap,
      alwaysRule: `Bash(${pending.command})`,
      summary: {
        en: `Workspace edit auto-approved (acceptEdits) · confirm command: ${pending.command}`,
        vi: `Đã tự duyệt sửa file (acceptEdits) · chỉ hỏi duyệt lệnh: ${pending.command}`,
      },
    };
  }
  const restoredCap = pending.baseCapability ?? pending.capability;
  if (restoredCap === 'patch+bash') {
    return {
      ...pending,
      capability: 'patch+bash',
      alwaysRule: `Edit(${pending.file ?? '.'})+Bash(${pending.command})`,
      summary: {
        en: `Awaiting confirmation for patch + command: ${pending.command}`,
        vi: `Yêu cầu duyệt patch & lệnh: ${pending.command}`,
      },
    };
  }
  return pending;
}

export function resolvePendingApproval(
  approval: PendingApproval,
  action: ApprovalDecision,
  sandboxEnabled: boolean,
  locale: Locale,
): {entry: TranscriptEntry; granted?: SessionGrant; allowRule?: string; tokenOut: number} {
  if (action === 'deny') {
    return {
      entry: outEntry(
        'warn',
        txt(
          locale,
          `✕ Denied by user (${approval.command}). No file or command executed.`,
          `✕ Đã từ chối thao tác (${approval.command}). Không sửa file hoặc chạy lệnh.`,
        ),
      ),
      tokenOut: 18,
    };
  }

  const sandboxTag = sandboxEnabled ? '[Seatbelt Sandbox · loopback proxy] ' : '';
  if (action === 'always') {
    const allowRule = formatAlwaysRule(approval);
    return {
      entry: outEntry(
        'success',
        `${sandboxTag}${approval.passOutput[locale]}`,
        txt(
          locale,
          `✓ ToolDispatcher recorded · saved allow rule '${allowRule}' to settings.local.json`,
          `✓ ToolDispatcher xác nhận · đã lưu allow rule '${allowRule}' vào settings.local.json`,
        ),
      ),
      allowRule,
      tokenOut: 42,
    };
  }

  const grantNote =
    action === 'session'
      ? txt(
          locale,
          ` · granted '${approval.capability}' for session`,
          ` · đã cấp grant '${approval.capability}' cho cả phiên`,
        )
      : txt(locale, ' · approved once', ' · duyệt 1 lần (once)');

  return {
    entry: outEntry(
      'success',
      `${sandboxTag}${approval.passOutput[locale]}`,
      `${txt(locale, '✓ ToolDispatcher recorded', '✓ ToolDispatcher xác nhận')}${grantNote}`,
    ),
    granted: action === 'session' ? approval.capability : undefined,
    tokenOut: 42,
  };
}

interface SlashInput {
  userEntry: TranscriptEntry;
  ctx: CommandExecutionContext;
  locale: Locale;
  rawCmd: string;
  argStr: string;
  argLower: string;
  rest: string[];
}

const reply = (
  userEntry: TranscriptEntry,
  tone: OutputTone,
  lines: string[],
  extra: Omit<CommandExecutionResult, 'nextEntries'> = {},
): CommandExecutionResult => ({...extra, nextEntries: [userEntry, outEntry(tone, ...lines)]});

const SLASH_HANDLERS: Record<string, (args: SlashInput) => CommandExecutionResult> = {
  '/clear': ({locale}) => ({
    clearEntries: true,
    pendingApproval: null,
    nextEntries: [
      outEntry(
        'neutral',
        txt(
          locale,
          'Cleared viewport transcript. Durable SQLite WAL checkpoint preserved.',
          'Đã xóa lịch sử hiển thị. Checkpoint SQLite WAL vẫn giữ nguyên.',
        ),
      ),
    ],
    toastMessage: txt(locale, 'Transcript cleared', 'Đã làm sạch transcript'),
  }),

  '/help': ({userEntry, locale}) =>
    reply(userEntry, 'neutral', [
      txt(
        locale,
        'Commands: /sandbox · /permissions · /model · /effort · /theme · /plan · /review · /mcp · /tasks · /agents · /compact · /usage · /doctor · /clear',
        'Lệnh nhanh: /sandbox · /permissions · /model · /effort · /theme · /plan · /review · /mcp · /tasks · /agents · /compact · /usage · /doctor · /clear',
      ),
      txt(
        locale,
        'Shortcuts: Tab complete · Shift+Tab mode · Ctrl+O details · Ctrl+B background · Ctrl+L clear · 1/2/3/4 gate · @file · $skill',
        'Phím tắt: Tab gợi ý · Shift+Tab đổi mode · Ctrl+O trace · Ctrl+B nền · Ctrl+L xóa · 1/2/3/4 duyệt · @file · $skill',
      ),
    ]),

  '/sandbox': ({userEntry, ctx, locale, argLower}) => {
    const targetOn = argLower === 'on' ? true : argLower === 'off' ? false : !ctx.state.sandboxEnabled;
    return reply(
      userEntry,
      targetOn ? 'success' : 'warn',
      [
        targetOn
          ? txt(
              locale,
              '✓ OS Sandbox ENABLED (macOS Seatbelt / Linux Bubblewrap): workspace-only writes, ~/.ssh blocked, loopback proxy domain gate active.',
              '✓ Đã BẬT OS Sandbox (macOS Seatbelt / Linux Bubblewrap): chặn ghi ngoài workspace, chặn đọc ~/.ssh và lọc domain qua loopback proxy.',
            )
          : txt(
              locale,
              'OS Sandbox DISABLED (default). Shell commands still require ToolDispatcher permission approval.',
              'Sandbox OS đang TẮT (mặc định). Các lệnh shell vẫn đi qua cổng hỏi quyền ToolDispatcher.',
            ),
      ],
      {
        nextSandboxEnabled: targetOn,
        toastMessage: targetOn
          ? txt(locale, 'OS Sandbox enabled', 'Đã bật Sandbox Seatbelt')
          : txt(locale, 'OS Sandbox disabled', 'Đã tắt Sandbox OS'),
      },
    );
  },

  '/plan': ({userEntry, locale}) =>
    reply(
      userEntry,
      'warn',
      [
        txt(
          locale,
          'Switched to /plan read-only mode: revoked session grants and blocked edits/shell mutations.',
          'Đã chuyển sang chế độ chỉ đọc /plan: thu hồi toàn bộ grant phiên và chặn sửa file / chạy shell.',
        ),
      ],
      {
        nextModeId: 'plan',
        clearSessionGrants: true,
        pendingApproval: null,
        toastMessage: txt(locale, 'Switched to mode: plan', 'Đã chuyển sang mode: plan'),
      },
    ),

  '/permissions': ({userEntry, ctx, locale, argLower}) => {
    if (argLower === 'default' || argLower === 'acceptedits' || argLower === 'plan') {
      const targetMode: PermissionModeId =
        argLower === 'acceptedits' ? 'acceptEdits' : argLower === 'plan' ? 'plan' : 'default';
      return reply(
        userEntry,
        'neutral',
        [
          txt(
            locale,
            `Permission mode set to ${targetMode} · prior session grants revoked.`,
            `Đã đặt mode = ${targetMode} · đã thu hồi grant phiên trước đó.`,
          ),
        ],
        {
          nextModeId: targetMode,
          clearSessionGrants: true,
          pendingApproval: adaptPendingApprovalForMode(ctx.state.pendingApproval, targetMode),
        },
      );
    }
    const grantsText =
      ctx.state.sessionGrants.length > 0 ? ctx.state.sessionGrants.join(', ') : txt(locale, 'none', 'chưa có');
    const allowRules = ctx.state.allowRules ?? [];
    const rulesText = allowRules.length > 0 ? allowRules.join(', ') : txt(locale, 'none', 'chưa có');
    return reply(userEntry, 'neutral', [
      `mode=${ctx.modeId} · sandbox=${ctx.state.sandboxEnabled ? 'ON' : 'OFF'} · sessionGrants=[${grantsText}] · allowRules=[${rulesText}]`,
      txt(
        locale,
        'Precedence: deny > ask > allow > mode · untrusted repo .cosmew/settings.json cannot widen access without SHA-256 trust.',
        'Thứ tự ưu tiên: deny > ask > allow > mode · file .cosmew/settings.json trong repo không tự nới quyền khi chưa duyệt SHA-256.',
      ),
    ]);
  },

  '/model': ({userEntry, ctx, locale, argStr, argLower}) => {
    const matched = TUI_MODELS.find(m => m.toLowerCase() === argLower || m.toLowerCase().includes(argLower));
    if (!argStr || !matched) {
      return reply(userEntry, 'neutral', [
        `${txt(locale, 'active', 'đang dùng')}=${ctx.state.modelId} · ${txt(locale, 'available', 'có sẵn')}: ${TUI_MODELS.join(' | ')}`,
      ]);
    }
    return reply(
      userEntry,
      'success',
      [
        txt(
          locale,
          `✓ Switched direct provider API to ${matched} (zero external CLI runtime).`,
          `✓ Đã chuyển sang API trực tiếp: ${matched} (không qua CLI/agent bọc ngoài).`,
        ),
      ],
      {nextModelId: matched, toastMessage: `model: ${matched}`},
    );
  },

  '/effort': ({userEntry, ctx, locale, argLower}) =>
    argLower === 'low' || argLower === 'medium' || argLower === 'high'
      ? reply(userEntry, 'success', [`effort = ${argLower}`], {nextEffort: argLower})
      : reply(userEntry, 'neutral', [
          `${txt(locale, 'active', 'đang dùng')}=${ctx.state.effort} · ${txt(locale, 'choose', 'chọn')}: low | medium | high`,
        ]),

  '/theme': ({userEntry, locale, argLower}) => {
    const preset = TUI_THEME_PRESETS.find(p => p.id === argLower || p.label.toLowerCase() === argLower);
    return preset
      ? reply(userEntry, 'success', [`theme = ${preset.label}`], {nextThemeId: preset.id})
      : reply(userEntry, 'neutral', [
          `${txt(locale, 'themes', 'giao diện')}: ${TUI_THEME_PRESETS.map(p => p.id).join(' | ')}`,
        ]);
  },

  '/chat': ({userEntry, locale}) =>
    reply(
      userEntry,
      'neutral',
      [txt(locale, 'Switched to /chat · Patch & Diff tab.', 'Đang mở tab /chat · Sửa & Diff.')],
      {
        nextScene: 'session',
      },
    ),

  '/tasks': ({userEntry, ctx, locale}) =>
    reply(
      userEntry,
      'neutral',
      [
        txt(
          locale,
          `Inspecting ${ctx.state.tasks.length} background shells & subagents in /tasks.`,
          `Đang theo dõi ${ctx.state.tasks.length} tiến trình (/tasks).`,
        ),
      ],
      {nextScene: 'tasks'},
    ),

  '/agents': ({userEntry, ctx, locale}) => {
    const newAgent = createSubagentTask(ctx.state.tasks, {
      target: locale === 'vi' ? 'code-reviewer (chế độ plan)' : 'code-reviewer (plan)',
      status: 'running',
      elapsedSec: 0.2,
      parentTurn: ctx.state.turnCount,
      logs: id =>
        locale === 'vi'
          ? [
              `[subagent:${id}] khởi chạy trong workspace /plan chỉ đọc`,
              'Đang rà soát packages/security/src/tool-policy.ts & bất biến ToolDispatcher...',
            ]
          : [
              `[subagent:${id}] spawned with read-only plan workspace`,
              'Reviewing packages/security/src/tool-policy.ts & dispatcher invariants...',
            ],
    });
    return reply(
      userEntry,
      'success',
      [
        txt(
          locale,
          `✓ Spawned read-only subagent ${newAgent.id} (code-reviewer). Switch to /tasks to inspect.`,
          `✓ Đã phái subagent ${newAgent.id} (code-reviewer, chế độ chỉ đọc). Mở tab /tasks để theo dõi.`,
        ),
      ],
      {addTasks: [newAgent], toastMessage: txt(locale, `${newAgent.id} spawned`, `Đã phái ${newAgent.id}`)},
    );
  },

  '/mcp': ({userEntry, ctx, locale, argLower, rest}) => {
    if (argLower.startsWith('doctor')) {
      const targetName = rest.slice(1).join(' ').trim() || 'github';
      const report = buildMcpDoctorReport(ctx.state.mcpServers, targetName, locale);
      return reply(userEntry, report.ok ? 'success' : 'warn', [`$ cosmew mcp doctor ${targetName}`, report.line], {
        mcpDoctorReport: report,
      });
    }
    const enabledCount = ctx.state.mcpServers.filter(s => s.enabled).length;
    return reply(
      userEntry,
      'neutral',
      [
        txt(
          locale,
          `Opened /mcp tab · ${enabledCount}/${ctx.state.mcpServers.length} ~/.cosmew/mcp.json servers enabled.`,
          `Mở tab /mcp · ${enabledCount}/${ctx.state.mcpServers.length} máy chủ ~/.cosmew/mcp.json đang bật.`,
        ),
      ],
      {nextScene: 'mcp'},
    );
  },

  '/compact': ({userEntry, ctx, locale}) => {
    const compacted = Math.max(4.2, Number((ctx.state.promptKb * 0.45).toFixed(1)));
    return reply(
      userEntry,
      'success',
      [
        txt(
          locale,
          `✓ Context compacted: ${ctx.state.promptKb.toFixed(1)} KB -> ${compacted.toFixed(1)} KB (diffs and policy invariants preserved).`,
          `✓ Đã nén ngữ cảnh: ${ctx.state.promptKb.toFixed(1)} KB -> ${compacted.toFixed(1)} KB (giữ nguyên diff & quy tắc bất biến).`,
        ),
      ],
      {nextPromptKb: compacted, toastMessage: `/compact -> ${compacted.toFixed(1)} KB`},
    );
  },

  '/context': ({userEntry, ctx}) =>
    reply(userEntry, 'neutral', [
      `prompt_budget=${ctx.state.promptKb.toFixed(1)} KB · system+rules=5.1 KB · @files=4.8 KB · lazy_mcp(tool_search)=0.9 KB · transcript=${Math.max(1.2, ctx.state.promptKb - 10.8).toFixed(1)} KB`,
    ]),

  '/usage': ({userEntry, ctx, locale}) => {
    const estCost = ((ctx.state.inputTokens * 3 + ctx.state.outputTokens * 15) / 1_000_000).toFixed(4);
    return reply(userEntry, 'neutral', [
      `model=${ctx.state.modelId} · ${txt(locale, 'turns', 'lượt')}=${ctx.state.turnCount} · input=${ctx.state.inputTokens.toLocaleString()} tok · output=${ctx.state.outputTokens.toLocaleString()} tok · ${txt(locale, 'est', 'ước tính')}=$${estCost}`,
    ]);
  },

  '/doctor': ({userEntry, ctx}) =>
    reply(userEntry, 'success', [
      '✓ Runtime: Bun 1.4.4 · Contract v1.108',
      '✓ Keyring: OS Keyring locked secrets verified (0 plaintext keys)',
      `✓ Security: ToolDispatcher ZERO BYPASS · mode=${ctx.modeId} · sandbox=${ctx.state.sandboxEnabled ? 'ON' : 'OFF'}`,
    ]),

  '/review': ({userEntry, locale}) => ({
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
      outEntry(
        'success',
        txt(
          locale,
          '✓ Code review: realpathSync() closes workspace symlink escape; no unguarded path boundary left.',
          '✓ Đánh giá code: realpathSync() đã chặn symlink thoát workspace; không bỏ sót test biên nào.',
        ),
      ),
    ],
  }),

  '/diff': ({userEntry}) => ({
    nextEntries: [userEntry, {id: nextTuiEntryId('diff'), kind: 'diff', ...DEFAULT_POLICY_DIFF}],
  }),

  '/resume': ({userEntry, ctx, locale}) =>
    reply(userEntry, 'success', [
      txt(
        locale,
        `✓ SQLite WAL checkpoint (turn ${ctx.state.turnCount}) verified — deterministic /resume ready.`,
        `✓ SQLite WAL checkpoint (turn ${ctx.state.turnCount}) hợp lệ — sẵn sàng khôi phục tức thì.`,
      ),
    ]),

  '/fork': ({userEntry, ctx, locale}) =>
    reply(userEntry, 'success', [
      txt(
        locale,
        `✓ Forked branch fork-t${ctx.state.turnCount} from current WAL state without replaying side effects.`,
        `✓ Đã tạo nhánh hội thoại fork-t${ctx.state.turnCount} từ lịch sử hiện tại (không re-run side-effect).`,
      ),
    ]),

  '/login': ({userEntry, ctx, locale}) =>
    reply(userEntry, 'success', [
      txt(
        locale,
        `✓ OS Keyring active · direct API auth verified for ${ctx.state.modelId}.`,
        `✓ Keyring Vault hoạt động · nhà cung cấp ${ctx.state.modelId} đã xác thực qua API trực tiếp.`,
      ),
    ]),
};

export function executeSlashCommand(
  rawInput: string,
  ctx: CommandExecutionContext,
  locale: Locale,
): CommandExecutionResult {
  const trimmed = rawInput.trim();
  const [rawCmd = '', ...rest] = trimmed.split(/\s+/);
  const cmd = rawCmd.toLowerCase();
  const argStr = rest.join(' ').trim();
  const userEntry: TranscriptEntry = {id: nextTuiEntryId('usr'), kind: 'user', text: trimmed};
  const handler = SLASH_HANDLERS[cmd];
  if (handler) {
    return handler({userEntry, ctx, locale, rawCmd, argStr, argLower: argStr.toLowerCase(), rest});
  }
  return reply(userEntry, 'warn', [
    txt(
      locale,
      `Unknown command: ${rawCmd}. Type /help for supported commands.`,
      `Lệnh chưa hỗ trợ trong bản mô phỏng: ${rawCmd}. Gõ /help để xem danh sách lệnh.`,
    ),
  ]);
}

function isReadOnlyPrompt(prompt: string): boolean {
  const lower = prompt.trim().toLowerCase();
  const hasMutationVerb =
    /\b(fix|patch|add|edit|update|write|refactor|harden|run|test|implement|create|vá|sửa|thêm|viết|chạy|kiểm tra|cập nhật|tạo|bật|tắt)\b/.test(
      lower,
    );
  if (hasMutationVerb) return false;
  return (
    /^(explain|what|why|how|show|list|inspect|read|describe|giải thích|tại sao|làm sao|là gì|xem|đọc|phân tích)\b/.test(
      lower,
    ) || lower.endsWith('?')
  );
}

export function buildPromptTurn(prompt: string, ctx: CommandExecutionContext, locale: Locale): PromptTurnPlan {
  const scenario = selectTargetScenario(prompt);
  const readOnly = isReadOnlyPrompt(prompt);
  const nextPromptKb = Number((ctx.state.promptKb + (readOnly ? 0.6 : 1.2)).toFixed(1));
  const sandboxTag = ctx.state.sandboxEnabled ? '[Seatbelt Sandbox · loopback proxy] ' : '';

  const userEntry: TranscriptEntry = {id: nextTuiEntryId('usr'), kind: 'user', text: prompt};
  const thinkingEntry: TranscriptEntry = {
    id: nextTuiEntryId('thk'),
    kind: 'thinking',
    summary: `${txt(locale, 'Thinking', 'Suy luận')} (${ctx.state.modelId} · effort: ${ctx.state.effort}) · ${txt(locale, 'inspecting', 'kiểm tra')} ${scenario.file}`,
    detail: txt(
      locale,
      `Evaluating scope under ${ctx.modeId} policy and ToolDispatcher invariants before dispatch.`,
      `Đánh giá độ phức tạp theo ${ctx.modeId} mode và kiểm tra ràng buộc ToolDispatcher trước khi gọi tool.`,
    ),
  };
  const toolEntry: TranscriptEntry = {
    id: nextTuiEntryId('tl'),
    kind: 'tool',
    badge: '[read]',
    summary: `${scenario.file} (${txt(locale, 'lines 1-96', 'dòng 1-96')})`,
    latency: '1.9ms',
    dispatcherTrace: `ToolDispatcher: validate ✓ -> realpath(${scenario.file}) ✓ -> policy(allow Read) ✓ -> redact ✓`,
  };

  if (readOnly) {
    return {
      userEntry,
      thinkingEntry,
      toolEntry,
      outcomeEntry: outEntry('neutral', scenario.explanation[locale]),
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
      outcomeEntry: outEntry(
        'error',
        txt(
          locale,
          `✕ ToolDispatcher denied editing ${scenario.file} and running '${scenario.command}' under /plan read-only mode.`,
          `✕ ToolDispatcher từ chối sửa ${scenario.file} và chạy '${scenario.command}' vì đang ở chế độ chỉ đọc /plan.`,
        ),
        txt(
          locale,
          'Press [Shift+Tab] to switch back to default or acceptEdits.',
          'Nhấn [Shift+Tab] để chuyển về default hoặc acceptEdits.',
        ),
      ),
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
  const isAcceptEdits = ctx.modeId === 'acceptEdits';
  const capability: SessionGrant = isAcceptEdits ? 'bash' : 'patch+bash';
  const duration = isAcceptEdits ? '142ms' : '138ms';
  const inputTok = isAcceptEdits ? 920 : 940;
  const passLine = `$ ${scenario.command}  ->  ${txt(locale, '24 pass, 0 fail', '24 đạt, 0 lỗi')} [${duration}]`;
  const allowRules = ctx.state.allowRules ?? [];
  const matchedAllowRule = allowRules.find(rule => matchesAllowRule(rule, capability, scenario.file, scenario.command));
  const hasSessionGrant = ctx.state.sessionGrants.includes(capability);

  if (hasSessionGrant || matchedAllowRule) {
    const autoMsg = matchedAllowRule
      ? txt(
          locale,
          `✓ Auto-approved via saved allow rule (${matchedAllowRule}).`,
          `✓ Tự động duyệt theo allow rule đã lưu (${matchedAllowRule}).`,
        )
      : isAcceptEdits
        ? txt(
            locale,
            '✓ Patch auto-approved (acceptEdits) + session bash grant.',
            '✓ Đã tự duyệt patch theo acceptEdits + session bash grant.',
          )
        : txt(
            locale,
            '✓ Auto-approved via active session grant (patch+bash).',
            '✓ Tự động áp dụng patch & chạy test nhờ quyền phiên (patch+bash).',
          );
    return {
      userEntry,
      thinkingEntry,
      toolEntry,
      diffEntry,
      outcomeEntry: outEntry('success', autoMsg, `${sandboxTag}${passLine}`),
      nextPendingApproval: null,
      nextPromptKb,
      tokenDelta: {input: inputTok, output: isAcceptEdits ? 310 : 320},
    };
  }

  const alwaysRule = formatAlwaysRule({capability, file: scenario.file, command: scenario.command});
  return {
    userEntry,
    thinkingEntry,
    toolEntry,
    diffEntry,
    ...(isAcceptEdits
      ? {
          outcomeEntry: outEntry(
            'neutral',
            txt(
              locale,
              `✓ Workspace edit auto-approved under acceptEdits · awaiting bash approval for: ${scenario.command}`,
              `✓ Đã tự duyệt sửa file trong workspace (acceptEdits) · đang chờ duyệt lệnh bash: ${scenario.command}`,
            ),
          ),
        }
      : {}),
    nextPendingApproval: {
      id: nextTuiEntryId('gate'),
      capability,
      baseCapability: 'patch+bash',
      file: scenario.file,
      command: scenario.command,
      alwaysRule,
      summary: isAcceptEdits
        ? {
            en: `Workspace edit auto-approved (acceptEdits) · confirm bash command: ${scenario.command}`,
            vi: `Đã tự duyệt sửa file (acceptEdits) · chỉ hỏi duyệt lệnh bash: ${scenario.command}`,
          }
        : {
            en: `Awaiting confirmation for patch + command: ${scenario.command}`,
            vi: `Yêu cầu duyệt patch & lệnh: ${scenario.command}`,
          },
      passOutput: {en: passLine, vi: passLine},
    },
    nextPromptKb,
    tokenDelta: {input: inputTok, output: isAcceptEdits ? 280 : 290},
  };
}
