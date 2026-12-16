/** @jsxImportSource @opentui/solid */
import {describe, expect, test} from 'bun:test';
import type {McpCatalogItem, McpManagedServer, McpManagementAction, McpManagerSnapshot} from '@cosmew/sdk';
import {MCP_OAUTH_ISSUES} from '@cosmew/contracts';
import {McpManagementError} from '@cosmew/sdk';
import {dialogFixture as createFixture} from '../../testing/dialog-fixture';
import {ThemeEngine} from '../../theme/engine';
import {renderSolid, type SolidRender} from '../../testing/render-solid';
import {openSolid} from '../../testing/solid-session';
import {LiveDialog} from '../../ui/dialog/dialog-layout';
import {Text} from '../../ui/primitives/primitives';
import {McpManagerDialog} from './main';

const UP = '\x1b[A';
const DOWN = '\x1b[B';
const LEFT = '\x1b[D';
const RIGHT = '\x1b[C';
const ENTER = '\r';
const ESC = '\x1b';
const TAB = '\t';
const SHIFT_TAB = '\x1b[Z';
const CTRL_A = '\x01';
const CTRL_B = '\x02';
const CTRL_E = '\x05';
const CTRL_I = '\x1b[105;5u';
const CTRL_R = '\x12';
const CTRL_U = '\x15';
const CTRL_V = '\x16';

const makeServer = (overrides: Partial<McpManagedServer> = {}): McpManagedServer => ({
  name: 'remote',
  transport: 'http',
  source: 'manual',
  enabled: true,
  connection: 'connected',
  auth: {state: 'not-required'},
  installation: {state: 'not-applicable'},
  toolCount: 3,
  tools: [
    {name: 'mcp__remote__search', description: 'Find documentation pages'},
    {name: 'mcp__remote__fetch', description: 'Read a page URL'},
  ],
  endpoint: 'https://example.test/mcp',
  ...overrides,
});

const baseSnapshot: McpManagerSnapshot = {
  supported: true,
  configPath: '/fixture/mcp.json',
  problems: [],
  servers: [
    makeServer({
      name: 'remote',
      connection: 'stopped',
      auth: {state: 'needs-login'},
      toolCount: 0,
      tools: [],
      diagnostic: 'Not connected',
    }),
  ],
};

const catalogEntry: McpCatalogItem = {
  id: 'fixture',
  name: 'Fixture package',
  description: 'Local fixture only',
  registryListed: true,
  tested: false,
  sourceUrl: 'https://example.test/source',
  recipes: [{kind: 'npm', packageName: '@fixture/mcp', version: '1.0.0', integrity: 'sha512-fixture'}],
};

const dialogFixture = (overrides: Parameters<typeof createFixture>[0] = {}) =>
  createFixture({
    ...overrides,
    manageMcp: async (action, signal) => {
      if (action.type === 'import-scan') return {snapshot: baseSnapshot, importSources: []};
      return overrides.manageMcp?.(action, signal) ?? {snapshot: baseSnapshot};
    },
  });

async function waitLoaded(view: SolidRender) {
  await Bun.sleep(10);
  await view.flush();
}

async function renderFull(
  node: () => ReturnType<typeof McpManagerDialog>,
  opts: {client: ReturnType<typeof dialogFixture>['client']; width?: number; rows?: number; colored?: boolean},
) {
  const width = opts.width ?? 100;
  const rows = opts.rows ?? 30;
  let themeEngine: ThemeEngine | undefined;
  if (opts.colored !== false) {
    themeEngine = new ThemeEngine({env: {COLORTERM: 'truecolor'}, systemDarkPreference: true});
    await themeEngine.initialize();
  }
  const view = await renderSolid(
    () => (
      <LiveDialog rows={rows} fullScreen>
        {node()}
      </LiveDialog>
    ),
    {client: opts.client, width, rows, themeEngine},
  );
  await waitLoaded(view);
  return view;
}

const isSelectedLine = (line: string) => {
  const trimmed = line.trimStart();
  return trimmed.startsWith('┃ ') || trimmed.startsWith('> ');
};

const choose = async (view: SolidRender, label: string) => {
  for (let i = 0; i < 24; i++) await view.press(UP);
  for (let n = 0; n < 36; n++) {
    const active = view.frame().split('\n').find(isSelectedLine);
    if (active?.includes(label)) {
      await view.press(ENTER);
      return;
    }
    await view.press(DOWN);
  }
  throw new Error(`Menu choice missing: ${label}\n${view.frame()}`);
};

const focusRow = async (view: SolidRender, label: string) => {
  for (let i = 0; i < 24; i++) await view.press(UP);
  for (let n = 0; n < 36; n++) {
    const active = view.frame().split('\n').find(isSelectedLine);
    if (active?.includes(label)) return;
    await view.press(DOWN);
  }
  throw new Error(`Row not found: ${label}\n${view.frame()}`);
};

const findTextCellCoords = (view: {frame(): string}, needle: string) => {
  const lines = view.frame().split('\n');
  for (let row = 0; row < lines.length; row++) {
    const line = lines[row]!;
    const idx = line.indexOf(needle);
    if (idx >= 0) {
      return {row, col: Bun.stringWidth(line.slice(0, idx)) + 1};
    }
  }
  throw new Error(`Text not found in frame: ${needle}\n${view.frame()}`);
};

