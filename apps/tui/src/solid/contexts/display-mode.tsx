/** @jsxImportSource @opentui/solid */
import {createContext, createEffect, createMemo, createSignal, useContext, type Accessor} from 'solid-js';
import {useRenderer, type JSX} from '@opentui/solid';
import type {DisplayMode} from '@cosmew/sdk';

export type SurfaceScreenMode = 'alternate-screen' | 'split-footer';

export interface DisplayModeController {
  /** User-selected product mode: first-class Inline scrollback or Fullscreen workspace. */
  displayMode: Accessor<DisplayMode>;
  /** Active native terminal surface: split-footer for Inline, alternate-screen for Fullscreen or temporary Studios. */
  surfaceMode: Accessor<SurfaceScreenMode>;
  /** True when the shell is actively rendering into the Inline split-footer surface. */
  inlineActive: Accessor<boolean>;
  /** True when Inline mode has temporarily entered alternate-screen for a Full-Screen Studio or Ctrl+O viewer. */
  temporaryFullscreen: Accessor<boolean>;
  /** True when the underlying CliRenderer supports native split-footer scrollback commits. */
  nativeSplitSupported: Accessor<boolean>;
  /** Monotonic revision incremented after each native surface transition completes. */
  surfaceRevision: Accessor<number>;
  setDisplayMode(mode: DisplayMode): void;
  setTemporaryFullscreen(active: boolean): void;
  setFooterHeight(rows: number): void;
  syncMousePolicy(textSelection: boolean): void;
}

const DEFAULT_INLINE_FOOTER_HEIGHT = 7;

const DisplayModeContext = createContext<DisplayModeController>();

function rendererSupportsNativeSplit(renderer: ReturnType<typeof useRenderer> | undefined): boolean {
  return Boolean(
    renderer &&
    !renderer.isDestroyed &&
    typeof renderer.writeToScrollback === 'function' &&
    typeof renderer.resetSplitFooterForReplay === 'function' &&
    (renderer.screenMode === 'alternate-screen' ||
      renderer.screenMode === 'split-footer' ||
      renderer.screenMode === 'main-screen'),
  );
}

export interface DisplayModeProviderProps {
  initialMode?: DisplayMode;
  nativeSplitSupported?: boolean;
  onSurfaceChange?: (surface: SurfaceScreenMode) => void;
  children: JSX.Element;
}

