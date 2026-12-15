import type {AnimationConfig, ThemeManifest, ThemeMode} from '@cosmew/contracts';
import type {CosmewClient} from '@cosmew/sdk';

export type ThemeScope = 'global' | 'project';

export interface ThemeEngineOptions {
  client?: CosmewClient;
  env?: Record<string, string | undefined>;
  systemDarkPreference?: boolean;
}

export interface ThemePreviewState {
  themeId: string | null;
  draft: ThemeManifest | null;
  mode: ThemeMode | null;
  wallpaper: string | null | undefined;
  animations: AnimationConfig | null;
}

export interface ThemeSyncInput {
  enabled: boolean;
  lightTheme?: string;
  darkTheme?: string;
}

export interface ThemeImportOptions {
  externalCss?: string;
  hasExternalSceneJs?: boolean;
  suggestedId?: string;
  save?: boolean;
}
