/** @jsxImportSource @opentui/solid */
import {afterEach, expect, test} from 'bun:test';
import {Show, createEffect, createRoot, createSignal} from 'solid-js';
import {renderSolid} from '../testing/render-solid';
import {createClientFixture} from '../../core/testing/client-fixture';
import {ThemeEngine, ansiCacheSize, fgHex} from '../../theme/theme';
import {buildKeymap} from '../../core/hooks/keymap/keymap';
import {keymapStore} from '../../core/hooks/keymap/store';
import {ClientProvider, useClient, useClientEvents, useStatus} from './client';
import {ThemePreviewScope, themeView, useTheme} from './theme';
import {createOverlayRouter, useOverlay} from './overlay';
import {createKeybindings, useBindingLabel, useChordPending} from './keymap';
import {InputScope} from './input-scope';

afterEach(() => keymapStore.reset());

test('SDK event signals update shared status and dispose every observer', async () => {
  const {client} = createClientFixture();
  let notifications = 0;
  let statusReads = 0;
  const originalStatus = client.status.bind(client);
  client.status = scoped => {
    statusReads++;
    return originalStatus(scoped);
  };
  function Probe() {
    const current = useClient();
    const status = useStatus();
    useClientEvents({reactive: () => notifications++});
    expect(current).toBe(client);
    return <text>{status().phase}</text>;
  }
  const view = await renderSolid(() => (
    <ClientProvider client={client}>
      <Probe />
    </ClientProvider>
  ));
  expect(view.frame()).toBe('idle');
  client.emitReactiveEvent('thinking');
  await view.flush();
  expect(view.frame()).toBe('thinking');
  expect(notifications).toBe(1);
  await view.unmount();
  const before = statusReads;
  client.emitReactiveEvent('done');
  expect(statusReads).toBe(before);
  expect(notifications).toBe(1);
});

test('preview updates only its subtree and preserves the committed theme until selection', async () => {
  const engine = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
  let outsideUpdates = 0;
  let engineNotifications = 0;
  const stop = engine.subscribe(() => engineNotifications++);
  const [highlight, setHighlight] = createSignal('github-light');
  function Probe(props: {outside?: boolean}) {
    const theme = useTheme();
    createEffect(() => {
      theme.manifest;
      if (props.outside) outsideUpdates++;
    });
    return (
      <text>
        {theme.manifest.id}:{theme.tokens.background}
      </text>
    );
  }
  const view = await renderSolid(
    () => (
      <box flexDirection="column">
        <Probe outside />
        <ThemePreviewScope themeId={highlight()}>
          <Probe />
        </ThemePreviewScope>
      </box>
    ),
    {themeEngine: engine},
  );
  try {
    await engine.setTheme('github-dark');
    engineNotifications = 0;
    await view.flush();
    expect(view.frame()).toContain('github-dark:#0d1117');
    expect(view.frame()).toContain('github-light:#ffffff');
    const before = outsideUpdates;
    setHighlight('github-dark-dimmed');
    await view.flush();
    expect(view.frame()).toContain(`github-dark-dimmed:${engine.getTheme('github-dark-dimmed')!.dark.background}`);
    expect(outsideUpdates).toBe(before);
    expect(engineNotifications).toBe(0);
    expect(engine.isPreviewing()).toBe(false);
    expect(engine.getActiveThemeManifest().id).toBe('github-dark');
    await engine.setTheme('github-light');
    await view.flush();
    expect(outsideUpdates).toBe(before + 1);
    expect(view.frame()).toContain('github-light:#ffffff');
    const manifest = engine.getTheme('github-dark')!;
    const cached = themeView(engine, manifest, 'dark');
    expect(cached).toBe(themeView(engine, manifest, 'dark'));
    expect(themeView(engine, manifest, 'light')).not.toBe(cached);
    expect(cached.tokens.background).toBe(manifest.dark.background);
  } finally {
    stop();
    await view.unmount();
  }
});

