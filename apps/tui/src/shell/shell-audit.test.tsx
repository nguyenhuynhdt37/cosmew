/** @jsxImportSource @opentui/solid */
import {afterEach, describe, expect, spyOn, test} from 'bun:test';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable, Writable} from 'node:stream';
import type {GoalEvent, GoalView, ModelEvent, ScheduledJobEvent, WorkspaceDiffReport} from '@cosmew/contracts';
import {
  CosmewIpcHost,
  RemoteCosmewClient,
  type BackendExitedEvent,
  type RemoteBackendMessage,
  type RemoteClientMessage,
} from '@cosmew/sdk';
import {render} from '@opentui/solid';
import {createTestRenderer} from '@opentui/core/testing';
import {createEffect, createSignal} from 'solid-js';
import {KeyRouter} from '../keymap/router';
import {KeymapStore, keymapStore} from '../keymap/store';
import {cosmewKeybindingsPath, keybindingsLogPath, keybindingsPath, watchKeybindings} from '../keymap/user-config';
import {defaultKeymap} from '../keymap/keymap';
import type {CommandChoice} from './commands/main';
import {dialogFixture, provider, selection} from '../testing/dialog-fixture';
import {OverlayProvider, useOverlay} from '../contexts/overlay';
import {createExternalEditor, splitEditorCommand} from '../platform/editor';
import {useNotices} from '../ui/feedback/notices';
import {useTranscript} from '../features/transcript/use-transcript';
import {SolidShell} from './shell';
import {redactBackendDraft, runSolidTui} from '../platform/solid-runtime';
import {renderSolid} from '../testing/render-solid';
import {ENTER, ESC, openSolid} from '../testing/solid-session';
import {settle, waitForFrame} from '../testing/wait';
import {closedResult, dismissalResult} from './commands/result-lines';
import {Text} from '../ui/primitives/primitives';
import {useDialogRows} from '../ui/dialog/dialog-layout';
import {CommandChoiceDialog} from './dialogs/command-choice-dialog';
import {ShellOverlayLayer} from './views/shell-overlay-layer';
import {useShellCommands} from './hooks/use-shell-commands';
import {useShellTelemetry} from './hooks/use-shell-telemetry';

const PNG_1X1_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aV0sAAAAASUVORK5CYII=';

const DIFF_REPORT: WorkspaceDiffReport = {
  workspace: '/fixture',
  gitAvailable: true,
  state: 'ready',
  base: 'uncommitted',
  capabilities: {session: {available: true}, uncommitted: {available: true}, branch: {available: true}},
  totalAdditions: 1,
  totalDeletions: 0,
  files: [
    {
      path: 'changed.ts',
      status: 'modified',
      layer: 'unstaged',
      additions: 1,
      deletions: 0,
      lines: [{type: 'add', oldLine: null, newLine: 1, content: 'export const ok = true;'}],
    },
  ],
};

function makeGoal(overrides: Partial<GoalView> = {}): GoalView {
  const now = new Date().toISOString();
  return {
    id: 'goal-1',
    sessionId: '22222222-2222-4222-8222-222222222222',
    objective: 'Keep working cleanly',
    status: 'active',
    turnsCompleted: 0,
    maxTurns: 10,
    maxDurationMs: 600_000,
    startedAt: now,
    updatedAt: now,
    elapsedMs: 0,
    spentCostUSD: 0,
    stagnationCount: 0,
    ...overrides,
  };
}

function makeTempDir(prefix = 'cosmew-shell-audit-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const tempDirs: string[] = [];

afterEach(() => {
  keymapStore.reset();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, {recursive: true, force: true});
  }
});

