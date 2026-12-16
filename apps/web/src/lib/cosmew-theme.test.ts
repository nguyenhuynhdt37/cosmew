import {describe, expect, test} from 'bun:test';
import {COSMEW_MASCOT_FRAMES, PERMISSION_MODES, TUI_THEME_PRESETS, nextPermissionModeId} from './cosmew-theme';
import {TRANSLATIONS} from './i18n';
import {LANDING_COPY} from './landing-copy';

const VIETNAMESE_DIACRITIC_RE = /[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/i;

function collectStringLeaves(value: unknown, prefix = ''): Array<{path: string; text: string}> {
  if (typeof value === 'string') return [{path: prefix, text: value}];
  if (Array.isArray(value)) return value.flatMap((item, i) => collectStringLeaves(item, `${prefix}[${i}]`));
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, child]) =>
      collectStringLeaves(child, prefix ? `${prefix}.${key}` : key),
    );
  }
  return [];
}

function collectNonEmptyLeafKeys(value: unknown, prefix = ''): string[] {
  if (typeof value === 'string') {
    expect(value.trim().length, `Empty string at ${prefix}`).toBeGreaterThan(0);
    return [prefix];
  }
  if (typeof value === 'number') {
    expect(Number.isFinite(value), `Invalid number at ${prefix}`).toBe(true);
    return [prefix];
  }
  if (Array.isArray(value)) {
    expect(value.length, `Empty array at ${prefix}`).toBeGreaterThan(0);
    return value.flatMap((item, index) => collectNonEmptyLeafKeys(item, `${prefix}[${index}]`));
  }
  if (value && typeof value === 'object') {
    return Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .flatMap(([key, child]) => collectNonEmptyLeafKeys(child, prefix ? `${prefix}.${key}` : key));
  }
  throw new Error(`Unexpected translation value at ${prefix}`);
}

describe('cosmew-theme and bilingual translations', () => {
  test('mascot frames match the 9x4 half-block grid specification', () => {
    expect(COSMEW_MASCOT_FRAMES).toHaveLength(3);
    for (const frame of COSMEW_MASCOT_FRAMES) {
      expect(frame).toHaveLength(4);
      for (const row of frame) expect([...row]).toHaveLength(9);
    }
  });

  test('Shift+Tab permission mode cycle wraps deterministically', () => {
    expect(PERMISSION_MODES.map(mode => mode.id)).toEqual(['default', 'acceptEdits', 'plan']);
    expect(nextPermissionModeId('default')).toBe('acceptEdits');
    expect(nextPermissionModeId('acceptEdits')).toBe('plan');
    expect(nextPermissionModeId('plan')).toBe('default');
  });

  test('theme presets cover dark/light modes with valid hex tokens', () => {
    expect(TUI_THEME_PRESETS).toHaveLength(4);
    for (const preset of TUI_THEME_PRESETS) {
      for (const hex of [
        preset.bg,
        preset.panel,
        preset.elevated,
        preset.fg,
        preset.muted,
        preset.accent,
        preset.border,
        preset.diffAdded,
        preset.diffRemoved,
        preset.info,
      ]) {
        expect(hex).toMatch(/^#[0-9a-f]{6}$/i);
      }
    }
  });

  test('English and Vietnamese translation bundles have identical key structure and non-empty values', () => {
    const enKeys = collectNonEmptyLeafKeys(TRANSLATIONS.en);
    const viKeys = collectNonEmptyLeafKeys(TRANSLATIONS.vi);
    expect(viKeys).toEqual(enKeys);
    expect(collectNonEmptyLeafKeys(LANDING_COPY.vi)).toEqual(collectNonEmptyLeafKeys(LANDING_COPY.en));
  });

  test('English copy contains zero leaked Vietnamese diacritics', () => {
    const allowedSwitchPaths = new Set(['language']);
    const enLeaks = collectStringLeaves(TRANSLATIONS.en).filter(({text}) => VIETNAMESE_DIACRITIC_RE.test(text));
    expect(enLeaks, JSON.stringify(enLeaks)).toEqual([]);

    const landingLeaks = collectStringLeaves(LANDING_COPY.en).filter(
      ({path, text}) => !allowedSwitchPaths.has(path) && VIETNAMESE_DIACRITIC_RE.test(text),
    );
    expect(landingLeaks, JSON.stringify(landingLeaks)).toEqual([]);

    for (const mode of PERMISSION_MODES) expect(VIETNAMESE_DIACRITIC_RE.test(mode.summary.en)).toBe(false);
  });
});
