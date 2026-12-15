import {resolve} from 'node:path';
import {CosmewError, type AnimationConfig, type ThemeMode} from '@cosmew/contracts';
import type {ThemeEngine as ThemeEngineType, ThemePickerTab} from '@cosmew/tui';
import type {Application} from '../bootstrap/startup';
import {str, type CliOptions, type CliOutput} from './main-options';

export type {CliOptions, CliOutput};

function fail(): never {
  throw new CosmewError('INVALID_INPUT');
}

interface ThemeActionContext {
  app: Application;
  engine: ThemeEngineType;
  scope: 'project' | 'global';
  argument: string | undefined;
  options: CliOptions;
  output: CliOutput;
}

function parseAnimationPatch(options: CliOptions): Partial<AnimationConfig> {
  const patch: Partial<AnimationConfig> = {};
  const enabled = str(options, 'enabled');
  if (enabled !== undefined) {
    if (enabled !== 'true' && enabled !== 'false') fail();
    patch.enabled = enabled === 'true';
  }
  const reducedMotion = str(options, 'reduced-motion');
  if (reducedMotion !== undefined) {
    if (reducedMotion !== 'true' && reducedMotion !== 'false') fail();
    patch.reducedMotion = reducedMotion === 'true';
  }
  const motion = str(options, 'motion');
  if (motion !== undefined) {
    if (motion !== 'smooth' && motion !== 'grid') fail();
    patch.motion = motion;
  }
  const speed = str(options, 'speed');
  if (speed !== undefined) {
    const n = Number(speed);
    if (!Number.isFinite(n) || n < 0.1 || n > 16) fail();
    patch.speed = n;
  }
  const cellSize = str(options, 'cell-size');
  if (cellSize !== undefined) {
    const n = Number(cellSize);
    if (!Number.isInteger(n) || n < 1 || n > 4) fail();
    patch.cellSize = n;
  }
  const veil = str(options, 'veil');
  if (veil !== undefined) {
    const n = Number(veil);
    if (!Number.isFinite(n) || n < 0 || n > 0.95) fail();
    patch.veil = n;
  }
  return patch;
}

function handleThemeList({app, engine, options, output}: ThemeActionContext): void {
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
}

const THEME_HANDLERS: Record<string, (ctx: ThemeActionContext) => Promise<void> | void> = {
  list: handleThemeList,
  get: ({app, engine, argument, options, output}) => {
    const manifest = engine.getTheme(argument ?? engine.getActiveAppearance().theme);
    if (!manifest) throw new CosmewError('NOT_FOUND');
    output(
      app,
      {appearance: engine.getActiveAppearance(), effectiveMode: engine.getEffectiveMode(), manifest},
      !!options.json,
    );
  },
  set: async ({app, engine, scope, argument, options, output}) => {
    const updated = await engine.setTheme(argument ?? fail(), scope);
    output(app, {scope, appearance: updated, manifest: engine.getActiveThemeManifest()}, !!options.json);
  },
  mode: async ({app, engine, scope, argument, options, output}) => {
    const modeVal = argument ?? fail();
    if (!['auto', 'dark', 'light', 'system'].includes(modeVal)) fail();
    const updated = await engine.setMode((modeVal === 'auto' ? 'system' : modeVal) as ThemeMode, scope);
    output(app, {scope, appearance: updated, effectiveMode: engine.getEffectiveMode()}, !!options.json);
  },
  wallpaper: async ({app, engine, scope, argument, options, output}) => {
    const wallVal = argument ?? fail();
    const isOff = wallVal === 'off' || wallVal === 'none' || wallVal === 'disable';
    const updated = await engine.setWallpaper(isOff ? null : wallVal, !isOff, scope);
    output(app, {scope, appearance: updated, activeWallpaper: engine.getActiveWallpaperPresetId()}, !!options.json);
  },
  animation: async ({app, engine, scope, options, output}) => {
    const updated = await engine.updateAnimation(parseAnimationPatch(options), scope);
    output(app, {scope, appearance: updated}, !!options.json);
  },
  import: ({app, output}) => {
    output(app, 'Custom themes are unavailable. Choose auto, dark, or light.');
    throw new CosmewError('UNSUPPORTED');
  },
  export: ({app, engine, argument, options, output}) => {
    output(app, engine.exportTheme(argument), !!options.json);
  },
  remove: async ({app, engine, argument, options, output}) => {
    const id = argument ?? fail();
    await engine.removeCustomTheme(id);
    output(app, {removed: id, activeTheme: engine.getActiveAppearance().theme}, !!options.json);
  },
  reset: async ({app, engine, scope, options, output}) => {
    const updated = await engine.resetAppearance(scope);
    output(app, {scope, appearance: updated}, !!options.json);
  },
};

const THEME_ALIASES: Record<string, string> = {
  show: 'get',
  use: 'set',
  animations: 'animation',
  delete: 'remove',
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
  const sub = action ?? 'list';
  const handler = THEME_HANDLERS[THEME_ALIASES[sub] ?? sub];
  if (!handler) fail();
  await handler({app, engine, scope: options.project ? 'project' : 'global', argument, options, output});
}
