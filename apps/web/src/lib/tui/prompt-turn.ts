import type {Locale} from '../site-config';
import {selectTargetScenario} from '../tui-scenarios';
import type {CommandExecutionContext, PromptTurnPlan, SessionGrant, TranscriptEntry} from '../tui-types';
import {formatAlwaysRule, matchesAllowRule} from './completions-approval';
import {nextTuiEntryId, outEntry, txt} from './tasks-mcp-helpers';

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
