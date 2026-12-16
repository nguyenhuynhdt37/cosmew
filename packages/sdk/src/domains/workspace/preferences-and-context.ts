import {
  CosmewError,
  SKILL_VISIBILITIES,
  appearanceSchema,
  defaultAppearance,
  lessonIdSchema,
  memoryWriteSchema,
  partialAppearanceSchema,
  type AppearanceConfig,
  type Lesson,
  type LessonAction,
  type MemoryInfo,
  type MemoryWrite,
  type PartialAppearanceConfig,
  type ProjectContextReport,
  type SkillVisibility,
  type SkillsReport,
  type ThemeManifest,
  type ToolResult,
} from '@cosmew/contracts';
import {parseSlashCommand} from '../../commands/parser';
import type {EditorMode, UserPreferences} from '../types/client-types';
import {DEFAULT_USER_PREFERENCES, isDisplayMode, isUiLanguage, pickSync} from '../types/helpers';
import type {WorkspaceResourcesHost} from './types';

/** Quản lý memory, bài học, skill, ngữ cảnh dự án, giao diện, chủ đề, chế độ soạn thảo và tuỳ chọn người dùng. */
export class PreferencesAndContextManager {
  private projectAppearance: PartialAppearanceConfig | undefined;
  private sessionPreferences: UserPreferences = {...DEFAULT_USER_PREFERENCES};
  private sessionEditorMode: EditorMode = 'normal';
  private readonly editorModeListeners = new Set<() => void>();

  constructor(private readonly host: WorkspaceResourcesHost) {}

  // ---- Memory, Bài học & Skill ----
  memories(): MemoryInfo[] {
    return this.host.toolsEnabled() ? structuredClone(this.host.ports.memories?.() ?? []) : [];
  }

  lessons(): Lesson[] {
    return this.host.toolsEnabled() ? structuredClone(this.host.ports.lessons?.() ?? []) : [];
  }

  lessonAction(id: string, action: LessonAction): void {
    if (!lessonIdSchema.safeParse(id).success) throw new CosmewError('INVALID_INPUT');
    if (!this.host.toolsEnabled() || !this.host.ports.lessonAction) throw new CosmewError('UNSUPPORTED');
    this.host.ports.lessonAction(id, action);
    this.host.notifyStateChange();
  }

  memoryDirectory(): string | null {
    return this.host.toolsEnabled() ? (this.host.ports.memoryDirectory?.() ?? null) : null;
  }

  async openMemoryDirectory(): Promise<void> {
    if (!this.host.toolsEnabled() || !this.host.ports.openMemoryDirectory) throw new CosmewError('UNSUPPORTED');
    await this.host.ports.openMemoryDirectory();
  }

  async writeMemory(entry: MemoryWrite): Promise<ToolResult> {
    if (this.host.currentMode() !== 'chat' || this.host.isSending()) throw new CosmewError('POLICY');
    if (!this.host.toolsEnabled() || !this.host.ports.memoryAction) throw new CosmewError('UNSUPPORTED');
    const validated = memoryWriteSchema.safeParse(entry);
    if (!validated.success) throw new CosmewError('INVALID_INPUT');
    const result = await this.host.ports.memoryAction('write', validated.data.name, validated.data);
    this.host.notifyStateChange();
    return result;
  }

  async memoryAction(action: 'read' | 'delete', name: string): Promise<ToolResult> {
    if (!this.host.toolsEnabled() || !this.host.ports.memoryAction) throw new CosmewError('UNSUPPORTED');
    const result = await this.host.ports.memoryAction(action, name);
    if (action === 'delete') this.host.notifyStateChange();
    return result;
  }

  skills(): SkillsReport {
    return structuredClone(
      this.host.toolsEnabled()
        ? (this.host.ports.skills?.() ?? {skills: [], errors: [], warnings: []})
        : {skills: [], errors: [], warnings: []},
    );
  }

