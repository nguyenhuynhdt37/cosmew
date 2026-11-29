/** @jsxImportSource @opentui/solid */
import {expect, test, spyOn} from 'bun:test';
import {createSignal} from 'solid-js';
import {createClientFixture} from '../../../solid/testing';
import {ThemeEngine} from '../../../theme/theme';
import {COSMEW_MASCOT_FRAMES, COSMEW_MASCOT_FRAME_MS} from '../../../theme/cosmew-mascot';
import {renderSolid} from '../../testing/render-solid';
import {Box, Text} from '../../ui';
import {Header, useHeader} from '../header';
import {Welcome, useWelcome, welcomePath} from '../welcome';
import {ContextMeter, contextPercent, useContextMeter} from '../context-meter';
import {SandboxBanner, SessionModeBanner, useStatusLine} from '.';

test('compact chrome hooks track SDK status, draft, workspace gating, and sanitise terminal controls', async () => {
  const {client} = createClientFixture();
  let gitReads = 0;
  client.getWorkspaceDiff = () => {
    gitReads++;
    throw Error('Git unavailable');
  };
  const [draft, setDraft] = createSignal('draft');
  const [width, setWidth] = createSignal(24);
  const [workspace, setWorkspace] = createSignal(false);
  let data!: ReturnType<typeof useStatusLine>;
  let context!: ReturnType<typeof useContextMeter>;
  const engine = new ThemeEngine({env: {NO_COLOR: '1'}});
  await engine.updateAnimation({reducedMotion: true});
  const view = await renderSolid(
    () => {
      const header = useHeader(),
        welcome = useWelcome();
      data = useStatusLine(draft, workspace);
      context = useContextMeter(draft);
      return (
        <Box flexDirection="column">
          <Header status={header()} version="test" width={width()} preview />
          <Welcome status={welcome()} width={width()} />
          <ContextMeter context={context()} width={width()} />
          <Text>{data().status.phase}</Text>
        </Box>
      );
    },
    {client, width: 80, themeEngine: engine},
  );
  try {
    expect(view.frame()).toContain('COSMEW');
    expect(view.frame()).toContain('▀█▀');
    expect(view.frame()).toContain('test');
    expect(view.frame()).toContain('preview');
    expect(view.frame()).toContain('Cosmew v');
    expect(view.frame()).not.toContain('\x1b');
    expect(gitReads).toBe(0);
    client.setToolsEnabled(true);
    await view.flush();
    expect(gitReads).toBe(0);
    setWorkspace(true);
    await view.flush();
    expect(gitReads).toBeGreaterThan(0);
    expect(data().branch).toBeUndefined();
    const before = context();
    setDraft('a much longer draft '.repeat(500));
    await view.flush();
    expect(context().estimateTokens).toBeGreaterThan(before.estimateTokens);
    setWidth(60);
    client.emitReactiveEvent('thinking');
    await view.flush();
    expect(view.frame()).toContain('thinking');
    expect(view.frame()).toContain('█▄   ▄█');
    const reads = gitReads;
    await view.unmount();
    client.emitReactiveEvent('done');
    expect(gitReads).toBe(reads);
  } finally {
    await view.unmount();
  }
});

test('context clamps invalid input and switches unknown, automatic, and manual compaction text live', async () => {
  expect(contextPercent(-10)).toBe(0);
  expect(contextPercent(110)).toBe(100);
  expect(contextPercent(NaN)).toBeNull();
  expect(contextPercent(Infinity)).toBeNull();
  const base = createClientFixture().client.context();
  const [context, setContext] = createSignal({
    ...base,
    estimateTokens: 850,
    limitTokens: 1000 as number | null,
    estimatedPercent: 85 as number | null,
  });
  const view = await renderSolid(() => <ContextMeter context={context()} />, {width: 120});
  try {
    expect(view.frame()).toContain('Near automatic compaction');
    expect(view.frame()).toContain('~850');
    setContext(c => ({...c, limitTokens: null, estimatedPercent: null}));
    await view.flush();
    expect(view.frame()).toContain('window unknown');
    setContext(c => ({...c, estimatedPercent: 90, autoCompact: false}));
    await view.flush();
    expect(view.frame()).toContain('/compact available');
    expect(view.frame()).not.toContain('Near automatic compaction');
  } finally {
    await view.unmount();
  }
});

test('header and welcome return to the resting mascot live and clean animation timers on reduced motion/unmount', async () => {
  const client = createClientFixture().client;
  const engine = new ThemeEngine({env: {NO_COLOR: '1'}});
  await engine.updateAnimation({enabled: true, reducedMotion: false});
  const intervals = spyOn(globalThis, 'setInterval');
  const clears = spyOn(globalThis, 'clearInterval');
  const view = await renderSolid(
    () => (
      <Box flexDirection="column">
        <Welcome status={client.status()} width={80} />
        <Header status={client.status()} version="test" width={80} />
      </Box>
    ),
    {width: 80, themeEngine: engine},
  );
  try {
    expect(intervals.mock.calls.filter(call => call[1] === COSMEW_MASCOT_FRAME_MS)).toHaveLength(2);
    await Bun.sleep(COSMEW_MASCOT_FRAME_MS + 20);
    await view.flush();
    expect(view.frame()).toContain(COSMEW_MASCOT_FRAMES[1][2]);
    const before = clears.mock.calls.length;
    await engine.updateAnimation({reducedMotion: true});
    await view.flush();
    expect(clears.mock.calls.length - before).toBe(2);
    expect(view.frame().split(COSMEW_MASCOT_FRAMES[0][2]).length).toBe(3);
    expect(view.frame()).not.toContain(COSMEW_MASCOT_FRAMES[1][2]);
    const count = intervals.mock.calls.length;
    await Bun.sleep(COSMEW_MASCOT_FRAME_MS + 20);
    await view.flush();
    expect(intervals.mock.calls.length).toBe(count);
    expect(view.frame().split(COSMEW_MASCOT_FRAMES[0][2]).length).toBe(3);
    await engine.updateAnimation({reducedMotion: false});
    await view.flush();
    const active = clears.mock.calls.length;
    await view.unmount();
    expect(clears.mock.calls.length - active).toBe(2);
  } finally {
    await view.unmount();
    intervals.mockRestore();
    clears.mockRestore();
  }
});