test('overlay stack restores state, clears on open, and cancels owned tasks on disposal', () => {
  createRoot(dispose => {
    const overlays = createOverlayRouter();
    const controller = new AbortController();
    overlays.tasks.set(controller, Promise.resolve());
    overlays.open('first', 'one');
    overlays.setFullScreen('first', true);
    overlays.push('child', 'two');
    overlays.replace('replacement', 'three');
    overlays.close();
    expect(overlays.active).toEqual({id: 'first', content: 'one', fullScreen: true});
    overlays.push('discarded', 'four');
    overlays.open('fresh', 'five');
    overlays.close();
    expect(overlays.active).toBeNull();
    dispose();
    expect(controller.signal.aborted).toBe(true);
    expect(overlays.tasks.size).toBe(0);
  });
});

test('native keys honor remaps, chord pending, overlay reset and reactive input scopes', async () => {
  keymapStore.set(
    buildKeymap(
      JSON.stringify({bindings: [{context: 'Chat', bindings: {'ctrl+x ctrl+k': 'chat:submit', enter: null}}]}),
    ),
  );
  const [enabled, setEnabled] = createSignal(true);
  let submitted = 0;
  let open: () => void = () => {};
  function Binding() {
    const label = useBindingLabel('Chat', 'chat:submit');
    createKeybindings({
      Chat: {
        'chat:submit': () => {
          submitted++;
        },
      },
    });
    return <text>{label()}</text>;
  }
  function Probe() {
    const pending = useChordPending();
    const overlays = useOverlay();
    open = () => overlays.open('dialog', () => <text>dialog</text>);
    return (
      <box flexDirection="column">
        <InputScope active={enabled()}>
          <Binding />
        </InputScope>
        <text>pending={pending()}</text>
      </box>
    );
  }
  const view = await renderSolid(() => <Probe />);
  try {
    expect(view.frame()).toContain('ctrl+x ctrl+k');
    await view.press('\r');
    expect(submitted).toBe(0);
    await view.press('\x18');
    expect(view.frame()).toContain('pending=ctrl+x');
    await view.press('\x0b');
    expect(submitted).toBe(1);
    expect(view.frame()).not.toContain('pending=ctrl+x');
    await view.press('\x18');
    open();
    await view.flush();
    expect(view.frame()).not.toContain('pending=ctrl+x');
    await view.press('\x0b');
    expect(submitted).toBe(1);
    setEnabled(false);
    await view.press('\x18');
    await view.press('\x0b');
    expect(submitted).toBe(1);
    keymapStore.reset();
    setEnabled(true);
    await view.press('\r');
    expect(submitted).toBe(2);
    expect(view.frame()).toContain('enter');
  } finally {
    await view.unmount();
  }
});

test('closing a lazily mounted overlay disposes its keybindings', async () => {
  let chosen = 0;
  let close: () => void = () => {};
  let open: () => void = () => {};
  function Dialog() {
    createKeybindings({
      Select: {
        'select:accept': () => {
          chosen++;
        },
      },
    });
    return <text>dialog</text>;
  }
  function Probe() {
    const overlays = useOverlay();
    close = () => overlays.close();
    open = () => overlays.open('dialog', () => <Dialog />);
    return (
      <Show when={overlays.active} keyed>
        {entry => (typeof entry.content === 'function' ? entry.content() : entry.content)}
      </Show>
    );
  }
  const view = await renderSolid(() => <Probe />);
  try {
    open();
    await view.flush();
    await view.press('\r');
    expect(chosen).toBe(1);
    close();
    await view.flush();
    await view.press('\r');
    expect(chosen).toBe(1);
  } finally {
    await view.unmount();
  }
});

test('ANSI escape codes are cached per capability and colour', () => {
  const before = ansiCacheSize();
  const first = fgHex('#0a0b0c', '256');
  expect(ansiCacheSize()).toBe(before + 1);
  expect(fgHex('#0a0b0c', '256')).toBe(first);
  expect(ansiCacheSize()).toBe(before + 1);
});
