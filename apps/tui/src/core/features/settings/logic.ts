import type {AccountLimits, CosmewClient, LimitItem} from '@cosmew/sdk';
import {isHistoricalLimit, limitKindLabel, limitValueLabel, limitWindowLabel} from '../usage/logic';
import {
  PERMISSION_MODE_LABELS,
  VERIFICATION_MODE_DESCRIPTIONS,
  type AppearanceConfig,
  type VerificationMode,
} from '@cosmew/contracts';

export interface SettingRow {
  label: string;
  value: string;
}

const APPEARANCE_DESCRIPTIONS: readonly string[] = [
  'Choose active color theme or system day/night sync',
  'Select dark, light, or system-matched color mode',
  'Background wallpaper setting (unavailable for built-in themes)',
  'Enable or disable UI animations',
  'Animation rendering mode (smooth vs grid)',
  'Adjust animation playback speed multiplier',
  'Adjust animation cell density',
  'Adjust backdrop veil opacity behind animations',
  'Minimize motion for reduced-motion preference',
  'Pause animations when terminal window loses focus',
  'Enable reactive visual effects while the agent works',
  'Highlight syntax inside code blocks and diffs',
  'Show or collapse the workspace sidebar panel',
];

/** The rows shown in /config, in the order the controller's index maps to. */
export function settingsRows(appearance: AppearanceConfig, effectiveMode: 'dark' | 'light'): SettingRow[] {
  const a = appearance.animations;
  return [
    {
      label: 'Theme',
      value: appearance.syncWithSystem
        ? `Sync with system: day ${appearance.lightTheme} / night ${appearance.darkTheme} (Enter to choose)`
        : `${appearance.theme} (Enter to choose)`,
    },
    {
      label: 'Color Mode',
      // While synced the mode is the terminal's; Enter opens the theme slots instead of silently ending sync.
      value: appearance.syncWithSystem
        ? `SYNC (resolved: ${effectiveMode}, Enter to choose themes)`
        : `${appearance.mode === 'system' ? 'AUTO' : appearance.mode.toUpperCase()} (resolved: ${effectiveMode})`,
    },
    {label: 'Wallpaper', value: 'Unavailable for these themes'},
    {label: 'Animations Enabled', value: a.enabled ? 'ENABLED' : 'DISABLED'},
    {label: 'Motion Mode', value: a.motion.toUpperCase()},
    {label: 'Animation Speed', value: `${a.speed.toFixed(2)}x`},
    {label: 'Cell Size / Density', value: `${a.cellSize}x`},
    {label: 'Readability Veil', value: `${Math.round(a.veil * 100)}%`},
    {label: 'Reduce motion', value: a.reducedMotion ? 'ON' : 'OFF'},
    {label: 'Pause When Unfocused', value: a.pauseUnfocused ? 'ON' : 'OFF'},
    {label: 'Reactive Agent Effects', value: a.reactiveEffects ? 'ON' : 'OFF'},
    {label: 'Syntax Highlighting', value: appearance.syntaxHighlighting ? 'ON' : 'OFF'},
    {label: 'Sidebar Panel', value: appearance.sidebar ? 'VISIBLE' : 'COLLAPSED'},
  ];
}

export const clampStep = (value: number, step: number, min: number, max: number, digits = 2): number =>
  Math.max(min, Math.min(max, Number((value + step).toFixed(digits))));

export const SETTINGS_SECTIONS = [
  'General',
  'Models & Providers',
  'Agent',
  'Terminal & Security',
  'Sessions',
  'Appearance',
] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];
export type ConfigurationAction =
  | 'models'
  | 'accounts'
  | 'effort'
  | 'sandbox'
  | 'permissions'
  | 'keybindings'
  | 'sessions'
  | 'context'
  | 'status'
  | 'mode'
  | 'editor-mode'
  | 'displayMode'
  | 'verbose'
  | 'showTurnDuration'
  | 'autoCompact'
  | 'autoFormat'
  | 'learnFromMistakes'
  | 'desktopNotifications'
  | 'verification'
  | 'budget-steps'
  | 'budget-calls'
  | 'budget-tokens'
  | 'budget-time'
  | 'budget-cost'
  | `appearance-${number}`;
