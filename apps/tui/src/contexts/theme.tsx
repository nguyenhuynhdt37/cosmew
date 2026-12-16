/** @jsxImportSource @opentui/solid */
import {createContext, createMemo, createSignal, onCleanup, useContext, type Accessor} from 'solid-js';
import type {JSX} from '@opentui/solid';
import type {AppearanceConfig, ThemeManifest, ThemeTokenKey} from '@cosmew/contracts';
import {ThemeEngine} from '../theme/engine';

function buildView(engine: ThemeEngine, manifest: ThemeManifest, mode: 'dark' | 'light', appearance: AppearanceConfig) {
  const tokens = engine.tokensFor(manifest, mode);
  const colors = engine.colorCapability !== 'none';
  return {
    engine,
    manifest,
    tokens,
    appearance,
    colors,
    mode,
    color: (token: ThemeTokenKey): string | undefined => (colors ? tokens[token] : undefined),
    animate: appearance.animations.enabled && !appearance.animations.reducedMotion,
    syntaxHighlighting: appearance.syntaxHighlighting,
  };
}
export type ThemeValue = ReturnType<typeof buildView>;
const views = new WeakMap<ThemeEngine, WeakMap<ThemeManifest, Map<string, ThemeValue>>>();
/** Chỉ cache phần hiển thị; xem trước không bao giờ làm thay đổi ThemeEngine hay giao diện đã áp dụng. */
export function themeView(
  engine: ThemeEngine,
  manifest: ThemeManifest,
  mode: 'dark' | 'light',
  appearance = engine.getActiveAppearance(),
): ThemeValue {
  let byManifest = views.get(engine);
  if (!byManifest) views.set(engine, (byManifest = new WeakMap()));
  let byKey = byManifest.get(manifest);
  if (!byKey) byManifest.set(manifest, (byKey = new Map()));
  const animation = appearance.animations;
  const key = [
    mode,
    engine.colorCapability,
    appearance.theme,
    appearance.mode,
    appearance.wallpaper,
    appearance.syntaxHighlighting,
    appearance.sidebar,
    appearance.syncWithSystem,
    appearance.lightTheme,
    appearance.darkTheme,
    animation.enabled,
    animation.motion,
    animation.speed,
    animation.cellSize,
    animation.veil,
    animation.reducedMotion,
    animation.pauseUnfocused,
    animation.reactiveEffects,
  ].join(':');
  const hit = byKey.get(key);
  if (hit) return hit;
  if (byKey.size > 32) byKey.clear();
  const value = buildView(engine, manifest, mode, appearance);
  byKey.set(key, value);
  return value;
}
function readTheme(engine: ThemeEngine): ThemeValue {
  return themeView(engine, engine.getActiveThemeManifest(), engine.getEffectiveMode());
}
const fallback = new ThemeEngine({systemDarkPreference: true});
const ThemeContext = createContext<Accessor<ThemeValue>>(() => readTheme(fallback));
export function ThemeProvider(props: {engine: ThemeEngine; children: JSX.Element}) {
  const [revision, refresh] = createSignal(0);
  onCleanup(props.engine.subscribe(() => refresh(n => n + 1)));
  const value = createMemo(() => {
    revision();
    return readTheme(props.engine);
  });
  return <ThemeContext.Provider value={value}>{props.children}</ThemeContext.Provider>;
}
export function ThemePreviewScope(props: {themeId: string; children: JSX.Element}) {
  const parent = useContext(ThemeContext);
  const value = createMemo(() => {
    const current = parent();
    const manifest = current.engine.getTheme(props.themeId) ?? current.manifest;
    return themeView(current.engine, manifest, current.engine.previewModeFor(manifest.id), {
      ...current.appearance,
      theme: manifest.id,
    });
  });
  return <ThemeContext.Provider value={value}>{props.children}</ThemeContext.Provider>;
}
/** Đối tượng ổn định: đọc getter của nó trong biểu thức reactive hoặc JSX mà không destructure. */
export function useTheme(): ThemeValue {
  const value = useContext(ThemeContext);
  return {
    get engine() {
      return value().engine;
    },
    get manifest() {
      return value().manifest;
    },
    get tokens() {
      return value().tokens;
    },
    get appearance() {
      return value().appearance;
    },
    get colors() {
      return value().colors;
    },
    get mode() {
      return value().mode;
    },
    get animate() {
      return value().animate;
    },
    get syntaxHighlighting() {
      return value().syntaxHighlighting;
    },
    color: token => value().color(token),
  };
}
