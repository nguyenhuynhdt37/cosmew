/** @jsxImportSource @opentui/solid */
import {describe, expect, test} from 'bun:test';
import {createSignal} from 'solid-js';
import type {DisplayMode} from '@cosmew/sdk';
import {dialogFixture, selection} from '../testing/dialog-fixture';
import type {TranscriptItem} from '../features/transcript/model';
import {DisplayModeProvider, useDisplayMode} from '../contexts/display-mode';
import {useTheme} from '../contexts/theme';
import {SolidApp} from './app';
import {renderSolid} from '../testing/render-solid';
import {waitForFrame} from '../testing/wait';
import {FullscreenContextHeader, type ContextHeaderAction} from './views/context-header';
import {computeInlineFooterHeight, isTranscriptItemSettled} from './hooks/inline-scrollback-math';
import {useInlineScrollback} from './hooks/use-inline-scrollback';
import {Box, Text} from '../ui/primitives/primitives';

describe('computeInlineFooterHeight', () => {
  test('stays strictly within terminal bounds across 40x15, 80x24, and 120x40 states', () => {
    const sizes = [15, 24, 40];
    for (const terminalRows of sizes) {
      const idle = computeInlineFooterHeight({
        terminalRows,
        ready: true,
        hasInContextOverlay: false,
        liveItemCount: 0,
        working: false,
        composerVisualRows: 1,
        composerMaxRows: terminalRows < 16 ? 1 : 6,
        autocompleteItems: 0,
        hasShortcuts: false,
        hasSearch: false,
        hasPlan: false,
        planSteps: 0,
        queuedCount: 0,
        bannerRows: 0,
        noticeRows: 0,
      });
      expect(idle).toBeGreaterThanOrEqual(5);
      expect(idle).toBeLessThanOrEqual(terminalRows - 1);

      const streaming = computeInlineFooterHeight({
        terminalRows,
        ready: true,
        hasInContextOverlay: false,
        liveItemCount: 1,
        working: true,
        composerVisualRows: 3,
        composerMaxRows: terminalRows < 16 ? 1 : 6,
        autocompleteItems: 0,
        hasShortcuts: false,
        hasSearch: false,
        hasPlan: true,
        planSteps: 4,
        queuedCount: 1,
        bannerRows: 1,
        noticeRows: 1,
      });
      expect(streaming).toBeGreaterThan(idle);
      expect(streaming).toBeLessThanOrEqual(terminalRows - 1);

      const overlay = computeInlineFooterHeight({
        terminalRows,
        ready: true,
        hasInContextOverlay: true,
        overlayId: 'permission:1',
        liveItemCount: 1,
        working: true,
        composerVisualRows: 1,
        composerMaxRows: 6,
        autocompleteItems: 0,
        hasShortcuts: false,
        hasSearch: false,
        hasPlan: false,
        planSteps: 0,
        queuedCount: 0,
        bannerRows: 0,
        noticeRows: 0,
      });
      expect(overlay).toBeGreaterThanOrEqual(11);
      expect(overlay).toBeLessThanOrEqual(terminalRows - 1);

      const notReady = computeInlineFooterHeight({
        terminalRows,
        ready: false,
        hasInContextOverlay: false,
        liveItemCount: 0,
        working: false,
        composerVisualRows: 1,
        composerMaxRows: 6,
        autocompleteItems: 0,
        hasShortcuts: false,
        hasSearch: false,
        hasPlan: false,
        planSteps: 0,
        queuedCount: 0,
        bannerRows: 0,
        noticeRows: 0,
      });
      expect(notReady).toBeGreaterThanOrEqual(10);
      expect(notReady).toBeLessThanOrEqual(terminalRows - 1);

      const withBtw = computeInlineFooterHeight({
        terminalRows,
        ready: true,
        hasInContextOverlay: false,
        liveItemCount: 0,
        working: true,
        composerVisualRows: 1,
        composerMaxRows: terminalRows < 16 ? 1 : 6,
        autocompleteItems: 0,
        hasShortcuts: false,
        hasSearch: false,
        hasPlan: false,
        planSteps: 0,
        queuedCount: 0,
        bannerRows: 0,
        noticeRows: 0,
        sideQuestionRows: 6,
      });
      expect(withBtw).toBeGreaterThan(idle);
      expect(withBtw).toBeLessThanOrEqual(terminalRows - 1);
    }
  });
});

