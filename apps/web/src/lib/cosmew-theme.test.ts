import {describe, expect, test} from 'bun:test';
import {
  COSMEW_MASCOT_FRAMES,
  LONG_TASK_STAGES,
  PERMISSION_MODES,
  SECURITY_PIPELINE_STEPS,
  TUI_THEME_PRESETS,
  nextPermissionModeId,
} from './cosmew-theme';
import {TRANSLATIONS} from './i18n';
import {
  PUBLIC_BUILTIN_TOOLS_COUNT,
  PUBLIC_CONTRACT_MINOR,
  PUBLIC_CONTRACT_VERSION,
  PUBLIC_SQLITE_SCHEMA_VERSION,
} from './site-config';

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

  test('ToolDispatcher security pipeline defines all 6 bilingual stages', () => {
    expect(SECURITY_PIPELINE_STEPS).toHaveLength(6);
    for (const step of SECURITY_PIPELINE_STEPS) {
      expect(step.title.en.trim().length).toBeGreaterThan(0);
      expect(step.title.vi.trim().length).toBeGreaterThan(0);
      expect(step.detail.en.trim().length).toBeGreaterThan(10);
      expect(step.detail.vi.trim().length).toBeGreaterThan(10);
    }
  });

  test('Long-running task lifecycle defines 6 sequential bilingual stages', () => {
    expect(LONG_TASK_STAGES).toHaveLength(6);
    expect(LONG_TASK_STAGES.map(stage => stage.code)).toEqual(['01', '02', '03', '04', '05', '06']);
    for (const stage of LONG_TASK_STAGES) {
      expect(stage.elapsed.trim().length).toBeGreaterThan(0);
      expect(stage.eventTag.trim().length).toBeGreaterThan(0);
      expect(stage.terminalLog.trim().length).toBeGreaterThan(10);
      expect(stage.title.en.trim().length).toBeGreaterThan(0);
      expect(stage.title.vi.trim().length).toBeGreaterThan(0);
      expect(stage.shortLabel.en.trim().length).toBeGreaterThan(0);
      expect(stage.shortLabel.vi.trim().length).toBeGreaterThan(0);
      expect(stage.detail.en.trim().length).toBeGreaterThan(15);
      expect(stage.detail.vi.trim().length).toBeGreaterThan(15);
    }
  });

  test('English and Vietnamese translation bundles have identical key structure and non-empty values', () => {
    const enKeys = collectNonEmptyLeafKeys(TRANSLATIONS.en);
    const viKeys = collectNonEmptyLeafKeys(TRANSLATIONS.vi);
    expect(viKeys).toEqual(enKeys);
    expect(TRANSLATIONS.en.globalSection.targets).toHaveLength(5);
    expect(TRANSLATIONS.vi.globalSection.targets).toHaveLength(5);
    expect(TRANSLATIONS.en.faq.items).toHaveLength(4);
    expect(TRANSLATIONS.vi.faq.items).toHaveLength(4);
    expect(TRANSLATIONS.en.hero.numericStats).toHaveLength(4);
    expect(TRANSLATIONS.en.intro.logs).toHaveLength(3);
  });

  test('English copy contains zero leaked Vietnamese diacritics and stays synced with v0.5.0 metadata', () => {
    const allowedSwitchPaths = new Set(['commandPalette.switchLanguage']);
    const enLeaks = collectStringLeaves(TRANSLATIONS.en).filter(
      ({path, text}) => !allowedSwitchPaths.has(path) && VIETNAMESE_DIACRITIC_RE.test(text),
    );
    expect(enLeaks, JSON.stringify(enLeaks)).toEqual([]);

    for (const mode of PERMISSION_MODES) expect(VIETNAMESE_DIACRITIC_RE.test(mode.summary.en)).toBe(false);
    for (const stage of LONG_TASK_STAGES) {
      expect(VIETNAMESE_DIACRITIC_RE.test(stage.title.en)).toBe(false);
      expect(VIETNAMESE_DIACRITIC_RE.test(stage.shortLabel.en)).toBe(false);
      expect(VIETNAMESE_DIACRITIC_RE.test(stage.detail.en)).toBe(false);
    }
    for (const step of SECURITY_PIPELINE_STEPS) {
      expect(VIETNAMESE_DIACRITIC_RE.test(step.title.en)).toBe(false);
      expect(VIETNAMESE_DIACRITIC_RE.test(step.detail.en)).toBe(false);
    }

    for (const locale of ['en', 'vi'] as const) {
      const bundle = TRANSLATIONS[locale];
      expect(bundle.hero.statusTag).toContain(`CONTRACT v${PUBLIC_CONTRACT_VERSION}`);
      expect(bundle.intro.logs[2]).toContain(`v${PUBLIC_CONTRACT_VERSION}`);
      expect(bundle.hero.numericStats[0]?.value).toBe(PUBLIC_CONTRACT_MINOR);
      expect(bundle.hero.numericStats[2]?.value).toBe(PUBLIC_BUILTIN_TOOLS_COUNT);
      expect(bundle.simulator.telemetryBar).toContain(`SQLite v${PUBLIC_SQLITE_SCHEMA_VERSION}`);
    }
    expect(LONG_TASK_STAGES[1]?.detail.en).toContain(`v${PUBLIC_CONTRACT_VERSION}`);
    expect(LONG_TASK_STAGES[5]?.title.en).toContain(`SQLite v${PUBLIC_SQLITE_SCHEMA_VERSION}`);
  });
});
