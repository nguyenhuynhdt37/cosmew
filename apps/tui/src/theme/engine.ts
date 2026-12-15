import {
  FutrynError,
  defaultAppearance,
  type AnimationConfig,
  type AppearanceConfig,
  type PartialAppearanceConfig,
  type ThemeManifest,
  type ThemeMode,
  type ThemeTokenKey,
  type ThemeTokens,
} from '@cosmew/contracts';
import {detectTerminalColorCapability, type TerminalColorCapability} from './ansi';
import {importThemeManifest} from './compat/parser';
import type {ThemeImportResult} from './compat/mapper';
import {createCustomThemeStore} from './custom';
import {ALL_BUILTIN_THEMES} from './presets';
import {computeTerminalBackgroundChange, themePreviewOps} from './preview-ops';
import * as resolve from './resolve';
import type {Rgb} from './terminal-background';
import type {ThemeEngineOptions, ThemeImportOptions, ThemePreviewState, ThemeScope, ThemeSyncInput} from './types';

export type {ThemeEngineOptions} from './types';
export type ThemeChangeListener = (engine: ThemeEngine) => void;

export class ThemeEngine {
  private readonly env: Record<string, string | undefined>;
  private systemDarkPreference: boolean;
  private readonly fixedSystemPreference: boolean;
  private readonly builtInMap = new Map<string, ThemeManifest>();
  private readonly customMap = new Map<string, ThemeManifest>();
  private readonly store: ReturnType<typeof createCustomThemeStore>;
  private committedAppearance: AppearanceConfig = defaultAppearance();
  private preview: ThemePreviewState = themePreviewOps.empty();
  private readonly warnings: string[] = [];
  private readonly listeners = new Set<ThemeChangeListener>();
  private terminalBackground: string | null = null;
  public readonly colorCapability: TerminalColorCapability;

  public constructor(options: ThemeEngineOptions = {}) {
    this.env = options.env ?? process.env;
    this.fixedSystemPreference = options.systemDarkPreference !== undefined;
    this.systemDarkPreference = options.systemDarkPreference ?? resolve.detectSystemDarkPreference(this.env);
    this.colorCapability = detectTerminalColorCapability(this.env);
    for (const theme of ALL_BUILTIN_THEMES) this.builtInMap.set(theme.id, theme);
    this.store = createCustomThemeStore(options.client, this.builtInMap, this.customMap, this.lookupTheme);
  }

  public async initialize(): Promise<void> {
    this.warnings.length = 0;
    const {appearance, warnings} = await this.store.initialize(this.committedAppearance);
    this.committedAppearance = appearance;
    this.warnings.push(...warnings);
    this.notify();
  }

  public getWarnings(): readonly string[] {
    return this.warnings;
  }

  public subscribe(listener: ThemeChangeListener): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  private readonly lookupTheme = (id: string): ThemeManifest | undefined => this.getTheme(id);

  private async mutateCustom(
    id: string,
    transform: (existing: ThemeManifest) => ThemeManifest,
  ): Promise<ThemeManifest> {
    const saved = await this.store.mutate(id, transform);
    this.notify();
    return saved;
  }

  private notify(): void {
    for (const listener of this.listeners) listener(this);
  }

  public normalizeThemeId(id: string): string {
    return resolve.normalizeThemeId(id);
  }

  public hasTheme(id: string): boolean {
    return this.builtInMap.has(resolve.normalizeThemeId(id));
  }

  public getTheme(id: string): ThemeManifest | undefined {
    const norm = resolve.normalizeThemeId(id);
    if (this.preview.draft && this.preview.draft.id === norm) return this.preview.draft;
    return this.builtInMap.get(norm) ?? this.customMap.get(norm);
  }

  public listThemes(tab: resolve.ThemePickerTab = 'all', query = ''): ThemeManifest[] {
    return resolve.listFilteredThemes(tab, query);
  }

  public getCommittedAppearance(): AppearanceConfig {
    return this.committedAppearance;
  }