describe('useInlineScrollback', () => {
  test('commits welcome and settled turns exactly once and keeps streaming turns live', async () => {
    const committed: string[] = [];
    const fixture = dialogFixture();
    const [items, setItems] = createSignal<TranscriptItem[]>([
      {id: 'u1', role: 'user', content: 'Hello'},
      {id: 'a1', role: 'assistant', content: 'Streaming...', streaming: true},
    ]);
    let controller!: ReturnType<typeof useDisplayMode>;
    let scrollback!: ReturnType<typeof useInlineScrollback>;

    function Harness() {
      const theme = useTheme();
      controller = useDisplayMode();
      scrollback = useInlineScrollback({
        items,
        ready: () => true,
        theme,
        status: () => fixture.client.status(),
        heroMetadata: () => undefined,
        verbose: () => false,
        showTurnDuration: () => true,
        model: () => 'sample-model',
        columns: () => 80,
        terminalRows: () => 24,
        onCommitTestItem: (kind, id) => committed.push(`${kind}:${id}`),
      });
      return (
        <Box flexDirection="column">
          <Text>{`live:${scrollback
            .liveItems()
            .map(i => i.id)
            .join(',')}`}</Text>
          <Text>{`mode:${controller.displayMode()}:${controller.surfaceMode()}`}</Text>
        </Box>
      );
    }

    const view = await renderSolid(
      () => (
        <DisplayModeProvider initialMode="inline" nativeSplitSupported={false}>
          <Harness />
        </DisplayModeProvider>
      ),
      {client: fixture.client, width: 80, rows: 12},
    );
    try {
      expect(isTranscriptItemSettled({id: 'a1', role: 'assistant', content: 'x', streaming: true})).toBe(false);
      expect(isTranscriptItemSettled({id: 'c1', role: 'user', content: '/usage', commandPending: true})).toBe(false);
      expect(isTranscriptItemSettled({id: 'u1', role: 'user', content: 'Hello'})).toBe(true);

      expect(committed).toEqual(['welcome:welcome', 'item:u1']);
      expect(view.frame()).toContain('live:a1');
      expect(view.frame()).toContain('mode:inline:split-footer');

      // Settling a1 commits it once and empties liveItems.
      setItems([
        {id: 'u1', role: 'user', content: 'Hello'},
        {id: 'a1', role: 'assistant', content: 'Final answer', streaming: false},
      ]);
      await view.flush();
      expect(committed).toEqual(['welcome:welcome', 'item:u1', 'item:a1']);
      expect(view.frame()).toContain('live:');

      // Temporary fullscreen for a Studio switches surfaceMode without losing committed tracking.
      controller.setTemporaryFullscreen(true);
      await view.flush();
      expect(view.frame()).toContain('mode:inline:alternate-screen');
      controller.setTemporaryFullscreen(false);
      await view.flush();
      expect(view.frame()).toContain('mode:inline:split-footer');
      expect(committed).toEqual(['welcome:welcome', 'item:u1', 'item:a1']);

      // Switching Fullscreen -> Inline replays cleanly.
      controller.setDisplayMode('fullscreen');
      await view.flush();
      expect(view.frame()).toContain('mode:fullscreen:alternate-screen');
      controller.setDisplayMode('inline');
      await view.flush();
      await Promise.resolve();
      await view.flush();
      expect(committed).toEqual(['welcome:welcome', 'item:u1', 'item:a1', 'welcome:welcome', 'item:u1', 'item:a1']);
    } finally {
      await view.unmount();
    }
  });
});