test('header reactive-effects switch forces ready and respects an explicit state label', async () => {
  const status = {...createClientFixture().client.status(), phase: 'thinking' as const};
  const [label, setLabel] = createSignal<string>();
  const view = await renderSolid(
    () => <Header status={status} version="" width={80} reactiveEffectsEnabled={false} stateLabel={label()} />,
    {width: 80},
  );
  try {
    expect(view.frame()).toContain('ready');
    expect(view.frame()).not.toContain('thinking');
    setLabel('custom\nstate');
    await view.flush();
    expect(view.frame()).toContain('custom state');
  } finally {
    await view.unmount();
  }
});

test('wide workspace names retain a bounded final directory', () => {
  expect(welcomePath('/a/日本語', 20)).toBe('/a/日本語');
  for (const width of [0, 1, 2, 3, 4, 8])
    expect(Bun.stringWidth(welcomePath('/a/very-long/日本語', width))).toBeLessThanOrEqual(width);
  expect(welcomePath('/a/very-long/project', 12)).toBe('/…/project');
  expect(welcomePath('/a/\x1b[31mproject', 40)).not.toContain('\x1b');
});

test('sandbox and analysis mode banners update independently', async () => {
  const [count, setCount] = createSignal(0),
    [enabled, setEnabled] = createSignal(true),
    [mode, setMode] = createSignal<'chat' | 'plan' | 'review'>('chat');
  const view = await renderSolid(
    () => (
      <Box flexDirection="column">
        <Text>frame</Text>
        <SandboxBanner enabled={enabled()} count={count()} />
        <SessionModeBanner mode={mode()} width={80} />
      </Box>
    ),
    {width: 80},
  );
  try {
    expect(view.frame()).toBe('frame');
    setCount(2);
    await view.flush();
    expect(view.frame()).toContain('⧈ Sandbox blocked 2 operations');
    setCount(1);
    setMode('review');
    await view.flush();
    expect(view.frame()).toContain('blocked 1 operation');
    expect(view.frame()).toContain('Review · read-only · /chat to implement');
    setEnabled(false);
    setMode('plan');
    await view.flush();
    expect(view.frame()).not.toContain('Sandbox');
    expect(view.frame()).toContain('Plan · read-only');
    setMode('chat');
    await view.flush();
    expect(view.frame()).toBe('frame');
  } finally {
    await view.unmount();
  }
});

test('chrome retains semantic theme colours for mascot, modes, warnings and failures', async () => {
  const {ComposerFooter} = await import('.');
  const {Notices} = await import('../notices');
  const engine = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
  await engine.updateAnimation({reducedMotion: true});
  const client = createClientFixture().client;
  const view = await renderSolid(
    () => (
      <Box flexDirection="column">
        <Header status={client.status()} version="test" width={120} />
        <Welcome status={client.status()} width={120} />
        <ComposerFooter mode="acceptEdits" width={120} />
        <ComposerFooter mode="plan" width={120} />
        <ComposerFooter mode="bypassPermissions" width={120} />
        <Notices
          notices={[
            {id: 'w', text: 'Warning: changed'},
            {id: 'f', text: 'failed', kind: 'event', ok: false},
            {id: 's', text: 'completed', kind: 'event', ok: true},
          ]}
          width={120}
        />
        <ContextMeter context={{...client.context(), estimatedPercent: 90}} width={120} />
      </Box>
    ),
    {width: 120, themeEngine: engine},
  );
  try {
    const tokens = engine.getActiveTokens();
    const spans = view.captureSpans().lines.flatMap(line => line.spans);
    const rgb = (hex: string): [number, number, number, number] => [
      parseInt(hex.slice(1, 3), 16),
      parseInt(hex.slice(3, 5), 16),
      parseInt(hex.slice(5, 7), 16),
      255,
    ];
    const colored = (text: string, color: string) =>
      expect(
        spans.some(span => span.text.includes(text) && JSON.stringify(span.fg.toInts()) === JSON.stringify(rgb(color))),
      ).toBe(true);
    colored('█▄   ▄█', tokens.accent);
    colored('COSMEW', tokens.accent);
    colored('accept edits on', tokens.warning);
    colored('plan mode on', '#8abeb7');
    colored('bypass permissions on', tokens.error);
    colored('Warning:', tokens.warning);
    colored('Context ~', tokens.error);
    expect(spans.filter(span => span.text === '⏺ ').map(span => span.fg.toInts())).toEqual([
      rgb(tokens.error),
      rgb(tokens.success),
    ]);
  } finally {
    await view.unmount();
  }
});
