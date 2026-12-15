import {
  WALLPAPER_PRESET_IDS,
  compatibilityReportSchema,
  themeManifestSchema,
  type BorderStyle,
  type CompatibilityReport,
  type ThemeManifest,
  type ThemeTokens,
} from '@cosmew/contracts';
import {ALL_BUILTIN_THEMES, deriveTokensFromTriplet, mixHex, relativeLuminance} from '../presets';

export interface ThemeImportResult {
  manifest: ThemeManifest | null;
  report: CompatibilityReport;
}

export const BUILTIN_IDS = new Set(ALL_BUILTIN_THEMES.map(t => t.id));
const VALID_WALLPAPERS = new Set<string>(WALLPAPER_PRESET_IDS);

function isHex(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
}

function sanitizeId(raw: unknown, fallback = 'imported-theme'): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  if (!cleaned || !/^[a-z]/.test(cleaned)) return fallback;
  return cleaned.length >= 2 ? cleaned : `${cleaned}-theme`;
}

/**
 * Convert an OpenCode theme JSON (`{ defs?: Record<string, string>, theme: Record<string, string | { dark: string, light: string }> }`)
 * into a native COSMEW `ThemeManifest` with a detailed `CompatibilityReport`.
 */
export function convertOpenCodeTheme(raw: Record<string, unknown>, suggestedId?: string): ThemeImportResult {
  const defs = (raw.defs && typeof raw.defs === 'object' ? raw.defs : {}) as Record<string, unknown>;
  const themeObj = raw.theme as Record<string, unknown>;
  const converted: string[] = [];
  const unsupported: string[] = [];
  const warnings: string[] = [];

  const resolveColor = (key: string, mode: 'dark' | 'light'): string | undefined => {
    const entry = themeObj[key];
    if (!entry) return undefined;
    let ref: unknown;
    if (typeof entry === 'string') {
      ref = entry;
    } else if (typeof entry === 'object' && entry !== null) {
      ref = (entry as Record<string, unknown>)[mode];
    }
    if (typeof ref !== 'string') return undefined;
    if (isHex(ref)) return ref.toLowerCase();
    const fromDefs = defs[ref];
    if (isHex(fromDefs)) return fromDefs.toLowerCase();
    return undefined;
  };

  for (const key of Object.keys(themeObj)) {
    const d = resolveColor(key, 'dark');
    const l = resolveColor(key, 'light');
    if (d || l) converted.push(`theme.${key}`);
    else unsupported.push(`theme.${key}`);
  }

  const darkBg = resolveColor('background', 'dark') ?? '#0a0a0a';
  const darkFg = resolveColor('text', 'dark') ?? '#eeeeee';
  const darkAccent = resolveColor('accent', 'dark') ?? resolveColor('primary', 'dark') ?? '#fab283';

  const lightBg = resolveColor('background', 'light') ?? '#ffffff';
  const lightFg = resolveColor('text', 'light') ?? '#1a1a1a';
  const lightAccent = resolveColor('accent', 'light') ?? resolveColor('primary', 'light') ?? '#3b7dd8';

  const mapModeTokens = (mode: 'dark' | 'light', bg: string, fg: string, accent: string): Partial<ThemeTokens> => {
    const pick = (k: string) => resolveColor(k, mode);
    const out: Partial<ThemeTokens> = {};
    if (pick('background')) out.background = pick('background');
    if (pick('backgroundPanel')) out.backgroundPanel = pick('backgroundPanel');
    if (pick('backgroundElement')) out.backgroundElevated = pick('backgroundElement');
    if (pick('text')) out.foreground = pick('text');
    if (pick('textMuted')) out.foregroundMuted = pick('textMuted');
    if (pick('borderSubtle')) out.foregroundSubtle = pick('borderSubtle');
    if (pick('accent') ?? pick('primary')) out.accent = pick('accent') ?? pick('primary');
    if (pick('border')) out.border = pick('border');
    if (pick('borderActive')) out.borderFocused = pick('borderActive');
    if (pick('error')) out.error = pick('error');
    if (pick('warning')) out.warning = pick('warning');
    if (pick('success')) out.success = pick('success');
    if (pick('info')) out.info = pick('info');
    if (pick('diffAdded')) out.diffAdded = pick('diffAdded');
    if (pick('diffRemoved')) out.diffRemoved = pick('diffRemoved');
    if (pick('diffContext')) out.diffContext = pick('diffContext');
    if (pick('syntaxKeyword')) out.syntaxKeyword = pick('syntaxKeyword');
    if (pick('syntaxString')) out.syntaxString = pick('syntaxString');
    if (pick('syntaxComment')) out.syntaxComment = pick('syntaxComment');
    if (pick('syntaxFunction')) out.syntaxFunction = pick('syntaxFunction');
    if (pick('markdownHeading')) out.markdownHeading = pick('markdownHeading');
    if (pick('markdownCode')) out.markdownCode = pick('markdownCode');
    return deriveTokensFromTriplet(bg, fg, accent, out);
  };

  let id = sanitizeId(raw.id ?? suggestedId ?? 'opencode-custom');
  if (BUILTIN_IDS.has(id)) {
    warnings.push(`Theme ID "${id}" conflicts with a built-in preset; renamed to "${id}-custom".`);
    id = `${id}-custom`;
  }
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 80) : `OpenCode (${id})`;
  const attribution =
    typeof raw.attribution === 'string' ? raw.attribution : 'Imported from OpenCode theme JSON format';

  const manifest = themeManifestSchema.parse({
    schemaVersion: 1,
    id,
    name,
    category: 'custom',
    description: typeof raw.description === 'string' ? raw.description.slice(0, 240) : 'Imported OpenCode color theme',
    attribution,
    sourceFormat: 'opencode',
    builtIn: false,
    defaultMode: 'dark',
    borderStyle: 'soft',
    wallpaper: null,
    dark: mapModeTokens('dark', darkBg, darkFg, darkAccent),
    light: mapModeTokens('light', lightBg, lightFg, lightAccent),
  });

  return {
    manifest,
    report: compatibilityReportSchema.parse({
      sourceFormat: 'opencode',
      compatible: true,
      themeId: manifest.id,
      convertedProperties: converted,
      unsupportedProperties: unsupported,
      warnings,
      refusedExecutableContent: false,
      attribution,
    }),
  };
}

