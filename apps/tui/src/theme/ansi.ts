import type {BorderStyle, ThemeManifest} from '@cosmew/contracts';
import {parseHexRgb, relativeLuminance} from './color-math';

export type TerminalColorCapability = 'truecolor' | '256' | '16' | 'none';

export function detectTerminalColorCapability(
  env: Record<string, string | undefined> = process.env,
): TerminalColorCapability {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') {
    return 'none';
  }
  const forceColor = env.FORCE_COLOR;
  if (forceColor === '0') return 'none';
  if (forceColor === '1') return '16';
  if (forceColor === '2') return '256';
  if (forceColor === '3') return 'truecolor';

  const colorterm = (env.COLORTERM ?? '').toLowerCase();
  if (colorterm.includes('truecolor') || colorterm.includes('24bit')) {
    return 'truecolor';
  }
  const term = (env.TERM ?? '').toLowerCase();
  if (term === 'dumb') return 'none';
  if (
    env.WT_SESSION ||
    env.TERM_PROGRAM === 'iTerm.app' ||
    env.TERM_PROGRAM === 'WezTerm' ||
    env.TERM_PROGRAM === 'vscode' ||
    term.includes('xterm-kitty') ||
    term.includes('alacritty') ||
    term.includes('wezterm')
  ) {
    return 'truecolor';
  }
  if (term.includes('256color')) return '256';
  if (
    term.includes('color') ||
    term.includes('xterm') ||
    term.includes('screen') ||
    term.includes('tmux') ||
    term.includes('vt100')
  ) {
    return '16';
  }
  return 'truecolor';
}

export function hexToAnsi256(hex: string): number {
  const [r, g, b] = parseHexRgb(hex);
  if (r === g && g === b) {
    if (r < 8) return 16;
    if (r > 248) return 231;
    return Math.round(((r - 8) / 247) * 24) + 232;
  }
  const r6 = Math.round((r / 255) * 5);
  const g6 = Math.round((g / 255) * 5);
  const b6 = Math.round((b / 255) * 5);
  return 16 + 36 * r6 + 6 * g6 + b6;
}

export function hexToAnsi16Fg(hex: string): number {
  const [r, g, b] = parseHexRgb(hex);
  const lum = relativeLuminance(hex);
  const bright = lum > 0.35 ? 60 : 0;
  const rBit = r >= 128 ? 1 : 0;
  const gBit = g >= 128 ? 2 : 0;
  const bBit = b >= 128 ? 4 : 0;
  return 30 + bright + (rBit | gBit | bBit);
}

export function hexToAnsi16Bg(hex: string): number {
  return hexToAnsi16Fg(hex) + 10;
}

/** Escape sequences are pure functions of (kind, capability, hex); themes reuse a small set of colours. */
const ansiCache = new Map<string, string>();
function cachedAnsi(key: string, build: () => string): string {
  const hit = ansiCache.get(key);
  if (hit !== undefined) return hit;
  if (ansiCache.size > 4096) ansiCache.clear();
  const value = build();
  ansiCache.set(key, value);
  return value;
}

/** Test hook: number of cached escape sequences. */
export function ansiCacheSize(): number {
  return ansiCache.size;
}

export function fgHex(hex: string, capability: TerminalColorCapability = 'truecolor'): string {
  if (capability === 'none') return '';
  return cachedAnsi(`f:${capability}:${hex}`, () => buildFg(hex, capability));
}

function buildFg(hex: string, capability: TerminalColorCapability): string {
  if (capability === '16') return `\x1b[${hexToAnsi16Fg(hex)}m`;
  if (capability === '256') return `\x1b[38;5;${hexToAnsi256(hex)}m`;
  const [r, g, b] = parseHexRgb(hex);
  return `\x1b[38;2;${r};${g};${b}m`;
}

export function bgHex(hex: string, capability: TerminalColorCapability = 'truecolor'): string {
  if (capability === 'none') return '';
  return cachedAnsi(`b:${capability}:${hex}`, () => buildBg(hex, capability));
}

function buildBg(hex: string, capability: TerminalColorCapability): string {
  if (capability === '16') return `\x1b[${hexToAnsi16Bg(hex)}m`;
  if (capability === '256') return `\x1b[48;5;${hexToAnsi256(hex)}m`;
  const [r, g, b] = parseHexRgb(hex);
  return `\x1b[48;2;${r};${g};${b}m`;
}

export interface BorderGlyphSet {
  topLeft: string;
  topRight: string;
  bottomLeft: string;
  bottomRight: string;
  horizontal: string;
  vertical: string;
}

export function getBorderGlyphs(style: BorderStyle = 'rounded'): BorderGlyphSet {
  switch (style) {
    case 'double':
      return {
        topLeft: '╔',
        topRight: '╗',
        bottomLeft: '╚',
        bottomRight: '╝',
        horizontal: '═',
        vertical: '║',
      };
    case 'heavy':
      return {
        topLeft: '┏',
        topRight: '┓',
        bottomLeft: '┗',
        bottomRight: '┛',
        horizontal: '━',
        vertical: '┃',
      };
    case 'sharp':
      return {
        topLeft: '┌',
        topRight: '┐',
        bottomLeft: '└',
        bottomRight: '┘',
        horizontal: '─',
        vertical: '│',
      };
    case 'soft':
    case 'rounded':
    default:
      return {
        topLeft: '╭',
        topRight: '╮',
        bottomLeft: '╰',
        bottomRight: '╯',
        horizontal: '─',
        vertical: '│',
      };
  }
}

export interface MiniColorSwatches {
  background: string;
  panel: string;
  accent: string;
  foreground: string;
  success: string;
}

export function getThemeMiniSwatches(manifest: ThemeManifest, mode: 'dark' | 'light' = 'dark'): MiniColorSwatches {
  const tokens = mode === 'light' ? manifest.light : manifest.dark;
  return {
    background: tokens.background,
    panel: tokens.backgroundElevated,
    accent: tokens.accent,
    foreground: tokens.foreground,
    success: tokens.success,
  };
}