export interface ConfigurationRow extends SettingRow {
  action?: ConfigurationAction;
  disabled?: string;
  source?: string;
  description?: string;
  scope?: 'global' | 'session' | 'readonly';
}

export interface UntrustedSettingsSummary {
  count: number;
  scopes: string[];
}

export function untrustedSettingsSummary(
  client: Pick<import('@cosmew/sdk').CosmewClient, 'permissionSettings'>,
): UntrustedSettingsSummary {
  try {
    const snapshot = client.permissionSettings();
    const pendingScopes = snapshot.pendingTrust.map(item =>
      item.scope === 'project' ? 'shared project settings' : 'project local settings',
    );
    const untrustedFiles = snapshot.files
      .filter(file => file.exists && !file.trusted)
      .map(file => (file.scope === 'project' ? 'shared project settings' : `${file.scope} settings`));
    const scopes = [...new Set([...pendingScopes, ...untrustedFiles])];
    const count = Math.max(snapshot.pendingTrust.length, untrustedFiles.length);
    return {count, scopes};
  } catch {
    return {count: 0, scopes: []};
  }
}

export interface ConfigurationOverrides {
  userPreferences?: Partial<ReturnType<import('@cosmew/sdk').CosmewClient['userPreferences']>>;
  verificationMode?: VerificationMode;
  editorMode?: ReturnType<import('@cosmew/sdk').CosmewClient['editorMode']>;
  mode?: ReturnType<import('@cosmew/sdk').CosmewClient['mode']>;
  turnBudget?: {value: ReturnType<import('@cosmew/sdk').CosmewClient['turnBudget']>};
}

export const AGENT_MODES = ['chat', 'plan', 'review'] as const;
export const COLOR_MODES = ['dark', 'light', 'system'] as const;

export const BUDGET_CHOICES = {
  'budget-steps': {key: 'maxSteps', values: [undefined, 8, 16, 32, 64]},
  'budget-calls': {key: 'maxToolCalls', values: [undefined, 16, 32, 64, 128]},
  'budget-tokens': {key: 'maxTokens', values: [undefined, 10000, 50000, 100000]},
  'budget-time': {key: 'maxDurationMs', values: [undefined, 60000, 300000, 900000]},
  'budget-cost': {key: 'maxCostUSD', values: [undefined, 1, 5, 10, 50]},
} as const;
export type BudgetAction = keyof typeof BUDGET_CHOICES;

/** True when ←/→ directly toggles or cycles the row's value instead of opening a sub-dialog. */
export function isInlineValueAction(action: ConfigurationAction | undefined, appearance: AppearanceConfig): boolean {
  if (!action) return false;
  if (
    action === 'autoCompact' ||
    action === 'autoFormat' ||
    action === 'learnFromMistakes' ||
    action === 'desktopNotifications' ||
    action === 'verbose' ||
    action === 'showTurnDuration' ||
    action === 'displayMode' ||
    action === 'editor-mode' ||
    action === 'verification' ||
    action === 'mode' ||
    action.startsWith('budget-')
  )
    return true;
  if (!action.startsWith('appearance-')) return false;
  const index = Number(action.slice(11));
  if (index === 1) return !appearance.syncWithSystem;
  return index >= 3 && index <= 12;
}

export function stepAgentMode(current: (typeof AGENT_MODES)[number], delta: 1 | -1): (typeof AGENT_MODES)[number] {
  const at = AGENT_MODES.indexOf(current);
  const index = at < 0 ? 0 : at;
  return AGENT_MODES[(index + delta + AGENT_MODES.length) % AGENT_MODES.length]!;
}

export function stepBudget(
  action: BudgetAction,
  current: ReturnType<import('@cosmew/sdk').CosmewClient['turnBudget']>,
  delta: 1 | -1,
): Record<string, number | undefined> {
  const preset = BUDGET_CHOICES[action];
  const budget: Record<string, number | undefined> = {...current};
  const values = preset.values as readonly (number | undefined)[];
  const at = values.indexOf(budget[preset.key]);
  const index = at < 0 ? 0 : at;
  const value = values[(index + delta + values.length) % values.length];
  if (value === undefined) delete budget[preset.key];
  else budget[preset.key] = value;
  return budget;
}