  saveSkillOverrides(changes: Readonly<Record<string, SkillVisibility>>): void {
    if (!this.host.toolsEnabled() || !this.host.ports.saveSkillOverrides) throw new CosmewError('UNSUPPORTED');
    const catalog = new Map(this.skills().skills.map(skill => [skill.name, skill]));
    const updates = Object.entries(changes);
    if (
      updates.some(
        ([name, visibility]) =>
          !catalog.has(name) || catalog.get(name)?.disableModelInvocation || !SKILL_VISIBILITIES.includes(visibility),
      )
    )
      throw new CosmewError('INVALID_INPUT');
    this.host.ports.saveSkillOverrides(changes);
    this.host.notifyStateChange();
  }

  skillForCommand(input: string) {
    const name = /^\/([a-zA-Z0-9][a-zA-Z0-9_:-]{0,63})(?:\s|$)/.exec(input.trim())?.[1];
    return name ? this.skills().skills.find(skill => skill.name === name) : undefined;
  }

  isSkillCommand(input: string): boolean {
    if (parseSlashCommand(input).definition) return false;
    const skill = this.skillForCommand(input);
    return !!skill && skill.visibility !== 'off';
  }

  reloadSkills(): SkillsReport {
    if (!this.host.ports.reloadSkills) throw new CosmewError('UNSUPPORTED');
    const report = structuredClone(this.host.ports.reloadSkills());
    this.host.notifyStateChange();
    return report;
  }

  projectContext(): ProjectContextReport | null {
    return this.host.ports.getProjectContext?.() ?? null;
  }

  // ---- Giao diện, Chủ đề & Tuỳ chọn người dùng ----
  appearanceSource(key: keyof AppearanceConfig): 'default' | 'user' | 'workspace' {
    const state = this.host.ports.settings.read();
    if (this.host.ports.appearanceStore) return this.projectAppearance?.[key] !== undefined ? 'workspace' : 'user';
    if (state.projectAppearances?.[this.host.ports.workspace]?.[key] !== undefined) return 'workspace';
    return state.appearance ? 'user' : 'default';
  }

  userPreferences(): UserPreferences {
    const stored = this.host.ports.userPreferencesStore?.readPreferences() ?? this.sessionPreferences;
    const preferences = {
      ...DEFAULT_USER_PREFERENCES,
      ...stored,
      displayMode: isDisplayMode(stored.displayMode) ? stored.displayMode : DEFAULT_USER_PREFERENCES.displayMode,
    };
    if (!isUiLanguage(preferences.uiLanguage)) delete preferences.uiLanguage;
    return preferences;
  }

  updateUserPreferences(patch: Partial<UserPreferences>): UserPreferences {
    const sanitized: Partial<UserPreferences> = {...patch};
    if ('displayMode' in sanitized && !isDisplayMode(sanitized.displayMode)) {
      delete sanitized.displayMode;
    }
    if ('uiLanguage' in sanitized && !isUiLanguage(sanitized.uiLanguage)) {
      delete sanitized.uiLanguage;
    }
    if (this.host.ports.userPreferencesStore) this.host.ports.userPreferencesStore.writePreferences(sanitized);
    else this.sessionPreferences = {...this.sessionPreferences, ...sanitized};
    this.host.notifyStateChange();
    return this.userPreferences();
  }

  onboardingState() {
    return this.host.ports.appearanceStore?.onboardingState?.();
  }

  completeOnboardingStep(id: string): void {
    this.host.ports.appearanceStore?.completeOnboardingStep?.(id);
  }

  editorMode(): EditorMode {
    return this.host.ports.appearanceStore?.readEditorMode?.() ?? this.sessionEditorMode;
  }

  setEditorMode(mode: EditorMode): void {
    if (mode !== 'normal' && mode !== 'vim') throw new TypeError('Invalid editor mode.');
    if (this.editorMode() === mode) return;
    this.host.ports.appearanceStore?.writeEditorMode?.(mode);
    this.sessionEditorMode = mode;
    for (const listener of this.editorModeListeners) listener();
  }

