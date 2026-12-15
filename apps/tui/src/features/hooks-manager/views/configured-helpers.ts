import type {HookHandlerType, HooksManagerSnapshot, ManagedHookView} from '@cosmew/contracts';
import {safeText} from '../../../ui/primitives/text-layout';
import type {UiThemeToken} from '../../../ui/tokens/ui-theme';
import {englishHookText, hookScopeLabel, type HookText} from '../copy';

export const HOOK_SCOPE_ORDER: Readonly<Record<ManagedHookView['scope'], number>> = {
  user: 0,
  local: 1,
  project: 2,
  plugin: 3,
};

export const HOOK_SCOPE_CATEGORY: Readonly<Record<ManagedHookView['scope'], string>> = {
  user: 'User',
  local: 'Local',
  project: 'Project',
  plugin: 'Plugin',
};

/**
 * Security invariant (Zero Auto-Trust):
 * Untrusted repository hooks and all plugin hooks are strictly read-only in the UI.
 */
export function isHookReadOnly(hook: ManagedHookView): boolean {
  return (
    !hook.editable ||
    hook.scope === 'plugin' ||
    hook.status === 'untrusted' ||
    hook.status === 'plugin-untrusted' ||
    hook.status === 'plugin-active' ||
    hook.status === 'plugin-disabled'
  );
}

export function isHookUntrusted(hook: ManagedHookView): boolean {
  return hook.status === 'untrusted' || hook.status === 'plugin-untrusted';
}

export function shortHookPath(path: string | undefined): string {
  if (!path) return '';
  if (path.length <= 44) return path;
  const parts = path.split('/');
  return '…/' + parts.slice(-3).join('/');
}

export function formatHookTargetLabel(handlerType: HookHandlerType, t: HookText = englishHookText): string {
  switch (handlerType) {
    case 'http':
      return 'URL';
    case 'prompt':
      return t('Prompt', 'Lời nhắc');
    case 'agent':
      return t('Agent prompt', 'Lời nhắc cho agent');
    case 'mcp_tool':
      return t('MCP tool', 'Công cụ MCP');
    case 'command':
      return t('Command', 'Lệnh');
  }
}

export function formatHookScope(hook: ManagedHookView, t: HookText = englishHookText): string {
  if (hook.scope === 'plugin') {
    const base = hook.pluginId ? `plugin:${safeText(hook.pluginId)}` : 'plugin';
    return hook.filePath ? `${base} (${shortHookPath(hook.filePath)})` : base;
  }
  if (hook.filePath) {
    return `${hookScopeLabel(hook.scope, t)} (${shortHookPath(hook.filePath)})`;
  }
  const path =
    hook.scope === 'user'
      ? '~/.cosmew/settings.json'
      : hook.scope === 'project'
        ? '.cosmew/settings.json'
        : '.cosmew/settings.local.json';
  return `${hookScopeLabel(hook.scope, t)} (${path})`;
}

export function formatHookFlags(hook: ManagedHookView): string {
  const flags = new Set<string>(hook.flags);
  if (hook.async) flags.add('async');
  if (hook.onFailure === 'block') flags.add('onFailure: block');
  if (!hook.enabled) flags.add('disabled');
  return [...flags].join(' · ');
}

export function formatHookBadge(
  hook: ManagedHookView,
  t: HookText = englishHookText,
): {label: string; tone: UiThemeToken} {
  switch (hook.status) {
    case 'untrusted':
      return {label: t('Untrusted repo ⚠', 'Kho mã chưa được tin cậy ⚠'), tone: 'warning'};
    case 'plugin-untrusted':
      return {label: t('Plugin · Untrusted ⚠', 'Plugin · Chưa được tin cậy ⚠'), tone: 'warning'};
    case 'plugin-active':
      return {label: 'Plugin', tone: 'accent'};
    case 'plugin-disabled':
      return {label: t('Plugin · Disabled ○', 'Plugin · Đã tắt ○'), tone: 'dim'};
    case 'disabled':
      return {label: t('Disabled ○', 'Đã tắt ○'), tone: 'dim'};
    case 'active':
      return {label: t('Enabled ✓', 'Đã bật ✓'), tone: 'success'};
  }
}