describe('McpManagerDialog OpenCode UX', () => {
  test('renders 1-column full-viewport layout with always-on search (no / required) and 2-step Escape', async () => {
    const actions: McpManagementAction[] = [];
    let closed = 0;
    const mixed: McpManagerSnapshot = {
      supported: true,
      configPath: '/fixture/mcp.json',
      problems: [],
      servers: [
        makeServer({name: 'docs', source: 'registry', connection: 'connected', toolCount: 5}),
        makeServer({name: 'linear', connection: 'needs-auth', auth: {state: 'needs-login'}, toolCount: 0, tools: []}),
        makeServer({
          name: 'broken',
          transport: 'stdio',
          connection: 'failed',
          diagnostic: 'exited with code 1',
          toolCount: 0,
          tools: [],
        }),
        makeServer({name: 'plug-mcp', source: 'plugin', transport: 'stdio', connection: 'connected', toolCount: 2}),
        makeServer({name: 'offline', enabled: false, connection: 'disabled', toolCount: 0, tools: []}),
      ],
    };
    const fixture = dialogFixture({
      mcpManagerSnapshot: async () => mixed,
      manageMcp: async action => {
        actions.push(action);
        return {snapshot: mixed};
      },
    });
    const view = await renderFull(() => <McpManagerDialog width={100} onClose={() => closed++} />, {
      client: fixture.client,
      width: 100,
      rows: 24,
    });
    try {
      const frame = view.frame();
      expect(frame).toContain('Search MCP servers…');
      expect(frame).toContain('Installed (5)');
      expect(frame).toContain('Browse');
      expect(frame).toContain('Import');
      expect(frame).toContain('┃');
      expect(frame).toContain('● ');
      expect(frame).toContain('Connected ✓');
      expect(frame).toContain('Sign in required →');
      expect(frame).toContain('Failed !');
      expect(frame).toContain('Disabled ○');
      expect(frame).toContain('Plugin');
      // Zero MasterDetailPane / focus trap chrome
      expect(frame).not.toContain('Actions (click or → then Enter):');

      // Type directly without pressing '/'
      await view.press('plug');
      expect(view.frame()).toContain('plug▏');
      expect(view.frame()).toContain('plug-mcp');
      expect(view.frame()).not.toContain('linear');
      expect(view.frame()).toContain('esc clear');
      expect(actions).toHaveLength(0);

      // 1st Escape clears search query; dialog remains open
      await view.press(ESC);
      expect(closed).toBe(0);
      expect(view.frame()).toContain('linear');

      // 2nd Escape closes dialog
      await view.press(ESC);
      expect(closed).toBe(1);
    } finally {
      await view.unmount();
    }
  });

  test('Space toggles directly in place (disconnect / connect / retry / sign in) with dynamic footer label', async () => {
    const actions: McpManagementAction[] = [];
    let current: McpManagerSnapshot = {
      supported: true,
      configPath: '/fixture/mcp.json',
      problems: [],
      servers: [
        makeServer({name: 'github', connection: 'connected', toolCount: 4}),
        makeServer({name: 'offline', enabled: false, connection: 'disabled', toolCount: 0, tools: []}),
        makeServer({
          name: 'flaky',
          transport: 'stdio',
          connection: 'failed',
          diagnostic: 'Connection closed',
          toolCount: 0,
          tools: [],
        }),
        makeServer({name: 'oauth', connection: 'needs-auth', auth: {state: 'needs-login'}, toolCount: 0, tools: []}),
      ],
    };
    const fixture = dialogFixture({
      mcpManagerSnapshot: async () => current,
      manageMcp: async action => {
        actions.push(action);
        if (action.type === 'disable') {
          current = {
            ...current,
            servers: current.servers.map(s =>
              s.name === action.name ? {...s, enabled: false, connection: 'disabled'} : s,
            ),
          };
        } else if (action.type === 'enable' || action.type === 'reconnect') {
          current = {
            ...current,
            servers: current.servers.map(s =>
              s.name === action.name ? {...s, enabled: true, connection: 'connected', toolCount: 2} : s,
            ),
          };
        }
        return {snapshot: current};
      },
    });
    const view = await renderFull(() => <McpManagerDialog width={100} />, {client: fixture.client});
    try {
      // 1. Connected -> Space disconnects
      expect(view.frame()).toContain('disconnect');
      await view.press(' ');
      await waitLoaded(view);
      expect(actions[0]).toEqual({type: 'disable', name: 'github'});
      expect(view.frame()).toContain('connect');

      // 2. Disabled -> Space connects
      await focusRow(view, 'offline');
      expect(view.frame()).toContain('connect');
      await view.press(' ');
      await waitLoaded(view);
      expect(actions[1]).toEqual({type: 'enable', name: 'offline'});

      // 3. Failed -> Space retries
      await focusRow(view, 'flaky');
      expect(view.frame()).toContain('retry');
      await view.press(' ');
      await waitLoaded(view);
      expect(actions[2]).toEqual({type: 'reconnect', name: 'flaky'});

      // 4. Needs auth -> Space opens Auth flow directly
      await focusRow(view, 'oauth');
      expect(view.frame()).toContain('sign in');
      await view.press(' ');
      await waitLoaded(view);
      expect(view.frame()).toContain('Sign in to oauth');
      expect(view.frame()).toContain('Sign in with browser');

      // Esc lùi 1 bước về Installed
      await view.press(ESC);
      expect(view.frame()).toContain('Search MCP servers…');
    } finally {
      await view.unmount();
    }
  });

  test('Enter routes needs_auth directly to Auth, failed to OpenDialogErrorDetails (retry/env/back), and connected to Server Actions', async () => {
    const actions: McpManagementAction[] = [];
    let current: McpManagerSnapshot = {
      supported: true,
      configPath: '/fixture/mcp.json',
      problems: [],
      servers: [
        makeServer({
          name: 'oauth-srv',
          connection: 'needs-auth',
          auth: {state: 'needs-login'},
          toolCount: 0,
          tools: [],
        }),
        makeServer({
          name: 'bad-srv',
          transport: 'stdio',
          connection: 'failed',
          diagnostic: 'Missing value for API_KEY',
          env: [{key: 'API_KEY', kind: 'missing'}],
          toolCount: 0,
          tools: [],
        }),
        makeServer({name: 'good-srv', connection: 'connected', toolCount: 2}),
      ],
    };
    const fixture = dialogFixture({
      mcpManagerSnapshot: async () => current,
      manageMcp: async action => {
        actions.push(action);
        return {snapshot: current};
      },
    });
    const view = await renderFull(() => <McpManagerDialog width={100} />, {client: fixture.client});
    try {
      // 1. needs_auth -> Enter opens Auth directly
      await focusRow(view, 'oauth-srv');
      expect(view.frame()).toContain('sign in');
      await view.press(ENTER);
      expect(view.frame()).toContain('Sign in to oauth-srv');
      await view.press(ESC);
      expect(view.frame()).toContain('Search MCP servers…');

      // 2. failed -> Enter opens OpenDialogErrorDetails with retry ctrl+r & env ctrl+e
      await focusRow(view, 'bad-srv');
      expect(view.frame()).toContain('view error');
      await view.press(ENTER);
      expect(view.frame()).toContain('MCP server: bad-srv');
      expect(view.frame()).toContain('Missing API key or setting');
      expect(view.frame()).toContain('retry');
      expect(view.frame()).toContain('ctrl+r');
      expect(view.frame()).toContain('env');
      expect(view.frame()).toContain('ctrl+e');

      // Ctrl+R triggers retry reconnect
      await view.press(CTRL_R);
      await waitLoaded(view);
      expect(actions).toContainEqual({type: 'reconnect', name: 'bad-srv'});
      // Since reconnect still reported Missing value for API_KEY, it opens Env value prompt automatically!
      expect(view.frame()).toContain('Value for API_KEY');
      await view.press(ESC); // back to env list
      await view.press(ESC); // back to error details
      expect(view.frame()).toContain('MCP server: bad-srv');

      // Ctrl+E opens Env editor focused on API_KEY
      await view.press(CTRL_E);
      expect(view.frame()).toContain('Value for API_KEY');
      await view.press(ESC);
      await view.press(ESC);
      await view.press(ESC); // back to Installed
      expect(view.frame()).toContain('Search MCP servers…');

      // 3. connected -> Enter opens Server Actions
      await focusRow(view, 'good-srv');
      await view.press(ENTER);
      expect(view.frame()).toContain('Inspect Tools (2)');
      expect(view.frame()).toContain('Configure Env / Secrets (0)');
      expect(view.frame()).toContain('Reconnect');
      expect(view.frame()).toContain('Edit server');
      expect(view.frame()).toContain('Disable server');
      expect(view.frame()).toContain('Remove server…');

      // Enter into Inspect Tools -> live filter -> Esc clears filter -> Esc returns to Server Actions -> Esc returns to Installed
      await choose(view, 'Inspect Tools (2)');
      expect(view.frame()).toContain('mcp__remote__search');
      expect(view.frame()).toContain('mcp__remote__fetch');
      await view.press('documentation');
      expect(view.frame()).toContain('mcp__remote__search');
      expect(view.frame()).not.toContain('mcp__remote__fetch');
      await view.press(ESC); // clear filter
      expect(view.frame()).toContain('mcp__remote__fetch');
      await view.press(ESC); // back to Server Actions
      expect(view.frame()).toContain('Inspect Tools (2)');
      await view.press(ESC); // back to Installed
      expect(view.frame()).toContain('Search MCP servers…');
    } finally {
      await view.unmount();
    }
  });

  test('Smart Default shows actionable onboarding options when 0 servers are configured', async () => {
    const emptySnap: McpManagerSnapshot = {supported: true, configPath: '/fixture/mcp.json', problems: [], servers: []};
    const fixture = dialogFixture({
      mcpManagerSnapshot: async () => emptySnap,
      manageMcp: async action => {
        if (action.type === 'import-scan') return {snapshot: emptySnap, importSources: []};
        return {snapshot: emptySnap};
      },
    });
    const view = await renderFull(() => <McpManagerDialog width={100} />, {client: fixture.client});
    try {
      const frame = view.frame();
      expect(frame).toContain('GET STARTED');
      expect(frame).toContain('Browse MCP registry');
      expect(frame).toContain('Paste JSON / URL');
      expect(frame).toContain('Add local or remote server');
      expect(frame).toContain('Import from Claude / Cursor / Codex');
    } finally {
      await view.unmount();
    }
  });

  test('pasting JSON directly on root (bracketed paste & Ctrl+V) launches Paste/Review automatically', async () => {
    const actions: McpManagementAction[] = [];
    const jsonSnippet = JSON.stringify({mcpServers: {docs: {url: 'https://docs.example.test/mcp'}}});
    const fixture = dialogFixture({
      mcpManagerSnapshot: async () => baseSnapshot,
      manageMcp: async action => {
        actions.push(action);
        if (action.type === 'parse') {
          return {
            snapshot: baseSnapshot,
            candidates: [
              {
                name: 'docs',
                config: {transport: 'http', url: 'https://docs.example.test/mcp'},
                needsValue: [],
                secretKeys: [],
              },
            ],
          };
        }
        return {snapshot: baseSnapshot};
      },
    });
    const view = await renderFull(() => <McpManagerDialog width={100} readClipboard={async () => jsonSnippet} />, {
      client: fixture.client,
    });
    try {
      // 1. Bracketed paste JSON directly on root screen
      await view.mockInput.pasteBracketedText(jsonSnippet);
      await waitLoaded(view);
      expect(actions).toContainEqual({type: 'parse', text: jsonSnippet});
      expect(view.frame()).toContain('Preview docs');
      await view.press(ESC); // back to paste
      await view.press(ESC); // discard prompt (draft present)
      expect(view.frame()).toContain('Discard pasted setup?');
      await view.press(RIGHT); // focus Discard draft
      await view.press(ENTER); // back to Installed
      expect(view.frame()).toContain('Search MCP servers…');

      // 2. Ctrl+V triggers quick paste from clipboard
      await view.press(CTRL_V);
      await waitLoaded(view);
      expect(actions.filter(a => a.type === 'parse')).toHaveLength(2);
      expect(view.frame()).toContain('Preview docs');
    } finally {
      await view.unmount();
    }
  });

  test('AuthWizard masks secrets, never leaks raw errors, supports GitHub PAT and OAuth fallback', async () => {
    const actions: McpManagementAction[] = [];
    const seenFrames: string[] = [];
    const oauthSnap: McpManagerSnapshot = {
      ...baseSnapshot,
      servers: [
        makeServer({
          name: 'remote',
          connection: 'needs-auth',
          auth: {state: 'needs-login'},
          endpoint: 'https://api.example.test/mcp',
          toolCount: 0,
          tools: [],
        }),
      ],
    };
    let mode: 'fail-secret' | 'registration-denied' | 'fallback-oauth' = 'fail-secret';
    const fixture = dialogFixture({
      mcpManagerSnapshot: async () => oauthSnap,
      manageMcp: async action => {
        actions.push(action);
        if (mode === 'fail-secret' && action.type === 'credentials') {
          throw new Error('Bearer private-secret https://auth.test/?code=private-secret');
        }
        if (mode === 'registration-denied' && action.type === 'login') {
          throw new McpManagementError('AUTH', 'The OAuth provider refused to register Cosmew (HTTP 403).');
        }
        if (mode === 'fallback-oauth' && action.type === 'login' && !action.bearer) {
          throw new McpManagementError('INVALID_INPUT', MCP_OAUTH_ISSUES['client-registration-required']);
        }
        return {
          snapshot: {
            ...oauthSnap,
            servers: [{...oauthSnap.servers[0]!, connection: 'connected', auth: {state: 'authorized'}}],
          },
        };
      },
    });
    const view = await renderFull(() => <McpManagerDialog width={100} />, {client: fixture.client});
    try {
      // Enter on needs-auth -> opens AuthWizard directly
      await view.press(ENTER);
      await choose(view, 'Enter an API key or token…');
      await view.press('private-secret');
      seenFrames.push(view.frame());
      expect(view.frame()).toContain('••••');
      expect(view.frame()).not.toContain('private-secret');
      await view.press(ENTER);
      await waitLoaded(view);
      seenFrames.push(view.frame());
      expect(actions[0]).toEqual({
        type: 'credentials',
        name: 'remote',
        bearer: 'private-secret',
        expectedEndpoint: 'https://api.example.test/mcp',
      });
      expect(view.frame()).toContain('Could not save the API key.');
      expect(seenFrames.join('\n')).not.toContain('private-secret');

      // A registration denial is displayed instead of forcing the token prompt.
      mode = 'registration-denied';
      await view.press(ESC); // back to choose
      await choose(view, 'Sign in with browser');
      await waitLoaded(view);
      expect(view.frame()).toContain('HTTP 403');
      expect(view.frame()).toContain('Sign in with browser');

      // Providers without a compatible browser flow can still use the token fallback.
      mode = 'fallback-oauth';
      await choose(view, 'Sign in with browser');
      await waitLoaded(view);
      expect(view.frame()).toContain('Browser sign-in isn’t available for remote.');
      await view.press(CTRL_U);
      await view.press('fallback-token-xyz');
      expect(view.frame()).toContain('••••');
      expect(view.frame()).not.toContain('fallback-token-xyz');
      await view.press(ENTER);
      await waitLoaded(view);
      expect(actions.at(-1)).toEqual({
        type: 'credentials',
        name: 'remote',
        bearer: 'fallback-token-xyz',
        expectedEndpoint: 'https://api.example.test/mcp',
      });
    } finally {
      await view.unmount();
    }

    // GitHub PAT goes straight to token prompt without browser login
    const patActions: McpManagementAction[] = [];
    const ghSnap: McpManagerSnapshot = {
      ...baseSnapshot,
      servers: [
        makeServer({
          name: 'github',
          connection: 'needs-auth',
          auth: {state: 'needs-login', method: 'github-pat'},
          toolCount: 0,
          tools: [],
        }),
      ],
    };
    const ghFixture = dialogFixture({
      mcpManagerSnapshot: async () => ghSnap,
      manageMcp: async action => {
        patActions.push(action);
        return {snapshot: ghSnap};
      },
    });
    const ghView = await renderFull(() => <McpManagerDialog width={100} />, {client: ghFixture.client});
    try {
      await ghView.press(ENTER);
      expect(ghView.frame()).toContain('GitHub access token for github');
      expect(ghView.frame()).not.toContain('Sign in with browser');
      await ghView.press('fixture-pat');
      expect(ghView.frame()).toContain('••••');
      expect(ghView.frame()).not.toContain('fixture-pat');
      await ghView.press(ENTER);
      await waitLoaded(ghView);
      expect(patActions).toEqual([{type: 'login', name: 'github', bearer: 'fixture-pat'}]);
    } finally {
      await ghView.unmount();
    }
  });

  test('Browse tab (Ctrl+B) filters locally, sends explicit registry search + pagination, and confirms pinned npm install', async () => {
    const actions: McpManagementAction[] = [];
    const fixture = dialogFixture({
      mcpManagerSnapshot: async () => baseSnapshot,
      manageMcp: async action => {
        actions.push(action);
        if (action.type === 'recommended') return {snapshot: baseSnapshot, entries: [catalogEntry]};
        if (action.type === 'search') {
          const searchCalls = actions.filter(a => a.type === 'search').length;
          return {
            snapshot: baseSnapshot,
            entries: [catalogEntry],
            ...(searchCalls === 1 ? {nextCursor: 'opaque:page2'} : {}),
          };
        }
        return {snapshot: baseSnapshot};
      },
    });
    const view = await renderFull(() => <McpManagerDialog width={100} />, {client: fixture.client});
    try {
      await view.press(CTRL_B);
      await waitLoaded(view);
      expect(actions).toEqual([{type: 'recommended'}]);
      expect(view.frame()).toContain('Fixture package');

      // Typing filters locally without calling backend search
      await view.press('docs query');
      expect(actions.filter(a => a.type === 'search')).toHaveLength(0);
      // Explicit search option appears when no local match; Enter submits query
      expect(view.frame()).toContain('Search MCP registry for "docs query"');
      await view.press(ENTER);
      await waitLoaded(view);
      expect(actions.filter(a => a.type === 'search')).toEqual([{type: 'search', query: 'docs query'}]);

      // Clear search box to see pagination option
      await view.press(ESC);
      expect(view.frame()).toContain('Load more MCPs…');
      await choose(view, 'Load more MCPs…');
      await waitLoaded(view);
      expect(actions.filter(a => a.type === 'search')).toEqual([
        {type: 'search', query: 'docs query'},
        {type: 'search', query: 'docs query', cursor: 'opaque:page2'},
      ]);

      // Selecting catalog item shows confirmation without installing yet; rename validates input
      await choose(view, 'Fixture package');
      expect(view.frame()).toContain('Runs locally via npm: @fixture/mcp@1.0.0');
      expect(actions.filter(a => a.type === 'install')).toHaveLength(0);
      await choose(view, 'Change display name');
      await view.press(CTRL_U);
      await view.press('bad.name');
      await view.press(ENTER);
      expect(view.frame()).toContain('Use 1–32 letters');
      await view.press(CTRL_U);
      await view.press('chosen');
      await view.press(ENTER);
      expect(view.frame()).toContain("Add & Connect as 'chosen'");
      await view.press(ENTER);
      await waitLoaded(view);
      expect(actions.at(-1)).toEqual({
        type: 'install',
        name: 'chosen',
        packageName: '@fixture/mcp',
        version: '1.0.0',
        integrity: 'sha512-fixture',
        catalogId: 'fixture',
      });
    } finally {
      await view.unmount();
    }
  });

  test('Browse manual recipe auto-parses suggestedSnippet into CandidateReview', async () => {
    const actions: McpManagementAction[] = [];
    const playwrightItem: McpCatalogItem = {
      id: 'playwright',
      name: 'Playwright',
      description: 'Automate Chromium',
      registryListed: false,
      tested: false,
      recipes: [{kind: 'manual', reason: 'Run via npx', suggestedSnippet: 'npx @playwright/mcp@latest'}],
    };
    const fixture = dialogFixture({
      mcpManagerSnapshot: async () => baseSnapshot,
      manageMcp: async action => {
        actions.push(action);
        if (action.type === 'recommended') return {snapshot: baseSnapshot, entries: [playwrightItem]};
        if (action.type === 'parse') {
          return {
            snapshot: baseSnapshot,
            candidates: [
              {
                name: 'playwright',
                config: {transport: 'stdio', command: 'npx', args: ['@playwright/mcp@latest']},
                needsValue: [],
                secretKeys: [],
              },
            ],
          };
        }
        return {snapshot: baseSnapshot};
      },
    });
    const view = await renderFull(() => <McpManagerDialog width={100} />, {client: fixture.client});
    try {
      await view.press(CTRL_B);
      await waitLoaded(view);
      await view.press(ENTER);
      await waitLoaded(view);
      expect(actions).toContainEqual({type: 'parse', text: 'npx @playwright/mcp@latest'});
      expect(view.frame()).toContain('Preview playwright');
    } finally {
      await view.unmount();
    }
  });

  test('Ctrl+A manual add (HTTP + stdio mid-line editing), edit, and safe remove confirmation', async () => {
    const actions: McpManagementAction[] = [];
    const connectedSnap: McpManagerSnapshot = {
      ...baseSnapshot,
      servers: [makeServer({name: 'remote', connection: 'connected', endpoint: 'https://example.test/old'})],
    };
    const fixture = dialogFixture({
      mcpManagerSnapshot: async () => connectedSnap,
      manageMcp: async action => {
        actions.push(action);
        return {snapshot: connectedSnap};
      },
    });
    const view = await renderFull(() => <McpManagerDialog width={100} />, {client: fixture.client});
    try {
      // 1. Ctrl+A -> Add HTTP server (validates URL & auto-suggests name)
      await view.press(CTRL_A);
      await choose(view, 'Online service (HTTP URL)');
      await view.press('not-a-url');
      await view.press(ENTER);
      expect(view.frame()).toContain('Enter a valid http:// or https:// address');
      await view.press(CTRL_U);
      await view.press('https://developers.openai.com/mcp');
      await view.press(ENTER);
      expect(view.frame()).toContain('developers-openai-com');
      // Shift+Tab navigates back keeping values
      await view.press(SHIFT_TAB);
      expect(view.frame()).toContain('https://developers.openai.com/mcp');
      await view.press(ENTER);
      await view.press(ENTER);
      expect(view.frame()).toContain("Add and connect 'developers-openai-com'");
      expect(actions).toHaveLength(0);
      await view.press(ENTER);
      await waitLoaded(view);
      expect(actions[0]).toEqual({
        type: 'add',
        name: 'developers-openai-com',
        config: {transport: 'http', url: 'https://developers.openai.com/mcp', enabled: true},
      });

      // 2. Ctrl+A -> Add local stdio with mid-line cursor editing & natural args
      await view.press(CTRL_A);
      await choose(view, 'Local command (stdio)');
      await view.press('nat-srv');
      await view.press(ENTER);
      await view.press('nodx');
      await view.press(LEFT);
      await view.press('e');
      await view.press(RIGHT);
      await view.press('\x7f');
      await view.press(ENTER);
      await view.press('-y @example/srv --root "my dir"');
      await view.press(ENTER);
      expect(view.frame()).toContain("Add and start local tool 'nat-srv' (node -y @example/srv --root my dir)");
      await view.press(ENTER);
      await waitLoaded(view);
      expect(actions[1]).toEqual({
        type: 'add',
        name: 'nat-srv',
        config: {transport: 'stdio', command: 'node', args: ['-y', '@example/srv', '--root', 'my dir'], enabled: true},
      });

      // 3. Edit remote endpoint & Remove with default focus on Cancel
      await focusRow(view, 'remote');
      await view.press(ENTER);
      await choose(view, 'Edit server');
      expect(view.frame()).toContain('https://example.test/old');
      await view.press(ENTER);
      expect(view.frame()).toContain('Old headers are cleared');
      await view.press(ENTER);
      await waitLoaded(view);
      expect(actions[2]).toEqual({
        type: 'edit',
        name: 'remote',
        config: {transport: 'http', url: 'https://example.test/old', enabled: true},
      });

      await choose(view, 'Remove server…');
      expect(view.frame()).toContain('deleted from your keychain');
      expect(view.frame()).toContain('sign you out');
      // Default focus is Cancel -> Enter does NOT remove!
      await view.press(ENTER);
      expect(actions).toHaveLength(3);

      await choose(view, 'Remove server…');
      await view.press(RIGHT); // move to Remove button
      await view.press(ENTER);
      await waitLoaded(view);
      expect(actions[3]).toEqual({type: 'remove', name: 'remote'});
    } finally {
      await view.unmount();
    }
  });

  test('Esc aborts in-flight action once and drains before allowing another call', async () => {
    let signal: AbortSignal | undefined;
    let finish!: () => void;
    let calls = 0;
    const connectedSnap: McpManagerSnapshot = {
      ...baseSnapshot,
      servers: [makeServer({name: 'remote', connection: 'connected'})],
    };
    const fixture = dialogFixture({
      mcpManagerSnapshot: async () => connectedSnap,
      manageMcp: async (_action, currentSignal) => {
        calls++;
        signal = currentSignal;
        await new Promise<void>(resolve => {
          finish = resolve;
        });
        return {snapshot: connectedSnap};
      },
    });
    const view = await renderFull(() => <McpManagerDialog width={100} />, {client: fixture.client});
    try {
      await view.press(' ');
      expect(view.frame()).toContain('Connecting …');
      await view.press(ESC);
      expect(signal?.aborted).toBe(true);
      expect(view.frame()).toContain('waiting for cleanup');
      await view.press(' ');
      expect(calls).toBe(1);
      finish();
      await waitLoaded(view);
      expect(view.frame()).toContain('Cancelled. Check current state');
    } finally {
      await view.unmount();
    }
  });

  test('configuration problems view displays all issues and load errors allow Ctrl+R retry without false fallback', async () => {
    const withProblems: McpManagerSnapshot = {
      ...baseSnapshot,
      problems: ['First issue', 'Second issue', 'Third issue'],
    };
    const fixture = dialogFixture({mcpManagerSnapshot: async () => withProblems});
    const view = await renderFull(() => <McpManagerDialog width={90} />, {client: fixture.client});
    try {
      expect(view.frame()).toContain('Configuration issues (3)');
      await choose(view, 'Configuration issues');
      expect(view.frame()).toContain('First issue');
      expect(view.frame()).toContain('Third issue');
      await view.press(ESC);
      expect(view.frame()).toContain('Search MCP servers…');
    } finally {
      await view.unmount();
    }

    let reads = 0;
    const errFixture = dialogFixture({
      mcpManagerSnapshot: async () => {
        if (++reads === 1) throw new Error('private endpoint error');
        return baseSnapshot;
      },
    });
    const errView = await renderFull(
      () => <McpManagerDialog width={80} fallback={<Text>Legacy read-only fallback</Text>} />,
      {client: errFixture.client, width: 80},
    );
    try {
      expect(errView.frame()).toContain('Retry loading MCP servers');
      expect(errView.frame()).not.toContain('Legacy read-only fallback');
      expect(errView.frame()).not.toContain('private endpoint');
      await errView.press(CTRL_R);
      await waitLoaded(errView);
      expect(errView.frame()).toContain('remote');
      expect(reads).toBe(2);
    } finally {
      await errView.unmount();
    }
  });

  test('mouse 1-click switches tabs, selects server row, clicks footer actions and header esc', async () => {
    let closed = 0;
    const connectedSnap: McpManagerSnapshot = {
      ...baseSnapshot,
      servers: [makeServer({name: 'github', connection: 'connected', toolCount: 2})],
    };
    const fixture = dialogFixture({
      mcpManagerSnapshot: async () => connectedSnap,
      manageMcp: async action => {
        if (action.type === 'recommended') return {snapshot: connectedSnap, entries: [catalogEntry]};
        return {snapshot: connectedSnap, importSources: []};
      },
    });
    const view = await renderFull(() => <McpManagerDialog width={100} onClose={() => closed++} />, {
      client: fixture.client,
    });
    try {
      // Click Browse tab
      const browsePos = findTextCellCoords(view, 'Browse');
      await view.mockMouse.click(browsePos.col, browsePos.row);
      await waitLoaded(view);
      expect(view.frame()).toContain('Search MCP registry…');
      expect(view.frame()).toContain('Fixture package');

      // Click Import tab
      const importPos = findTextCellCoords(view, 'Import');
      await view.mockMouse.click(importPos.col, importPos.row);
      await waitLoaded(view);
      expect(view.frame()).toContain('Filter detected apps…');

      // Click Installed tab
      const instPos = findTextCellCoords(view, 'Installed (1)');
      await view.mockMouse.click(instPos.col, instPos.row);
      await waitLoaded(view);
      expect(view.frame()).toContain('github');

      // 1-click row opens Server Actions directly
      const rowPos = findTextCellCoords(view, 'github');
      await view.mockMouse.click(rowPos.col, rowPos.row);
      await waitLoaded(view);
      expect(view.frame()).toContain('Inspect Tools (2)');

      // Click header 'esc back' returns to Installed
      const backPos = findTextCellCoords(view, 'esc back');
      await view.mockMouse.click(backPos.col, backPos.row);
      await waitLoaded(view);
      expect(view.frame()).toContain('Search MCP servers…');

      // Click header 'esc' closes dialog
      const closePos = findTextCellCoords(view, 'esc');
      await view.mockMouse.click(closePos.col, closePos.row);
      await waitLoaded(view);
      expect(closed).toBe(1);
    } finally {
      await view.unmount();
    }
  });

  test('Tab / Shift+Tab switches Installed -> Browse -> Import tabs in standalone mode', async () => {
    const fixture = dialogFixture({
      mcpManagerSnapshot: async () => baseSnapshot,
      manageMcp: async action => ({
        snapshot: baseSnapshot,
        entries: action.type === 'recommended' ? [catalogEntry] : undefined,
        importSources: [],
      }),
    });
    const view = await renderFull(() => <McpManagerDialog width={100} />, {client: fixture.client});
    try {
      expect(view.frame()).toContain('Search MCP servers…');
      await view.press(TAB);
      await waitLoaded(view);
      expect(view.frame()).toContain('Search MCP registry…');
      await view.press(TAB);
      await waitLoaded(view);
      expect(view.frame()).toContain('Filter detected apps…');
      await view.press(SHIFT_TAB);
      await waitLoaded(view);
      expect(view.frame()).toContain('Search MCP registry…');
      await view.press(CTRL_I);
      await waitLoaded(view);
      expect(view.frame()).toContain('Filter detected apps…');
    } finally {
      await view.unmount();
    }
  });

  test('/mcp add opens Paste setup directly and saves local server off when requested', async () => {
    const actions: McpManagementAction[] = [];
    const config = {transport: 'stdio' as const, command: 'npx', args: ['-y', '@example/peekaboo']};
    const {client} = dialogFixture({
      mcpManagerSnapshot: async () => baseSnapshot,
      manageMcp: async action => {
        actions.push(action);
        if (action.type === 'parse') {
          return {snapshot: baseSnapshot, candidates: [{name: 'peekaboo', config, needsValue: [], secretKeys: []}]};
        }
        return {
          snapshot: {
            ...baseSnapshot,
            servers: [
              ...baseSnapshot.servers,
              makeServer({
                name: 'peekaboo',
                transport: 'stdio',
                enabled: false,
                connection: 'disabled',
                auth: {state: 'not-required'},
                toolCount: 0,
                tools: [],
              }),
            ],
          },
        };
      },
    });
    const ui = await openSolid(client, {width: 100, rows: 28});
    try {
      await ui.executeSlashCommand('/mcp add');
      await ui.waitFor('Paste MCP setup');
      await ui.type('npx -y @example/peekaboo');
      await ui.press(ENTER);
      await ui.waitFor('Preview peekaboo');
      await ui.press(DOWN);
      await ui.press(ENTER);
      await ui.waitFor('Confirm setup');
      await ui.press(DOWN);
      await ui.press(ENTER);
      await ui.waitFor('Saved peekaboo.');
      expect(actions[1]).toEqual({
        type: 'add',
        name: 'peekaboo',
        config: {...config, env: {}, enabled: false},
      });
    } finally {
      await ui.close();
    }
  });

  test('managed installations omit Edit server and describe package cleanup on Remove', async () => {
    const managed: McpManagerSnapshot = {
      ...baseSnapshot,
      servers: [
        makeServer({
          name: 'managed',
          transport: 'stdio',
          connection: 'connected',
          installation: {state: 'ready', id: 'managed-1', packageName: '@fixture/mcp', version: '1.0.0'},
        }),
      ],
    };
    const fixture = dialogFixture({mcpManagerSnapshot: async () => managed});
    const view = await renderFull(() => <McpManagerDialog width={90} />, {client: fixture.client, width: 90});
    try {
      await view.press(ENTER);
      expect(view.frame()).not.toContain('Edit server');
      expect(view.frame()).toContain('1.0.0');
      await choose(view, 'Remove server…');
      expect(view.frame().replace(/\s+/g, ' ')).toContain('The managed package installed for it is removed too.');
    } finally {
      await view.unmount();
    }
  });

  for (const [width, rows] of [
    [40, 15],
    [80, 24],
    [120, 40],
  ] as const) {
    test(`full-viewport 1-column layout fits cleanly inside ${width}x${rows}`, async () => {
      const many: McpManagerSnapshot = {
        supported: true,
        configPath: '/fixture/mcp.json',
        problems: [],
        servers: Array.from({length: 12}, (_, i) =>
          makeServer({
            name: `server-${String(i + 1).padStart(2, '0')}`,
            connection: i % 3 === 0 ? 'connected' : i % 3 === 1 ? 'needs-auth' : 'failed',
            auth: i % 3 === 1 ? {state: 'needs-login'} : {state: 'not-required'},
            diagnostic: i % 3 === 2 ? 'Connection timed out' : undefined,
          }),
        ),
      };
      const fixture = dialogFixture({mcpManagerSnapshot: async () => many});
      const view = await renderFull(() => <McpManagerDialog width={width} />, {
        client: fixture.client,
        width,
        rows,
      });
      try {
        const lines = view.frame().split('\n');
        expect(lines.length).toBeLessThanOrEqual(rows);
        for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(width);
        expect(view.frame()).toContain('server-01');
      } finally {
        await view.unmount();
      }
    });
  }

  test('embedded mode applies yieldTabToParent and embeddedTabStrip consistently across Installed, Browse, and Import tabs', async () => {
    const fixture = dialogFixture({
      mcpManagerSnapshot: async () => baseSnapshot,
      manageMcp: async action => ({
        snapshot: baseSnapshot,
        entries: action.type === 'recommended' ? [catalogEntry] : undefined,
        importSources: [],
      }),
    });
    const view = await renderFull(() => <McpManagerDialog width={100} embedded />, {
      client: fixture.client,
      width: 100,
    });
    const footerLine = () => view.frame().trimEnd().split('\n').at(-1) ?? '';
    try {
      // 1. Installed tab: embedded tab strip rendered via subheader, Tab yields (no inner tab switch or footer tab hint)
      expect(view.frame()).toContain('Installed (1)');
      expect(view.frame()).toContain('Browse');
      expect(view.frame()).toContain('Import');
      expect(footerLine()).not.toContain(' tab');
      await view.press(TAB);
      await waitLoaded(view);
      expect(view.frame()).toContain('Search MCP servers…');

      // 2. Browse tab: same embedded subheader tab strip and Tab still yields instead of cycling inner tabs
      await view.press(CTRL_B);
      await waitLoaded(view);
      expect(view.frame()).toContain('Search MCP registry…');
      expect(view.frame()).toContain('Installed (1)');
      expect(view.frame()).toContain('Browse (1)');
      expect(view.frame()).toContain('Import');
      expect(footerLine()).not.toContain(' tab');
      await view.press(TAB);
      await waitLoaded(view);
      expect(view.frame()).toContain('Search MCP registry…');

      // 3. Import tab: same embedded subheader tab strip and Tab still yields instead of cycling inner tabs
      await view.press(CTRL_I);
      await waitLoaded(view);
      expect(view.frame()).toContain('Filter detected apps…');
      expect(view.frame()).toContain('Installed (1)');
      expect(view.frame()).toContain('Browse (1)');
      expect(view.frame()).toContain('Import');
      expect(footerLine()).not.toContain(' tab');
      await view.press(TAB);
      await waitLoaded(view);
      expect(view.frame()).toContain('Filter detected apps…');

      // Mouse click on embeddedTabStrip still navigates across all three tabs
      const instPos = findTextCellCoords(view, 'Installed (1)');
      await view.mockMouse.click(instPos.col, instPos.row);
      await waitLoaded(view);
      expect(view.frame()).toContain('Search MCP servers…');
    } finally {
      await view.unmount();
    }
  });
});