  subscribeEditorMode(listener: () => void): () => void {
    this.editorModeListeners.add(listener);
    return () => this.editorModeListeners.delete(listener);
  }

  appearanceNotices(): readonly string[] {
    return this.host.ports.appearanceStore?.notices?.() ?? [];
  }

  getAppearance(projectScoped = true): AppearanceConfig {
    const state = this.host.ports.settings.read();
    const base = this.host.ports.appearanceStore?.read() ?? state.appearance ?? defaultAppearance();
    if (!projectScoped) return appearanceSchema.parse(base);
    const projectOverride = this.host.ports.appearanceStore
      ? this.projectAppearance
      : state.projectAppearances?.[this.host.ports.workspace];
    if (!projectOverride) return appearanceSchema.parse(base);
    return appearanceSchema.parse({
      ...base,
      ...(projectOverride.theme !== undefined ? {theme: projectOverride.theme} : {}),
      ...(projectOverride.mode !== undefined ? {mode: projectOverride.mode} : {}),
      ...(projectOverride.wallpaper !== undefined ? {wallpaper: projectOverride.wallpaper} : {}),
      ...(projectOverride.syntaxHighlighting !== undefined
        ? {syntaxHighlighting: projectOverride.syntaxHighlighting}
        : {}),
      ...(projectOverride.sidebar !== undefined ? {sidebar: projectOverride.sidebar} : {}),
      ...pickSync(projectOverride),
      animations: {
        ...base.animations,
        ...(projectOverride.animations ?? {}),
      },
    });
  }

  updateAppearance(patch: PartialAppearanceConfig, scope: 'global' | 'project' = 'global'): AppearanceConfig {
    const validatedPatch = partialAppearanceSchema.parse(patch);
    if (this.host.ports.appearanceStore) {
      if (scope === 'global') this.host.ports.appearanceStore.write(validatedPatch);
      else
        this.projectAppearance = partialAppearanceSchema.parse({
          ...this.projectAppearance,
          ...validatedPatch,
          animations: {...this.projectAppearance?.animations, ...validatedPatch.animations},
        });
      this.host.notifyStateChange();
      return this.getAppearance(true);
    }
    this.host.ports.settings.update(s => {
      const currentGlobal = s.appearance ?? defaultAppearance();
      if (scope === 'global') {
        s.appearance = appearanceSchema.parse({
          ...currentGlobal,
          ...(validatedPatch.theme !== undefined ? {theme: validatedPatch.theme} : {}),
          ...(validatedPatch.mode !== undefined ? {mode: validatedPatch.mode} : {}),
          ...(validatedPatch.wallpaper !== undefined ? {wallpaper: validatedPatch.wallpaper} : {}),
          ...(validatedPatch.syntaxHighlighting !== undefined
            ? {syntaxHighlighting: validatedPatch.syntaxHighlighting}
            : {}),
          ...(validatedPatch.sidebar !== undefined ? {sidebar: validatedPatch.sidebar} : {}),
          ...pickSync(validatedPatch),
          animations: {
            ...currentGlobal.animations,
            ...(validatedPatch.animations ?? {}),
          },
        });
      } else {
        s.projectAppearances = s.projectAppearances ?? {};
        const prevProj = s.projectAppearances[this.host.ports.workspace] ?? {};
        s.projectAppearances[this.host.ports.workspace] = partialAppearanceSchema.parse({
          ...prevProj,
          ...validatedPatch,
          animations: validatedPatch.animations
            ? {...(prevProj.animations ?? {}), ...validatedPatch.animations}
            : prevProj.animations,
        });
      }
    });
    this.host.notifyStateChange();
    return this.getAppearance(true);
  }

  loadCustomThemes(): {themes: ThemeManifest[]; errors: {file: string; message: string}[]} {
    return this.host.ports.loadCustomThemes();
  }

  saveCustomTheme(manifest: ThemeManifest): ThemeManifest {
    return this.host.ports.saveCustomTheme(manifest);
  }

  removeCustomTheme(id: string): boolean {
    return this.host.ports.removeCustomTheme(id);
  }
}
