import {
  HOOK_EVENTS_WITH_MATCHERS,
  type HookEventName,
  type HookHandlerType,
  type HookSummaryView,
  type HooksSnapshot,
} from '@cosmew/contracts';
import {englishHookText, hookPauseNotice, hookScopeLabel, type HookText} from '../copy';
import {safeText} from '../../../ui/primitives/text-line';

export const HOOK_MATCHER_EVENT_SET: ReadonlySet<HookEventName> = new Set(HOOK_EVENTS_WITH_MATCHERS);

export const LEGACY_SCOPE_ORDER: Readonly<Record<HookSummaryView['scope'], number>> = {
  user: 0,
  local: 1,
  project: 2,
  plugin: 3,
};

export const LEGACY_SCOPE_LABEL: Readonly<Record<HookSummaryView['scope'], string>> = {
  user: 'User',
  local: 'Local',
  project: 'Project',
  plugin: 'Plugin',
};

export function hookConfigExampleLines(ev: HookEventName): readonly string[] {
  if (HOOK_MATCHER_EVENT_SET.has(ev)) {
    return [
      `{ "hooks": { "${ev}": [{`,
      '  "matcher": "Bash",',
      '  "hooks": [{ "type": "command", "command": "echo check" }]',
      '}] } }',
    ];
  }
  return [`{ "hooks": { "${ev}": [{`, '  "hooks": [{ "type": "command", "command": "echo hook" }]', '}] } }'];
}

export function formatHookSource(hook: HookSummaryView, t: HookText = englishHookText): string {
  if (hook.scope === 'plugin') {
    return hook.pluginId ? `plugin:${safeText(hook.pluginId)}` : 'plugin';
  }
  if (hook.scope === 'user') return `${hookScopeLabel('user', t)} (~/.cosmew/settings.json)`;
  if (hook.scope === 'project') return `${hookScopeLabel('project', t)} (.cosmew/settings.json)`;
  return `${hookScopeLabel('local', t)} (.cosmew/settings.local.json)`;
}

export function formatHookType(hook: HookSummaryView): string {
  const base = hook.handlerType ?? 'command';
  const tags = [hook.async ? 'async' : '', hook.onFailure === 'block' ? 'fail-closed' : ''].filter(Boolean);
  return tags.length > 0 ? `${base} (${tags.join(', ')})` : base;
}

export function formatHandlerTargetLabel(handlerType?: HookHandlerType, t: HookText = englishHookText): string {
  if (handlerType === 'http') return 'URL';
  if (handlerType === 'prompt') return t('Prompt', 'Lời nhắc');
  if (handlerType === 'agent') return t('Agent prompt', 'Lời nhắc cho agent');
  if (handlerType === 'mcp_tool') return t('MCP tool', 'Công cụ MCP');
  return t('Command', 'Lệnh');
}

export function formatSnapshotPauseNotice(snapshot: HooksSnapshot, t: HookText = englishHookText): string | undefined {
  if (snapshot.enabled !== false) return undefined;
  const planPaused = Boolean(snapshot.disabledReason?.toLowerCase().includes('plan'));
  if (snapshot.disabledReason) return safeText(hookPauseNotice(snapshot.disabledReason, t) ?? snapshot.disabledReason);
  return planPaused
    ? t('Paused in plan mode', 'Đang tạm dừng trong chế độ lập kế hoạch')
    : t('Hooks are disabled.', 'Hook đã bị tắt.');
}
