import {
  FutrynError,
  type AppearanceConfig,
  type PartialAppearanceConfig,
  type ThemeManifest,
  type ThemeMode,
  type ThemeTokens,
} from '@cosmew/contracts';
import type {TerminalColorCapability} from './ansi';
import {mixHex} from './color-math';
import {GITHUB_PALETTES, GITHUB_THEME_IDS} from './github-palettes';
import {ALL_BUILTIN_THEMES, BUILTIN_COLOR_THEMES, BUILTIN_LIVE_THEMES} from './presets';

export type ThemePickerTab = 'featured' | 'colors' | 'live' | 'my-themes' | 'all';

const FEATURED_THEME_IDS = new Set(['auto', 'dark', 'light', 'github-light', 'github-dark']);

/** Ids removed in contract 1.72 (ADR 0127) and the GitHub theme that replaces each. */
const REPLACED_THEME_IDS: Record<string, string> = {
  midnight: 'github-dark-dimmed',
  parchment: 'github-light',
  'dark-daltonized': 'github-dark-colorblind',
  'light-daltonized': 'github-light-colorblind',
};

export const GITHUB_IDS = new Set<string>(GITHUB_THEME_IDS);
export const MODE_THEME_IDS: Record<ThemeMode, string> = {system: 'auto', dark: 'dark', light: 'light'};
export const THEME_MODES: Record<string, ThemeMode> = {
  auto: 'system',
  dark: 'dark',
  light: 'light',
  'dark-ansi': 'dark',
  'light-ansi': 'light',
  ...Object.fromEntries(GITHUB_THEME_IDS.map(id => [id, GITHUB_PALETTES[id].mode])),
};

/**
 * GitHub themes paint their own canvas instead of using the terminal background, except where the terminal
 * would only approximate it (16 colours fall back to ANSI tokens) or has no colour at all.
 */
export function paintsCanvas(id: string, capability: TerminalColorCapability): boolean {
  return GITHUB_IDS.has(id) && capability !== '16' && capability !== 'none';
}

/** Derive harmonious same-hue surfaces from the measured OSC 11 terminal background for `auto`. */
export function adaptTokensToBackground(base: ThemeTokens, bg: string, mode: 'dark' | 'light'): ThemeTokens {
  const isLight = mode === 'light';
  const fg = base.foreground;
  return {
    ...base,
    background: bg,
    backgroundPanel: mixHex(bg, fg, isLight ? 0.045 : 0.06),
    backgroundElevated: mixHex(bg, fg, isLight ? 0.08 : 0.1),
    composerBackground: mixHex(bg, fg, isLight ? 0.06 : 0.085),
    sidebarBackground: mixHex(bg, fg, isLight ? 0.03 : 0.04),
    overlayBackground: mixHex(bg, fg, isLight ? 0.04 : 0.05),
    selection: mixHex(bg, base.accent, isLight ? 0.2 : 0.24),
    scrollbar: mixHex(bg, fg, 0.22),
  };
}

export function normalizeThemeId(id: string): string {
  const clean = id.trim().toLowerCase();
  if (clean === 'system' || clean === 'futryn-default') return 'auto';
  if (clean === 'monochrome-dark') return 'dark';
  if (clean === 'monochrome-light') return 'light';
  return REPLACED_THEME_IDS[clean] ?? clean;
}

/** Shared selection path for the picker and /config. */
export function themeSelection(id: string): PartialAppearanceConfig {
  const clean = id.trim().toLowerCase();
  const theme =
    (
      {system: 'auto', 'futryn-default': 'auto', 'monochrome-dark': 'dark', 'monochrome-light': 'light'} as Record<
        string,
        string
      >
    )[clean] ?? clean;
  if (!ALL_BUILTIN_THEMES.some(item => item.id === theme)) throw new FutrynError('NOT_FOUND');
  return {theme, mode: THEME_MODES[theme] ?? 'system'};
}

export function detectSystemDarkPreference(env: Record<string, string | undefined>): boolean {
  const colorfgbg = env.COLORFGBG;
  if (colorfgbg && colorfgbg.includes(';')) {
    const parts = colorfgbg.split(';');
    const bgCode = Number(parts[parts.length - 1]);
    if (Number.isFinite(bgCode)) {
      return bgCode < 7 || bgCode === 8;
    }
  }
  const modeEnv = (env.COSMEW_THEME_MODE ?? '').toLowerCase();
  if (modeEnv === 'light') return false;
  if (modeEnv === 'dark') return true;
  return true;
}

export function listFilteredThemes(tab: ThemePickerTab = 'all', query = ''): ThemeManifest[] {
  const all: ThemeManifest[] = [...BUILTIN_COLOR_THEMES, ...BUILTIN_LIVE_THEMES];

  let filtered = all;
  if (tab === 'featured') {
    filtered = all.filter(t => FEATURED_THEME_IDS.has(t.id));
  } else if (tab === 'colors') {
    filtered = all;
  } else if (tab === 'live') {
    filtered = all.filter(t => t.category === 'live');
  } else if (tab === 'my-themes') {
    filtered = all.filter(t => !t.builtIn || t.category === 'custom');
  }

  const q = query.trim().toLowerCase();
  if (!q) return filtered;
  return filtered.filter(
    t =>
      t.name.toLowerCase().includes(q) ||
      t.id.toLowerCase().includes(q) ||
      t.description.toLowerCase().includes(q) ||
      t.category.toLowerCase().includes(q),
  );
}