  public getActiveAppearance(): AppearanceConfig {
    return themePreviewOps.compose(
      this.committedAppearance,
      this.preview,
      this.resolveThemeId(this.committedAppearance),
    );
  }

  public getEffectiveMode(): 'dark' | 'light' {
    return resolve.resolveEffectiveMode(this.getActiveAppearance(), this.isPreviewing(), this.systemDarkPreference);
  }

  public refreshSystemPreference(): void {
    if (this.fixedSystemPreference) return;
    const next = resolve.detectSystemDarkPreference(this.env);
    if (next !== this.systemDarkPreference) this.setSystemDarkPreference(next);
  }

  /** An answer from the terminal (OSC 11) wins over COLORFGBG and COSMEW_THEME_MODE for `auto`. */
  public applyTerminalBackground(rgb: Rgb | undefined): void {
    if (!rgb || this.fixedSystemPreference) return;
    const update = computeTerminalBackgroundChange(this.terminalBackground, this.systemDarkPreference, rgb);
    this.terminalBackground = update.nextBackground;
    this.systemDarkPreference = update.nextDark;
    if (update.changed) this.notify();
  }

  public hasTerminalBackground(): boolean {
    return this.terminalBackground !== null;
  }

  public getTerminalBackground(): string | null {
    return this.terminalBackground;
  }

  public setSystemDarkPreference(isDark: boolean): void {
    this.systemDarkPreference = isDark;
    this.notify();
  }

  /** The theme an appearance shows now: the single choice, or the light/dark slot when synced. */
  public resolveThemeId(appearance: AppearanceConfig): string {
    return resolve.resolveThemeIdFor(appearance, this.systemDarkPreference);
  }

  public getActiveThemeManifest(): ThemeManifest {
    if (this.preview.draft) return this.preview.draft;
    const activeId = this.preview.themeId ?? this.resolveThemeId(this.committedAppearance);
    return this.getTheme(activeId) ?? this.builtInMap.get('auto') ?? ALL_BUILTIN_THEMES[0]!;
  }

  public getActiveTokens(): ThemeTokens {
    return this.tokensFor(this.getActiveThemeManifest(), this.getEffectiveMode());
  }

  /** The mode a theme shows when previewed: its own mode, or the system preference for `auto`. */
  public previewModeFor(id: string): 'dark' | 'light' {
    return resolve.resolvePreviewMode(id, this.systemDarkPreference);
  }

  /** Tokens a manifest renders with on this terminal (16-colour terminals fall back to ANSI). */
  public tokensFor(manifest: ThemeManifest, mode: 'dark' | 'light'): ThemeTokens {
    return resolve.resolveTokensFor(manifest, mode, {
      colorCapability: this.colorCapability,
      builtInMap: this.builtInMap,
      terminalBackground: this.terminalBackground,
      isPreviewing: this.isPreviewing(),
      systemDarkPreference: this.systemDarkPreference,
    });
  }

  public getActiveWallpaperPresetId(): string | null {
    return null;
  }

  public isPreviewing(): boolean {
    return themePreviewOps.active(this.preview);
  }

  public previewTheme(id: string): ThemeManifest {
    const manifest = this.store.requireBuiltIn(id);
    themePreviewOps.apply(this.preview, manifest, this.committedAppearance);
    this.notify();
    return manifest;
  }

  public previewDraftManifest(_manifest: ThemeManifest): void {
    throw new FutrynError('UNSUPPORTED');
  }

  public cancelPreview(): AppearanceConfig {
    this.preview = themePreviewOps.empty();
    this.notify();
    return this.committedAppearance;
  }

  public async commitPreview(scope?: ThemeScope): Promise<AppearanceConfig> {
    if (!this.isPreviewing()) return this.committedAppearance;
    if (this.preview.draft && !this.preview.draft.builtIn) await this.saveCustomTheme(this.preview.draft);
    const next = themePreviewOps.extract(this.preview);
    this.preview = themePreviewOps.empty();
    return this.updateAppearance(next, scope);
  }