describe('1. Overlay dismissals preserve multi-step wizard navigation', () => {
  test('Escape steps back inside /login before closing the wizard on the root step', async () => {
    const {client} = dialogFixture({
      listIntegrations: () => [{provider, notice: '', methods: [{id: 'api-key', name: 'API key', description: 'Key'}]}],
    });
    const ui = await openSolid(client, {width: 100, rows: 32});
    try {
      await ui.executeSlashCommand('/login');
      expect(ui.frame()).toContain('Sample API');
      await ui.press(ENTER);
      expect(ui.frame()).toContain('API key');
      await ui.press(ENTER);
      expect(ui.frame()).toContain('API key (OS keyring)');
      expect(ui.frame()).toContain('Esc back');

      // Step back from secret input -> never collapses whole dialog
      await ui.press(ESC);
      expect(ui.frame()).toContain('Sample API');
      expect(ui.frame()).not.toMatch(/shift\+tab (permissions|mode)/i);

      // Step back to provider list or close on root
      if (ui.frame().includes('API key')) {
        await ui.press(ESC);
        expect(ui.frame()).toContain('Sample API');
      }

      // Root Escape closes the overlay back to prompt
      await ui.press(ESC);
      expect(ui.frame()).toMatch(/shift\+tab (permissions|mode)/i);
    } finally {
      await ui.close();
    }
  });

  test('Escape steps back from /mcp add review step to paste step, server list, and then closes', async () => {
    const snapshot = {
      supported: true,
      configPath: '/fixture/mcp.json',
      problems: [],
      servers: [
        {
          name: 'remote',
          transport: 'http' as const,
          source: 'manual' as const,
          enabled: true,
          connection: 'stopped' as const,
          auth: {state: 'needs-login' as const},
          installation: {state: 'not-applicable' as const},
          toolCount: 0,
          tools: [],
          diagnostic: 'Not connected',
        },
      ],
    };
    const config = {transport: 'stdio' as const, command: 'npx', args: ['-y', '@example/peekaboo']};
    const {client} = dialogFixture({
      mcpManagerSnapshot: async () => snapshot,
      manageMcp: async action => {
        if (action.type === 'import-scan') return {snapshot, importSources: []};
        if (action.type === 'parse')
          return {snapshot, candidates: [{name: 'peekaboo', config, needsValue: [], secretKeys: []}]};
        return {snapshot};
      },
    });
    const ui = await openSolid(client, {width: 100, rows: 34});
    try {
      await ui.executeSlashCommand('/mcp add');
      await ui.waitFor('Paste MCP setup');
      await ui.type('npx -y @example/peekaboo');
      await ui.press(ENTER);
      await ui.waitFor('npx -y @example/peekaboo');

      // Step back to Paste setup without closing /mcp
      ui.discardCapturedFrames();
      await ui.press(ESC);
      await ui.waitFor('Paste MCP setup');
      expect(ui.frame()).not.toContain('shift+tab permissions');

      // Escape with non-empty pasted setup prompts to confirm discard, and Cancel returns to Paste setup
      ui.discardCapturedFrames();
      await ui.press(ESC);
      await ui.waitFor('Discard pasted setup?');
      expect(ui.frame()).not.toContain('shift+tab permissions');
      ui.discardCapturedFrames();
      await ui.press(ESC);
      await ui.waitFor('Paste MCP setup');

      // Discard pasted setup returns to Installed server list cleanly, then Escape closes MCP Studio
      ui.discardCapturedFrames();
      await ui.press(ESC);
      await ui.waitFor('Discard pasted setup?');
      await ui.press('\x1b[C'); // move focus to Discard
      ui.discardCapturedFrames();
      await ui.press(ENTER);
      await ui.waitFor('remote');
      ui.discardCapturedFrames();
      await ui.press(ESC);
      await ui.waitFor('shift+tab permissions');

      // Re-open /mcp server list -> Enter on needs-login routes directly to Auth -> Esc steps back to list -> second Esc closes
      ui.discardCapturedFrames();
      await ui.executeSlashCommand('/mcp');
      await ui.waitFor('remote');
      ui.discardCapturedFrames();
      await ui.press(ENTER);
      await ui.waitFor('esc back');
      expect(ui.frame()).not.toContain('shift+tab permissions');

      ui.discardCapturedFrames();
      await ui.press(ESC);
      await ui.waitFor('Search MCP servers…');
      expect(ui.frame()).not.toContain('shift+tab permissions');

      ui.discardCapturedFrames();
      await ui.press(ESC);
      await ui.waitFor('shift+tab permissions');
    } finally {
      await ui.close();
    }
  });

  test('Escape steps back from /hooks event inspector to the hooks list before closing', async () => {
    const {client} = dialogFixture({
      hooks: () => ({
        supported: true,
        enabled: true,
        hooks: [
          {
            scope: 'user',
            event: 'PreToolUse',
            matcher: 'Bash',
            command: 'echo check',
            timeoutMs: 5000,
          },
        ],
        diagnostics: [],
      }),
    });
    const ui = await openSolid(client, {width: 100, rows: 34});
    try {
      await ui.executeSlashCommand('/hooks');
      await ui.waitFor('Hooks (1)');
      await ui.press('\t'); // switch to Events tab
      await ui.waitFor('Events (20)');
      await ui.press(ENTER); // inspect highlighted event
      await ui.waitFor('esc back');
      expect(ui.frame()).not.toContain('shift+tab permissions');

      await ui.press(ESC);
      await ui.waitFor('Events (20)');
      expect(ui.frame()).not.toContain('shift+tab permissions');

      await ui.press(ESC);
      await ui.waitFor('shift+tab permissions');
    } finally {
      await ui.close();
    }
  });

  test('Escape steps back from Theme sub-picker opened inside /config instead of dismissing Settings', async () => {
    const {client} = dialogFixture();
    const ui = await openSolid(client, {width: 110, rows: 34});
    try {
      await ui.executeSlashCommand('/config');
      expect(ui.frame()).toContain('Settings');
      await ui.press('/');
      await ui.press('Theme');
      await ui.press(ENTER);
      expect(ui.frame()).toContain('Choose the text style');

      await ui.press(ESC);
      expect(ui.frame()).toContain('Settings');
      expect(ui.frame()).toContain('Config');
      expect(ui.frame()).not.toContain('shift+tab permissions');

      // Escape from root Config closes Settings
      await ui.press(ESC);
      expect(ui.frame()).toContain('shift+tab permissions');
      expect(ui.frame()).toContain('Closed config');

      // Escape clears search filter inside Config before closing
      await ui.executeSlashCommand('/config');
      await ui.press('/');
      await ui.press('Theme');
      await ui.press(ESC);
      expect(ui.frame()).toContain('Settings');
      expect(ui.frame()).not.toContain('shift+tab permissions');
      await ui.press(ESC);
      expect(ui.frame()).toContain('shift+tab permissions');
    } finally {
      await ui.close();
    }
  });

  test('Escape still immediately closes simple single-step overlays (/help, /effort, /theme, /cost)', async () => {
    const {client} = dialogFixture();
    const ui = await openSolid(client, {width: 100, rows: 32});
    try {
      for (const command of ['/help', '/effort', '/theme', '/cost']) {
        await ui.executeSlashCommand(command);
        expect(ui.frame()).not.toContain('shift+tab permissions');
        await ui.press(ESC);
        expect(ui.frame()).toContain('shift+tab permissions');
      }
    } finally {
      await ui.close();
    }
  });
});

