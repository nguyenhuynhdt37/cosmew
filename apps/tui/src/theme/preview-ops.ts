import type {AppearanceConfig, PartialAppearanceConfig, ThemeManifest} from '@cosmew/contracts';
import {formatRgbHex} from './color-math';
import {THEME_MODES} from './resolve';
import {isDarkBackground, type Rgb} from './terminal-background';
import type {ThemePreviewState} from './types';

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

export const themePreviewOps = {
  empty: createEmptyPreview,
  active: hasActivePreview,
  extract: extractPreviewPatch,
  apply: applyManifestToPreview,
  compose: composeActiveAppearance,
} as const;
