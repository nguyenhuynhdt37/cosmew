import {TUI_THEME_PRESETS, type PermissionModeId} from '../cosmew-theme';
import type {Locale} from '../site-config';
import {TUI_SKILLS, TUI_SLASH_COMMANDS, TUI_WORKSPACE_FILES} from '../tui-scenarios';
import {
  TUI_EFFORTS,
  TUI_MODELS,
  type ApprovalDecision,
  type CompletionItem,
  type PendingApproval,
  type SessionGrant,
  type TranscriptEntry,
} from '../tui-types';
import {outEntry, txt} from './tasks-mcp-helpers';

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
      case '/search':
        return mapArgItems(['status', 'auto', 'test'], argNeedle, () =>
          txt(locale, 'Web Search action', 'thao tác Web Search'),
        );
      case '/extensions':
        return mapArgItems(['mcp', 'plugins', 'hooks', 'skills', 'agents'], argNeedle, () =>
          txt(locale, 'Extensions Hub tab', 'tab trong Extensions Hub'),
        );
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

export function formatAlwaysRule(
  approval: Pick<PendingApproval, 'capability' | 'file' | 'command' | 'alwaysRule'>,
): string {
  if (approval.alwaysRule) return approval.alwaysRule;
  return approval.capability === 'bash'
    ? `Bash(${approval.command})`
    : `Edit(${approval.file ?? '.'})+Bash(${approval.command})`;
}

export function matchesAllowRule(rule: string, capability: SessionGrant, file: string, command: string): boolean {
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