/** Computes both the next optimistic appearance and the matching ThemeEngine mutation for an inline appearance row. */
export function stepAppearanceSetting(
  index: number,
  appearance: AppearanceConfig,
  delta: 1 | -1,
):
  | {
      kind: 'mode';
      mode: (typeof COLOR_MODES)[number];
      next: AppearanceConfig;
    }
  | {
      kind: 'animation';
      patch: Partial<AppearanceConfig['animations']>;
      next: AppearanceConfig;
    }
  | {
      kind: 'appearance';
      patch: Partial<Pick<AppearanceConfig, 'syntaxHighlighting' | 'sidebar'>>;
      next: AppearanceConfig;
    }
  | undefined {
  const a = appearance.animations;
  switch (index) {
    case 1: {
      if (appearance.syncWithSystem) return undefined;
      const at = COLOR_MODES.indexOf(appearance.mode);
      const mode = COLOR_MODES[((at < 0 ? 0 : at) + delta + COLOR_MODES.length) % COLOR_MODES.length]!;
      const theme = mode === 'system' ? 'auto' : mode;
      return {kind: 'mode', mode, next: {...appearance, mode, theme}};
    }
    case 3: {
      const patch = {enabled: !a.enabled};
      return {kind: 'animation', patch, next: {...appearance, animations: {...a, ...patch}}};
    }
    case 4: {
      const patch = {motion: a.motion === 'smooth' ? ('grid' as const) : ('smooth' as const)};
      return {kind: 'animation', patch, next: {...appearance, animations: {...a, ...patch}}};
    }
    case 5: {
      const speed =
        delta > 0
          ? a.speed >= 16
            ? 0.1
            : clampStep(a.speed, 0.25, 0.1, 16)
          : a.speed <= 0.1
            ? 16
            : clampStep(a.speed, -0.25, 0.1, 16);
      const patch = {speed};
      return {kind: 'animation', patch, next: {...appearance, animations: {...a, ...patch}}};
    }
    case 6: {
      const cellSize = ((a.cellSize - 1 + delta + 4) % 4) + 1;
      const patch = {cellSize};
      return {kind: 'animation', patch, next: {...appearance, animations: {...a, ...patch}}};
    }
    case 7: {
      const veil =
        delta > 0
          ? a.veil >= 0.95
            ? 0
            : clampStep(a.veil, 0.05, 0, 0.95)
          : a.veil <= 0
            ? 0.95
            : clampStep(a.veil, -0.05, 0, 0.95);
      const patch = {veil};
      return {kind: 'animation', patch, next: {...appearance, animations: {...a, ...patch}}};
    }
    case 8: {
      const patch = {reducedMotion: !a.reducedMotion};
      return {kind: 'animation', patch, next: {...appearance, animations: {...a, ...patch}}};
    }
    case 9: {
      const patch = {pauseUnfocused: !a.pauseUnfocused};
      return {kind: 'animation', patch, next: {...appearance, animations: {...a, ...patch}}};
    }
    case 10: {
      const patch = {reactiveEffects: !a.reactiveEffects};
      return {kind: 'animation', patch, next: {...appearance, animations: {...a, ...patch}}};
    }
    case 11: {
      const patch = {syntaxHighlighting: !appearance.syntaxHighlighting};
      return {kind: 'appearance', patch, next: {...appearance, ...patch}};
    }
    case 12: {
      const patch = {sidebar: !appearance.sidebar};
      return {kind: 'appearance', patch, next: {...appearance, ...patch}};
    }
    default:
      return undefined;
  }
}

