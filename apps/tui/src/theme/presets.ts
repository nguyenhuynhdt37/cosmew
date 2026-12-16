import {themeManifestSchema, type ThemeManifest} from '@cosmew/contracts';
import {buildAnsiThemes} from './ansi-presets';
import {deriveTokensFromTriplet} from './color-math';
import {GITHUB_PALETTES, GITHUB_THEME_IDS, PRIMER_SOURCE} from './github-palettes';

export {
  contrastRatio,
  deriveTokensFromTriplet,
  formatRgbHex,
  mixHex,
  parseHexRgb,
  relativeLuminance,
  resolveReadableRuleColor,
} from './color-math';

/** Bề mặt tối/sáng của COSMEW với màu ngữ nghĩa, hiển thị dưới dạng Auto, Dark và Light. */
const SYSTEM_THEME: ThemeManifest = themeManifestSchema.parse({
  schemaVersion: 1,
  id: 'auto',
  name: 'COSMEW Default',
  category: 'featured',
  description: 'Dark or light surfaces with accessible semantic colors',
  author: 'COSMEW Team',
  license: 'MIT',
  attribution: 'COSMEW terminal palette',
  sourceFormat: 'futryn',
  builtIn: true,
  defaultMode: 'dark',
  borderStyle: 'soft',
  wallpaper: null,
  greeting: 'Quiet desk. Clear answers.',
  dark: deriveTokensFromTriplet('#000000', '#f4f4f4', '#f4f4f4', {
    background: '#000000',
    backgroundPanel: '#262626',
    backgroundElevated: '#161616',
    composerBackground: '#353940',
    sidebarBackground: '#000000',
    overlayBackground: '#0c0c0c',
    foreground: '#ffffff',
    foregroundMuted: '#a9abae',
    foregroundSubtle: '#a9abae',
    accent: '#d7a38d',
    accentForeground: '#000000',
    border: '#81a2be',
    borderFocused: '#81a2be',
    selection: '#2a2a2a',
    selectionForeground: '#ffffff',
    cursor: '#d7a38d',
    error: '#d8a7af',
    warning: '#dfc290',
    success: '#a7c9ab',
    info: '#afb8d4',
    diffAdded: '#a3c7aa',
    diffRemoved: '#d8a7af',
    diffContext: '#a9abae',
    syntaxKeyword: '#c0afd1',
    syntaxString: '#acc6a7',
    syntaxFunction: '#98c3cf',
    syntaxComment: '#999999',
    markdownHeading: '#d7a38d',
    markdownCode: '#acc6a7',
    scrollbar: '#3a3a3a',
  }),
  light: deriveTokensFromTriplet('#ffffff', '#111111', '#111111', {
    background: '#ffffff',
    backgroundPanel: '#f5f5f5',
    backgroundElevated: '#f0f0f0',
    composerBackground: '#f2f3f3',
    sidebarBackground: '#ffffff',
    overlayBackground: '#fafafa',
    foreground: '#2e3434',
    foregroundMuted: '#6e7171',
    foregroundSubtle: '#6e7171',
    accent: '#995b49',
    accentForeground: '#ffffff',
    border: '#3465a4',
    borderFocused: '#3465a4',
    selection: '#eeeeee',
    selectionForeground: '#2e3434',
    cursor: '#995b49',
    error: '#89515a',
    warning: '#795e37',
    success: '#42694e',
    info: '#526486',
    diffAdded: '#42694e',
    diffRemoved: '#89515a',
    diffContext: '#6e7171',
    syntaxKeyword: '#6c557a',
    syntaxString: '#49684d',
    syntaxFunction: '#3d6875',
    syntaxComment: '#666666',
    markdownHeading: '#995b49',
    markdownCode: '#49684d',
    scrollbar: '#d4d4d4',
  }),
});

const EXTRA_THEMES = buildAnsiThemes(SYSTEM_THEME);

const GITHUB_THEMES: readonly ThemeManifest[] = GITHUB_THEME_IDS.map(id => {
  const palette = GITHUB_PALETTES[id];
  return themeManifestSchema.parse({
    schemaVersion: 1,
    id,
    name: palette.name,
    category: 'featured',
    description: `GitHub ${palette.name.toLowerCase()} palette`,
    author: 'GitHub Primer',
    license: 'MIT',
    attribution: `${PRIMER_SOURCE.package} ${PRIMER_SOURCE.version} (accessed ${PRIMER_SOURCE.accessed})`,
    sourceFormat: 'futryn',
    builtIn: true,
    defaultMode: palette.mode,
    borderStyle: 'soft',
    wallpaper: null,
    dark: palette.tokens,
    light: palette.tokens,
  });
});

export const BUILTIN_COLOR_THEMES: readonly ThemeManifest[] = [
  {...SYSTEM_THEME, name: 'Auto', description: 'Follow the terminal background (dark fallback)'},
  {...SYSTEM_THEME, id: 'dark', name: 'Dark', description: 'Dark background, light text'},
  {...SYSTEM_THEME, id: 'light', name: 'Light', description: 'Light background, dark text', defaultMode: 'light'},
  ...EXTRA_THEMES,
  ...GITHUB_THEMES,
];
export const BUILTIN_LIVE_THEMES: readonly ThemeManifest[] = [];
export const ALL_BUILTIN_THEMES: readonly ThemeManifest[] = BUILTIN_COLOR_THEMES;
