import {callClient} from '../platform/client-call';
import {
  FutrynError,
  appearanceSchema,
  defaultAppearance,
  themeIdSchema,
  themeManifestSchema,
  type AppearanceConfig,
  type PartialAppearanceConfig,
  type ThemeManifest,
  type ThemeTokenKey,
} from '@cosmew/contracts';
import type {CosmewClient} from '@cosmew/sdk';
import {validateHexColor} from './compat/parser';
import {MODE_THEME_IDS, migrateAppearance, normalizeAppearancePatch, normalizeThemeId} from './resolve';
import type {ThemeScope} from './types';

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
      for (const err of loaded.errors) warnings.push(`Theme file "${err.file}": ${err.message}`);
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

  // Bảo toàn file theme do người dùng sở hữu, nhưng di chuyển mọi lựa chọn đang dùng sang
  // bảng màu dark/light. Sửa ghi đè toàn cục và cấp dự án độc lập nhau.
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

export function createCustomThemeStore(
  client: CosmewClient | undefined,
  builtInMap: ReadonlyMap<string, ThemeManifest>,
  customMap: Map<string, ThemeManifest>,
  lookupTheme: (id: string) => ThemeManifest | undefined,
) {
  const requireEditable = (id: string): ThemeManifest => {
    const norm = normalizeThemeId(id);
    if (builtInMap.has(norm)) throw new FutrynError('UNSUPPORTED');
    const existing = customMap.get(norm);
    if (!existing) throw new FutrynError('NOT_FOUND');
    return existing;
  };

  const requireBuiltIn = (id: string): ThemeManifest => {
    const manifest = lookupTheme(normalizeThemeId(id));
    if (!manifest) throw new FutrynError('NOT_FOUND');
    if (!manifest.builtIn) throw new FutrynError('UNSUPPORTED');
    return manifest;
  };

  const resolveBase = (baseThemeId = 'auto'): ThemeManifest => lookupTheme(baseThemeId) ?? builtInMap.get('auto')!;

  const save = async (manifest: ThemeManifest): Promise<ThemeManifest> => {
    const id = themeIdSchema.parse(manifest.id);
    if (builtInMap.has(id)) throw new FutrynError('UNSUPPORTED');
    const validated = themeManifestSchema.parse({...manifest, id, category: 'custom', builtIn: false});
    if (client) await callClient(client, 'saveCustomTheme', validated);
    customMap.set(validated.id, validated);
    return validated;
  };

  const mutate = async (id: string, transform: (existing: ThemeManifest) => ThemeManifest): Promise<ThemeManifest> =>
    save(transform(requireEditable(id)));

  const remove = async (id: string): Promise<string> => {
    const existing = requireEditable(id);
    if (client) await callClient(client, 'removeCustomTheme', existing.id);
    customMap.delete(existing.id);
    return existing.id;
  };

  const persistAppearance = async (
    committed: AppearanceConfig,
    patch: PartialAppearanceConfig,
    scope: ThemeScope,
  ): Promise<AppearanceConfig> => {
    const normalizedPatch = normalizeAppearancePatch(patch, committed, lookupTheme);
    if (client) return callClient(client, 'updateAppearance', normalizedPatch, scope);
    return appearanceSchema.parse({
      ...committed,
      ...normalizedPatch,
      animations: {...committed.animations, ...(normalizedPatch.animations ?? {})},
    });
  };

  const buildDuplicate = (sourceId: string, newId: string, newName?: string): ThemeManifest => {
    const source = lookupTheme(sourceId);
    if (!source) throw new FutrynError('NOT_FOUND');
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
  };

  const rename = (existing: ThemeManifest, newName: string): ThemeManifest => {
    const trimmed = newName.trim().slice(0, 80);
    if (!trimmed) throw new FutrynError('INVALID_INPUT');
    return {...existing, name: trimmed};
  };

  const updateToken = (
    existing: ThemeManifest,
    mode: 'dark' | 'light',
    tokenKey: ThemeTokenKey,
    hexValue: string,
  ): ThemeManifest => ({
    ...existing,
    [mode]: {...existing[mode], [tokenKey]: validateHexColor(hexValue).toLowerCase()},
  });

  const resetToken = (
    existing: ThemeManifest,
    mode: 'dark' | 'light',
    tokenKey: ThemeTokenKey,
    baseThemeId = 'auto',
  ): ThemeManifest => ({
    ...existing,
    [mode]: {...existing[mode], [tokenKey]: resolveBase(baseThemeId)[mode][tokenKey]},
  });

  const resetTheme = (existing: ThemeManifest, baseThemeId = 'auto'): ThemeManifest => {
    const base = resolveBase(baseThemeId);
    return {
      ...existing,
      dark: {...base.dark},
      light: {...base.light},
      borderStyle: base.borderStyle,
      wallpaper: base.wallpaper,
    };
  };

  const exportManifest = (targetId: string): ThemeManifest => {
    const manifest = lookupTheme(targetId);
    if (!manifest) throw new FutrynError('NOT_FOUND');
    return JSON.parse(JSON.stringify(manifest)) as ThemeManifest;
  };

  return {
    initialize: (current: AppearanceConfig) => initializeClientThemeState(client, builtInMap, customMap, current),
    requireBuiltIn,
    persistAppearance,
    buildDuplicate,
    rename,
    updateToken,
    resetToken,
    resetTheme,
    exportManifest,
    save,
    mutate,
    remove,
  };
}
