import {
  PUBLIC_AUTO_COMPACT_PCT,
  PUBLIC_CONTRACT_VERSION,
  PUBLIC_HOOK_EVENTS_COUNT,
  PUBLIC_SQLITE_SCHEMA_VERSION,
} from '../site-config';
import {DEFAULT_POLICY_DIFF} from './scenarios-initial';
import {
  buildMcpDoctorReport,
  createSubagentTask,
  nextTuiEntryId,
  outEntry,
  slashReply,
  txt,
  type SlashHandler,
} from './tasks-mcp-helpers';

export const SLASH_OPS_HANDLERS: Record<string, SlashHandler> = {
  '/tasks': ({userEntry, ctx, locale}) =>
    slashReply(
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
    return slashReply(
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
      return slashReply(userEntry, report.ok ? 'success' : 'warn', [`$ cosmew mcp doctor ${targetName}`, report.line], {
        mcpDoctorReport: report,
      });
    }
    const enabledCount = ctx.state.mcpServers.filter(s => s.enabled).length;
    return slashReply(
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

  '/extensions': ({userEntry, locale, argLower}) => {
    const validTabs = ['mcp', 'plugins', 'hooks', 'skills', 'agents'] as const;
    const tab = (validTabs as readonly string[]).includes(argLower) ? argLower : 'mcp';
    const nextScene = tab === 'agents' ? 'tasks' : tab === 'mcp' ? 'mcp' : undefined;
    return slashReply(
      userEntry,
      'neutral',
      [
        txt(
          locale,
          `Opened /extensions (${tab}) · unified hub for MCP, user plugins, ${PUBLIC_HOOK_EVENTS_COUNT} lifecycle hook events, skills, and subagents.`,
          `Mở /extensions (${tab}) · trung tâm hợp nhất quản lý MCP, plugin người dùng, ${PUBLIC_HOOK_EVENTS_COUNT} sự kiện hook, skills và subagents.`,
        ),
      ],
      nextScene ? {nextScene} : {},
    );
  },

  '/hooks': ({userEntry, locale}) =>
    slashReply(userEntry, 'neutral', [
      txt(
        locale,
        `Hooks Studio · ${PUBLIC_HOOK_EVENTS_COUNT} lifecycle events (incl. ConfigChange[plugin_settings], Notification[auth_success]) · fail-closed live tests on untrusted repo/plugin hooks.`,
        `Hooks Studio · ${PUBLIC_HOOK_EVENTS_COUNT} sự kiện vòng đời (gồm ConfigChange[plugin_settings], Notification[auth_success]) · chặn chạy thử live trên hook repo/plugin chưa duyệt SHA-256.`,
      ),
    ]),

  '/compact': ({userEntry, ctx, locale}) => {
    const compacted = Math.max(4.2, Number((ctx.state.promptKb * 0.45).toFixed(1)));
    return slashReply(
      userEntry,
      'success',
      [
        txt(
          locale,
          `✓ Context compacted: ${ctx.state.promptKb.toFixed(1)} KB -> ${compacted.toFixed(1)} KB (auto-compact default ${PUBLIC_AUTO_COMPACT_PCT}% usable window; diffs & invariants preserved).`,
          `✓ Đã nén ngữ cảnh: ${ctx.state.promptKb.toFixed(1)} KB -> ${compacted.toFixed(1)} KB (mặc định tự nén ở ${PUBLIC_AUTO_COMPACT_PCT}% cửa sổ khả dụng; giữ nguyên diff & bất biến).`,
        ),
      ],
      {nextPromptKb: compacted, toastMessage: `/compact -> ${compacted.toFixed(1)} KB`},
    );
  },

  '/context': ({userEntry, ctx}) =>
    slashReply(userEntry, 'neutral', [
      `prompt_budget=${ctx.state.promptKb.toFixed(1)} KB · auto_compact=${PUBLIC_AUTO_COMPACT_PCT}% · system+rules=5.1 KB · @files=4.8 KB · lazy_mcp(tool_search)=0.9 KB · transcript=${Math.max(1.2, ctx.state.promptKb - 10.8).toFixed(1)} KB`,
    ]),

  '/usage': ({userEntry, ctx, locale}) => {
    const estCost = ((ctx.state.inputTokens * 3 + ctx.state.outputTokens * 15) / 1_000_000).toFixed(4);
    return slashReply(userEntry, 'neutral', [
      `model=${ctx.state.modelId} · ${txt(locale, 'turns', 'lượt')}=${ctx.state.turnCount} · input=${ctx.state.inputTokens.toLocaleString()} tok · output=${ctx.state.outputTokens.toLocaleString()} tok · ${txt(locale, 'est', 'ước tính')}=$${estCost}`,
    ]);
  },

  '/doctor': ({userEntry, ctx}) =>
    slashReply(userEntry, 'success', [
      `✓ Runtime: Bun 1.4.4 · Contract v${PUBLIC_CONTRACT_VERSION} · SQLite v${PUBLIC_SQLITE_SCHEMA_VERSION}`,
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
    slashReply(userEntry, 'success', [
      txt(
        locale,
        `✓ SQLite WAL checkpoint (turn ${ctx.state.turnCount}) verified — deterministic /resume ready.`,
        `✓ SQLite WAL checkpoint (turn ${ctx.state.turnCount}) hợp lệ — sẵn sàng khôi phục tức thì.`,
      ),
    ]),

  '/fork': ({userEntry, ctx, locale}) =>
    slashReply(userEntry, 'success', [
      txt(
        locale,
        `✓ Forked branch fork-t${ctx.state.turnCount} from current WAL state without replaying side effects.`,
        `✓ Đã tạo nhánh hội thoại fork-t${ctx.state.turnCount} từ lịch sử hiện tại (không re-run side-effect).`,
      ),
    ]),

  '/login': ({userEntry, ctx, locale}) =>
    slashReply(userEntry, 'success', [
      txt(
        locale,
        `✓ OS Keyring active · direct API auth verified for ${ctx.state.modelId}.`,
        `✓ Keyring Vault hoạt động · nhà cung cấp ${ctx.state.modelId} đã xác thực qua API trực tiếp.`,
      ),
    ]),
};