export function DisplayModeProvider(props: DisplayModeProviderProps) {
  let renderer: ReturnType<typeof useRenderer> | undefined;
  try {
    renderer = useRenderer();
  } catch {
    renderer = undefined;
  }
  const initialMode: DisplayMode = props.initialMode === 'inline' ? 'inline' : 'fullscreen';
  const [displayMode, setDisplayModeSignal] = createSignal<DisplayMode>(initialMode);
  const [temporaryFullscreen, setTemporaryFullscreenSignal] = createSignal(false);
  const [textSelectionEnabled, setTextSelectionEnabled] = createSignal(false);
  const [surfaceRevision, setSurfaceRevision] = createSignal(0);
  const nativeSplit = () =>
    props.nativeSplitSupported !== undefined ? props.nativeSplitSupported : rendererSupportsNativeSplit(renderer);
  const surfaceMode = createMemo<SurfaceScreenMode>(() =>
    displayMode() === 'inline' && !temporaryFullscreen() ? 'split-footer' : 'alternate-screen',
  );
  const inlineActive = createMemo(() => displayMode() === 'inline' && surfaceMode() === 'split-footer');

  let lastAppliedSurface: SurfaceScreenMode | undefined =
    renderer && nativeSplit()
      ? renderer.screenMode === 'split-footer'
        ? 'split-footer'
        : 'alternate-screen'
      : undefined;
  let desiredFooterHeight = DEFAULT_INLINE_FOOTER_HEIGHT;

  const applyMouseForSurface = (surface: SurfaceScreenMode, textSelection: boolean) => {
    if (!renderer || renderer.isDestroyed || !nativeSplit()) return;
    // Inline mode leaves terminal mouse reporting off so native terminal scrollback and drag-to-copy work untouched.
    const wantMouse = surface === 'alternate-screen' ? !textSelection : false;
    try {
      if (renderer.useMouse !== wantMouse) renderer.useMouse = wantMouse;
    } catch {
      /* ignore during renderer suspension or teardown */
    }
  };

  createEffect(() => {
    const targetSurface = surfaceMode();
    const selection = textSelectionEnabled();
    if (!renderer || renderer.isDestroyed || !nativeSplit()) {
      props.onSurfaceChange?.(targetSurface);
      return;
    }
    if (lastAppliedSurface !== targetSurface) {
      try {
        if (targetSurface === 'split-footer') {
          props.onSurfaceChange?.('split-footer');
          applyMouseForSurface('split-footer', selection);
          if (renderer.screenMode !== 'split-footer') renderer.screenMode = 'split-footer';
          if (renderer.externalOutputMode !== 'capture-stdout') renderer.externalOutputMode = 'capture-stdout';
          const maxHeight = Math.max(3, (renderer.terminalHeight || 24) - 1);
          const clamped = Math.max(3, Math.min(maxHeight, desiredFooterHeight));
          if (renderer.footerHeight !== clamped) renderer.footerHeight = clamped;
        } else {
          if (renderer.externalOutputMode !== 'passthrough') renderer.externalOutputMode = 'passthrough';
          if (renderer.screenMode !== 'alternate-screen') renderer.screenMode = 'alternate-screen';
          props.onSurfaceChange?.('alternate-screen');
          applyMouseForSurface('alternate-screen', selection);
        }
        lastAppliedSurface = targetSurface;
        setSurfaceRevision(n => n + 1);
      } catch {
        /* preserve current surface if a native transition is already in flight */
      }
    } else {
      applyMouseForSurface(targetSurface, selection);
    }
  });

  const controller: DisplayModeController = {
    displayMode,
    surfaceMode,
    inlineActive,
    temporaryFullscreen,
    nativeSplitSupported: nativeSplit,
    surfaceRevision,
    setDisplayMode(mode) {
      setDisplayModeSignal(mode);
      if (mode === 'fullscreen') setTemporaryFullscreenSignal(false);
    },
    setTemporaryFullscreen(active) {
      setTemporaryFullscreenSignal(displayMode() === 'inline' ? active : false);
    },
    setFooterHeight(rows) {
      if (!Number.isFinite(rows)) return;
      const terminalHeight = renderer?.terminalHeight || 24;
      const maxHeight = Math.max(3, terminalHeight - 1);
      const clamped = Math.max(3, Math.min(maxHeight, Math.trunc(rows)));
      desiredFooterHeight = clamped;
      if (!renderer || renderer.isDestroyed || !nativeSplit()) return;
      if (surfaceMode() !== 'split-footer' || renderer.screenMode !== 'split-footer') return;
      if (renderer.footerHeight === clamped) return;
      try {
        renderer.footerHeight = clamped;
      } catch {
        /* ignore while renderer is mid-transition */
      }
    },
    syncMousePolicy(textSelection) {
      setTextSelectionEnabled(textSelection);
      applyMouseForSurface(surfaceMode(), textSelection);
    },
  };

  return <DisplayModeContext.Provider value={controller}>{props.children}</DisplayModeContext.Provider>;
}

const FALLBACK_CONTROLLER: DisplayModeController = {
  displayMode: () => 'fullscreen',
  surfaceMode: () => 'alternate-screen',
  inlineActive: () => false,
  temporaryFullscreen: () => false,
  nativeSplitSupported: () => false,
  surfaceRevision: () => 0,
  setDisplayMode: () => {},
  setTemporaryFullscreen: () => {},
  setFooterHeight: () => {},
  syncMousePolicy: () => {},
};

export function useDisplayMode(): DisplayModeController {
  return useContext(DisplayModeContext) ?? FALLBACK_CONTROLLER;
}
