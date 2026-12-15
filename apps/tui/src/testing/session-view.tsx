/** @jsxImportSource @opentui/solid */
import {createContext, createSignal, useContext, Show, untrack} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {useRenderer} from '@opentui/solid';
import {ClientProvider} from '../contexts/client';
import {SolidShell, type SolidShellProps} from '../shell/shell';
import {SolidSlotShell} from '../shell/app';
import {renderSolid, type SolidRenderOptions} from './render-solid';
import {createClientFixture, type ClientFixture} from './client-fixture';
import {Box} from '../ui/primitives/primitives';
import {trackInput} from './wait';
import {ThemeProvider, useTheme} from '../contexts/theme';
import {UiLanguageProvider} from '../contexts/ui-language';
import type {ThemeEngine} from '../theme/engine';

const lifecycle = createContext<{
  close(): Promise<void>;
  registerShutdown(shutdown: () => Promise<void>): void;
  resize(width?: number, rows?: number): void;
}>();
const mounted = new Set<() => Promise<void>>();

/** Direct component mounts use the same native providers and disposal as shell sessions. */
export async function renderSessionView(
  tree: () => JSX.Element,
  options: SolidRenderOptions & {fixture?: ClientFixture} = {},
) {
  const fixture = options.fixture ?? createClientFixture();
  let close = async () => {};
  let shutdown = async () => {};
  let requestedSize: {width?: number; rows?: number} | undefined;
  const cleanups = new Set<() => void>();
  const [content, setContent] = createSignal(tree);
  const native = await renderSolid(
    () => (
      <lifecycle.Provider
        value={{
          close: () => close(),
          registerShutdown: fn => {
            shutdown = fn;
          },
          resize: (width, rows) => {
            requestedSize = {width, rows};
          },
        }}
      >
        <Show when={content()} keyed>
          {factory => factory()}
        </Show>
      </lifecycle.Provider>
    ),
    {...options, client: options.client ?? fixture.client},
  );
  if (requestedSize)
    await native.resize(
      requestedSize.width ?? native.renderer.width,
      requestedSize.rows === 0 ? 200 : (requestedSize.rows ?? native.renderer.height),
    );
  const frames = [native.frame()];
  const capture = () => {
    const frame = native.frame();
    if (frames.at(-1) !== frame) frames.push(frame);
  };
  const stopCapture = native.onFrame(capture);
  close = async () => {
    mounted.delete(close);
    for (const cleanup of cleanups) cleanup();
    cleanups.clear();
    stopCapture();
    try {
      await shutdown();
    } finally {
      await native.unmount();
    }
  };
  mounted.add(close);
  return {
    ...native,
    fixture,
    frames,
    lastFrame: native.frame,
    stdin: {write: (keys: string) => trackInput(native.press(keys))},
    unmount: close,
    onDispose(cleanup: () => void) {
      cleanups.add(cleanup);
    },
    async rerender(next: () => JSX.Element) {
      setContent(() => next);
      await native.flush();
      capture();
    },
  };
}

export async function cleanupSessionViews() {
  for (const close of [...mounted]) await close();
}

/** Native equivalent of a static non-TTY component frame, without terminal ownership. */
export async function renderToString(tree: () => JSX.Element, options: {columns?: number} = {}): Promise<string> {
  const view = await renderSessionView(
    () => (
      <Box flexDirection="column" width={options.columns ?? 80}>
        {tree()}
      </Box>
    ),
    {width: options.columns ?? 80, rows: 200},
  );
  try {
    const height = view.renderer.root.getChildren()[0]?.height ?? 0;
    return view
      .captureCharFrame()
      .split('\n')
      .slice(0, height)
      .map(line => line.trimEnd())
      .join('\n');
  } finally {
    await view.unmount();
  }
}

/** Production Solid composition with an observable shutdown handle for lifecycle assertions. */
export function SessionApp(
  props: SolidShellProps & {
    client: ClientFixture['client'];
    width?: number;
    rows?: number;
    registerShutdown?: (close: () => Promise<void>) => void;
    themeEngine?: ThemeEngine;
  },
) {
  const host = useContext(lifecycle);
  const theme = useTheme();
  const renderer = useRenderer();
  const slots = untrack(() => props.slots);
  if (props.width !== undefined || props.rows !== undefined)
    host?.resize(props.width ?? renderer.width, props.rows ?? renderer.height);
  for (const step of ['theme', 'auth', 'security']) props.client.completeOnboardingStep(step);
  return (
    <ClientProvider client={props.client}>
      <UiLanguageProvider client={props.client}>
        <ThemeProvider engine={props.themeEngine ?? theme.engine}>
          {slots ? (
            <SolidSlotShell {...props} slots={slots} />
          ) : (
            <SolidShell
              {...props}
              registerShutdown={fn => {
                host?.registerShutdown(fn);
                props.registerShutdown?.(fn);
              }}
              onExit={props.onExit ?? (() => void host?.close())}
            />
          )}
        </ThemeProvider>
      </UiLanguageProvider>
    </ClientProvider>
  );
}
