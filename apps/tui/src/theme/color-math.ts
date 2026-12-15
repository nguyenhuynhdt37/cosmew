import type {ThemeTokens} from '@cosmew/contracts';

export function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, '');
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return [Number.isFinite(r) ? r : 0, Number.isFinite(g) ? g : 0, Number.isFinite(b) ? b : 0];
}

export function formatRgbHex([r, g, b]: [number, number, number]): string {
  const clamp = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n)))
      .toString(16)
      .padStart(2, '0');
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

export function mixHex(a: string, b: string, weight: number): string {
  const k = Math.max(0, Math.min(1, weight));
  const [r1, g1, b1] = parseHexRgb(a);
  const [r2, g2, b2] = parseHexRgb(b);
  return formatRgbHex([r1 + (r2 - r1) * k, g1 + (g2 - g1) * k, b1 + (b2 - b1) * k]);
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHexRgb(hex).map(v => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

export function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const bright = Math.max(l1, l2);
  const dark = Math.min(l1, l2);
  return (bright + 0.05) / (dark + 0.05);
}

/**
 * Promote muted frame/title border colors on themes where `border` blends into the panel surface
 * while keeping accessible themes (such as the default system palette) unchanged.
 */
export function resolveReadableRuleColor(tokens: ThemeTokens): string {
  const minSurfaceContrast = (fg: string) =>
    Math.min(contrastRatio(fg, tokens.background), contrastRatio(fg, tokens.backgroundPanel));
  if (minSurfaceContrast(tokens.border) >= 3) return tokens.border;
  if (minSurfaceContrast(tokens.accent) >= 4.5) return tokens.accent;
  return minSurfaceContrast(tokens.foreground) >= minSurfaceContrast(tokens.accent) ? tokens.foreground : tokens.accent;
}

export function deriveTokensFromTriplet(
  bg: string,
  text: string,
  accent: string,
  overrides: Partial<ThemeTokens> = {},
): ThemeTokens {
  const isLight = relativeLuminance(bg) > 0.45;
  const accentFg = relativeLuminance(accent) > 0.42 ? '#111111' : '#ffffff';
  const error = isLight ? '#c9353b' : '#f25f5c';
  const warning = isLight ? '#b87514' : '#f4a261';
  const success = isLight ? '#2b8a44' : '#43c567';
  const info = isLight ? '#256fb8' : '#56b4e9';
  const syntaxKeyword = accent;
  const syntaxString = isLight ? mixHex('#1f7a4c', accent, 0.2) : mixHex('#7ae582', accent, 0.2);
  const syntaxFunction = isLight ? mixHex('#235789', accent, 0.35) : mixHex('#72b5f8', accent, 0.35);
  const syntaxComment = mixHex(text, bg, 0.52);

  return {
    background: bg.toLowerCase(),
    backgroundPanel: mixHex(bg, text, isLight ? 0.045 : 0.055),
    backgroundElevated: mixHex(bg, text, isLight ? 0.085 : 0.1),
    foreground: text.toLowerCase(),
    foregroundMuted: mixHex(text, bg, 0.38),
    foregroundSubtle: mixHex(text, bg, 0.56),
    accent: accent.toLowerCase(),
    accentForeground: accentFg,
    border: mixHex(bg, text, isLight ? 0.18 : 0.16),
    borderFocused: accent.toLowerCase(),
    selection: mixHex(bg, accent, isLight ? 0.24 : 0.32),
    selectionForeground: text.toLowerCase(),
    cursor: accent.toLowerCase(),
    error,
    warning,
    success,
    info,
    diffAdded: isLight ? '#1f7a4c' : '#4fd6be',
    diffRemoved: isLight ? '#c53b53' : '#f26d78',
    diffContext: mixHex(text, bg, 0.44),
    syntaxKeyword: syntaxKeyword.toLowerCase(),
    syntaxString,
    syntaxComment,
    syntaxFunction,
    markdownHeading: accent.toLowerCase(),
    markdownCode: isLight ? '#1f6f50' : '#73daca',
    scrollbar: mixHex(bg, text, 0.26),
    composerBackground: mixHex(bg, text, isLight ? 0.06 : 0.075),
    sidebarBackground: mixHex(bg, text, isLight ? 0.035 : 0.04),
    overlayBackground: mixHex(bg, text, isLight ? 0.07 : 0.09),
    ...Object.fromEntries(Object.entries(overrides).map(([k, v]) => [k, v?.toLowerCase()])),
  };
}