describe('2. KeyRouter cancels pending chords on ctrl+c / ctrl+d and forwards the key', () => {
  function emptyKey(overrides: Record<string, unknown> = {}) {
    return {
      upArrow: false,
      downArrow: false,
      leftArrow: false,
      rightArrow: false,
      pageDown: false,
      pageUp: false,
      home: false,
      end: false,
      return: false,
      escape: false,
      ctrl: false,
      shift: false,
      tab: false,
      backspace: false,
      delete: false,
      meta: false,
      super: false,
      hyper: false,
      capsLock: false,
      numLock: false,
      ...overrides,
    };
  }

  test('ctrl+x followed by ctrl+c or ctrl+d cancels the chord silently and runs app:interrupt / app:exit', () => {
    const notices: string[] = [];
    const actions: string[] = [];
    const keymap = defaultKeymap();
    const router = new KeyRouter({keymap: () => keymap, onNotice: message => notices.push(message)});
    router.register({
      active: true,
      handlers: {
        Global: {
          'app:commandPalette': () => {
            actions.push('palette');
            return true;
          },
          'app:interrupt': () => {
            actions.push('interrupt');
            return true;
          },
          'app:exit': () => {
            actions.push('exit');
            return true;
          },
        },
        Chat: {
          'chat:sendNow': () => {
            actions.push('sendNow');
            return true;
          },
        },
      },
    });

    // ctrl+x -> ctrl+c
    expect(router.dispatch('x', emptyKey({ctrl: true}))).toBe(true);
    expect(router.pending).toBe('ctrl+x');
    expect(router.dispatch('c', emptyKey({ctrl: true}))).toBe(true);
    expect(router.pending).toBe('');
    expect(notices).toEqual([]);
    expect(actions).toEqual(['interrupt']);

    // ctrl+x -> ctrl+d
    expect(router.dispatch('x', emptyKey({ctrl: true}))).toBe(true);
    expect(router.pending).toBe('ctrl+x');
    expect(router.dispatch('d', emptyKey({ctrl: true}))).toBe(true);
    expect(router.pending).toBe('');
    expect(notices).toEqual([]);
    expect(actions).toEqual(['interrupt', 'exit']);
  });

  test('ctrl+x followed by an unmatched non-emergency key still cancels with "Chord cancelled" and swallows it', () => {
    const notices: string[] = [];
    const actions: string[] = [];
    const keymap = defaultKeymap();
    const router = new KeyRouter({keymap: () => keymap, onNotice: message => notices.push(message)});
    router.register({
      active: true,
      handlers: {
        Global: {
          'app:commandPalette': () => {
            actions.push('palette');
            return true;
          },
        },
      },
    });

    expect(router.dispatch('x', emptyKey({ctrl: true}))).toBe(true);
    expect(router.pending).toBe('ctrl+x');
    expect(router.dispatch('z', emptyKey())).toBe(true);
    expect(router.pending).toBe('');
    expect(notices).toEqual(['Chord cancelled']);
    expect(actions).toEqual([]);
  });

  test('explicit chord ending in ctrl+c still takes precedence over bare ctrl+c', () => {
    const notices: string[] = [];
    const actions: string[] = [];
    const base = defaultKeymap();
    const bindings = new Map(Array.from(base.bindings, ([ctx, map]) => [ctx, new Map(map)]));
    const prefixes = new Map(Array.from(base.prefixes, ([ctx, set]) => [ctx, new Set(set)]));
    bindings.get('Chat')?.set('ctrl+x ctrl+c', 'chat:clear');
    prefixes.get('Chat')?.add('ctrl+x');
    const keymap = {bindings, prefixes, warnings: base.warnings};
    const router = new KeyRouter({keymap: () => keymap, onNotice: message => notices.push(message)});
    router.register({
      active: true,
      handlers: {
        Global: {
          'app:interrupt': () => {
            actions.push('interrupt');
            return true;
          },
        },
        Chat: {
          'chat:clear': () => {
            actions.push('clear');
            return true;
          },
        },
      },
    });

    expect(router.dispatch('x', emptyKey({ctrl: true}))).toBe(true);
    expect(router.pending).toBe('ctrl+x');
    expect(router.dispatch('c', emptyKey({ctrl: true}))).toBe(true);
    expect(router.pending).toBe('');
    expect(notices).toEqual([]);
    expect(actions).toEqual(['clear']);
  });

  test('Ctrl+X followed by Ctrl+C interrupts a streaming turn in SolidShell', async () => {
    let aborted = false;
    const {client} = dialogFixture({
      startSession: () => ({id: '22222222-2222-4222-8222-222222222222', selection, messages: []}),
      async *sendTurn(_id, _content, signal): AsyncIterable<ModelEvent> {
        yield {type: 'textDelta', text: 'Streaming started'};
        await new Promise<void>(resolve => {
          signal?.addEventListener(
            'abort',
            () => {
              aborted = true;
              resolve();
            },
            {once: true},
          );
        });
      },
    });
    client.createSession();
    const ui = await openSolid(client, {width: 100, rows: 30});
    try {
      await ui.submit('start work');
      await ui.waitFor('Streaming started');
      await ui.press('\x18'); // Ctrl+X starts chord
      await ui.press('\x03'); // Ctrl+C cancels chord and interrupts turn
      await ui.idle();
      expect(aborted).toBe(true);
    } finally {
      await ui.close();
    }
  });
});

describe('3. stopWork & diff:focus coordinate with local composer UI', () => {
  test('Escape closes composer shortcuts before pausing an active autonomous goal', async () => {
    let goal = makeGoal();
    let pausedCalls = 0;
    const listeners = new Set<(event: GoalEvent) => void>();
    const {client} = dialogFixture({
      startSession: () => ({id: '22222222-2222-4222-8222-222222222222', selection, messages: []}),
      goal: () => goal,
      observeGoal: listener => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      pauseGoal: (_id, stopReason) => {
        pausedCalls++;
        goal = {...goal, status: 'paused', stopReason};
        for (const listener of listeners) listener({type: 'goal.paused', goal});
        return goal;
      },
    });
    client.createSession();
    const ui = await openSolid(client, {width: 110, rows: 34});
    try {
      await ui.waitFor('◎ goal 0/10');
      await ui.press('?');
      expect(ui.frame()).toContain('! for shell mode');

      await ui.press(ESC);
      expect(ui.frame()).not.toContain('! for shell mode');
      expect(pausedCalls).toBe(0);
      expect(goal.status).toBe('active');

      await ui.press(ESC);
      await ui.waitFor('◎ goal paused 0/10');
      expect(pausedCalls).toBe(1);
    } finally {
      await ui.close();
    }
  });

  test('Escape clears selectedImage before pausing an active autonomous goal', async () => {
    let goal = makeGoal();
    let pausedCalls = 0;
    const listeners = new Set<(event: GoalEvent) => void>();
    const {client} = dialogFixture({
      startSession: () => ({id: '22222222-2222-4222-8222-222222222222', selection, messages: []}),
      goal: () => goal,
      observeGoal: listener => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      pauseGoal: (_id, stopReason) => {
        pausedCalls++;
        goal = {...goal, status: 'paused', stopReason};
        for (const listener of listeners) listener({type: 'goal.paused', goal});
        return goal;
      },
      prepareImage: async () => ({mime: 'image/png', data: PNG_1X1_BASE64, name: 'clip.png'}),
    });
    client.createSession();
    const ui = await openSolid(client, {width: 110, rows: 34});
    try {
      await ui.waitFor('◎ goal 0/10');
      await client.attachImage({mediaType: 'image/png', data: PNG_1X1_BASE64});
      await ui.flush();

      // Select the attached image chip (Left arrow from cursor 0)
      await ui.press('\x1b[D');
      // Escape only deselects the image chip; active goal stays running
      await ui.press(ESC);
      expect(pausedCalls).toBe(0);
      expect(goal.status).toBe('active');

      // Next Escape pauses the active goal
      await ui.press(ESC);
      await ui.waitFor('◎ goal paused 0/10');
      expect(pausedCalls).toBe(1);
    } finally {
      await ui.close();
    }
  });

  test('Escape clears selectedImage before aborting an in-flight slash command', async () => {
    const pendingDoctor = Promise.withResolvers<void>();
    let doctorSignal: AbortSignal | undefined;
    const {client} = dialogFixture({
      startSession: () => ({id: '22222222-2222-4222-8222-222222222222', selection, messages: []}),
      prepareImage: async () => ({mime: 'image/png', data: PNG_1X1_BASE64, name: 'clip.png'}),
      async validateAccount(_acc, signal) {
        doctorSignal = signal;
        signal?.addEventListener('abort', () => pendingDoctor.resolve(), {once: true});
        await pendingDoctor.promise;
        signal?.throwIfAborted();
        return {models: 1, validation: 'ok'};
      },
    });
    client.createSession();
    const ui = await openSolid(client, {width: 110, rows: 34});
    try {
      // Start in-flight /doctor first, then attach and select an image chip while it runs
      await ui.type('/doctor');
      await ui.press(ENTER);
      expect(ui.frame()).toContain('Running…');

      await client.attachImage({mediaType: 'image/png', data: PNG_1X1_BASE64});
      await ui.flush();

      // Select the attached image chip (Left arrow from cursor 0)
      await ui.press('\x1b[D');
      // Escape only deselects the image chip; /doctor stays active
      await ui.press(ESC);
      expect(doctorSignal?.aborted).toBe(false);

      // Next Escape stops in-flight /doctor
      await ui.press(ESC);
      expect(doctorSignal?.aborted).toBe(true);
    } finally {
      pendingDoctor.resolve();
      await ui.close();
    }
  });

  test('Escape closes history search before cancelling an in-flight slash command', async () => {
    const pendingDoctor = Promise.withResolvers<void>();
    let doctorSignal: AbortSignal | undefined;
    const {client} = dialogFixture({
      async validateAccount(_acc, signal) {
        doctorSignal = signal;
        signal?.addEventListener('abort', () => pendingDoctor.resolve(), {once: true});
        await pendingDoctor.promise;
        signal?.throwIfAborted();
        return {models: 1, validation: 'ok'};
      },
    });
    const ui = await openSolid(client, {width: 100, rows: 30});
    try {
      await ui.type('/doctor');
      await ui.press(ENTER);
      expect(ui.frame()).toContain('Running…');

      await ui.press('\x12'); // Ctrl+R opens history search
      expect(ui.frame()).toContain('Search prompts');

      await ui.press(ESC); // Closes history search only
      expect(doctorSignal?.aborted).toBe(false);

      await ui.press(ESC); // Now aborts /doctor
      expect(doctorSignal?.aborted).toBe(true);
    } finally {
      pendingDoctor.resolve();
      await ui.close();
    }
  });

  test('Tab yields to composer @-completion when DiffPanel is open, and otherwise toggles DiffPanel focus', async () => {
    const {client} = dialogFixture({
      getWorkspaceDiff: () => DIFF_REPORT,
      refreshWorkspaceDiff: async () => DIFF_REPORT,
      listWorkspaceFiles: () => ['src/alpha.ts', 'src/beta.ts'],
    });
    const closedView = await renderSolid(() => <SolidShell />, {client, width: 120, rows: 36});
    try {
      await closedView.press('draft');
      await closedView.press('\t');
      expect(closedView.frame()).not.toContain('Diff · Focused');
    } finally {
      await closedView.unmount();
    }

    const view = await renderSolid(() => <SolidShell initialCommand="/diff" />, {client, width: 120, rows: 36});
    try {
      expect(view.frame()).toContain('source: Uncommitted');
      expect(view.frame()).toContain('tab focus');

      // Active @ completion on composer: Tab yields to composer instead of focusing DiffPanel
      await view.press('open @');
      await settle(20);
      await view.press('\t');
      expect(view.frame()).not.toContain('Diff · Focused');
      expect(view.frame()).not.toContain('tab prompt');

      // Clear draft so no completion is active -> Tab focuses DiffPanel, second Tab returns to prompt
      for (let i = 0; i < 20; i++) await view.press('\x7f');
      await view.press('\t');
      expect(view.frame()).toContain('Diff · Focused');
      expect(view.frame()).toContain('tab prompt');

      await view.press('\t');
      expect(view.frame()).not.toContain('Diff · Focused');
      expect(view.frame()).toContain('tab focus');
    } finally {
      await view.unmount();
    }
  });
});

