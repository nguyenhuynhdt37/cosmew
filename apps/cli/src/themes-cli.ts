import {resolve} from 'node:path';
import {CosmewError, type AnimationConfig, type ThemeMode} from '@cosmew/contracts';
import type {ThemePickerTab} from '@cosmew/tui';
import type {Application} from './bootstrap/startup';

export type CliOptions = Record<string, string | string[] | boolean | undefined>;
export type CliOutput = (app: Application, value: unknown, json?: boolean) => void;

const str = (options: CliOptions, key: string) =>
  typeof options[key] === 'string' ? (options[key] as string) : undefined;

const fail = (): never => {
  throw new CosmewError('INVALID_INPUT');
};

export async function handleThemesCli(
  app: Application,
  action: string | undefined,
  argument: string | undefined,
  options: CliOptions,
  output: CliOutput,
) {
  const client = app.createFutrynClient(resolve('.'));
  const {ThemeEngine} = await import('@cosmew/tui');
  const engine = new ThemeEngine({client});
  await engine.initialize();
  const scope = options.project ? 'project' : 'global';
  const sub = action ?? 'list';

  if (sub === 'list') {
    const tabRaw = str(options, 'tab') ?? 'all';
    if (!['featured', 'colors', 'live', 'my-themes', 'all'].includes(tabRaw)) fail();
    const list = engine.listThemes(tabRaw as ThemePickerTab, str(options, 'query') ?? '');
    const active = engine.getActiveAppearance();
    output(
      app,
      {
        activeTheme: active.theme,
        mode: active.mode,
        effectiveMode: engine.getEffectiveMode(),
        wallpaper: engine.getActiveWallpaperPresetId(),
        animations: active.animations,
        themes: list.map(t => ({
          id: t.id,
          name: t.name,
          category: t.category,
          builtIn: t.builtIn,
          wallpaper: t.wallpaper,
          description: t.description,
          attribution: t.attribution ?? null,
          active: t.id === active.theme,
        })),
      },
      !!options.json,
    );
    return;
  }

  if (sub === 'get' || sub === 'show') {
    const targetId = argument ?? engine.getActiveAppearance().theme;
    const manifest = engine.getTheme(targetId);
    if (!manifest) throw new CosmewError('NOT_FOUND');
    output(
      app,
      {
        appearance: engine.getActiveAppearance(),
        effectiveMode: engine.getEffectiveMode(),
        manifest,
      },
      !!options.json,
    );
    return;
  }

  if (sub === 'set' || sub === 'use') {
    const targetId = argument ?? fail();
    const updated = await engine.setTheme(targetId, scope);
    output(app, {scope, appearance: updated, manifest: engine.getActiveThemeManifest()}, !!options.json);
    return;
  }

  if (sub === 'mode') {
    const modeVal = argument ?? fail();
    if (!['auto', 'dark', 'light', 'system'].includes(modeVal)) fail();
    const updated = await engine.setMode((modeVal === 'auto' ? 'system' : modeVal) as ThemeMode, scope);
    output(app, {scope, appearance: updated, effectiveMode: engine.getEffectiveMode()}, !!options.json);
    return;
  }

  if (sub === 'wallpaper') {
    const wallVal = argument ?? fail();
    const isOff = wallVal === 'off' || wallVal === 'none' || wallVal === 'disable';
    const updated = await engine.setWallpaper(isOff ? null : wallVal, !isOff, scope);
    output(app, {scope, appearance: updated, activeWallpaper: engine.getActiveWallpaperPresetId()}, !!options.json);
    return;
  }

  if (sub === 'animation' || sub === 'animations') {
    const patch: Partial<AnimationConfig> = {};
    if (str(options, 'enabled') !== undefined) {
      const v = str(options, 'enabled')!;
      if (v !== 'true' && v !== 'false') fail();
      patch.enabled = v === 'true';
    }
    if (str(options, 'reduced-motion') !== undefined) {
      const v = str(options, 'reduced-motion')!;
      if (v !== 'true' && v !== 'false') fail();
      patch.reducedMotion = v === 'true';
    }
    if (str(options, 'motion') !== undefined) {
      const v = str(options, 'motion')!;
      if (v !== 'smooth' && v !== 'grid') fail();
      patch.motion = v === 'grid' ? 'grid' : 'smooth';
    }
    if (str(options, 'speed') !== undefined) {
      const n = Number(str(options, 'speed'));
      if (!Number.isFinite(n) || n < 0.1 || n > 16) fail();
      patch.speed = n;
    }
    if (str(options, 'cell-size') !== undefined) {
      const n = Number(str(options, 'cell-size'));
      if (!Number.isInteger(n) || n < 1 || n > 4) fail();
      patch.cellSize = n;
    }
    if (str(options, 'veil') !== undefined) {
      const n = Number(str(options, 'veil'));
      if (!Number.isFinite(n) || n < 0 || n > 0.95) fail();
      patch.veil = n;
    }
    const updated = await engine.updateAnimation(patch, scope);
    output(app, {scope, appearance: updated}, !!options.json);
    return;
  }

  if (sub === 'import') {
    output(app, 'Custom themes are unavailable. Choose auto, dark, or light.');
    throw new CosmewError('UNSUPPORTED');
  }

  if (sub === 'export') {
    const exported = engine.exportTheme(argument);
    output(app, exported, !!options.json);
    return;
  }

  if (sub === 'remove' || sub === 'delete') {
    const id = argument ?? fail();
    await engine.removeCustomTheme(id);
    output(app, {removed: id, activeTheme: engine.getActiveAppearance().theme}, !!options.json);
    return;
  }

  if (sub === 'reset') {
    const updated = await engine.resetAppearance(scope);
    output(app, {scope, appearance: updated}, !!options.json);
    return;
  }

  fail();
}