describe('FullscreenContextHeader', () => {
  test('renders 1-row context strip with clickable sessions, diff, tasks, and view actions', async () => {
    const actions: ContextHeaderAction[] = [];
    const view = await renderSolid(
      () => (
        <FullscreenContextHeader
          workspace="/repo/cosmew"
          sessionTitle="Refactor parser"
          diffFiles={3}
          diffAdditions={42}
          diffDeletions={9}
          diffOpen={false}
          runningTasks={2}
          displayMode="fullscreen"
          width={100}
          onAction={action => actions.push(action)}
        />
      ),
      {width: 100, rows: 3},
    );
    try {
      const line = view.frame().split('\n')[0]!;
      expect(line).toContain('Cosmew · cosmew · Refactor parser');
      expect(line).toContain('Δ 3 files +42 -9');
      expect(line).toContain('2 tasks');
      expect(line).toContain('Fullscreen');
      expect(Bun.stringWidth(line)).toBeLessThanOrEqual(100);

      const clickNeedle = async (needle: string) => {
        const col = Bun.stringWidth(line.slice(0, line.indexOf(needle)));
        await view.mockMouse.click(col + 1, 0);
        await view.flush();
      };
      await clickNeedle('Refactor parser');
      await clickNeedle('Δ 3 files');
      await clickNeedle('2 tasks');
      await clickNeedle('Fullscreen');
      expect(actions).toEqual(['sessions', 'diff', 'tasks', 'view']);
    } finally {
      await view.unmount();
    }
  });

  test('shows the per-kind task split when wide and it adds up, otherwise the plain count', async () => {
    const render = async (width: number, breakdown: {agents: number; shells: number; servers: number}) => {
      const view = await renderSolid(
        () => (
          <FullscreenContextHeader
            workspace="/repo/cosmew"
            diffFiles={0}
            diffAdditions={0}
            diffDeletions={0}
            diffOpen={false}
            runningTasks={3}
            taskBreakdown={breakdown}
            displayMode="fullscreen"
            width={width}
            onAction={() => {}}
          />
        ),
        {width, rows: 3},
      );
      const line = view.frame().split('\n')[0]!;
      await view.unmount();
      return line;
    };
    expect(await render(120, {agents: 1, shells: 1, servers: 1})).toContain('1 agent · 1 shell · 1 dev server');
    expect(await render(80, {agents: 1, shells: 1, servers: 1})).toContain('3 tasks');
    // A split that does not add up to the running count (legacy shells) falls back to the count.
    expect(await render(120, {agents: 1, shells: 0, servers: 0})).toContain('3 tasks');
  });

  test('stays single-line and bounded at 40 columns', async () => {
    const view = await renderSolid(
      () => (
        <FullscreenContextHeader
          workspace="/very/long/path/workspace-name"
          sessionTitle="Very long session title that must truncate safely"
          diffFiles={2}
          diffAdditions={10}
          diffDeletions={3}
          diffOpen={false}
          runningTasks={0}
          displayMode="fullscreen"
          width={40}
        />
      ),
      {width: 40, rows: 3},
    );
    try {
      const lines = view.frame().trimEnd().split('\n');
      expect(lines.length).toBe(1);
      expect(Bun.stringWidth(lines[0]!)).toBeLessThanOrEqual(40);
      expect(lines[0]).toContain('Δ 2');
    } finally {
      await view.unmount();
    }
  });
});

describe('Shell /view, /inline, /fullscreen and Alt+V switching', () => {
  test('switches between Fullscreen and Inline, persists preference, and reports surface changes', async () => {
    const surfaces: string[] = [];
    const fixture = dialogFixture({
      validateAccount: async () => ({models: 1, validation: 'fixture'}),
      startSession: () => ({id: 'view-session', selection, messages: []}),
    });
    fixture.client.trustWorkspace();
    fixture.client.setToolsEnabled(true);
    const {ThemeEngine} = await import('../theme/engine');
    const themeEngine = new ThemeEngine({env: {NO_COLOR: '1'}, systemDarkPreference: true});
    await themeEngine.initialize();

    const view = await renderSolid(
      () => (
        <SolidApp
          client={fixture.client}
          themeEngine={themeEngine}
          displayMode="fullscreen"
          onSurfaceChange={surface => surfaces.push(surface)}
        />
      ),
      {client: fixture.client, themeEngine, width: 120, rows: 36},
    );
    try {
      await waitForFrame({lastFrame: view.frame}, frame => frame.includes('┃ ❯'));
      expect(fixture.client.userPreferences().displayMode).toBe<DisplayMode>('fullscreen');

      // Switch to Inline via /inline command (settled command commits to scrollback, live footer shows inline chip)
      await view.press('/inline\r');
      await waitForFrame({lastFrame: view.frame}, frame => /\binline\b/.test(frame));
      expect(fixture.client.userPreferences().displayMode).toBe<DisplayMode>('inline');
      expect(surfaces.at(-1)).toBe('split-footer');

      // Switch back to Fullscreen via Alt+V
      await view.press('\x1bv');
      await waitForFrame({lastFrame: view.frame}, frame => frame.includes('Switched to Fullscreen workspace'));
      expect(fixture.client.userPreferences().displayMode).toBe<DisplayMode>('fullscreen');
      expect(surfaces.at(-1)).toBe('alternate-screen');

      // /view status reports current mode
      await view.press('/view status\r');
      await waitForFrame({lastFrame: view.frame}, frame => frame.includes('Display mode: Fullscreen'));
    } finally {
      await view.unmount();
    }
  });
});