export function buildHookDetailLines(
  hook: ManagedHookView | undefined,
  snapshot: HooksManagerSnapshot,
  t: HookText = englishHookText,
): readonly string[] {
  if (!hook) {
    const lines: string[] = [];
    if (!snapshot.enabled) {
      lines.push(
        snapshot.disabledReason ??
          t('Hooks are paused in plan mode (read-only).', 'Hook tạm dừng trong chế độ lập kế hoạch (chỉ đọc).'),
      );
    }
    if (snapshot.untrustedRepoCount > 0) {
      lines.push(
        t(
          `${snapshot.untrustedRepoCount} untrusted repository hook${snapshot.untrustedRepoCount === 1 ? '' : 's'} — review in /permissions.`,
          `${snapshot.untrustedRepoCount} hook từ kho mã chưa được tin cậy. Xem trong /permissions.`,
        ),
      );
    }
    if (snapshot.untrustedPluginCount > 0) {
      lines.push(
        t(
          `${snapshot.untrustedPluginCount} untrusted plugin hook${snapshot.untrustedPluginCount === 1 ? '' : 's'} — review in /plugin.`,
          `${snapshot.untrustedPluginCount} hook từ plugin chưa được tin cậy. Xem trong /plugin.`,
        ),
      );
    }
    if (lines.length === 0) {
      lines.push(
        t(
          'Press Ctrl+A to add a hook or paste JSON, or switch to Templates for 14 ready-to-use hooks.',
          'Nhấn Ctrl+A để thêm hook hoặc dán JSON. Thẻ Mẫu có 14 hook dùng ngay.',
        ),
      );
    }
    return lines.slice(0, 3);
  }

  const lines: string[] = [];
  const targetLabel = formatHookTargetLabel(hook.handlerType, t);
  lines.push(`${targetLabel}: ${safeText(hook.command)}`);

  const flags = formatHookFlags(hook);
  const readOnlyTag =
    hook.status === 'untrusted'
      ? t('Untrusted repo hook (read-only)', 'Hook từ kho mã chưa được tin cậy (chỉ đọc)')
      : hook.status === 'plugin-untrusted'
        ? t('Untrusted plugin hook (read-only)', 'Hook từ plugin chưa được tin cậy (chỉ đọc)')
        : hook.scope === 'plugin'
          ? t('Plugin hook (read-only)', 'Hook từ plugin (chỉ đọc)')
          : '';
  const metaParts = [
    t(
      `Matcher: ${hook.matcher ? safeText(hook.matcher) : 'all'}`,
      `Quy tắc khớp: ${hook.matcher ? safeText(hook.matcher) : 'tất cả'}`,
    ),
    t(`Scope: ${formatHookScope(hook, t)}`, `Phạm vi: ${formatHookScope(hook, t)}`),
    `${Math.max(1, Math.round(hook.timeoutMs / 1000))}s`,
    ...(readOnlyTag ? [readOnlyTag] : []),
    ...(flags ? [flags] : []),
    ...(hook.statusMessage ? [`"${safeText(hook.statusMessage)}"`] : []),
  ];
  lines.push(metaParts.join(' · '));

  if (hook.diagnostic) {
    lines.push(`⚠ ${safeText(hook.diagnostic)}`);
  } else if (hook.status === 'untrusted') {
    lines.push(
      t(
        '⚠ Untrusted repo hook (read-only) — approve SHA-256 hash in /permissions to activate.',
        '⚠ Hook từ kho mã chưa được tin cậy (chỉ đọc). Duyệt mã băm SHA-256 trong /permissions để kích hoạt.',
      ),
    );
  } else if (hook.status === 'plugin-untrusted') {
    lines.push(
      t(
        '⚠ Untrusted plugin hook (read-only) — approve SHA-256 trust in /plugin.',
        '⚠ Hook từ plugin chưa được tin cậy (chỉ đọc). Xác nhận mã băm SHA-256 trong /plugin.',
      ),
    );
  } else if (hook.scope === 'plugin') {
    lines.push(
      t(
        'Plugin hook (read-only) — manage enablement and trust in /plugin.',
        'Hook từ plugin (chỉ đọc). Quản lý việc bật và cấp độ tin cậy trong /plugin.',
      ),
    );
  } else if (!snapshot.enabled) {
    lines.push(
      `⚠ ${safeText(snapshot.disabledReason ?? t('Hooks are paused in plan mode (read-only).', 'Hook tạm dừng trong chế độ lập kế hoạch (chỉ đọc).'))}`,
    );
  } else if (snapshot.diagnostics.length > 0) {
    lines.push(`⚠ ${safeText(snapshot.diagnostics[0]!)}`);
  }

  return lines.slice(0, 3);
}