describe('4. Shell commands, routing isolation, and /keybindings watch/save behavior', () => {
  test('/diff command resets diffFocused(false) when toggling panel off', async () => {
    const {client} = dialogFixture({
      getWorkspaceDiff: () => DIFF_REPORT,
    });
    let diffOpen = true;
    const focusedCalls: boolean[] = [];
    const view = await renderSolid(
      () => {
        const overlay = useOverlay();
        const notices = useNotices();
        const transcript = useTranscript(() => 120);
        const commands = useShellCommands({
          client,
          theme: {
            engine: {setTheme: () => {}} as never,
            tokens: () => ({}) as never,
            mode: () => 'dark',
            color: () => '#ffffff',
            animate: false,
            setMode: () => {},
          } as never,
          overlay,
          transcript,
          notices,
          ready: () => true,
          isClosing: () => false,
          isMounted: () => true,
          isSubmissionBusy: () => false,
          commandBusy: () => false,
          shellCall: () => undefined,
          showHero: () => false,
          terminalColumns: () => 120,
          diffOpen: () => diffOpen,
          setDiffOpen: value => {
            diffOpen = typeof value === 'function' ? value(diffOpen) : value;
          },
          setDiffFocused: value => focusedCalls.push(value),
          reset: () => {},
          submit: async () => true,
          requestExit: () => {},
          editPlan: async () => undefined,
          externalEditor: async () => undefined,
          runSuspended: async () => true,
          openDialog: () => false,
          closeDialog: () => {},
        });
        void commands.open('diff');
        return <Text>probe</Text>;
      },
      {client, width: 120, rows: 24},
    );
    try {
      expect(diffOpen).toBe(false);
      expect(focusedCalls).toEqual([false]);
    } finally {
      await view.unmount();
    }
  });

  test('overlapping command() and open() calls do not leak routing prompt state across invocations', async () => {
    const pendingDoctor = Promise.withResolvers<void>();
    const {client} = dialogFixture({
      async validateAccount() {
        await pendingDoctor.promise;
        return {models: 1, validation: 'ok'};
      },
    });
    let columns = 120;
    let recordedOpenPromptCheck: Array<{id: string; route: string; prompt?: string}> = [];
    let shellCommands!: ReturnType<typeof useShellCommands>;

    const view = await renderSolid(
      () => {
        const overlay = useOverlay();
        const notices = useNotices();
        const transcript = useTranscript(() => 120);
        shellCommands = useShellCommands({
          client,
          theme: {
            engine: {setTheme: () => {}} as never,
            tokens: () => ({}) as never,
            mode: () => 'dark',
            color: () => '#ffffff',
            animate: false,
            setMode: () => {},
          } as never,
          overlay,
          transcript,
          notices,
          ready: () => true,
          isClosing: () => false,
          isMounted: () => true,
          isSubmissionBusy: () => false,
          commandBusy: () => false,
          shellCall: () => undefined,
          showHero: () => false,
          terminalColumns: () => columns,
          diffOpen: () => false,
          setDiffOpen: () => {},
          setDiffFocused: () => {},
          reset: () => {},
          submit: async () => true,
          requestExit: () => {},
          editPlan: async () => undefined,
          externalEditor: async () => undefined,
          runSuspended: async () => true,
          openDialog: route => {
            if (route === 'diff') return false;
            overlay.open(route, () => <Text>{route}</Text>);
            shellCommands.recordOpened(route, route);
            recordedOpenPromptCheck.push({id: route, route});
            return true;
          },
          closeDialog: () => overlay.close(),
        });
        return <Text>probe</Text>;
      },
      {client, width: 120, rows: 24},
    );
    try {
      const slowTask = shellCommands.command('/doctor');
      await settle(10);

      // External open('diff') at narrow width must emit a notice, NOT a /doctor command item in transcript
      columns = 80;
      shellCommands.open('diff');
      // External open('settings') + closeOverlay() must NOT attribute "config closed" under /doctor prompt
      shellCommands.open('settings');
      shellCommands.closeOverlay();

      pendingDoctor.resolve();
      await slowTask;

      expect(recordedOpenPromptCheck).toEqual([{id: 'settings', route: 'settings'}]);
    } finally {
      pendingDoctor.resolve();
      await view.unmount();
    }
  });

  test('/keybindings saves into ~/.cosmew/keybindings.json without overwriting fallback ~/.claude/keybindings.json', async () => {
    const fakeHome = makeTempDir();
    const claudeDir = join(fakeHome, '.claude');
    const claudeFile = join(claudeDir, 'keybindings.json');
    const cosmewFile = cosmewKeybindingsPath(fakeHome);
    const originalClaudeJson = JSON.stringify({
      bindings: [{context: 'Global', bindings: {'ctrl+q': 'app:exit'}}],
    });
    mkdirSync(claudeDir, {recursive: true});
    writeFileSync(claudeFile, originalClaudeJson, 'utf8');

    const prevHome = process.env.HOME;
    process.env.HOME = fakeHome;
    try {
      expect(keybindingsPath()).toBe(claudeFile);

      const {client} = dialogFixture();
      const editedJson = JSON.stringify({
        bindings: [{context: 'Transcript', bindings: {'ctrl+k': 'transcript:toggleShowAll'}}],
      });
      let seenInput = '';
      const view = await renderSolid(
        () => (
          <SolidShell
            onEdit={async initial => {
              seenInput = initial;
              return editedJson;
            }}
          />
        ),
        {client, width: 100, rows: 30},
      );
      try {
        await view.press('/keybindings');
        await view.press(ENTER);
        await settle(50);

        expect(seenInput).toBe(originalClaudeJson);
        // Fallback file must remain untouched
        expect(readFileSync(claudeFile, 'utf8')).toBe(originalClaudeJson);
        // User-owned Cosmew file must be created with the edited bindings and active in store
        expect(existsSync(cosmewFile)).toBe(true);
        expect(readFileSync(cosmewFile, 'utf8')).toBe(editedJson);
        expect(keymapStore.get().bindings.get('Transcript')?.get('ctrl+k')).toBe('transcript:toggleShowAll');
        expect(keybindingsPath()).toBe(cosmewFile);
      } finally {
        await view.unmount();
      }
    } finally {
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
    }
  });

  test('watchKeybindings switches dynamically from fallback .claude file to newly created .cosmew/keybindings.json', async () => {
    const fakeHome = makeTempDir();
    const claudeDir = join(fakeHome, '.claude');
    const claudeFile = join(claudeDir, 'keybindings.json');
    const cosmewDir = join(fakeHome, '.cosmew');
    const cosmewFile = cosmewKeybindingsPath(fakeHome);
    mkdirSync(claudeDir, {recursive: true});
    writeFileSync(
      claudeFile,
      JSON.stringify({bindings: [{context: 'Transcript', bindings: {'ctrl+j': 'transcript:toggleShowAll'}}]}),
      'utf8',
    );

    const store = new KeymapStore();
    const stop = watchKeybindings({
      path: keybindingsPath(fakeHome),
      store,
      logPath: () => keybindingsLogPath(fakeHome),
      intervalMs: 25,
    });
    try {
      expect(store.get().bindings.get('Transcript')?.get('ctrl+j')).toBe('transcript:toggleShowAll');

      mkdirSync(cosmewDir, {recursive: true});
      writeFileSync(
        cosmewFile,
        JSON.stringify({bindings: [{context: 'Transcript', bindings: {'ctrl+k': 'transcript:toggleShowAll'}}]}),
        'utf8',
      );

      // Wait for poll/fs.watch transition to detect the higher-priority Cosmew file
      const deadline = Date.now() + 2000;
      while (
        Date.now() < deadline &&
        store.get().bindings.get('Transcript')?.get('ctrl+k') !== 'transcript:toggleShowAll'
      ) {
        await Bun.sleep(20);
      }
      expect(store.get().bindings.get('Transcript')?.get('ctrl+k')).toBe('transcript:toggleShowAll');

      // Further edits to Cosmew file continue hot-reloading
      writeFileSync(
        cosmewFile,
        JSON.stringify({bindings: [{context: 'Transcript', bindings: {'ctrl+l': 'transcript:toggleShowAll'}}]}),
        'utf8',
      );
      const deadline2 = Date.now() + 2000;
      while (
        Date.now() < deadline2 &&
        store.get().bindings.get('Transcript')?.get('ctrl+l') !== 'transcript:toggleShowAll'
      ) {
        await Bun.sleep(20);
      }
      expect(store.get().bindings.get('Transcript')?.get('ctrl+l')).toBe('transcript:toggleShowAll');
    } finally {
      stop();
    }
  });
});

