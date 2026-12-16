import {TUI_THEME_PRESETS, type PermissionModeId} from '../cosmew-theme';
import type {Locale} from '../site-config';
import {
  TUI_MODELS,
  type CommandExecutionContext,
  type CommandExecutionResult,
  type TranscriptEntry,
} from '../tui-types';
import {adaptPendingApprovalForMode} from './completions-approval';
import {SLASH_OPS_HANDLERS} from './slash-ops-handlers';
import {nextTuiEntryId, outEntry, slashReply, txt, type SlashHandler} from './tasks-mcp-helpers';

const SLASH_HANDLERS: Record<string, SlashHandler> = {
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
    slashReply(userEntry, 'neutral', [
      txt(
        locale,
        'Commands: /search · /sandbox · /permissions · /model · /effort · /theme · /plan · /diff · /review · /mcp · /extensions · /hooks · /tasks · /agents · /compact · /usage · /doctor · /clear',
        'Lệnh nhanh: /search · /sandbox · /permissions · /model · /effort · /theme · /plan · /diff · /review · /mcp · /extensions · /hooks · /tasks · /agents · /compact · /usage · /doctor · /clear',
      ),
      txt(
        locale,
        'Shortcuts: Tab complete · Shift+Tab mode · Alt+K palette · Ctrl+R history · Ctrl+O details · Ctrl+B background · 1/2/3/4 gate',
        'Phím tắt: Tab gợi ý · Shift+Tab đổi mode · Alt+K bảng lệnh · Ctrl+R lịch sử · Ctrl+O trace · Ctrl+B nền · 1/2/3/4 duyệt',
      ),
    ]),

  '/sandbox': ({userEntry, ctx, locale, argLower}) => {
    const targetOn = argLower === 'on' ? true : argLower === 'off' ? false : !ctx.state.sandboxEnabled;
    return slashReply(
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
    slashReply(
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
      return slashReply(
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
    return slashReply(userEntry, 'neutral', [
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
      return slashReply(userEntry, 'neutral', [
        `${txt(locale, 'active', 'đang dùng')}=${ctx.state.modelId} · ${txt(locale, 'available', 'có sẵn')}: ${TUI_MODELS.join(' | ')}`,
      ]);
    }
    return slashReply(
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
      ? slashReply(userEntry, 'success', [`effort = ${argLower}`], {nextEffort: argLower})
      : slashReply(userEntry, 'neutral', [
          `${txt(locale, 'active', 'đang dùng')}=${ctx.state.effort} · ${txt(locale, 'choose', 'chọn')}: low | medium | high`,
        ]),

  '/theme': ({userEntry, locale, argLower}) => {
    const preset = TUI_THEME_PRESETS.find(p => p.id === argLower || p.label.toLowerCase() === argLower);
    return preset
      ? slashReply(userEntry, 'success', [`theme = ${preset.label}`], {nextThemeId: preset.id})
      : slashReply(userEntry, 'neutral', [
          `${txt(locale, 'themes', 'giao diện')}: ${TUI_THEME_PRESETS.map(p => p.id).join(' | ')}`,
        ]);
  },

  '/chat': ({userEntry, locale}) =>
    slashReply(
      userEntry,
      'neutral',
      [txt(locale, 'Switched to /chat · Patch & Diff tab.', 'Đang mở tab /chat · Sửa & Diff.')],
      {
        nextScene: 'session',
      },
    ),

  ...SLASH_OPS_HANDLERS,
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
  return slashReply(userEntry, 'warn', [
    txt(
      locale,
      `Unknown command: ${rawCmd}. Type /help for supported commands.`,
      `Lệnh chưa hỗ trợ trong bản mô phỏng: ${rawCmd}. Gõ /help để xem danh sách lệnh.`,
    ),
  ]);
}
