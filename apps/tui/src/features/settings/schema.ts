import type {AppearanceConfig} from '@cosmew/contracts';
import type {CosmewClient, FutrynClient} from '@cosmew/sdk';

export type SettingsClient = Pick<CosmewClient, keyof FutrynClient>;

export interface SettingRow {
  label: string;
  value: string;
}

export const APPEARANCE_DESCRIPTIONS: readonly string[] = [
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
  | 'web-search'
  | 'ui-language'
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

export function untrustedSettingsSummary(client: Pick<CosmewClient, 'permissionSettings'>): UntrustedSettingsSummary {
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
  userPreferences?: Partial<ReturnType<CosmewClient['userPreferences']>>;
  editorMode?: ReturnType<CosmewClient['editorMode']>;
  mode?: ReturnType<CosmewClient['mode']>;
  turnBudget?: {value: ReturnType<CosmewClient['turnBudget']>};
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

export const SETTINGS_TABS = ['Status', 'Config', 'Usage', 'Stats'] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number];

export type SettingsFields = readonly (readonly [string, string])[];
export interface SettingsFieldGroup {
  title: string;
  fields: SettingsFields;
}

export interface QuotaWindow {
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

/** Trả về true khi ←/→ bật/tắt hoặc chuyển vòng trực tiếp giá trị của dòng thay vì mở hộp thoại con. */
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
  current: ReturnType<CosmewClient['turnBudget']>,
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

/** Tính cả trạng thái giao diện lạc quan tiếp theo lẫn thay đổi ThemeEngine tương ứng cho dòng giao diện trực tiếp. */
export function stepAppearanceSetting(
  index: number,
  appearance: AppearanceConfig,
  delta: 1 | -1,
):
  | {kind: 'mode'; mode: (typeof COLOR_MODES)[number]; next: AppearanceConfig}
  | {kind: 'animation'; patch: Partial<AppearanceConfig['animations']>; next: AppearanceConfig}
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