describe('5. Dialog guards, telemetry timer unref, and quoted $EDITOR parsing', () => {
  test('CommandChoiceDialog triggers writeKey "w" only when search query is empty', async () => {
    const results: Array<{id: string; write: boolean} | undefined> = [];
    const choices: readonly CommandChoice[] = [
      {id: 'alpha', label: 'alpha'},
      {id: 'workflow', label: 'workflow'},
    ];

    // Typing "w" after query text filters instead of triggering writeKey
    const typed = await renderSolid(
      () => (
        <CommandChoiceDialog
          title="Export"
          choices={choices}
          writeKey
          width={60}
          finish={selection => results.push(selection)}
        />
      ),
      {width: 80, rows: 20},
    );
    try {
      await typed.press('fl');
      await typed.press('w');
      expect(results).toEqual([]);
      expect(typed.frame()).toContain('flw');
    } finally {
      await typed.unmount();
    }

    // Pressing "w" with empty query selects write: true
    results.length = 0;
    const emptyQuery = await renderSolid(
      () => (
        <CommandChoiceDialog
          title="Export"
          choices={choices}
          writeKey
          width={60}
          finish={selection => results.push(selection)}
        />
      ),
      {width: 80, rows: 20},
    );
    try {
      await emptyQuery.press('w');
      expect(results).toContainEqual({id: 'alpha', write: true});
    } finally {
      await emptyQuery.unmount();
    }
  });

  test('ShellOverlayLayer passes undefined dialog rows instead of clamping to 1 when terminal rows <= 0', async () => {
    const observedRows: Array<number | undefined> = [];
    function Probe() {
      const dialogRows = useDialogRows();
      createEffect(() => {
        observedRows.push(dialogRows());
      });
      return <Text>probe-overlay</Text>;
    }
    const [rowsSignal, setRowsSignal] = createSignal(0);

    function Harness() {
      const overlay = useOverlay();
      overlay.open('probe', () => <Probe />);
      return (
        <ShellOverlayLayer
          overlay={overlay}
          columns={80}
          rows={rowsSignal()}
          detailed={false}
          textSelection={false}
          selectionMessage=""
        />
      );
    }

    const view = await renderSolid(
      () => (
        <OverlayProvider>
          <Harness />
        </OverlayProvider>
      ),
      {width: 80, rows: 20},
    );
    try {
      expect(observedRows[0]).toBeUndefined();
      setRowsSignal(-4);
      await view.flush();
      expect(observedRows.at(-1)).toBeUndefined();
      setRowsSignal(25);
      await view.flush();
      expect(observedRows.at(-1)).toBe(24);
    } finally {
      await view.unmount();
    }
  });

  test('useShellTelemetry calls .unref() on heartbeat timers so idle work timers never block exit', async () => {
    let unrefCalls = 0;
    const realSetTimeout = globalThis.setTimeout;
    const spy = spyOn(globalThis, 'setTimeout').mockImplementation(((fn: (...args: unknown[]) => void, ms?: number) => {
      const handle = realSetTimeout(fn, ms);
      const originalUnref = handle.unref?.bind(handle);
      handle.unref = () => {
        unrefCalls++;
        return originalUnref ? originalUnref() : handle;
      };
      return handle;
    }) as typeof setTimeout);

    const {client} = dialogFixture();
    let telemetry!: ReturnType<typeof useShellTelemetry>;
    const view = await renderSolid(
      () => {
        const overlay = useOverlay();
        const status = () => ({
          workspace: '/fixture',
          sessionTitle: 'Audit',
          pendingPermissions: 0,
          activeSessionId: undefined,
          messageCount: 0,
          activeAccount: null,
          usage: undefined,
        });
        telemetry = useShellTelemetry({
          client,
          status: status as never,
          revision: () => 0,
          theme: {animate: true, color: () => '#fff'} as never,
          overlay,
          terminal: () => ({columns: 80, rows: 24}),
          fullscreen: () => true,
          ready: () => true,
          detailed: () => false,
          transcriptEmpty: () => true,
        });
        telemetry.setActivityActive(true);
        telemetry.pulseActivity();
        return <Text>telemetry</Text>;
      },
      {client, width: 80, rows: 20},
    );
    try {
      expect(unrefCalls).toBeGreaterThanOrEqual(1);
    } finally {
      telemetry?.stopHeartbeat();
      spy.mockRestore();
      await view.unmount();
    }
  });

  test('splitEditorCommand parses quoted paths, escaped spaces, and flags safely', () => {
    expect(splitEditorCommand('"/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" --wait')).toEqual(
      ['/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code', '--wait'],
    );
    expect(splitEditorCommand("'/tmp/dir with spaces/editor' --flag 'value with spaces'")).toEqual([
      '/tmp/dir with spaces/editor',
      '--flag',
      'value with spaces',
    ]);
    expect(splitEditorCommand('/usr/local/bin/my\\ editor --line=10', 'darwin')).toEqual([
      '/usr/local/bin/my editor',
      '--line=10',
    ]);
    expect(splitEditorCommand('"C:\\Program Files\\My Editor\\code.exe" --wait', 'win32')).toEqual([
      'C:\\Program Files\\My Editor\\code.exe',
      '--wait',
    ]);
    expect(splitEditorCommand('   ')).toEqual([]);
  });

  test('createExternalEditor invokes a quoted $VISUAL executable path containing spaces', async () => {
    const dir = makeTempDir();
    const binDir = join(dir, 'dir with spaces');
    mkdirSync(binDir, {recursive: true});
    const script = join(binDir, 'fake-editor.sh');
    writeFileSync(
      script,
      '#!/bin/sh\nfile=""\nfor arg in "$@"; do file="$arg"; done\nprintf "edited:%s\\n" "$1" > "$file"\n',
      'utf8',
    );
    chmodSync(script, 0o755);

    const prevVisual = process.env.VISUAL;
    const prevEditor = process.env.EDITOR;
    process.env.VISUAL = `"${script}" --wait-flag`;
    delete process.env.EDITOR;
    try {
      const editor = createExternalEditor({
        suspend: async work => {
          await work();
        },
      });
      const updated = await editor('before');
      expect(updated).toBe('edited:--wait-flag');
    } finally {
      if (prevVisual === undefined) delete process.env.VISUAL;
      else process.env.VISUAL = prevVisual;
      if (prevEditor === undefined) delete process.env.EDITOR;
      else process.env.EDITOR = prevEditor;
    }
  });
});

