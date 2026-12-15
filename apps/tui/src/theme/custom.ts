import {callClient} from '../platform/client-call';
import {
  FutrynError,
  appearanceSchema,
  defaultAppearance,
  themeIdSchema,
  themeManifestSchema,
  type AnimationConfig,
  type AppearanceConfig,
  type PartialAppearanceConfig,
  type ThemeManifest,
  type ThemeMode,
  type ThemeTokenKey,
} from '@cosmew/contracts';
import type {CosmewClient} from '@cosmew/sdk';
import {validateHexColor} from './compat/parser';
import {formatRgbHex} from './presets';
import {MODE_THEME_IDS, THEME_MODES, migrateAppearance, normalizeAppearancePatch, normalizeThemeId} from './resolve';
import {isDarkBackground, type Rgb} from './terminal-background';

export interface ThemePreviewState {
  themeId: string | null;
  draft: ThemeManifest | null;
  mode: ThemeMode | null;
  wallpaper: string | null | undefined;
  animations: AnimationConfig | null;
}

export function createEmptyPreview(): ThemePreviewState {
  return {themeId: null, draft: null, mode: null, wallpaper: undefined, animations: null};
}

export function hasActivePreview(preview: ThemePreviewState): boolean {
  return (
    preview.themeId !== null ||
    preview.draft !== null ||
    preview.mode !== null ||
    preview.wallpaper !== undefined ||
    preview.animations !== null
  );
}

export function extractPreviewPatch(preview: ThemePreviewState): PartialAppearanceConfig {
  const next: PartialAppearanceConfig = {};
  if (preview.themeId !== null) next.theme = preview.themeId;
  if (preview.mode !== null) next.mode = preview.mode;
  if (preview.wallpaper !== undefined) next.wallpaper = preview.wallpaper;
  if (preview.animations !== null) next.animations = preview.animations;
  return next;
}

export function composeActiveAppearance(
  committed: AppearanceConfig,
  preview: ThemePreviewState,
  resolvedThemeId: string,
): AppearanceConfig {
  return {
    ...committed,
    theme: preview.draft?.id ?? preview.themeId ?? resolvedThemeId,
    mode: preview.mode ?? committed.mode,
    wallpaper: preview.wallpaper !== undefined ? preview.wallpaper : committed.wallpaper,
    animations: preview.animations ?? committed.animations,
  };
}

export function applyManifestToPreview(
  preview: ThemePreviewState,
  manifest: ThemeManifest,
  committed: AppearanceConfig,
): void {
  preview.themeId = manifest.id;
  preview.mode = THEME_MODES[manifest.id] ?? 'system';
  preview.draft = null;
  if (manifest.wallpaper) {
    preview.wallpaper = manifest.wallpaper;
    preview.animations = {...(preview.animations ?? committed.animations), enabled: true};
  }
}

export function computeTerminalBackgroundChange(
  currentBg: string | null,
  currentDark: boolean,
  rgb: Rgb,
): {nextBackground: string; nextDark: boolean; changed: boolean} {
  const nextBackground = formatRgbHex([rgb[0], rgb[1], rgb[2]]).toLowerCase();
  const nextDark = isDarkBackground(rgb);
  return {nextBackground, nextDark, changed: currentBg !== nextBackground || currentDark !== nextDark};
}

export async function persistAppearanceUpdate(
  client: CosmewClient | undefined,
  committed: AppearanceConfig,
  patch: PartialAppearanceConfig,
  scope: 'global' | 'project',
  getTheme: (id: string) => ThemeManifest | undefined,
): Promise<AppearanceConfig> {
  const normalizedPatch = normalizeAppearancePatch(patch, committed, getTheme);
  if (client) return callClient(client, 'updateAppearance', normalizedPatch, scope);
  return appearanceSchema.parse({
    ...committed,
    ...normalizedPatch,
    animations: {...committed.animations, ...(normalizedPatch.animations ?? {})},
  });
}