  public async updateAppearance(
    patch: PartialAppearanceConfig,
    scope: ThemeScope = 'global',
  ): Promise<AppearanceConfig> {
    this.committedAppearance = await this.store.persistAppearance(this.committedAppearance, patch, scope);
    this.notify();
    return this.committedAppearance;
  }

  public async setTheme(id: string, scope: ThemeScope = 'global'): Promise<AppearanceConfig> {
    this.cancelPreview();
    const manifest = this.store.requireBuiltIn(id);
    return this.updateAppearance(
      resolve.buildSetThemePatch(manifest, this.committedAppearance, this.builtInMap),
      scope,
    );
  }

  /** Turns sync with system on or off and optionally assigns the light/dark slots. */
  public async setSync(input: ThemeSyncInput, scope: ThemeScope = 'global'): Promise<AppearanceConfig> {
    this.cancelPreview();
    return this.updateAppearance(resolve.buildSetSyncPatch(input, this.committedAppearance, this.lookupTheme), scope);
  }

  public async setMode(mode: ThemeMode, scope: ThemeScope = 'global'): Promise<AppearanceConfig> {
    return this.updateAppearance({mode}, scope);
  }

  public async setWallpaper(
    wallpaper: string | null,
    enabled = wallpaper !== null,
    scope: ThemeScope = 'global',
  ): Promise<AppearanceConfig> {
    if (wallpaper !== null) throw new FutrynError('UNSUPPORTED');
    const animations = {...this.committedAppearance.animations, enabled};
    return this.updateAppearance({wallpaper: null, animations}, scope);
  }

  public async updateAnimation(
    patch: Partial<AnimationConfig>,
    scope: ThemeScope = 'global',
  ): Promise<AppearanceConfig> {
    return this.updateAppearance({animations: {...this.committedAppearance.animations, ...patch}}, scope);
  }

  public async resetAppearance(scope: ThemeScope = 'global'): Promise<AppearanceConfig> {
    this.cancelPreview();
    return this.updateAppearance(defaultAppearance(), scope);
  }

  public async saveCustomTheme(manifest: ThemeManifest): Promise<ThemeManifest> {
    const saved = await this.store.save(manifest);
    this.notify();
    return saved;
  }

  public async duplicateTheme(sourceId: string, newId: string, newName?: string): Promise<ThemeManifest> {
    return this.saveCustomTheme(this.store.buildDuplicate(sourceId, newId, newName));
  }

  public async renameCustomTheme(id: string, newName: string): Promise<ThemeManifest> {
    return this.mutateCustom(id, existing => this.store.rename(existing, newName));
  }

  public async updateCustomThemeToken(
    id: string,
    mode: 'dark' | 'light',
    tokenKey: ThemeTokenKey,
    hexValue: string,
  ): Promise<ThemeManifest> {
    return this.mutateCustom(id, existing => this.store.updateToken(existing, mode, tokenKey, hexValue));
  }

  public async resetCustomThemeToken(
    id: string,
    mode: 'dark' | 'light',
    tokenKey: ThemeTokenKey,
    baseThemeId = 'auto',
  ): Promise<ThemeManifest> {
    return this.mutateCustom(id, existing => this.store.resetToken(existing, mode, tokenKey, baseThemeId));
  }

  public async resetCustomTheme(id: string, baseThemeId = 'auto'): Promise<ThemeManifest> {
    return this.mutateCustom(id, existing => this.store.resetTheme(existing, baseThemeId));
  }

  public async removeCustomTheme(id: string): Promise<void> {
    const removedId = await this.store.remove(id);
    if (this.committedAppearance.theme === removedId) await this.setTheme('auto');
    else this.notify();
  }

  public async importTheme(raw: unknown, options?: ThemeImportOptions): Promise<ThemeImportResult> {
    const result = importThemeManifest(raw, options);
    if (result.manifest && options?.save !== false) {
      return {manifest: await this.saveCustomTheme(result.manifest), report: result.report};
    }
    return result;
  }

  public exportTheme(id?: string): ThemeManifest {
    return this.store.exportManifest(id ? resolve.normalizeThemeId(id) : this.getActiveThemeManifest().id);
  }
}