export function migrateAppearance(
  appearance: AppearanceConfig,
  builtInMap: ReadonlyMap<string, ThemeManifest>,
): PartialAppearanceConfig | null {
  const id = normalizeThemeId(appearance.theme);
  const desired = builtInMap.has(id) && THEME_MODES[id] === appearance.mode ? id : MODE_THEME_IDS[appearance.mode];
  return appearance.theme !== desired || appearance.wallpaper !== null ? {theme: desired, wallpaper: null} : null;
}

export function resolveThemeIdFor(appearance: AppearanceConfig, systemDarkPreference: boolean): string {
  if (!appearance.syncWithSystem) return normalizeThemeId(appearance.theme);
  return normalizeThemeId(systemDarkPreference ? appearance.darkTheme : appearance.lightTheme);
}

export function resolveEffectiveMode(
  app: AppearanceConfig,
  isPreviewing: boolean,
  systemDarkPreference: boolean,
): 'dark' | 'light' {
  // A synced slot shows its theme in that theme's own mode, even if a hand-edited slot holds the other mode.
  if (!isPreviewing && app.syncWithSystem) {
    const own = THEME_MODES[resolveThemeIdFor(app, systemDarkPreference)];
    if (own === 'dark' || own === 'light') return own;
  }
  if (app.mode === 'dark' || app.mode === 'light') {
    return app.mode;
  }
  return systemDarkPreference ? 'dark' : 'light';
}

export function resolvePreviewMode(id: string, systemDarkPreference: boolean): 'dark' | 'light' {
  const mode = THEME_MODES[normalizeThemeId(id)];
  if (mode === 'dark' || mode === 'light') return mode;
  return systemDarkPreference ? 'dark' : 'light';
}

export interface ResolveTokensContext {
  colorCapability: TerminalColorCapability;
  builtInMap: ReadonlyMap<string, ThemeManifest>;
  terminalBackground: string | null;
  isPreviewing: boolean;
  systemDarkPreference: boolean;
}

export function resolveTokensFor(
  manifest: ThemeManifest,
  mode: 'dark' | 'light',
  ctx: ResolveTokensContext,
): ThemeTokens {
  if (
    ctx.colorCapability === '16' &&
    (['auto', 'light', 'dark'].includes(manifest.id) || GITHUB_IDS.has(manifest.id))
  ) {
    return ctx.builtInMap.get(`${mode}-ansi`)?.[mode] ?? manifest[mode];
  }
  const base = manifest[mode];
  if (
    manifest.id === 'auto' &&
    ctx.terminalBackground &&
    ctx.colorCapability !== 'none' &&
    !ctx.isPreviewing &&
    (ctx.systemDarkPreference ? 'dark' : 'light') === mode
  ) {
    return adaptTokensToBackground(base, ctx.terminalBackground, mode);
  }
  return base;
}

export function normalizeAppearancePatch(
  patch: PartialAppearanceConfig,
  committed: AppearanceConfig,
  getTheme: (id: string) => ThemeManifest | undefined,
): PartialAppearanceConfig {
  const normalizedPatch: PartialAppearanceConfig = {...patch};
  if (normalizedPatch.wallpaper != null) throw new FutrynError('UNSUPPORTED');
  // A bare mode change picks the matching base theme; a sync toggle keeps the stored single theme.
  if (normalizedPatch.mode && normalizedPatch.theme === undefined && normalizedPatch.syncWithSystem === undefined) {
    normalizedPatch.theme = MODE_THEME_IDS[normalizedPatch.mode];
  }
  if (normalizedPatch.theme !== undefined) {
    const normId = normalizeThemeId(normalizedPatch.theme);
    const manifest = getTheme(normId);
    if (!manifest) throw new FutrynError('NOT_FOUND');
    if (!manifest.builtIn) throw new FutrynError('UNSUPPORTED');
    Object.assign(normalizedPatch, themeSelection(manifest.id));
    // A single theme choice ends sync with system unless the caller says otherwise.
    if (patch.syncWithSystem === undefined) normalizedPatch.syncWithSystem = false;
    if (manifest.wallpaper && normalizedPatch.wallpaper === undefined) {
      normalizedPatch.wallpaper = manifest.wallpaper;
      normalizedPatch.animations = {
        ...committed.animations,
        ...(normalizedPatch.animations ?? {}),
        enabled: true,
      };
    }
  }
  return normalizedPatch;
}

export function buildSetThemePatch(
  manifest: ThemeManifest,
  committed: AppearanceConfig,
  builtInMap: ReadonlyMap<string, ThemeManifest>,
): PartialAppearanceConfig {
  const patch: PartialAppearanceConfig = {theme: manifest.id};
  if (manifest.wallpaper) {
    patch.wallpaper = manifest.wallpaper;
    patch.animations = {
      ...committed.animations,
      enabled: true,
    };
  } else if (committed.wallpaper && builtInMap.get(committed.theme)?.wallpaper) {
    patch.wallpaper = null;
  }
  return patch;
}

export function buildSetSyncPatch(
  input: {enabled: boolean; lightTheme?: string; darkTheme?: string},
  committed: AppearanceConfig,
  getTheme: (id: string) => ThemeManifest | undefined,
): PartialAppearanceConfig {
  const patch: PartialAppearanceConfig = {syncWithSystem: input.enabled};
  for (const slot of ['lightTheme', 'darkTheme'] as const) {
    const id = input[slot];
    if (id === undefined) continue;
    const manifest = getTheme(id);
    if (!manifest) throw new FutrynError('NOT_FOUND');
    if (!manifest.builtIn) throw new FutrynError('UNSUPPORTED');
    patch[slot] = manifest.id;
  }
  // Synced appearances follow the system; turning sync off returns to the single theme's own mode.
  patch.mode = input.enabled ? 'system' : (THEME_MODES[normalizeThemeId(committed.theme)] ?? 'system');
  return patch;
}