interface ClaudeCompatAudit {
  converted: string[];
  unsupported: string[];
  warnings: string[];
  refusedExecutableContent: boolean;
}

function rejectClaudeTheme(warning: string, refusedExecutableContent: boolean): ThemeImportResult {
  return {
    manifest: null,
    report: compatibilityReportSchema.parse({
      sourceFormat: 'claude-desktop',
      compatible: false,
      convertedProperties: [],
      unsupportedProperties: [],
      warnings: [warning],
      refusedExecutableContent,
    }),
  };
}

function parseGreetingVar(value: string): string | undefined {
  try {
    const parsed = JSON.parse(value);
    if (typeof parsed === 'string') return parsed.slice(0, 120);
    return undefined;
  } catch {
    return value.replace(/^['"]|['"]$/g, '').slice(0, 120);
  }
}

function inspectClaudeDesktopVars(
  rawVars: unknown,
  audit: ClaudeCompatAudit,
): {borderStyle: BorderStyle; greeting?: string} {
  let borderStyle: BorderStyle = 'soft';
  let greeting: string | undefined;
  if (!rawVars || typeof rawVars !== 'object') return {borderStyle, greeting};

  for (const [k, v] of Object.entries(rawVars as Record<string, unknown>)) {
    if (typeof v !== 'string') {
      audit.unsupported.push(`vars.${k}`);
      continue;
    }
    if (/[;{}<>]/.test(v) || (/url\s*\(/i.test(v) && !/url\(\s*['"]?data:/i.test(v))) {
      audit.refusedExecutableContent = true;
      audit.unsupported.push(`vars.${k} (unsafe CSS value refused)`);
      audit.warnings.push(`Refused unsafe CSS variable "${k}".`);
      continue;
    }
    if (k === 'cds-radius') {
      borderStyle = v === '0px' ? 'sharp' : parseFloat(v) <= 4 ? 'double' : 'soft';
      audit.converted.push(`vars.cds-radius (${v}) -> borderStyle (${borderStyle})`);
    } else if (k === 'wall-greet') {
      greeting = parseGreetingVar(v);
      audit.converted.push('vars.wall-greet -> greeting');
    } else if (k === 'wall-halo' || k === 'wall-rim' || k === 'wall-glass' || k === 'wall-sky') {
      audit.converted.push(`vars.${k} (mapped to terminal backdrop/veil tokens)`);
    } else {
      audit.unsupported.push(`vars.${k} (desktop-only CSS token)`);
    }
  }
  return {borderStyle, greeting};
}

function inspectClaudeCssAndScene(
  raw: Record<string, unknown>,
  externalCss: string | undefined,
  hasExternalSceneJs: boolean,
  audit: ClaudeCompatAudit,
): string | null {
  const combinedCss = [typeof raw.css === 'string' ? raw.css : '', externalCss ?? ''].filter(Boolean).join('\n');
  if (combinedCss) {
    audit.unsupported.push('css (DOM stylesheet rules are not injected into terminal renderer)');
    if (/@import\b/i.test(combinedCss) || /url\s*\(\s*['"]?(?!data:)/i.test(combinedCss) || /\\/.test(combinedCss)) {
      audit.refusedExecutableContent = true;
      audit.warnings.push('Refused unsafe CSS containing external @import, remote url(), or escape sequences.');
    } else {
      audit.warnings.push(
        'Desktop CSS rules were inspected and ignored; terminal uses semantic color tokens and native reactive effects.',
      );
    }
  }
  if (hasExternalSceneJs || typeof raw.scene === 'string') {
    audit.refusedExecutableContent = true;
    audit.unsupported.push('scene.js (arbitrary JavaScript wallpaper execution is forbidden in COSMEW)');
    audit.warnings.push(
      'Refused arbitrary JavaScript scene file: COSMEW only executes declarative built-in terminal scenes.',
    );
  }
  if (typeof raw.wallpaper !== 'string' || !raw.wallpaper.trim()) return null;
  const requested = raw.wallpaper.trim().toLowerCase();
  const mapped = requested === 'clawd' ? 'futryn-spark' : requested;
  if (VALID_WALLPAPERS.has(mapped)) {
    audit.converted.push(`wallpaper (${requested} -> ${mapped})`);
    return mapped;
  }
  audit.unsupported.push(`wallpaper (${requested} is not a built-in declarative terminal scene)`);
  audit.warnings.push(
    `Custom wallpaper "${requested}" is not a built-in declarative scene; falling back to static theme colors.`,
  );
  return null;
}

/**
 * Convert a Claude Desktop Themes JSON (`{ id, name, tagline, bg, text, accent, font?, vars?, deco?, wallpaper?, css? }`)
 * into a native COSMEW `ThemeManifest` with explicit compatibility reporting.
 */
export function convertClaudeDesktopTheme(
  raw: Record<string, unknown>,
  externalCss?: string,
  hasExternalSceneJs = false,
): ThemeImportResult {
  const rawId = typeof raw.id === 'string' ? raw.id : '';
  const rawName = typeof raw.name === 'string' ? raw.name.trim() : '';
  const {bg, text, accent} = raw;

  if (!/^[a-z][a-z0-9-]{1,40}$/.test(rawId) || !rawName || !isHex(bg) || !isHex(text) || !isHex(accent)) {
    return rejectClaudeTheme(
      'Invalid Claude Desktop Theme: requires valid id, name, and #rrggbb hex values for bg, text, and accent.',
      hasExternalSceneJs,
    );
  }
  if (BUILTIN_IDS.has(rawId)) {
    return rejectClaudeTheme(
      `Theme ID "${rawId}" is reserved by an immutable built-in theme and cannot be overwritten.`,
      hasExternalSceneJs,
    );
  }

  const audit: ClaudeCompatAudit = {
    converted: ['id', 'name', 'bg', 'text', 'accent'],
    unsupported: [],
    warnings: [],
    refusedExecutableContent: false,
  };
  if (typeof raw.tagline === 'string') audit.converted.push('tagline -> description');
  if (typeof raw.font === 'string' && raw.font.trim()) {
    audit.unsupported.push('font (terminal emulator controls font family)');
    audit.warnings.push(
      `Desktop CSS font "${raw.font}" cannot be applied inside a terminal emulator; using terminal font.`,
    );
  }
  if (typeof raw.deco === 'string' && raw.deco.trim()) audit.unsupported.push('deco (desktop SVG tile markup)');
  if (typeof raw.thumb === 'string' && raw.thumb.trim())
    audit.unsupported.push('thumb (desktop raster image data URL)');

  const {borderStyle, greeting} = inspectClaudeDesktopVars(raw.vars, audit);
  const wallpaper = inspectClaudeCssAndScene(raw, externalCss, hasExternalSceneJs, audit);

  const isLightPrimary = relativeLuminance(bg) > 0.45;
  const primaryTokens = deriveTokensFromTriplet(bg, text, accent);
  const counterpartBg = isLightPrimary ? mixHex('#121318', bg, 0.12) : mixHex('#f7f5f0', bg, 0.12);
  const counterpartText = isLightPrimary ? mixHex('#f2efe9', text, 0.15) : mixHex('#22201d', text, 0.15);
  const counterpartTokens = deriveTokensFromTriplet(counterpartBg, counterpartText, accent);
  const attribution =
    typeof raw.attribution === 'string' ? raw.attribution : `Imported from Claude Desktop Themes format (${rawName})`;

  const manifest = themeManifestSchema.parse({
    schemaVersion: 1,
    id: rawId,
    name: rawName.slice(0, 80),
    category: 'custom',
    description: typeof raw.tagline === 'string' ? raw.tagline.slice(0, 240) : 'Imported Claude Desktop theme',
    attribution,
    sourceFormat: 'claude-desktop',
    builtIn: false,
    defaultMode: isLightPrimary ? 'light' : 'dark',
    borderStyle,
    wallpaper,
    greeting,
    dark: isLightPrimary ? counterpartTokens : primaryTokens,
    light: isLightPrimary ? primaryTokens : counterpartTokens,
  });

  return {
    manifest,
    report: compatibilityReportSchema.parse({
      sourceFormat: 'claude-desktop',
      compatible: true,
      themeId: manifest.id,
      convertedProperties: audit.converted,
      unsupportedProperties: audit.unsupported,
      warnings: audit.warnings,
      refusedExecutableContent: audit.refusedExecutableContent,
      attribution,
    }),
  };
}
