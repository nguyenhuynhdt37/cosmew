import {PERMISSION_MODE_LABELS} from '@cosmew/contracts';
import type {AccountLimits, CosmewClient, LimitItem} from '@cosmew/sdk';
import {
  formatInterventions,
  isHistoricalLimit,
  limitKindLabel,
  limitValueLabel,
  limitWindowLabel,
} from '../usage/logic';
import {
  AGENT_MODES,
  BUDGET_CHOICES,
  COLOR_MODES,
  SETTINGS_SECTIONS,
  SETTINGS_TABS,
  clampStep,
  isInlineValueAction,
  stepAgentMode,
  stepAppearanceSetting,
  stepBudget,
  untrustedSettingsSummary,
  type BudgetAction,
  type ConfigurationAction,
  type ConfigurationOverrides,
  type ConfigurationRow,
  type QuotaAccount,
  type SettingRow,
  type SettingsClient,
  type SettingsFieldGroup,
  type SettingsSection,
  type SettingsTab,
  type UntrustedSettingsSummary,
} from './schema';
import {settingsRows} from './rows';
import {configurationRows} from './sections';

const NOT_REPORTED = 'Not reported';

/** Cấu hình người dùng rỗng hiển thị là "None", không bao giờ vẽ dòng kết nối giả. */
function mcpServersField(client: SettingsClient): string {
  const report = client.mcpStatus();
  if (report.servers.length === 0) return 'None · /mcp';
  const connected = report.servers.filter(server => server.state === 'connected').length;
  return `${connected} connected · /mcp`;
}

/** Hiển thị đúng các nguồn cài đặt mà SDK thực sự đã nạp, thay vì placeholder cố định. */
function settingsSourcesField(client: SettingsClient): {sources: string; diagnostics: string[]} {
  try {
    const snapshot = client.permissionSettings();
    const labels = snapshot.files
      .filter(file => file.exists)
      .map(file => {
        const name =
          file.scope === 'user'
            ? 'User settings'
            : file.scope === 'project'
              ? 'Shared project settings'
              : 'Project local settings';
        return file.trusted ? name : `${name} (untrusted)`;
      });
    return {
      sources: labels.length ? [...new Set(labels)].join(', ') : 'Defaults',
      diagnostics: snapshot.diagnostics.slice(0, 3),
    };
  } catch {
    // Client nhúng hoặc client test có thể không cung cấp cài đặt quyền lưu trên tệp.
    return {sources: 'Defaults', diagnostics: []};
  }
}

/** Tab `Status`: thông tin kết nối và session lấy trực tiếp từ SDK (không gửi request nào). */
export function statusFields(client: SettingsClient): SettingsFieldGroup[] {
  const status = client.status();
  const settings = settingsSourcesField(client);
  const untrusted = untrustedSettingsSummary(client);
  return [
    {
      title: 'Workspace & access',
      fields: [
        ['Workspace', status.workspace],
        ['Permissions', `${PERMISSION_MODE_LABELS[status.permissionMode]} · ${status.pendingPermissions} pending`],
        ['Sandbox', status.sandbox.enabled ? 'ON' : 'OFF'],
        ...(untrusted.count > 0
          ? [['Settings trust', `Untrusted (${untrusted.scopes.join(', ')}) · Enter for /permissions`] as const]
          : []),
      ],
    },
    {
      title: 'Model connection',
      fields: [
        ['Model', status.selection?.modelId ?? 'Not selected'],
        ['Provider', status.activeProvider?.name ?? 'Not connected'],
        ['Account', status.activeAccount?.alias ?? 'Not connected'],
        [
          'Login method',
          status.activeProvider?.auth === 'oauth' ? 'oauth' : (status.activeAccount?.credential.kind ?? 'None'),
        ],
      ],
    },
    {
      title: 'Session runtime',
      fields: [
        ['Session ID', status.activeSessionId ?? 'Not started'],
        ['Backend', status.executionBackend?.label ?? 'No model selected'],
        ['MCP servers', mcpServersField(client)],
        ['Setting sources', settings.sources],
        ...(settings.diagnostics.length ? [['Settings diagnostics', settings.diagnostics.join(' · ')] as const] : []),
      ],
    },
  ];
}