/** Effective values and actions derive from the SDK, not a second configuration store. */
export function configurationRows(
  client: Pick<import('@cosmew/sdk').CosmewClient, keyof import('@cosmew/sdk').FutrynClient>,
  section: SettingsSection,
  appearance: AppearanceConfig,
  effectiveMode: 'dark' | 'light',
  overrides?: ConfigurationOverrides,
): ConfigurationRow[] {
  const status = client.status();
  if (section === 'Appearance')
    return settingsRows(appearance, effectiveMode).map((row, index) => {
      const source = client.appearanceSource(
        index === 0
          ? 'theme'
          : index === 1
            ? 'mode'
            : index === 2
              ? 'wallpaper'
              : index === 11
                ? 'syntaxHighlighting'
                : index === 12
                  ? 'sidebar'
                  : 'animations',
      );
      return {
        ...row,
        action: `appearance-${index}` as const,
        source,
        scope: index === 2 ? 'readonly' : source === 'workspace' ? 'session' : 'global',
        description: APPEARANCE_DESCRIPTIONS[index],
        ...(index === 2 ? {disabled: 'Wallpaper is unavailable for the current themes.'} : {}),
      };
    });
  if (section === 'General') {
    const {autoCompact, autoFormat, verbose, showTurnDuration, learnFromMistakes, desktopNotifications, displayMode} = {
      ...client.userPreferences(),
      ...overrides?.userPreferences,
    };
    const verification = overrides?.verificationMode ?? client.verification().settingsMode;
    const untrusted = untrustedSettingsSummary(client);
    return [
      ...(untrusted.count > 0
        ? [
            {
              label: 'Untrusted repository settings',
              value: `${untrusted.count} awaiting trust · Enter for /permissions`,
              action: 'permissions' as const,
              source: 'session',
              scope: 'session' as const,
              description: `Untrusted ${untrusted.scopes.join(', ')} ignored — press Enter to review in /permissions`,
            },
          ]
        : []),
      {
        label: 'Auto-compact',
        value: autoCompact ? 'ON' : 'OFF',
        action: 'autoCompact',
        source: 'user',
        scope: 'global',
        description: 'Automatically summarize older turns before hitting the context limit',
      },
      {
        label: 'Verbose',
        value: verbose ? 'ON' : 'OFF',
        action: 'verbose',
        source: 'user',
        scope: 'global',
        description: 'Expand tool calls, outputs, and thinking blocks in the transcript',
      },
      {
        label: 'Show turn duration',
        value: showTurnDuration ? 'ON' : 'OFF',
        action: 'showTurnDuration',
        source: 'user',
        scope: 'global',
        description: 'Display elapsed response time under completed turns',
      },
      {
        label: 'Format edited files',
        value: autoFormat ? 'ON' : 'OFF',
        action: 'autoFormat',
        source: 'user',
        scope: 'global',
        description: 'Format modified files with configured project formatters',
      },
      {
        label: 'Display mode',
        value: displayMode === 'inline' ? 'INLINE' : 'FULLSCREEN',
        action: 'displayMode',
        source: 'user',
        scope: 'global',
        description: 'Choose Fullscreen interactive workspace or Inline native terminal scrollback (/view, Alt+V)',
      },
      {
        label: 'Workspace',
        value: status.workspace,
        source: 'launch directory',
        scope: 'readonly',
        description: 'Authorized project root for this session',
      },
      {
        label: 'Active directory',
        value: status.workspace,
        scope: 'readonly',
        description: 'Working directory locked at launch',
        disabled: 'Changing directory requires a new CLI launch; workspace authorization is bound to this directory.',
      },
      {
        label: 'Shell',
        value: 'Runtime-selected shell',
        scope: 'readonly',
        description: 'Shell selected by runtime for command execution',
        disabled: 'There is no persistent shell-selection API. exec_command validates the shell for each invocation.',
      },
      {
        label: 'Notifications',
        value: desktopNotifications ? 'ON' : 'OFF',
        action: 'desktopNotifications',
        source: 'user',
        scope: 'global',
        description: 'Send desktop notifications when a turn finishes or awaits approval',
      },
      {
        label: 'Language',
        value: 'English interface',
        scope: 'readonly',
        description: 'Active TUI interface language',
        disabled: 'Interface language selection is not implemented.',
      },
      {
        label: 'Learn from mistakes',
        value: learnFromMistakes === false ? 'OFF' : 'ON',
        action: 'learnFromMistakes',
        source: 'user',
        scope: 'global',
        description: 'Save lessons from user corrections to memory',
      },
      {
        label: 'Terminal shortcuts',
        value: 'Defaults plus ~/.cosmew/keybindings.json (run /keybindings to edit)',
        action: 'keybindings',
        source: 'keymap',
        scope: 'global',
        description: 'Press Enter to edit ~/.cosmew/keybindings.json in $VISUAL/$EDITOR',
      },
      {
        label: 'Editor mode',
        value: overrides?.editorMode ?? client.editorMode(),
        action: 'editor-mode',
        source: 'user',
        scope: 'global',
        description: 'Switch composer input between normal and Vim keybindings',
      },
      {
        label: 'Verify before finishing',
        value:
          verification[0]!.toUpperCase() + verification.slice(1) + ' · ' + VERIFICATION_MODE_DESCRIPTIONS[verification],
        action: 'verification',
        source: 'user',
        scope: 'global',
        description: 'Default verification mode before completing tasks',
      },
    ];
  }
  if (section === 'Models & Providers')
    return [
      {
        label: 'Provider',
        value: status.activeProvider?.name ?? 'Not connected',
        action: 'accounts',
        source: 'account selection',
        scope: 'global',
        description: 'Manage connected providers and authentication',
      },
      {
        label: 'Account',
        value: status.activeAccount?.alias ?? 'Not connected',
        action: 'accounts',
        source: 'user',
        scope: 'global',
        description: 'Switch or manage the active provider account',
      },
      {
        label: 'Default model',
        value: status.selection?.modelId ?? 'Not selected',
        action: 'models',
        source: 'user / session selection',
        scope: 'global',
        description: 'Select default model across sessions',
      },
      {
        label: 'Reasoning effort',
        value: status.reasoningEffort ?? 'Provider default',
        action: 'effort',
        source: 'per-model preference',
        scope: 'global',
        description: 'Set reasoning effort level for the active model',
        ...(!status.activeModel?.reasoningEfforts?.length
          ? {disabled: 'The active model does not advertise reasoning effort controls.'}
          : {}),
      },
      {
        label: 'Endpoint / sign-in',
        value: 'Use secure provider connection flow',
        action: 'accounts',
        scope: 'global',
        description: 'Configure provider API keys, OAuth, or custom endpoints',
      },
      {
        label: 'Tools capability',
        value: status.activeModel?.capabilities.tools ?? 'Unknown',
        action: 'status',
        scope: 'readonly',
        description: 'Tool calling support reported by the active model',
      },
    ];
  if (section === 'Agent') {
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
  if (section === 'Terminal & Security')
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

export const SETTINGS_TABS = ['Status', 'Config', 'Usage', 'Stats'] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number];

type Fields = readonly (readonly [string, string])[];
export interface SettingsFieldGroup {
  title: string;
  fields: Fields;
}
const NOT_REPORTED = 'Not reported';

/** Empty user config is "None", never a fake connected row. */
function mcpServersField(
  client: Pick<import('@cosmew/sdk').CosmewClient, keyof import('@cosmew/sdk').FutrynClient>,
): string {
  const report = client.mcpStatus();
  if (report.servers.length === 0) return 'None · /mcp';
  const connected = report.servers.filter(server => server.state === 'connected').length;
  return `${connected} connected · /mcp`;
}

/** Render the settings sources the SDK actually loaded, rather than a fixed parity placeholder. */
function settingsSourcesField(
  client: Pick<import('@cosmew/sdk').CosmewClient, keyof import('@cosmew/sdk').FutrynClient>,
): {sources: string; diagnostics: string[]} {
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
    // Embedded/test clients may not expose file-backed permission settings.
    return {sources: 'Defaults', diagnostics: []};
  }
}

/** `Status` tab: connection and session facts straight from the SDK (no request is sent). */
export function statusFields(
  client: Pick<import('@cosmew/sdk').CosmewClient, keyof import('@cosmew/sdk').FutrynClient>,
): SettingsFieldGroup[] {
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

/** `Stats` tab: session totals the SDK actually measured. */
export function statsFields(
  client: Pick<import('@cosmew/sdk').CosmewClient, keyof import('@cosmew/sdk').FutrynClient>,
): SettingsFieldGroup[] {
  const usage = client.usage();
  let diff: ReturnType<typeof client.getWorkspaceDiff> | null = null;
  try {
    // A backend without Git reports UNSUPPORTED; the panel must still render.
    diff = client.toolsEnabled() ? client.getWorkspaceDiff() : null;
  } catch {
    diff = null;
  }
  const n = (value: number | null | undefined) => (value == null ? '—' : value.toLocaleString('en-US'));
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

interface QuotaWindow {
  title: string;
  kind: string;
  value: string;
  percent: number | null;
  reset: string | null;
  historical: boolean;
}
export interface QuotaAccount {
  provider: string;
  alias: string;
  status: string | null;
  windows: QuotaWindow[];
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

/** Put reported windows first and keep each provider's observations together by account. */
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
