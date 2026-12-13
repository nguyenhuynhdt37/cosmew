/** @jsxImportSource @opentui/solid */
import {render, type JSX} from '@opentui/solid';
export {createComponent, createSignal} from 'solid-js';
import {createTestRenderer} from '@opentui/core/testing';
import {ThemeEngine} from '../../theme/theme';
import {ClientProvider, type CosmewClient} from '../contexts/client';
import {ThemeProvider} from '../contexts/theme';
import {UiLanguageProvider} from '../contexts/ui-language';
import {KeymapProvider} from '../contexts/keymap';
import {OverlayProvider} from '../contexts/overlay';
import {TerminalSizeProvider} from '../contexts/terminal-size';
import {trackSolidFlush} from './wait';
import {afterEach} from 'bun:test';

const mounted = new Set<() => Promise<void>>();
afterEach(async () => {
  let failure: unknown;
  for (const unmount of [...mounted]) {
    try {
      await unmount();
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure) throw failure;
});

export interface SolidRenderOptions {
  themeEngine?: ThemeEngine;
  client?: CosmewClient;
  width?: number;
  rows?: number;
  /** Initialize native terminal transitions before the first scene paint. */
  terminalSetup?: boolean;
  /** Capture actual native ANSI output without a PTY. */
  stdout?: NodeJS.WriteStream;
}

/** Real native cell-buffer renderer, with deterministic manual paints and no PTY. */
export async function renderSolid(tree: () => JSX.Element, options: SolidRenderOptions = {}) {
  const engine = options.themeEngine ?? new ThemeEngine({env: {NO_COLOR: '1'}});
  if (!options.themeEngine) await engine.initialize();
  const view = await createTestRenderer({
    width: options.width ?? 80,
    height: options.rows === 0 ? 200 : (options.rows ?? 40),
    exitOnCtrlC: false,
    exitSignals: [],
    consoleMode: 'disabled',
    stdout: options.stdout,
    bufferedOutput: options.stdout ? 'stdout' : 'memory',
  });
  try {
    if (options.terminalSetup) await view.renderer.setupTerminal();
    await render(() => {
      const providers = () => (
        <ThemeProvider engine={engine}>
          <TerminalSizeProvider>
            <KeymapProvider>
              <OverlayProvider>
                <UiLanguageProvider client={options.client}>{tree()}</UiLanguageProvider>
              </OverlayProvider>
            </KeymapProvider>
          </TerminalSizeProvider>
        </ThemeProvider>
      );
      return options.client ? <ClientProvider client={options.client}>{providers()}</ClientProvider> : providers();
    }, view.renderer);
  } catch (error) {
    await view.dispose();
    throw error;
  }
  let closed = false;
  let flushPaused = false;
  let currentRows = options.rows === 0 ? 200 : (options.rows ?? 40);
  const readFrame = () =>
    view
      .captureCharFrame()
      .split('\n')
      .map(line => line.trimEnd())
      .join('\n')
      .trimEnd();
  let lastFrame = '';
  const listeners = new Set<() => void>();
  const frame = () => lastFrame;
  let stopTracking = () => {};
  const forget = () => {
    closed = true;
    stopTracking();
    listeners.clear();
    mounted.delete(unmount);
    view.renderer.off('destroy', forget);
  };
  const unmount = async () => {
    if (closed || view.renderer.isDestroyed) {
      forget();
      await view.renderer.closed;
      return;
    }
    forget();
    await view.dispose();
  };
  const flush = async () => {
    if (!closed && !flushPaused && !view.renderer.isDestroyed) {
      await view.flush();
      if (closed || view.renderer.isDestroyed) {
        forget();
        return;
      }
      lastFrame = readFrame();
      for (const listener of listeners) listener();
    }
  };
  stopTracking = trackSolidFlush(flush, frame);
  view.renderer.on('destroy', forget);
  void view.renderer.closed.then(forget, forget);
  mounted.add(unmount);
  try {
    await flush();
  } catch (error) {
    await unmount();
    throw error;
  }
  return {
    ...view,
    frame,
    flush,
    pauseFlush() {
      flushPaused = true;
      return () => {
        flushPaused = false;
      };
    },
    onFrame(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async press(keys: string) {
      // pressKeys accepts raw sequences; unlike typeText it does not split CSI
      // sequences into literal characters. Bare Escape needs the parser deadline.
      await view.mockInput.pressKeys([keys]);
      if (keys === '\x1b') await Bun.sleep(35);
      await flush();
    },
    async resize(width: number, rows = currentRows) {
      currentRows = rows;
      view.resize(width, rows);
      await flush();
    },
    unmount,
  };
}
export type SolidRender = Awaited<ReturnType<typeof renderSolid>>;
