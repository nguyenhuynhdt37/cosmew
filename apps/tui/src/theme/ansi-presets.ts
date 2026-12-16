import type {ThemeManifest, ThemeTokens} from '@cosmew/contracts';
import {parseHexRgb} from './color-math';

const ANSI_16_PALETTE = [
  '#000000',
  '#800000',
  '#008000',
  '#808000',
  '#000080',
  '#800080',
  '#008080',
  '#c0c0c0',
  '#808080',
  '#ff0000',
  '#00ff00',
  '#ffff00',
  '#0000ff',
  '#ff00ff',
  '#00ffff',
  '#ffffff',
] as const;

const DARK_ANSI_OVERRIDES: Partial<ThemeTokens> = {
  accent: '#00ffff',
  accentForeground: '#000000',
  borderFocused: '#00ffff',
  cursor: '#00ffff',
  error: '#ff0000',
  warning: '#ffff00',
  success: '#00ff00',
  info: '#00ffff',
  diffAdded: '#00ffff',
  diffRemoved: '#ff0000',
  markdownHeading: '#ffff00',
  markdownCode: '#00ff00',
  syntaxKeyword: '#ff00ff',
  syntaxString: '#00ff00',
  syntaxFunction: '#00ffff',
  scrollbar: '#808080',
};

const LIGHT_ANSI_OVERRIDES: Partial<ThemeTokens> = {
  accent: '#0000ff',
  accentForeground: '#ffffff',
  border: '#008080',
  borderFocused: '#0000ff',
  cursor: '#0000ff',
  error: '#800000',
  warning: '#800080',
  success: '#008000',
  info: '#000080',
  diffAdded: '#0000ff',
  diffRemoved: '#800000',
  markdownHeading: '#800000',
  markdownCode: '#008000',
  syntaxKeyword: '#800080',
  syntaxString: '#008000',
  syntaxComment: '#000080',
  syntaxFunction: '#008080',
  scrollbar: '#808080',
};

function nearestAnsiColor(hex: string): string {
  const rgb = parseHexRgb(hex);
  const distance = (candidate: string) =>
    parseHexRgb(candidate).reduce((sum, channel, at) => sum + (channel - rgb[at]!) ** 2, 0);
  return ANSI_16_PALETTE.reduce((best, color) => (distance(color) < distance(best) ? color : best));
}

/**
 * Các xấp xỉ ANSI / trợ năng theo ngữ nghĩa; màu Claude đo thực tế: Needs verification.
 * Các theme 16 màu giữ dấu hiệu thay đổi xanh lam/cam của các biến thể thân thiện người mù màu trước đây.
 */
export function buildAnsiThemes(systemTheme: ThemeManifest): readonly ThemeManifest[] {
  return ['dark-ansi', 'light-ansi'].map(id => {
    const mode = id.startsWith('light') ? 'light' : 'dark';
    const tokens: ThemeTokens = {
      ...systemTheme[mode],
      ...(mode === 'dark'
        ? {success: '#56b4e9', diffAdded: '#56b4e9', error: '#e69f00', diffRemoved: '#e69f00'}
        : {success: '#0072b2', diffAdded: '#0072b2', error: '#a65f00', diffRemoved: '#a65f00'}),
    };
    for (const key of Object.keys(tokens) as (keyof ThemeTokens)[]) {
      tokens[key] = nearestAnsiColor(tokens[key]);
    }
    // Chỉ chọn RGB gần nhất sẽ gộp nhiều vai trò văn bản khác nhau về cùng một màu xám.
    Object.assign(tokens, mode === 'dark' ? DARK_ANSI_OVERRIDES : LIGHT_ANSI_OVERRIDES);
    return {
      ...systemTheme,
      id,
      name: `${mode === 'light' ? 'Light' : 'Dark'} (ANSI)`,
      description: 'Standard 16-color ANSI palette approximation',
      defaultMode: mode,
      dark: tokens,
      light: tokens,
    };
  });
}