export async function initializeClientThemeState(
  client: CosmewClient | undefined,
  builtInMap: ReadonlyMap<string, ThemeManifest>,
  customMap: Map<string, ThemeManifest>,
  currentAppearance: AppearanceConfig,
): Promise<{appearance: AppearanceConfig; warnings: string[]}> {
  const warnings: string[] = [];
  let appearance = currentAppearance;

  if (client) {
    try {
      const loaded = client.loadCustomThemes();
      customMap.clear();
      for (const err of loaded.errors) {
        warnings.push(`Theme file "${err.file}": ${err.message}`);
      }
      for (const item of loaded.themes) {
        if (builtInMap.has(item.id)) {
          warnings.push(`Ignored custom theme "${item.id}" because it conflicts with a built-in theme ID.`);
          continue;
        }
        const parsed = themeManifestSchema.safeParse({...item, category: 'custom', builtIn: false});
        if (parsed.success) customMap.set(parsed.data.id, parsed.data);
        else warnings.push(`Skipped invalid custom theme "${item.id}".`);
      }
    } catch (err) {
      warnings.push(
        `Failed to load custom themes: ${err instanceof Error ? err.message : 'unknown error'}. Continuing with built-in themes.`,
      );
    }

    try {
      appearance = appearanceSchema.parse(client.getAppearance(true));
    } catch {
      appearance = defaultAppearance();
      warnings.push('Appearance configuration was invalid; recovered with default COSMEW appearance.');
    }
  }

  // Preserve user-owned theme files, but migrate every active selection to the
  // dark/light palette. Correct global and project overrides independently.
  if (client) {
    try {
      const globalPatch = migrateAppearance(client.getAppearance(false), builtInMap);
      if (globalPatch) await callClient(client, 'updateAppearance', globalPatch, 'global');
      const projectPatch = migrateAppearance(client.getAppearance(true), builtInMap);
      if (projectPatch) await callClient(client, 'updateAppearance', projectPatch, 'project');
      appearance = appearanceSchema.parse(client.getAppearance(true));
    } catch {
      warnings.push('Could not save appearance; using it for this session.');
      appearance = {...appearance, theme: MODE_THEME_IDS[appearance.mode], wallpaper: null};
    }
  } else {
    appearance = {...appearance, theme: MODE_THEME_IDS[appearance.mode], wallpaper: null};
  }

  return {appearance, warnings};
}

export function requireEditableCustomTheme(
  id: string,
  builtInMap: ReadonlyMap<string, ThemeManifest>,
  customMap: ReadonlyMap<string, ThemeManifest>,
): ThemeManifest {
  const norm = normalizeThemeId(id);
  if (builtInMap.has(norm)) throw new FutrynError('UNSUPPORTED');
  const existing = customMap.get(norm);
  if (!existing) throw new FutrynError('NOT_FOUND');
  return existing;
}

export function validateCustomThemeManifest(
  manifest: ThemeManifest,
  builtInMap: ReadonlyMap<string, ThemeManifest>,
): ThemeManifest {
  const id = themeIdSchema.parse(manifest.id);
  if (builtInMap.has(id)) throw new FutrynError('UNSUPPORTED');
  return themeManifestSchema.parse({...manifest, id, category: 'custom', builtIn: false});
}

export function buildDuplicateCustomTheme(
  source: ThemeManifest,
  newId: string,
  newName: string | undefined,
  builtInMap: ReadonlyMap<string, ThemeManifest>,
): ThemeManifest {
  const cleanId = themeIdSchema.parse(newId);
  if (builtInMap.has(cleanId)) throw new FutrynError('UNSUPPORTED');
  return themeManifestSchema.parse({
    ...source,
    id: cleanId,
    name: newName?.trim() ? newName.trim().slice(0, 80) : `${source.name} (Custom)`,
    category: 'custom',
    builtIn: false,
    sourceFormat: 'futryn',
    dark: {...source.dark},
    light: {...source.light},
  });
}

