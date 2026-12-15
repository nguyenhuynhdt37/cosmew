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
import type {CosmewClient} from '@cosmew/sdk';
import {detectTerminalColorCapability, type TerminalColorCapability} from './ansi';
import {importThemeManifest} from './compat/parser';
import type {ThemeImportResult} from './compat/mapper';
import {
  computeTerminalBackgroundChange,
  customThemeOps,
  initializeClientThemeState,
  persistAppearanceUpdate,
  requireBuiltInTheme,
  themePreviewOps,
  type ThemePreviewState,
} from './custom';
import {ALL_BUILTIN_THEMES} from './presets';
import {
  buildSetSyncPatch,
  buildSetThemePatch,
  detectSystemDarkPreference,
  listFilteredThemes,
  normalizeThemeId,
  resolveEffectiveMode,
  resolvePreviewMode,
  resolveThemeIdFor,
  resolveTokensFor,
  type ThemePickerTab,
} from './resolve';
import type {Rgb} from './terminal-background';

export interface ThemeEngineOptions {
  client?: CosmewClient;
  env?: Record<string, string | undefined>;
  systemDarkPreference?: boolean;
}

export type ThemeChangeListener = (engine: ThemeEngine) => void;

export class ThemeEngine {
  private readonly client?: CosmewClient;
  private readonly env: Record<string, string | undefined>;
  private systemDarkPreference: boolean;
  private readonly fixedSystemPreference: boolean;
  private readonly builtInMap = new Map<string, ThemeManifest>();
  private readonly customMap = new Map<string, ThemeManifest>();
  private committedAppearance: AppearanceConfig = defaultAppearance();
  private preview: ThemePreviewState = themePreviewOps.empty();
  private readonly warnings: string[] = [];
  private readonly listeners = new Set<ThemeChangeListener>();
  private terminalBackground: string | null = null;
  public readonly colorCapability: TerminalColorCapability;

  public constructor(options: ThemeEngineOptions = {}) {
    this.client = options.client;
    this.env = options.env ?? process.env;
    this.fixedSystemPreference = options.systemDarkPreference !== undefined;
    this.systemDarkPreference = options.systemDarkPreference ?? detectSystemDarkPreference(this.env);
    this.colorCapability = detectTerminalColorCapability(this.env);
    for (const theme of ALL_BUILTIN_THEMES) this.builtInMap.set(theme.id, theme);
  }

  public async initialize(): Promise<void> {
    this.warnings.length = 0;
    const {appearance, warnings} = await initializeClientThemeState(
      this.client,
      this.builtInMap,
      this.customMap,
      this.committedAppearance,
    );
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
    const saved = await customThemeOps.mutate(this.client, this.builtInMap, this.customMap, id, transform);
    this.notify();
    return saved;
  }

  private notify(): void {
    for (const listener of this.listeners) listener(this);
  }

  public normalizeThemeId(id: string): string {
    return normalizeThemeId(id);
  }

  public hasTheme(id: string): boolean {
    return this.builtInMap.has(normalizeThemeId(id));
  }

  public getTheme(id: string): ThemeManifest | undefined {
    const norm = normalizeThemeId(id);
    if (this.preview.draft && this.preview.draft.id === norm) return this.preview.draft;
    return this.builtInMap.get(norm) ?? this.customMap.get(norm);
  }

  public listThemes(tab: ThemePickerTab = 'all', query = ''): ThemeManifest[] {
    return listFilteredThemes(tab, query);
  }

  public getCommittedAppearance(): AppearanceConfig {
    return this.committedAppearance;
  }

  public getActiveAppearance(): AppearanceConfig {
    const resolved = this.resolveThemeId(this.committedAppearance);
    return themePreviewOps.compose(this.committedAppearance, this.preview, resolved);
  }

  public getEffectiveMode(): 'dark' | 'light' {
    return resolveEffectiveMode(this.getActiveAppearance(), this.isPreviewing(), this.systemDarkPreference);
  }

  public refreshSystemPreference(): void {
    if (this.fixedSystemPreference) return;
    const next = detectSystemDarkPreference(this.env);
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
    return resolveThemeIdFor(appearance, this.systemDarkPreference);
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
    return resolvePreviewMode(id, this.systemDarkPreference);
  }