/** Tab `Stats`: các tổng số liệu của session mà SDK thực tế đã đo được. */
export function statsFields(client: SettingsClient): SettingsFieldGroup[] {
  const usage = client.usage();
  let diff: ReturnType<typeof client.getWorkspaceDiff> | null = null;
  try {
    // Backend không có Git sẽ báo UNSUPPORTED; bảng điều khiển vẫn phải hiển thị bình thường.
    diff = client.toolsEnabled() ? client.getWorkspaceDiff() : null;
  } catch {
    diff = null;
  }
  const n = (value: number | null | undefined) => (value == null ? '—' : value.toLocaleString('en-US'));
  const interventions = client.sessionInterventions?.();
  const last = usage.last?.usage;
  return [
    {
      title: 'Session totals',
      fields: [
        ['API estimate', usage.estimatedCostUSD == null ? NOT_REPORTED : `$${usage.estimatedCostUSD.toFixed(4)}`],
        [
          'Provider-reported USD',
          usage.reportedCostUSD == null ? NOT_REPORTED : `$${usage.reportedCostUSD.toFixed(4)}`,
        ],
        ['Input tokens', n(usage.inputTokens)],
        ['Output tokens', n(usage.outputTokens)],
        ['API duration', NOT_REPORTED],
        ['Wall-clock duration', NOT_REPORTED],
        [
          'Code changes',
          diff?.state === 'ready'
            ? `+${n(diff.totalAdditions)} added / −${n(diff.totalDeletions)} removed`
            : NOT_REPORTED,
        ],
        ...(interventions ? ([['Interventions', formatInterventions(interventions)]] as const) : []),
      ],
    },
    {
      title: 'Last turn cache',
      fields: [
        ['Cache read', n(last?.cacheReadTokens)],
        ['Cache write', n(last?.cacheWriteTokens)],
      ],
    },
  ];
}

function localReset(item: LimitItem, now: Date): string | null {
  const at = new Date(item.resetAt ?? '');
  if (!Number.isFinite(at.getTime())) return null;
  const time = at.toLocaleTimeString('en-US', {hour: '2-digit', minute: '2-digit', hourCycle: 'h23'});
  if (at.toDateString() === now.toDateString()) return `${time} today`;
  const day = at.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(at.getFullYear() === now.getFullYear() ? {} : {year: 'numeric'}),
  });
  return `${day}, ${time}`;
}

function quotaStatus(account: AccountLimits): string | null {
  if (account.checking) return 'Refreshing quota…';
  if (account.error) return `Quota check failed (${account.error})`;
  return account.items.length ? null : 'Quota not reported';
}

/** Đưa các cửa sổ đã báo cáo lên trước và gom các quan sát của từng provider theo tài khoản. */
export function quotaAccounts(client: Pick<CosmewClient, 'limits'>, now = new Date()): QuotaAccount[] {
  return client
    .limits()
    .map(account => ({
      provider: account.providerName,
      alias: account.alias,
      status: quotaStatus(account),
      windows: account.items.map(item => {
        const historical = isHistoricalLimit(account, item, now.getTime());
        return {
          title: [item.label, limitWindowLabel(item)].filter(Boolean).join(' · '),
          kind: limitKindLabel(item),
          value: limitValueLabel(item),
          percent: item.unlimited || historical || item.unit === 'USD' ? null : (item.usedPercent ?? null),
          reset: localReset(item, now),
          historical,
        };
      }),
    }))
    .sort((a, b) => Number(b.windows.length > 0) - Number(a.windows.length > 0));
}

export {
  AGENT_MODES,
  BUDGET_CHOICES,
  COLOR_MODES,
  SETTINGS_SECTIONS,
  SETTINGS_TABS,
  clampStep,
  configurationRows,
  isInlineValueAction,
  settingsRows,
  stepAgentMode,
  stepAppearanceSetting,
  stepBudget,
  untrustedSettingsSummary,
  type BudgetAction,
  type ConfigurationAction,
  type ConfigurationOverrides,
  type ConfigurationRow,
  type QuotaAccount,
  type SettingRow,
  type SettingsFieldGroup,
  type SettingsSection,
  type SettingsTab,
  type UntrustedSettingsSummary,
};