export function buildRenamedCustomTheme(existing: ThemeManifest, newName: string): ThemeManifest {
  const trimmed = newName.trim().slice(0, 80);
  if (!trimmed) throw new FutrynError('INVALID_INPUT');
  return {...existing, name: trimmed};
}

export function buildUpdatedTokenCustomTheme(
  existing: ThemeManifest,
  mode: 'dark' | 'light',
  tokenKey: ThemeTokenKey,
  hexValue: string,
): ThemeManifest {
  const validHex = validateHexColor(hexValue).toLowerCase();
  return {...existing, [mode]: {...existing[mode], [tokenKey]: validHex}};
}

export function buildResetTokenCustomTheme(
  existing: ThemeManifest,
  base: ThemeManifest,
  mode: 'dark' | 'light',
  tokenKey: ThemeTokenKey,
): ThemeManifest {
  return {...existing, [mode]: {...existing[mode], [tokenKey]: base[mode][tokenKey]}};
}

export function buildResetCustomTheme(existing: ThemeManifest, base: ThemeManifest): ThemeManifest {
  return {
    ...existing,
    dark: {...base.dark},
    light: {...base.light},
    borderStyle: base.borderStyle,
    wallpaper: base.wallpaper,
  };
}

export function cloneThemeManifest(manifest: ThemeManifest): ThemeManifest {
  return JSON.parse(JSON.stringify(manifest)) as ThemeManifest;
}

export async function saveAndStoreCustomTheme(
  client: CosmewClient | undefined,
  builtInMap: ReadonlyMap<string, ThemeManifest>,
  customMap: Map<string, ThemeManifest>,
  manifest: ThemeManifest,
): Promise<ThemeManifest> {
  const validated = validateCustomThemeManifest(manifest, builtInMap);
  if (client) await callClient(client, 'saveCustomTheme', validated);
  customMap.set(validated.id, validated);
  return validated;
}

export async function mutateStoredCustomTheme(
  client: CosmewClient | undefined,
  builtInMap: ReadonlyMap<string, ThemeManifest>,
  customMap: Map<string, ThemeManifest>,
  id: string,
  transform: (existing: ThemeManifest) => ThemeManifest,
): Promise<ThemeManifest> {
  const existing = requireEditableCustomTheme(id, builtInMap, customMap);
  return saveAndStoreCustomTheme(client, builtInMap, customMap, transform(existing));
}

export async function deleteStoredCustomTheme(
  client: CosmewClient | undefined,
  builtInMap: ReadonlyMap<string, ThemeManifest>,
  customMap: Map<string, ThemeManifest>,
  id: string,
): Promise<string> {
  const existing = requireEditableCustomTheme(id, builtInMap, customMap);
  if (client) await callClient(client, 'removeCustomTheme', existing.id);
  customMap.delete(existing.id);
  return existing.id;
}

export function requireBuiltInTheme(getTheme: (id: string) => ThemeManifest | undefined, id: string): ThemeManifest {
  const manifest = getTheme(normalizeThemeId(id));
  if (!manifest) throw new FutrynError('NOT_FOUND');
  if (!manifest.builtIn) throw new FutrynError('UNSUPPORTED');
  return manifest;
}

export const customThemeOps = {
  rename: buildRenamedCustomTheme,
  updateToken: buildUpdatedTokenCustomTheme,
  resetToken: buildResetTokenCustomTheme,
  resetTheme: buildResetCustomTheme,
  duplicate: buildDuplicateCustomTheme,
  clone: cloneThemeManifest,
  save: saveAndStoreCustomTheme,
  mutate: mutateStoredCustomTheme,
  remove: deleteStoredCustomTheme,
} as const;

export const themePreviewOps = {
  empty: createEmptyPreview,
  active: hasActivePreview,
  extract: extractPreviewPatch,
  apply: applyManifestToPreview,
  compose: composeActiveAppearance,
} as const;