  /** Tokens a manifest renders with on this terminal (16-colour terminals fall back to ANSI). */
  public tokensFor(manifest: ThemeManifest, mode: 'dark' | 'light'): ThemeTokens {
    return resolveTokensFor(manifest, mode, {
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
    const manifest = requireBuiltInTheme(this.lookupTheme, id);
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

  public async commitPreview(scope?: 'global' | 'project'): Promise<AppearanceConfig> {
    if (!this.isPreviewing()) return this.committedAppearance;
    if (this.preview.draft && !this.preview.draft.builtIn) await this.saveCustomTheme(this.preview.draft);
    const next = themePreviewOps.extract(this.preview);
    this.preview = themePreviewOps.empty();
    return this.updateAppearance(next, scope);
  }

  public async updateAppearance(
    patch: PartialAppearanceConfig,
    scope: 'global' | 'project' = 'global',
  ): Promise<AppearanceConfig> {
    this.committedAppearance = await persistAppearanceUpdate(
      this.client,
      this.committedAppearance,
      patch,
      scope,
      this.lookupTheme,
    );
    this.notify();
    return this.committedAppearance;
  }

  public async setTheme(id: string, scope: 'global' | 'project' = 'global'): Promise<AppearanceConfig> {
    this.cancelPreview();
    const manifest = requireBuiltInTheme(this.lookupTheme, id);
    return this.updateAppearance(buildSetThemePatch(manifest, this.committedAppearance, this.builtInMap), scope);
  }

  /** Turns sync with system on or off and optionally assigns the light/dark slots. */
  public async setSync(
    input: {enabled: boolean; lightTheme?: string; darkTheme?: string},
    scope: 'global' | 'project' = 'global',
  ): Promise<AppearanceConfig> {
    this.cancelPreview();
    return this.updateAppearance(buildSetSyncPatch(input, this.committedAppearance, this.lookupTheme), scope);
  }

  public async setMode(mode: ThemeMode, scope: 'global' | 'project' = 'global'): Promise<AppearanceConfig> {
    return this.updateAppearance({mode}, scope);
  }

  public async setWallpaper(
    wallpaper: string | null,
    enabled = wallpaper !== null,
    scope: 'global' | 'project' = 'global',
  ): Promise<AppearanceConfig> {
    if (wallpaper !== null) throw new FutrynError('UNSUPPORTED');
    const animations = {...this.committedAppearance.animations, enabled};
    return this.updateAppearance({wallpaper: null, animations}, scope);
  }

  public async updateAnimation(
    patch: Partial<AnimationConfig>,
    scope: 'global' | 'project' = 'global',
  ): Promise<AppearanceConfig> {
    return this.updateAppearance({animations: {...this.committedAppearance.animations, ...patch}}, scope);
  }

  public async resetAppearance(scope: 'global' | 'project' = 'global'): Promise<AppearanceConfig> {
    this.cancelPreview();
    return this.updateAppearance(defaultAppearance(), scope);
  }

  public async saveCustomTheme(manifest: ThemeManifest): Promise<ThemeManifest> {
    const saved = await customThemeOps.save(this.client, this.builtInMap, this.customMap, manifest);
    this.notify();
    return saved;
  }

  public async duplicateTheme(sourceId: string, newId: string, newName?: string): Promise<ThemeManifest> {
    const source = this.getTheme(sourceId);
    if (!source) throw new FutrynError('NOT_FOUND');
    return this.saveCustomTheme(customThemeOps.duplicate(source, newId, newName, this.builtInMap));
  }

  public async renameCustomTheme(id: string, newName: string): Promise<ThemeManifest> {
    return this.mutateCustom(id, existing => customThemeOps.rename(existing, newName));
  }

  public async updateCustomThemeToken(
    id: string,
    mode: 'dark' | 'light',
    tokenKey: ThemeTokenKey,
    hexValue: string,
  ): Promise<ThemeManifest> {
    return this.mutateCustom(id, existing => customThemeOps.updateToken(existing, mode, tokenKey, hexValue));
  }

  public async resetCustomThemeToken(
    id: string,
    mode: 'dark' | 'light',
    tokenKey: ThemeTokenKey,
    baseThemeId = 'auto',
  ): Promise<ThemeManifest> {
    const base = this.getTheme(baseThemeId) ?? this.builtInMap.get('auto')!;
    return this.mutateCustom(id, existing => customThemeOps.resetToken(existing, base, mode, tokenKey));
  }

  public async resetCustomTheme(id: string, baseThemeId = 'auto'): Promise<ThemeManifest> {
    const base = this.getTheme(baseThemeId) ?? this.builtInMap.get('auto')!;
    return this.mutateCustom(id, existing => customThemeOps.resetTheme(existing, base));
  }

  public async removeCustomTheme(id: string): Promise<void> {
    const removedId = await customThemeOps.remove(this.client, this.builtInMap, this.customMap, id);
    if (this.committedAppearance.theme === removedId) await this.setTheme('auto');
    else this.notify();
  }

  public async importTheme(
    raw: unknown,
    options?: {externalCss?: string; hasExternalSceneJs?: boolean; suggestedId?: string; save?: boolean},
  ): Promise<ThemeImportResult> {
    const result = importThemeManifest(raw, options);
    if (result.manifest && options?.save !== false) {
      return {manifest: await this.saveCustomTheme(result.manifest), report: result.report};
    }
    return result;
  }

  public exportTheme(id?: string): ThemeManifest {
    const targetId = id ? normalizeThemeId(id) : this.getActiveThemeManifest().id;
    const manifest = this.getTheme(targetId);
    if (!manifest) throw new FutrynError('NOT_FOUND');
    return customThemeOps.clone(manifest);
  }
}