describe('6. Wave 2A shell UX, detailed modal review, notices pinning, and draft recovery', () => {
  test('dismissalResult maps background-tasks to "Closed tasks" and diff to "Closed diff"', () => {
    expect(dismissalResult('background-tasks', '/tasks')).toEqual(closedResult('/tasks', 'tasks'));
    expect(dismissalResult('diff', '/diff')).toEqual(closedResult('/diff', 'diff'));
  });

  test('/diff below 110 columns prefers openDialog("diff") when registered and falls back to resize notice', async () => {
    const {client} = dialogFixture();
    let handleDiff = true;
    const opened: string[] = [];
    let shellCommands!: ReturnType<typeof useShellCommands>;
    let transcript!: ReturnType<typeof useTranscript>;
    let overlay!: ReturnType<typeof useOverlay>;

    const view = await renderSolid(
      () => {
        overlay = useOverlay();
        const notices = useNotices();
        transcript = useTranscript(() => 80);
        shellCommands = useShellCommands({
          client,
          theme: {
            engine: {setTheme: () => {}} as never,
            tokens: () => ({}) as never,
            mode: () => 'dark',
            color: () => '#ffffff',
            animate: false,
            setMode: () => {},
          } as never,
          overlay,
          transcript,
          notices,
          ready: () => true,
          isClosing: () => false,
          isMounted: () => true,
          isSubmissionBusy: () => false,
          commandBusy: () => false,
          shellCall: () => undefined,
          showHero: () => false,
          terminalColumns: () => 80,
          diffOpen: () => false,
          setDiffOpen: () => {},
          setDiffFocused: () => {},
          reset: () => {},
          submit: async () => true,
          requestExit: () => {},
          editPlan: async () => undefined,
          externalEditor: async () => undefined,
          runSuspended: async () => true,
          openDialog: route => {
            if (!handleDiff) return false;
            opened.push(route);
            overlay.open(route, () => <Text>Diff modal</Text>);
            shellCommands.recordOpened(route, route);
            return true;
          },
          closeDialog: () => overlay.close(),
        });
        return <Text>probe</Text>;
      },
      {client, width: 80, rows: 24},
    );
    try {
      await shellCommands.command('/diff');
      expect(opened).toEqual(['diff']);
      expect(overlay.active?.id).toBe('diff');
      shellCommands.closeOverlay();
      await view.flush();
      expect((transcript.items.at(-1) as {notices?: string[]} | undefined)?.notices).toEqual(['Closed diff']);

      handleDiff = false;
      await shellCommands.command('/diff');
      expect((transcript.items.at(-1) as {notices?: string[]} | undefined)?.notices?.join('\n')).toContain(
        'Diff needs 110 columns',
      );
    } finally {
      await view.unmount();
    }
  });

  test('ShellOverlayLayer shows overlayExitHint on fullScreen overlays and adjusts dialog rows', async () => {
    const observedRows: Array<number | undefined> = [];
    function Probe() {
      const dialogRows = useDialogRows();
      createEffect(() => {
        observedRows.push(dialogRows());
      });
      return <Text>fullscreen-probe</Text>;
    }
    const [hint, setHint] = createSignal<string | undefined>();

    function Harness() {
      const overlay = useOverlay();
      overlay.open('probe', () => <Probe />);
      overlay.setFullScreen('probe', true);
      return (
        <ShellOverlayLayer
          overlay={overlay}
          columns={80}
          rows={24}
          detailed={false}
          overlayExitHint={hint()}
          textSelection={false}
          selectionMessage=""
        />
      );
    }

    const view = await renderSolid(
      () => (
        <OverlayProvider>
          <Harness />
        </OverlayProvider>
      ),
      {width: 80, rows: 24},
    );
    try {
      expect(observedRows.at(-1)).toBe(24);
      setHint('Press Ctrl-C again to close');
      await view.flush();
      expect(view.frame()).toContain('⚠ Press Ctrl-C again to close');
      expect(observedRows.at(-1)).toBe(23);
    } finally {
      await view.unmount();
    }
  });

  test('DiffSidePanel hides during Ctrl+O detailed mode and restores when exiting detailed mode', async () => {
    const {client} = dialogFixture({
      getWorkspaceDiff: () => DIFF_REPORT,
      refreshWorkspaceDiff: async () => DIFF_REPORT,
    });
    const view = await renderSolid(() => <SolidShell initialCommand="/diff" />, {client, width: 120, rows: 32});
    try {
      await waitForFrame({lastFrame: view.frame}, frame => frame.includes('source: Uncommitted'));
      await view.press('\x0f'); // Ctrl+O
      await waitForFrame({lastFrame: view.frame}, frame => frame.includes('Showing detailed transcript'));
      expect(view.frame()).not.toContain('source: Uncommitted');
      expect(view.frame()).toContain('─'.repeat(120));

      await view.press('\x0f'); // Exit Ctrl+O
      await waitForFrame({lastFrame: view.frame}, frame => frame.includes('source: Uncommitted'));
      expect(view.frame()).not.toContain('Showing detailed transcript');
    } finally {
      await view.unmount();
    }
  });

  test('clicking transcript or composer exits DiffSidePanel focus immediately', async () => {
    const {client} = dialogFixture({
      getWorkspaceDiff: () => DIFF_REPORT,
      refreshWorkspaceDiff: async () => DIFF_REPORT,
    });
    const view = await renderSolid(() => <SolidShell initialCommand="/diff" />, {client, width: 120, rows: 32});
    try {
      await waitForFrame({lastFrame: view.frame}, frame => frame.includes('source: Uncommitted'));
      // Focus the diff panel via clicking a file inside the panel instead of Tab (avoid external panel.tsx focused keyhint issue).
      const lines = view.frame().split('\n');
      const diffRow = lines.findIndex(line => line.includes('changed.ts'));
      expect(diffRow).toBeGreaterThanOrEqual(0);
      const diffCol = lines[diffRow]!.indexOf('changed.ts');
      await view.mockMouse.click(diffCol, diffRow);
      await view.flush();
      expect(view.frame()).toContain('Diff · Focused');

      // Click empty transcript space on the left column -> clears DiffSidePanel focus
      await view.mockMouse.click(2, 1);
      await view.flush();
      expect(view.frame()).not.toContain('Diff · Focused');

      // Refocus diff panel, then click composer area -> clears DiffSidePanel focus
      await view.mockMouse.click(diffCol, diffRow);
      await view.flush();
      expect(view.frame()).toContain('Diff · Focused');

      const composerRow = view
        .frame()
        .split('\n')
        .findIndex(line => line.includes('❯ '));
      expect(composerRow).toBeGreaterThanOrEqual(0);
      await view.mockMouse.click(4, composerRow);
      await view.flush();
      expect(view.frame()).not.toContain('Diff · Focused');
    } finally {
      await view.unmount();
    }
  });

  test('Ctrl+O allows inspecting transcript while permission/question/plan modal stays mounted and resumes on Esc', async () => {
    const {client} = dialogFixture({
      startSession: () => ({id: '22222222-2222-4222-8222-222222222222', selection, messages: []}),
      async *sendTurn(_id, _content, signal) {
        await client.proposePlan('# Plan\n\n1. Inspect code.', signal);
      },
    });
    client.createSession();
    const ui = await openSolid(client, {width: 100, rows: 30});
    try {
      // 1) Permission overlay
      const perm = client.enqueuePermissionRequest({
        capability: 'fs.write',
        action: 'Edit file',
        target: 'src/app.ts',
        reason: 'Apply fix',
      });
      await ui.waitFor('src/app.ts');
      await ui.handleKey('Ctrl+O');
      const detailedPerm = await ui.waitFor('⏸ Decision pending — press Esc or ctrl+o to return to prompt');
      expect(detailedPerm).toContain('Showing detailed transcript');
      expect(detailedPerm).not.toContain('1. Yes');
      expect(client.listPendingPermissions()).toHaveLength(1);

      await ui.press(ESC);
      await ui.waitFor('src/app.ts');
      expect(ui.frame()).toContain('1. Yes');
      expect(client.listPendingPermissions()).toHaveLength(1);
      client.resolvePermission(perm.approvalId, perm.scopeHash, 'deny');
      await ui.flush();

      // 2) Plan approval overlay
      client.setPermissionMode('plan');
      await ui.press('make a plan');
      await ui.press(ENTER);
      await ui.waitFor('Ready to code?');
      await ui.handleKey('Ctrl+O');
      const detailedPlan = await ui.waitFor('⏸ Decision pending — press Esc or ctrl+o to return to prompt');
      expect(detailedPlan).toContain('Showing detailed transcript');
      expect(client.pendingPlanApproval()).not.toBeNull();

      await ui.handleKey('Ctrl+O');
      await ui.waitFor('Ready to code?');
      expect(client.pendingPlanApproval()).not.toBeNull();
      await ui.press(ESC);
      await ui.idle();
    } finally {
      await ui.close();
    }
  });

  test('Notices stay pinned above composer when scrolled back and return to transcript tail at bottom', async () => {
    let notify: ((event: ScheduledJobEvent) => void) | undefined;
    const {client} = dialogFixture({
      startSession: () => ({id: '22222222-2222-4222-8222-222222222222', selection, messages: []}),
      observeScheduledJobs: listener => {
        notify = listener;
        return () => {
          notify = undefined;
        };
      },
      async *sendTurn() {
        yield {
          type: 'textDelta',
          text: Array.from({length: 60}, (_, i) => `scroll-line-${i + 1}`).join('\n'),
        };
      },
    });
    client.createSession();
    const ui = await openSolid(client, {width: 100, rows: 24});
    try {
      await ui.submit('generate lines');
      await ui.waitFor('scroll-line-60');
      await ui.press('\x1b[5~'); // PageUp -> scrollBack > 0
      await ui.waitFor('Jump to bottom');

      notify?.({
        type: 'scheduled.failed',
        job: {
          id: 'job-pin',
          sessionId: '22222222-2222-4222-8222-222222222222',
          kind: 'schedule',
          prompt: 'check',
          intervalMs: 60000,
          maxIterations: 1,
          completedIterations: 1,
          consecutiveErrors: 1,
          status: 'failed',
          createdAt: new Date().toISOString(),
        },
        message: 'Pinned scrollback warning',
      });
      const pinned = await ui.waitFor('Pinned scrollback warning');
      const lines = pinned.split('\n');
      const noticeRow = lines.findIndex(line => line.includes('Pinned scrollback warning'));
      const ruleRow = lines.findIndex(line => /^─{20,}$/.test(line));
      expect(noticeRow).toBeGreaterThanOrEqual(0);
      expect(noticeRow).toBeLessThan(ruleRow);
      expect(pinned.match(/Pinned scrollback warning/g)).toHaveLength(1);
    } finally {
      await ui.close();
    }
  });

  test('inline mode and StartupGate distinguish ℹ text selection info from ⚠ warnings consistently', async () => {
    // 1) StartupGate with Ctrl+Q shows ℹ Text selection enabled
    const gateFixture = dialogFixture();
    const gateView = await renderSolid(() => <SolidShell client={gateFixture.client} />, {
      client: gateFixture.client,
      width: 100,
      rows: 24,
    });
    try {
      await gateView.press('\x11'); // Ctrl+Q
      await waitForFrame({lastFrame: gateView.frame}, frame => frame.includes('ℹ Text selection enabled'));
      expect(gateView.frame()).toContain('Accessing workspace:');
    } finally {
      await gateView.unmount();
    }

    // 2) Inline mode (rows = 0) shows ⚠ Bypass active, ⚠ Chat only, and ℹ Text selection enabled
    const {model} = await import('../testing/dialog-fixture');
    const inlineFixture = dialogFixture({
      permissionMode: 'bypassPermissions',
      cachedModels: () => [{...model, capabilities: {...model.capabilities, tools: 'unsupported'}}],
    });
    const inlineView = await renderSolid(() => <SolidShell rows={0} />, {
      client: inlineFixture.client,
      width: 120,
      rows: 30,
    });
    try {
      expect(inlineView.frame()).toContain('⚠ Bypass active · review with /permissions');
      expect(inlineView.frame()).toContain('⚠ Chat only: project tools are unavailable');
      await inlineView.press('\x11'); // Ctrl+Q
      await waitForFrame({lastFrame: inlineView.frame}, frame => frame.includes('ℹ Text selection enabled'));
      expect(inlineView.frame()).not.toContain('⚠ Text selection enabled');
    } finally {
      await inlineView.unmount();
    }
  });

  test('redactBackendDraft and BACKEND_EXITED handler preserve and redact unsent composer draft', async () => {
    expect(redactBackendDraft('')).toBeUndefined();
    expect(redactBackendDraft('   \n  ')).toBeUndefined();
    expect(
      redactBackendDraft('Use sk-secretkey123456 and Bearer abcdefghijkl at https://alice:pass123@host.test'),
    ).toBe('Use [REDACTED] and Bearer [REDACTED] at https://[REDACTED]@host.test');
    expect(redactBackendDraft('token=supersecret999 api_key="my-secret-value"')).toBe(
      'token=[REDACTED] api_key=[REDACTED]',
    );
    expect(redactBackendDraft('a'.repeat(200))).toHaveLength(160);
    expect(redactBackendDraft('a'.repeat(200))!.endsWith('…')).toBe(true);

    const {client} = dialogFixture({startSession: () => ({id: 'session-recover-1', selection, messages: []})});
    for (const step of ['theme', 'auth', 'security']) client.completeOnboardingStep(step);
    client.trustWorkspace();
    client.createSession();

    const backend = new Set<(message: RemoteClientMessage) => void>();
    const frontend = new Set<(message: RemoteBackendMessage) => void>();
    const exits = new Set<(event: BackendExitedEvent) => void>();
    const host = new CosmewIpcHost(client, {
      send: message => queueMicrotask(() => frontend.forEach(listener => listener(message))),
      onMessage(listener) {
        backend.add(listener);
        return () => backend.delete(listener);
      },
    });
    const prevExitCode = process.exitCode;
    try {
      const remote = await RemoteCosmewClient.connect({
        send: message => queueMicrotask(() => backend.forEach(listener => listener(message))),
        onMessage(listener) {
          frontend.add(listener);
          return () => frontend.delete(listener);
        },
        onExit(listener) {
          exits.add(listener);
          return () => exits.delete(listener);
        },
        close: () => frontend.clear(),
      });
      const testView = await createTestRenderer({width: 100, height: 30, consoleMode: 'disabled', exitSignals: []});
      const mounted = Promise.withResolvers<void>();
      let stderrText = '';
      const runtimePromise = runSolidTui(
        {
          client: remote,
          stdin: Object.assign(new Readable({read() {}}), {isTTY: true}),
          stdout: Object.assign(new Writable({write: (_c, _e, d) => d()}), {isTTY: true}),
          stderr: new Writable({
            write(chunk, _e, done) {
              stderrText += chunk.toString();
              done();
            },
          }),
        },
        {
          renderer: testView.renderer,
          mount: tree => {
            void render(tree, testView.renderer).then(mounted.resolve, mounted.reject);
          },
        },
      );
      try {
        await mounted.promise;
        await testView.flush();
        await testView.mockInput.pressKeys(['Check sk-verysecretkey12345 please']);
        await testView.flush();
        for (const listener of exits) listener({exitCode: 1, signalCode: null, reason: 'crash'});
        await runtimePromise;

        expect(stderrText).toContain('BACKEND_EXITED');
        expect(stderrText).toContain('Unsent draft (redacted): Check [REDACTED] please');
        expect(stderrText).not.toContain('sk-verysecretkey12345');
        expect(stderrText).toContain('cosmew --resume session-recover-1');
      } finally {
        await testView.dispose();
        await runtimePromise.catch(() => {});
        await remote.shutdown(10);
      }
    } finally {
      process.exitCode = prevExitCode ?? 0;
      await host.dispose();
    }
  });
});
