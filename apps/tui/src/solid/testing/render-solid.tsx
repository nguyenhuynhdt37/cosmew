/** @jsxImportSource @opentui/solid */
import {render, type JSX} from '@opentui/solid';
import {createTestRenderer} from '@opentui/core/testing';
import {ThemeEngine} from '../../theme/theme';
import {ClientProvider, type CosmewClient} from '../contexts/client';
import {ThemeProvider} from '../contexts/theme';
import {KeymapProvider} from '../contexts/keymap';
import {OverlayProvider} from '../contexts/overlay';
import {TerminalSizeProvider} from '../contexts/terminal-size';

export interface SolidRenderOptions {
  themeEngine?: ThemeEngine;
  client?: CosmewClient;
  width?: number;
  rows?: number;
}

/** Real native cell-buffer renderer, with deterministic manual paints and no PTY. */
export async function renderSolid(tree: () => JSX.Element, options: SolidRenderOptions = {}) {
  const engine = options.themeEngine ?? new ThemeEngine({env: {NO_COLOR: '1'}});
  if (!options.themeEngine) await engine.initialize();
  const view = await createTestRenderer({
    width: options.width ?? 80,
    height: options.rows ?? 40,
    exitOnCtrlC: false,
    consoleMode: 'disabled',
  });
  try {
    await render(() => {
      const providers = () => (
        <ThemeProvider engine={engine}>
          <TerminalSizeProvider>
            <KeymapProvider>
              <OverlayProvider>{tree()}</OverlayProvider>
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
  let currentRows = options.rows ?? 40;
  const frame = () =>
    view
      .captureCharFrame()
      .split('\n')
      .map(line => line.trimEnd())
      .join('\n')
      .trimEnd();
  const flush = async () => {
    if (!closed) await view.flush();
  };
  await flush();
  return {
    ...view,
    frame,
    flush,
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
    async unmount() {
      if (closed) return;
      closed = true;
      await view.dispose();
    },
  };
}
export type SolidRender = Awaited<ReturnType<typeof renderSolid>>;
