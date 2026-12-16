import {PERMISSION_MODE_LABELS, type AppearanceConfig} from '@cosmew/contracts';
import {appearanceConfigRows, generalConfigRows, modelsConfigRows} from './rows';
import type {ConfigurationOverrides, ConfigurationRow, SettingsClient, SettingsSection} from './schema';

function agentConfigRows(client: SettingsClient, overrides: ConfigurationOverrides | undefined): ConfigurationRow[] {
  const status = client.status();
  const budget = client.defaultTurnBudget();
  const current = overrides?.turnBudget ? overrides.turnBudget.value : client.turnBudget();
  const source = JSON.stringify(current) === JSON.stringify(budget.value) ? budget.source : 'session override';
  const budgetScope = source === 'session override' ? 'session' : 'global';
  return [
    {
      label: 'Mode',
      value: overrides?.mode ?? client.mode(),
      action: 'mode',
      source: 'session',
      scope: 'session',
      description: 'Agent interaction mode for this session (chat, plan, or review)',
    },
    {
      label: 'Available tools',
      value: client.availableTools().join(', ') || 'None',
      action: 'permissions',
      source: 'effective authorization',
      scope: 'session',
      description: 'Tools allowed by the current mode and permission rules',
    },
    {
      label: 'Execution owner',
      value: status.executionBackend?.label ?? 'No active model',
      action: 'status',
      scope: 'readonly',
      description: 'Runtime owning the agent loop and tool calls',
    },
    {
      label: 'Request rounds',
      value: current?.maxSteps?.toString() ?? 'Unlimited',
      action: 'budget-steps',
      source,
      scope: budgetScope,
      description: 'Maximum agent reasoning rounds per turn',
    },
    {
      label: 'Tool calls',
      value: current?.maxToolCalls?.toString() ?? 'Unlimited',
      action: 'budget-calls',
      source,
      scope: budgetScope,
      description: 'Maximum tool invocations per turn',
    },
    {
      label: 'Token budget',
      value: current?.maxTokens?.toLocaleString() ?? 'Unlimited',
      action: 'budget-tokens',
      source,
      scope: budgetScope,
      description: 'Maximum tokens spent per turn',
    },
    {
      label: 'Time budget',
      value: current?.maxDurationMs ? `${current.maxDurationMs / 1000}s` : 'Unlimited',
      action: 'budget-time',
      source,
      scope: budgetScope,
      description: 'Maximum wall-clock time allowed per turn',
    },
    {
      label: 'Estimated cost budget',
      value: current?.maxCostUSD ? `$${current.maxCostUSD}` : 'Unlimited',
      action: 'budget-cost',
      source,
      scope: budgetScope,
      description: 'Maximum estimated USD spend per turn',
    },
    {
      label: 'Context / output limits',
      value: 'Model limits and automatic context management',
      action: 'context',
      scope: 'readonly',
      description: 'Inspect context window usage and output reserves',
    },
  ];
}

function terminalSecurityConfigRows(client: SettingsClient): ConfigurationRow[] {
  const status = client.status();
  return [
    {
      label: 'Runtime ownership',
      value: status.executionBackend?.toolOwner ?? 'No active model',
      action: 'status',
      scope: 'readonly',
      description: 'Component executing workspace tools',
    },
    {
      label: 'Terminal availability',
      value: client.availableTools().includes('exec_command')
        ? 'exec_command available; approval and sandbox checked per invocation'
        : 'exec_command unavailable for this session',
      action: 'status',
      scope: 'readonly',
      description: 'Whether shell command execution is enabled',
    },
    {
      label: 'Permission mode',
      value: `${PERMISSION_MODE_LABELS[client.permissionMode()]} · sandbox ${client.status().sandbox.enabled ? 'on' : 'off'}`,
      action: 'permissions',
      source: 'session only',
      scope: 'session',
      description: 'Review session permission mode and repository trust',
    },
    {
      label: 'Workspace rules',
      value: 'Inspect effective allow / ask / deny rules',
      action: 'permissions',
      source: 'user settings',
      scope: 'global',
      description: 'Edit allow, ask, and deny permission rules',
    },
    {
      label: 'Pending approvals',
      value: `${client.listPermissions().filter(request => request.status === 'pending').length}`,
      action: 'permissions',
      scope: 'session',
      description: 'View pending tool approval requests',
    },
    {
      label: 'Sandbox',
      value: client.permissionSettings().sandbox.enabled ? 'Enabled' : 'No sandbox',
      action: 'sandbox',
      scope: 'global',
      description: 'Configure filesystem and network sandbox isolation',
    },
    {
      label: 'Native limitations',
      value: 'macOS detached descendants may be unconfirmed; Linux needs separate acceptance',
      scope: 'readonly',
      description: 'Platform sandbox containment caveats',
      disabled: 'Runtime acceptance is platform-specific. A completed call does not prove descendant containment.',
    },
  ];
}

function sessionsConfigRows(client: SettingsClient): ConfigurationRow[] {
  const status = client.status();
  return [
    {
      label: 'Active session',
      value: status.activeSessionId ?? 'No session yet',
      action: 'sessions',
      scope: 'session',
      description: 'Browse or switch the active conversation session',
    },
    {
      label: 'Persistence',
      value: 'SQLite journal; completed and interrupted turns retained',
      source: 'built-in',
      scope: 'readonly',
      description: 'Durable session storage backend',
    },
    {
      label: 'Resume',
      value: 'Select saved session',
      action: 'sessions',
      scope: 'session',
      description: 'Open /resume to restore an earlier session',
    },
    {
      label: 'Resume behavior',
      value: 'Explicit selection through /resume',
      scope: 'readonly',
      description: 'Session restoration policy',
      disabled: 'Automatic resume preference is not implemented.',
    },
    {
      label: 'History controls',
      value: 'New chats retain previous sessions; deletion is explicit',
      action: 'sessions',
      scope: 'session',
      description: 'Manage saved session history',
    },
    {
      label: 'Compaction',
      value: 'Automatic extractive context management',
      action: 'context',
      scope: 'readonly',
      description: 'Inspect automatic compaction buffer and context headroom',
    },
    {
      label: 'Manual compaction',
      value: 'Use /compact while idle',
      action: 'context',
      scope: 'session',
      description: 'Inspect context budget before compacting',
    },
  ];
}

/** Các giá trị hiệu lực và hành động đều dẫn xuất từ SDK, không dùng kho cấu hình thứ hai. */
export function configurationRows(
  client: SettingsClient,
  section: SettingsSection,
  appearance: AppearanceConfig,
  effectiveMode: 'dark' | 'light',
  overrides?: ConfigurationOverrides,
  language: 'en' | 'vi' = 'en',
): ConfigurationRow[] {
  if (section === 'Appearance') return appearanceConfigRows(client, appearance, effectiveMode);
  if (section === 'General') return generalConfigRows(client, overrides, language);
  if (section === 'Models & Providers') return modelsConfigRows(client, language);
  if (section === 'Agent') return agentConfigRows(client, overrides);
  if (section === 'Terminal & Security') return terminalSecurityConfigRows(client);
  return sessionsConfigRows(client);
}
