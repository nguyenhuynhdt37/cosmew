/** @jsxImportSource @opentui/solid */
import {describe, expect, test} from 'bun:test';
import type {
  InstalledPluginView,
  PluginCatalogItem,
  PluginDoctorReport,
  PluginImportSource,
  PluginManagementAction,
  PluginMarketplaceView,
  PluginSnapshot,
} from '@cosmew/contracts';
import {ThemeEngine} from '../../theme/engine';
import {dialogFixture} from '../../testing/dialog-fixture';
import {renderSolid, type SolidRender} from '../../testing/render-solid';
import {LiveDialog} from '../../ui/dialog/dialog-layout';
import {PluginDoctorDialog} from './views/plugin-doctor';
import {PluginTrustConfirmDialog} from './views/plugin-detail';
import {PluginsDialog} from './main';

const ENTER = '\r';
const ESC = '\x1b';
const TAB = '\t';
const SHIFT_TAB = '\x1b[Z';
const UP = '\x1b[A';
const DOWN = '\x1b[B';
const RIGHT = '\x1b[C';
const CTRL_A = '\x01';
const CTRL_F = '\x06';
const CTRL_G = '\x07';
const CTRL_R = '\x12';

const mutatingActions = (actions: readonly PluginManagementAction[]) =>
  actions.filter(action => action.type !== 'import-scan' && action.type !== 'recommended' && action.type !== 'search');

async function flushAsync(view: SolidRender) {
  await Bun.sleep(15);
  await view.flush();
}

const hex = (color: {toInts(): number[]}) =>
  '#' +
  color
    .toInts()
    .slice(0, 3)
    .map(value => value.toString(16).padStart(2, '0'))
    .join('');

function locateText(view: SolidRender, needle: string): {row: number; column: number} {
  const lines = view.frame().split('\n');
  for (let row = 0; row < lines.length; row++) {
    const index = lines[row]!.indexOf(needle);
    if (index >= 0) {
      return {row, column: Bun.stringWidth(lines[row]!.slice(0, index))};
    }
  }
  throw new Error(`Expected ${JSON.stringify(needle)} in frame:\n${view.frame()}`);
}

async function clickText(view: SolidRender, needle: string) {
  const pos = locateText(view, needle);
  await view.mockMouse.click(pos.column + 1, pos.row);
  await view.flush();
}

function spanFor(view: SolidRender, needle: string) {
  for (const line of view.captureSpans().lines) {
    const match = line.spans.find(span => span.text.includes(needle));
    if (match) return match;
  }
  throw new Error(`Expected span containing ${JSON.stringify(needle)} in frame:\n${view.frame()}`);
}

async function createColorTheme() {
  const engine = new ThemeEngine({env: {FORCE_COLOR: '3', COLORTERM: 'truecolor'}, systemDarkPreference: true});
  await engine.setTheme('dark');
  return engine;
}

function makePlugin(overrides: Partial<InstalledPluginView> & {id: string}): InstalledPluginView {
  return {
    name: overrides.id,
    version: '1.0.0',
    description: 'Sample plugin description',
    path: `/fixture/plugins/${overrides.id}`,
    trustedHash: '1111222233334444',
    installedAt: '2026-12-01T00:00:00Z',
    enabled: true,
    trustState: 'trusted',
    contentHash: '1111222233334444',
    counts: {skills: 1, commands: 0, agents: 0, hooks: 0, mcpServers: 0},
    grants: [],
    diagnostics: [],
    ...overrides,
  };
}

const OFFICIAL_MARKETPLACE: PluginMarketplaceView = {
  name: 'official',
  description: 'Official curated plugin catalog.',
  format: 'claude',
  source: 'anthropics/claude-plugins-official',
  updatedAt: '2026-12-06',
  plugins: [
    {
      name: 'hookify',
      description: 'Rule-based hooks for Cosmew',
      category: 'productivity',
      sourceSummary: './plugins/hookify',
    },
    {
      name: 'security-guidance',
      description: 'Warn about insecure edits',
      category: 'security',
      sourceSummary: './plugins/security-guidance',
    },
  ],
};

const COMMUNITY_MARKETPLACE: PluginMarketplaceView = {
  name: 'community',
  description: 'Community packs.',
  format: 'claude',
  source: 'community/packs',
  updatedAt: '2026-12-06',
  plugins: [
    {
      name: 'sql-helper',
      description: 'Database helpers',
      category: 'development',
      sourceSummary: './plugins/sql-helper',
    },
  ],
};

function makeLargeCatalog(count = 275): PluginCatalogItem[] {
  const categories = ['apps', 'development', 'security', 'productivity', 'design', 'lsp'];
  const items: PluginCatalogItem[] = [
    {
      id: 'chrome-devtools-mcp@claude-plugins-official',
      name: 'chrome-devtools-mcp',
      displayName: 'Chrome DevTools MCP',
      description: 'Inspect live Chrome tabs, console logs, and network traces',
      category: 'development',
      provides: ['mcp', 'hooks'],
      sourceKind: 'curated',
      marketplace: 'claude-plugins-official',
      installSpec: 'chrome-devtools-mcp@claude-plugins-official',
      sourceSummary: './plugins/chrome-devtools-mcp',
      author: 'ChromeDevTools',
      version: '1.4.0',
      tested: false,
    },
    {
      id: 'chrome-bookmarks@claude-plugins-official',
      name: 'chrome-bookmarks',
      displayName: 'Chrome Bookmarks',
      description: 'Search browser bookmarks inside Cosmew',
      category: 'productivity',
      provides: ['skills'],
      sourceKind: 'curated',
      marketplace: 'claude-plugins-official',
      installSpec: 'chrome-bookmarks@claude-plugins-official',
      sourceSummary: './plugins/chrome-bookmarks',
      tested: false,
    },
  ];
  for (let i = items.length; i < count; i++) {
    const cat = categories[i % categories.length]!;
    const slug = `plugin-${String(i).padStart(3, '0')}`;
    items.push({
      id: `${slug}@claude-plugins-official`,
      name: slug,
      description: `Curated ${cat} workflow capability #${i}`,
      category: cat,
      provides: cat === 'lsp' ? ['lsp'] : cat === 'apps' ? ['mcp'] : ['skills'],
      sourceKind: 'curated',
      marketplace: 'claude-plugins-official',
      installSpec: `${slug}@claude-plugins-official`,
      sourceSummary: `./plugins/${slug}`,
      tested: false,
    });
  }
  return items;
}

test('Vietnamese plugin diagnostics keep the MCP server identifier and raw diagnostic', async () => {
  const plugin = makePlugin({id: 'docs'});
  const {client} = dialogFixture();
  client.updateUserPreferences({uiLanguage: 'vi'});
  const view = await renderSolid(
    () => (
      <LiveDialog rows={20} fullScreen>
        <PluginDoctorDialog
          plugin={plugin}
          report={{
            pluginId: plugin.id,
            status: 'warning',
            checks: [
              {
                id: 'mcp:docs-server',
                kind: 'mcp',
                status: 'warn',
                summary: 'MCP server "docs-server" requires authentication.',
                detail: 'HTTP 401 from https://fixture.invalid',
              },
            ],
          }}
          width={80}
          onClose={() => {}}
          onQuickFix={() => {}}
          onRerun={() => {}}
        />
      </LiveDialog>
    ),
    {client, width: 80, rows: 20},
  );
  try {
    expect(view.frame()).toContain('Máy chủ MCP "docs-server" yêu cầu xác thực.');
    expect(view.frame()).toContain('HTTP 401 from https://fixture.invalid');
  } finally {
    await view.unmount();
  }
});

describe('Plugins OpenCode Full-Viewport 1-Column UX', () => {
  test('Smart Default opens Browse directly when 0 installed, filters 275 plugins by typing "chrome" without "/", navigates ↑/↓ simultaneously, and supports 2-step Esc', async () => {
    const catalog = makeLargeCatalog(275);
    let closed = 0;
    const snap: PluginSnapshot = {
      supported: true,
      directory: '/fixture/plugins',
      untrustedCount: 0,
      diagnostics: [],
      plugins: [],
      marketplaces: [],
    };
    const fixture = dialogFixture({
      plugins: () => snap,
      managePlugin: async action => {
        if (action.type === 'recommended') {
          return {ok: true, message: 'Loaded 275 plugins.', entries: catalog, snapshot: snap};
        }
        if (action.type === 'import-scan') {
          return {ok: true, message: 'Scanned', importSources: [], snapshot: snap};
        }
        return {ok: true, message: 'ok', snapshot: snap};
      },
    });
    const themeEngine = await createColorTheme();

    const view = await renderSolid(
      () => (
        <LiveDialog rows={32} fullScreen>
          <PluginsDialog
            width={116}
            onClose={() => {
              closed++;
            }}
          />
        </LiveDialog>
      ),
      {client: fixture.client, themeEngine, width: 116, rows: 32},
    );

    try {
      await flushAsync(view);
      const initial = view.frame();

      // Opens straight into Browse with always-on search & 1-line tab strip (never an empty Installed screen).
      expect(initial).toContain('Search 275 plugins & apps…');
      expect(initial).toContain('Installed (0)');
      expect(initial).toContain('Browse (275)');
      expect(initial).toContain('Marketplaces (0)');
      expect(initial).toContain('┃');
      expect(initial).toContain('APPS');
      expect(initial).toContain('install');
      expect(initial).toContain('ctrl+a');
      expect(initial).toContain('github');
      expect(initial).toContain('ctrl+g');
      expect(initial).toContain('refresh');
      expect(initial).toContain('ctrl+r');
      // Zero legacy master-detail chrome or search box borders.
      expect(initial).not.toContain('╭───');
      expect(initial).not.toContain('Press /');

      // Type "chrome" directly without pressing '/' → fuzzy matches immediately and flattens categories.
      await view.mockInput.typeText('chrome');
      await view.flush();
      const filtered = view.frame();
      expect(filtered).toContain('chrome-devtools-mcp');
      expect(filtered).toContain('chrome-bookmarks');
      expect(filtered).not.toContain('plugin-005');
      expect(filtered).toContain('esc clear');
      // Fixed detail strip shows context & SHA-256 note for active item.
      expect(filtered).toContain('Chrome DevTools MCP');
      expect(filtered).toContain('SHA-256 security:');

      // Simultaneous ↑/↓ navigation while search query stays active.
      await view.press(DOWN);
      expect(view.frame()).toContain('Chrome Bookmarks');
      await view.press(UP);
      expect(view.frame()).toContain('Chrome DevTools MCP');

      // 2-step Esc: 1st Esc clears query (does NOT close); 2nd Esc closes dialog.
      await view.press(ESC);
      expect(closed).toBe(0);
      expect(view.frame()).toContain('Search 275 plugins & apps…');
      expect(view.frame()).toContain('APPS');

      await view.press(ESC);
      expect(closed).toBe(1);
    } finally {
      await view.unmount();
    }
  });

  test('Respects explicit initialTab (Installed, Install opens Prompt directly, Browse with initialBrowseQuery)', async () => {
    const catalog = makeLargeCatalog(12);
    const snap: PluginSnapshot = {
      supported: true,
      directory: '/fixture/plugins',
      untrustedCount: 0,
      diagnostics: [],
      plugins: [],
      marketplaces: [],
    };
    const fixture = dialogFixture({
      plugins: () => snap,
      managePlugin: async action => {
        if (action.type === 'recommended') return {ok: true, message: 'Loaded', entries: catalog, snapshot: snap};
        if (action.type === 'import-scan') return {ok: true, message: 'Scanned', importSources: [], snapshot: snap};
        return {ok: true, message: 'ok', snapshot: snap};
      },
    });
    const themeEngine = await createColorTheme();

    // 1. Explicit initialTab="Installed" stays on Installed even with 0 plugins.
    const installedView = await renderSolid(
      () => (
        <LiveDialog rows={28} fullScreen>
          <PluginsDialog width={100} initialTab="Installed" />
        </LiveDialog>
      ),
      {client: fixture.client, themeEngine, width: 100, rows: 28},
    );
    try {
      await flushAsync(installedView);
      expect(installedView.frame()).toContain('No plugins installed yet.');
    } finally {
      await installedView.unmount();
    }

    // 2. Explicit initialTab="Install" pushes OpenDialogPrompt directly for `/plugin install`.
    const installView = await renderSolid(
      () => (
        <LiveDialog rows={28} fullScreen>
          <PluginsDialog width={100} initialTab="Install" />
        </LiveDialog>
      ),
      {client: fixture.client, themeEngine, width: 100, rows: 28},
    );
    try {
      await flushAsync(installView);
      expect(installView.frame()).toContain('Install Plugin');
      expect(installView.frame()).toContain('owner/repo, npm:pkg');
      // Esc steps back cleanly to the underlying Browse view.
      await installView.press(ESC);
      expect(installView.frame()).toContain('Search 12 plugins & apps…');
    } finally {
      await installView.unmount();
    }

    // 3. initialBrowseQuery pre-filters Browse immediately.
    const queryView = await renderSolid(
      () => (
        <LiveDialog rows={28} fullScreen>
          <PluginsDialog width={100} initialTab="Browse" initialBrowseQuery="chrome" />
        </LiveDialog>
      ),
      {client: fixture.client, themeEngine, width: 100, rows: 28},
    );
    try {
      await flushAsync(queryView);
      expect(queryView.frame()).toContain('chrome-devtools-mcp');
      expect(queryView.frame()).not.toContain('plugin-005');
    } finally {
      await queryView.unmount();
    }
  });

  test('Browse Enter installs in 1 step, auto-opens SHA-256 Trust Confirm (Esc/Enter default safely to Keep Paused, → + Enter approves), and Enter on installed opens Plugin Actions preserving Browse position', async () => {
    const actions: PluginManagementAction[] = [];
    const catalog = makeLargeCatalog(10);
    let installedPlugins: InstalledPluginView[] = [];
    const makeSnap = (): PluginSnapshot => ({
      supported: true,
      directory: '/fixture/plugins',
      untrustedCount: installedPlugins.filter(p => p.trustState === 'untrusted').length,
      diagnostics: [],
      plugins: installedPlugins,
      marketplaces: [],
    });

    const fixture = dialogFixture({
      plugins: makeSnap,
      managePlugin: async action => {
        actions.push(action);
        if (action.type === 'recommended') return {ok: true, message: 'ok', entries: catalog, snapshot: makeSnap()};
        if (action.type === 'import-scan') return {ok: true, message: 'ok', importSources: [], snapshot: makeSnap()};
        if (action.type === 'install') {
          const plugin = makePlugin({
            id: 'chrome-devtools-mcp@claude-plugins-official',
            name: 'chrome-devtools-mcp',
            version: '1.4.0',
            description: 'Inspect live Chrome tabs',
            source: {
              kind: 'marketplace',
              marketplace: 'claude-plugins-official',
              pluginName: 'chrome-devtools-mcp',
            },
            trustState: 'untrusted',
            trustedHash: null,
            contentHash: 'deadbeef0123456789abcdef',
            counts: {skills: 0, commands: 0, agents: 0, hooks: 1, mcpServers: 1},
            mcpServerNames: ['chrome-devtools'],
            grants: [
              {kind: 'mcp', summary: 'stdio: chrome-devtools'},
              {kind: 'hook', summary: 'PreToolUse(Bash): check.sh'},
            ],
          });
          installedPlugins = [plugin];
          return {ok: true, message: 'Installed chrome-devtools-mcp.', plugin, snapshot: makeSnap()};
        }
        if (action.type === 'trust') {
          installedPlugins = installedPlugins.map(p =>
            p.id === action.id ? {...p, trustState: 'trusted', trustedHash: action.hash} : p,
          );
          return {ok: true, message: 'Approved SHA-256 trust.', plugin: installedPlugins[0], snapshot: makeSnap()};
        }
        return {ok: true, message: 'ok', snapshot: makeSnap()};
      },
    });
    const themeEngine = await createColorTheme();

    const view = await renderSolid(
      () => (
        <LiveDialog rows={32} fullScreen>
          <PluginsDialog width={116} onOpenMcp={() => {}} />
        </LiveDialog>
      ),
      {client: fixture.client, themeEngine, width: 116, rows: 32},
    );

    try {
      await flushAsync(view);
      // Type "chrome" and press Enter → installs immediately in 1 step!
      await view.mockInput.typeText('chrome');
      await view.flush();
      await view.press(ENTER);
      await flushAsync(view);

      expect(mutatingActions(actions)).toEqual([
        {type: 'install', sourcePath: 'chrome-devtools-mcp@claude-plugins-official'},
      ]);

      // Security invariant: auto-opens OpenDialogConfirm "Approve SHA-256 Trust" with grants + SHA-256 hash.
      const trustPrompt = view.frame();
      expect(trustPrompt).toContain('Approve SHA-256 Trust');
      expect(trustPrompt).toContain('SHA-256: deadbeef0123456789abcdef');
      expect(trustPrompt).toContain('[mcp] stdio: chrome-devtools');
      expect(trustPrompt).toContain('[hook] PreToolUse(Bash): check.sh');
      expect(trustPrompt).toContain('Approve Trust');
      expect(trustPrompt).toContain('Keep Paused');

      // Pressing Esc keeps plugin safely paused (untrusted) and returns to exact Browse filter position!
      await view.press(ESC);
      expect(mutatingActions(actions)).toHaveLength(1);
      const backBrowse = view.frame();
      expect(backBrowse).toContain('chrome-devtools-mcp');
      expect(backBrowse).toContain('Installed ✓');
      expect(backBrowse).not.toContain('plugin-005'); // Search query preserved!

      // Pressing Enter on the already-installed item opens Plugin Actions on Dialog Stack.
      await view.press(ENTER);
      const actionsFrame = view.frame();
      expect(actionsFrame).toContain('Approve / Review SHA-256 Trust');
      expect(actionsFrame).toContain('Configure Plugin MCP');
      expect(actionsFrame).toContain('Run Doctor');

      // Select Approve / Review SHA-256 Trust → opens Confirm defaulting safely to Keep Paused (Enter does NOT approve).
      await view.press(ENTER);
      expect(view.frame()).toContain('Approve SHA-256 Trust');
      await view.press(ENTER);
      await flushAsync(view);
      expect(mutatingActions(actions).some(a => a.type === 'trust')).toBe(false);
      expect(view.frame()).toContain('Approve / Review SHA-256 Trust');

      // Re-open Confirm → explicitly move focus to Approve Trust (→) + Enter approves!
      await view.press(ENTER);
      expect(view.frame()).toContain('Approve SHA-256 Trust');
      await view.press(RIGHT);
      await view.press(ENTER);
      await flushAsync(view);

      expect(mutatingActions(actions)).toContainEqual({
        type: 'trust',
        id: 'chrome-devtools-mcp@claude-plugins-official',
        hash: 'deadbeef0123456789abcdef',
      });
      // Back on Plugin Actions, now trusted (Approve Trust item disappears, Revoke appears).
      expect(view.frame()).not.toContain('Approve / Review SHA-256 Trust');
      expect(view.frame()).toContain('Revoke SHA-256 Trust');

      // Esc steps back 1 level to exact Browse search view.
      await view.press(ESC);
      expect(view.frame()).toContain('chrome-devtools-mcp');
      expect(view.frame()).not.toContain('plugin-005');
    } finally {
      await view.unmount();
    }
  });

  test('Installed shows all 5 semantic status badges, ● active dot, Space (whenEmpty) toggle / SHA-256 confirm, and dynamic footer labels', async () => {
    const actions: PluginManagementAction[] = [];
    let pluginsList: InstalledPluginView[] = [
      makePlugin({
        id: 'active-pack',
        version: '1.2.0',
        enabled: true,
        trustState: 'trusted',
        counts: {skills: 2, commands: 0, agents: 0, hooks: 1, mcpServers: 1},
      }),
      makePlugin({
        id: 'untrusted-pack',
        version: '0.9.0',
        enabled: true,
        trustState: 'untrusted',
        trustedHash: null,
        contentHash: 'aaaa1111bbbb2222',
        counts: {skills: 0, commands: 0, agents: 0, hooks: 2, mcpServers: 0},
        grants: [{kind: 'hook', summary: 'PreToolUse(Bash): audit.sh'}],
      }),
      makePlugin({
        id: 'changed-pack',
        version: '1.0.0',
        enabled: true,
        trustState: 'trust-changed',
        trustedHash: '0000111122223333',
        contentHash: 'cccc3333dddd4444',
        diagnostics: ['Files modified after approval'],
      }),
      makePlugin({
        id: 'disabled-pack',
        version: '1.0.0',
        enabled: false,
        trustState: 'trusted',
      }),
      makePlugin({
        id: 'broken-pack',
        version: '1.0.0',
        enabled: true,
        trustState: 'no-exec',
        diagnostics: ['Manifest schema invalid'],
      }),
    ];
    const makeSnap = (): PluginSnapshot => ({
      supported: true,
      directory: '/fixture/plugins',
      untrustedCount: pluginsList.filter(p => p.trustState === 'untrusted' || p.trustState === 'trust-changed').length,
      diagnostics: [],
      plugins: pluginsList,
      marketplaces: [OFFICIAL_MARKETPLACE],
    });

    const fixture = dialogFixture({
      plugins: makeSnap,
      managePlugin: async action => {
        actions.push(action);
        if (action.type === 'import-scan') return {ok: true, message: 'ok', importSources: [], snapshot: makeSnap()};
        if (action.type === 'recommended') return {ok: true, message: 'ok', entries: [], snapshot: makeSnap()};
        if (action.type === 'disable') {
          pluginsList = pluginsList.map(p => (p.id === action.id ? {...p, enabled: false} : p));
          return {ok: true, message: `Disabled ${action.id}.`, snapshot: makeSnap()};
        }
        if (action.type === 'enable') {
          pluginsList = pluginsList.map(p => (p.id === action.id ? {...p, enabled: true} : p));
          return {ok: true, message: `Enabled ${action.id}.`, snapshot: makeSnap()};
        }
        if (action.type === 'trust') {
          pluginsList = pluginsList.map(p =>
            p.id === action.id ? {...p, trustState: 'trusted', trustedHash: action.hash} : p,
          );
          return {ok: true, message: `Trusted ${action.id}.`, snapshot: makeSnap()};
        }
        return {ok: true, message: 'ok', snapshot: makeSnap()};
      },
    });
    const themeEngine = await createColorTheme();
    const tokens = themeEngine.getActiveTokens();

    const view = await renderSolid(
      () => (
        <LiveDialog rows={32} fullScreen>
          <PluginsDialog width={116} />
        </LiveDialog>
      ),
      {client: fixture.client, themeEngine, width: 116, rows: 32},
    );

    try {
      await flushAsync(view);
      const frame = view.frame();

      // Verify all 5 status badges + semantic colors + active ● dot.
      expect(frame).toContain('● active-pack');
      expect(frame).toContain('Enabled ✓');
      expect(frame).toContain('Trust required ⚠');
      expect(frame).toContain('Trust changed ⚠');
      expect(frame).toContain('Disabled ○');
      expect(frame).toContain('Error !');
      expect(hex(spanFor(view, 'Enabled ✓').fg)).toBe(tokens.success.toLowerCase());
      expect(hex(spanFor(view, 'Trust required ⚠').fg)).toBe(tokens.warning.toLowerCase());
      expect(hex(spanFor(view, 'Error !').fg)).toBe(tokens.error.toLowerCase());

      // Active row is active-pack (trusted + enabled) → footer shows "disable space".
      expect(frame).toContain('disable');
      await view.press(' ');
      await flushAsync(view);
      expect(mutatingActions(actions)).toEqual([{type: 'disable', id: 'active-pack'}]);
      expect(view.frame()).toContain('enable');

      // Press Space again to re-enable immediately.
      await view.press(' ');
      await flushAsync(view);
      expect(mutatingActions(actions)).toContainEqual({type: 'enable', id: 'active-pack'});

      // Move to untrusted-pack → footer switches to "approve trust", Space opens SHA-256 Confirm (NOT silent trust).
      await view.press(DOWN);
      expect(view.frame()).toContain('approve trust');
      await view.press(' ');
      expect(view.frame()).toContain('Approve SHA-256 Trust');
      expect(view.frame()).toContain('aaaa1111bbbb2222');
      expect(mutatingActions(actions).some(a => a.type === 'trust')).toBe(false);

      // Pressing Enter immediately defaults safely to Keep Paused (does NOT approve SHA-256 trust).
      await view.press(ENTER);
      await flushAsync(view);
      expect(mutatingActions(actions).some(a => a.type === 'trust')).toBe(false);

      // Re-open with Space and explicitly switch focus (→ + Enter) inside OpenDialogConfirm to approve SHA-256 trust.
      await view.press(' ');
      expect(view.frame()).toContain('Approve SHA-256 Trust');
      await view.press(RIGHT);
      await view.press(ENTER);
      await flushAsync(view);
      expect(mutatingActions(actions)).toContainEqual({
        type: 'trust',
        id: 'untrusted-pack',
        hash: 'aaaa1111bbbb2222',
      });

      // While typing a search query, footer switches space keybind hint to ctrl+space and typing space does not toggle.
      await view.mockInput.typeText('disabled');
      await view.flush();
      expect(view.frame()).toContain('ctrl+space');
      const countBeforeSpace = mutatingActions(actions).length;
      await view.press(' ');
      expect(mutatingActions(actions).length).toBe(countBeforeSpace);

      // Clicking the footer action still toggles the filtered item directly.
      await clickText(view, 'ctrl+space');
      await flushAsync(view);
      expect(mutatingActions(actions)).toContainEqual({type: 'enable', id: 'disabled-pack'});
    } finally {
      await view.unmount();
    }
  });

  test('Plugin Actions stack supports Configure MCP, Doctor with 1-click Quick-Fix, Rollback history OpenDialogSelect, and Uninstall Confirm', async () => {
    const actions: PluginManagementAction[] = [];
    const openedMcp: Array<string | undefined> = [];
    let plugin: InstalledPluginView = makePlugin({
      id: 'github-pack@official',
      name: 'github-pack',
      version: '2.0.0',
      enabled: true,
      trustState: 'untrusted',
      trustedHash: null,
      contentHash: 'abcd1234567890ef',
      source: {kind: 'marketplace', marketplace: 'official', pluginName: 'github-pack'},
      counts: {skills: 1, commands: 0, agents: 0, hooks: 1, mcpServers: 1},
      mcpServerNames: ['github-mcp'],
      rollbackCount: 3,
      previousVersion: '1.9.0',
      grants: [
        {kind: 'hook', summary: 'PreToolUse(Bash): check.sh'},
        {kind: 'mcp', summary: 'stdio: github-mcp'},
      ],
    });
    let removed = false;

    const makeDoctorReport = (): PluginDoctorReport => ({
      pluginId: plugin.id,
      status: plugin.trustState === 'trusted' ? 'warning' : 'warning',
      checks: [
        ...(plugin.trustState !== 'trusted'
          ? [
              {
                id: 'trust-check',
                kind: 'trust' as const,
                status: 'warn' as const,
                summary: 'SHA-256 trust pending',
                quickFix: 'trust' as const,
              },
            ]
          : [
              {
                id: 'trust-check',
                kind: 'trust' as const,
                status: 'ok' as const,
                summary: 'SHA-256 verified',
              },
            ]),
        {
          id: 'mcp-env-check',
          kind: 'mcp',
          status: 'warn',
          summary: 'Missing GITHUB_TOKEN env var',
          detail: 'Configure token in MCP vault',
          quickFix: 'mcp-env',
          targetServer: 'github-mcp',
        },
      ],
    });

    const makeSnap = (): PluginSnapshot => ({
      supported: true,
      directory: '/fixture/plugins',
      untrustedCount: !removed && plugin.trustState === 'untrusted' ? 1 : 0,
      diagnostics: [],
      plugins: removed ? [] : [plugin],
      marketplaces: [OFFICIAL_MARKETPLACE],
    });

    const fixture = dialogFixture({
      plugins: makeSnap,
      managePlugin: async action => {
        actions.push(action);
        if (action.type === 'import-scan') return {ok: true, message: 'ok', importSources: [], snapshot: makeSnap()};
        if (action.type === 'recommended') return {ok: true, message: 'ok', entries: [], snapshot: makeSnap()};
        if (action.type === 'doctor') {
          return {ok: true, message: 'Doctor completed.', doctor: [makeDoctorReport()], snapshot: makeSnap()};
        }
        if (action.type === 'trust') {
          plugin = {...plugin, trustState: 'trusted', trustedHash: action.hash};
          return {ok: true, message: 'Trusted github-pack@official.', plugin, snapshot: makeSnap()};
        }
        if (action.type === 'rollback') {
          plugin = {...plugin, version: '1.9.0', rollbackCount: 2, previousVersion: '1.8.0'};
          return {ok: true, message: 'Rolled back to v1.9.0.', plugin, snapshot: makeSnap()};
        }
        if (action.type === 'uninstall') {
          removed = true;
          return {ok: true, message: 'Uninstalled github-pack@official.', snapshot: makeSnap()};
        }
        return {ok: true, message: `Ran ${action.type}`, snapshot: makeSnap()};
      },
    });
    const themeEngine = await createColorTheme();

    const view = await renderSolid(
      () => (
        <LiveDialog rows={34} fullScreen>
          <PluginsDialog
            width={116}
            onOpenMcp={server => {
              openedMcp.push(server);
            }}
          />
        </LiveDialog>
      ),
      {client: fixture.client, themeEngine, width: 116, rows: 34},
    );

    try {
      await flushAsync(view);
      // Enter opens Plugin Actions on stack.
      await view.press(ENTER);
      expect(view.frame()).toContain('Approve / Review SHA-256 Trust');
      expect(view.frame()).toContain('Configure Plugin MCP');
      expect(view.frame()).toContain('Run Doctor');
      expect(view.frame()).toContain('Rollback version');
      expect(view.frame()).toContain('Uninstall plugin');

      // 1-click Configure Plugin MCP triggers onOpenMcp.
      await clickText(view, 'Configure Plugin MCP');
      expect(openedMcp).toEqual(['github-mcp']);

      // Run Doctor → opens OpenDialogErrorDetails with checks + 1-click Quick-Fix buttons.
      await clickText(view, 'Run Doctor');
      await flushAsync(view);
      expect(mutatingActions(actions)).toContainEqual({type: 'doctor', id: 'github-pack@official'});
      const doctorFrame = view.frame();
      expect(doctorFrame).toContain('Doctor · github-pack@official');
      expect(doctorFrame).toContain('SHA-256 trust pending');
      expect(doctorFrame).toContain('Missing GITHUB_TOKEN env var');
      expect(doctorFrame).toContain('Approve SHA-256 trust');
      expect(doctorFrame).toContain('Configure MCP (github-mcp)');

      // Clicking MCP quick-fix opens MCP config for targetServer.
      await clickText(view, 'Configure MCP (github-mcp)');
      expect(openedMcp).toEqual(['github-mcp', 'github-mcp']);

      // Ctrl+F runs first quick-fix (trust) → routes through SHA-256 Trust Confirm (default Keep Paused; → + Enter approves)!
      await view.press(CTRL_F);
      expect(view.frame()).toContain('Approve SHA-256 Trust');
      await view.press(RIGHT);
      await view.press(ENTER);
      await flushAsync(view);
      expect(mutatingActions(actions)).toContainEqual({
        type: 'trust',
        id: 'github-pack@official',
        hash: 'abcd1234567890ef',
      });
      // Returns to Doctor and re-runs checks automatically!
      expect(view.frame()).toContain('SHA-256 verified');

      // Esc steps back to Plugin Actions.
      await view.press(ESC);
      expect(view.frame()).toContain('Rollback version');

      // Open Rollback version → OpenDialogSelect shows snapshot history.
      await clickText(view, 'Rollback version');
      const rollbackFrame = view.frame();
      expect(rollbackFrame).toContain('Rollback · github-pack@official');
      expect(rollbackFrame).toContain('v1.9.0 (latest snapshot)');
      expect(rollbackFrame).toContain('History snapshot #2');
      expect(rollbackFrame).toContain('History snapshot #3');

      // Enter restores v1.9.0 and pops back to Plugin Actions.
      await view.press(ENTER);
      await flushAsync(view);
      expect(mutatingActions(actions)).toContainEqual({type: 'rollback', id: 'github-pack@official'});
      expect(view.frame()).toContain('v1.9.0');

      // Open Uninstall plugin → OpenDialogConfirm defaults safely to Cancel.
      await clickText(view, 'Uninstall plugin');
      expect(view.frame()).toContain('Uninstall github-pack@official?');
      await view.press(ENTER); // Cancel is focused by default → does NOT uninstall!
      expect(mutatingActions(actions).some(a => a.type === 'uninstall')).toBe(false);
      expect(view.frame()).toContain('Uninstall plugin');

      // Confirm Uninstall via → + Enter removes plugin and resets stack.
      await clickText(view, 'Uninstall plugin');
      await view.press(RIGHT);
      await view.press(ENTER);
      await flushAsync(view);
      expect(mutatingActions(actions)).toContainEqual({type: 'uninstall', id: 'github-pack@official'});
      expect(view.frame()).toContain('No plugins installed yet.');
    } finally {
      await view.unmount();
    }
  });

  test('Browse Ctrl+G runs live GitHub search -> OpenDialogSelect 1-click install, and Ctrl+A Install Spec handles inline errors & Esc cancellation', async () => {
    const actions: PluginManagementAction[] = [];
    let aborted = false;
    let releaseSlow!: () => void;
    let installedPlugins: InstalledPluginView[] = [];

    const githubEntries: PluginCatalogItem[] = [
      {
        id: 'acme/audit-pack',
        name: 'audit-pack',
        description: 'Community GitHub audit hooks',
        category: 'security',
        provides: ['hooks'],
        sourceKind: 'github',
        installSpec: 'acme/audit-pack',
        sourceSummary: 'github:acme/audit-pack',
        tested: false,
      },
    ];

    const makeSnap = (): PluginSnapshot => ({
      supported: true,
      directory: '/fixture/plugins',
      untrustedCount: installedPlugins.filter(p => p.trustState === 'untrusted').length,
      diagnostics: [],
      plugins: installedPlugins,
      marketplaces: [OFFICIAL_MARKETPLACE],
    });

    const fixture = dialogFixture({
      plugins: makeSnap,
      managePlugin: async (action, signal) => {
        actions.push(action);
        if (action.type === 'recommended') return {ok: true, message: 'ok', entries: [], snapshot: makeSnap()};
        if (action.type === 'import-scan') return {ok: true, message: 'ok', importSources: [], snapshot: makeSnap()};
        if (action.type === 'search' && action.includeGitHub) {
          return {ok: true, message: 'Found 1 GitHub plugin.', entries: githubEntries, snapshot: makeSnap()};
        }
        if (action.type === 'install' && action.sourcePath === 'acme/audit-pack') {
          const installed = makePlugin({
            id: 'audit-pack',
            name: 'audit-pack',
            trustState: 'untrusted',
            trustedHash: null,
            contentHash: '9988776655443322',
            grants: [{kind: 'hook', summary: 'PreToolUse(Write): audit.sh'}],
          });
          installedPlugins = [installed];
          return {ok: true, message: 'Installed audit-pack.', plugin: installed, snapshot: makeSnap()};
        }
        if (action.type === 'install' && action.sourcePath === 'org/bad-pack') {
          return {ok: false, message: 'FAILED_install: repository not found', snapshot: makeSnap()};
        }
        if (action.type === 'install' && action.sourcePath === 'org/slow-pack') {
          signal?.addEventListener('abort', () => {
            aborted = true;
          });
          await new Promise<void>(resolve => {
            releaseSlow = resolve;
          });
          return {ok: true, message: 'done', snapshot: makeSnap()};
        }
        return {ok: true, message: 'ok', snapshot: makeSnap()};
      },
    });
    const themeEngine = await createColorTheme();
    const tokens = themeEngine.getActiveTokens();

    const view = await renderSolid(
      () => (
        <LiveDialog rows={32} fullScreen>
          <PluginsDialog width={116} />
        </LiveDialog>
      ),
      {client: fixture.client, themeEngine, width: 116, rows: 32},
    );

    try {
      await flushAsync(view);
      // 0 installed -> starts on Browse. Press Ctrl+G -> GitHub Search Prompt -> results OpenDialogSelect -> 1-click install!
      await view.press(CTRL_G);
      expect(view.frame()).toContain('Search GitHub Plugins');
      await view.mockInput.typeText('audit');
      await view.press(ENTER);
      await flushAsync(view);

      expect(actions).toContainEqual({type: 'search', query: 'audit', includeGitHub: true});
      expect(view.frame()).toContain('audit-pack');
      expect(view.frame()).toContain('Community GitHub audit hooks');

      // Enter installs 1-click from GitHub results and auto-prompts SHA-256 trust!
      await view.press(ENTER);
      await flushAsync(view);
      expect(mutatingActions(actions)).toContainEqual({type: 'install', sourcePath: 'acme/audit-pack'});
      expect(view.frame()).toContain('Approve SHA-256 Trust');
      expect(view.frame()).toContain('9988776655443322');

      // Esc back to GitHub results, Esc back to Browse.
      await view.press(ESC);
      expect(view.frame()).toContain('audit-pack');
      await view.press(ESC);
      expect(view.frame()).toContain('hookify');

      // Ctrl+A opens Install Spec prompt; failed install stays on prompt with error color.
      await view.press(CTRL_A);
      expect(view.frame()).toContain('Install Plugin');
      await view.mockInput.typeText('org/bad-pack');
      await view.press(ENTER);
      await flushAsync(view);
      expect(view.frame()).toContain('Install Plugin');
      expect(view.frame()).toContain('FAILED_install: repository not found');
      expect(hex(spanFor(view, 'FAILED_install: repository not found').fg)).toBe(tokens.error.toLowerCase());

      // Esc back and reopen clean prompt to test aborting a slow install via Esc.
      await view.press(ESC);
      await view.press(CTRL_A);
      await view.mockInput.typeText('org/slow-pack');
      await view.press(ENTER);
      expect(view.frame()).toContain('Installing plugin…');

      await view.press(ESC);
      expect(aborted).toBe(true);
      expect(view.frame()).toContain('Cancelling…');
      releaseSlow();
      await flushAsync(view);
      expect(view.frame()).toContain('Cancelled.');
    } finally {
      await view.unmount();
    }
  });

  test('Import tab groups candidates by source, imports 1-click keeping SHA-256 untrusted safe, and supports Ctrl+R rescan', async () => {
    const actions: PluginManagementAction[] = [];
    let scanCalls = 0;
    let installedPlugins: InstalledPluginView[] = [makePlugin({id: 'already-pack', name: 'already-pack'})];

    const importSources: PluginImportSource[] = [
      {
        id: 'claude-code',
        label: 'Claude Code',
        path: '/home/user/.claude/plugins',
        candidates: [
          {
            id: 'hook-helper',
            name: 'hook-helper',
            version: '1.0.0',
            description: 'Hook helper imported from Claude Code',
            sourcePath: '/home/user/.claude/plugins/hook-helper',
            format: 'claude',
            alreadyInstalled: false,
            hasExecutables: true,
            origin: 'claude-code cache',
          },
          {
            id: 'already-pack',
            name: 'already-pack',
            version: '1.0.0',
            description: 'Already installed in Cosmew',
            sourcePath: '/home/user/.claude/plugins/already-pack',
            format: 'claude',
            alreadyInstalled: true,
            origin: 'claude-code cache',
          },
        ],
        marketplaces: [],
        problems: [],
      },
      {
        id: 'cursor',
        label: 'Cursor',
        path: '/home/user/.cursor/plugins',
        candidates: [
          {
            id: 'doc-skills',
            name: 'doc-skills',
            version: '2.0.0',
            description: 'Markdown documentation skills',
            sourcePath: '/home/user/.cursor/plugins/doc-skills',
            format: 'cursor',
            alreadyInstalled: false,
            hasExecutables: false,
            origin: 'cursor plugins',
          },
        ],
        marketplaces: [],
        problems: [],
      },
    ];

    const makeSnap = (): PluginSnapshot => ({
      supported: true,
      directory: '/fixture/plugins',
      untrustedCount: installedPlugins.filter(p => p.trustState === 'untrusted').length,
      diagnostics: [],
      plugins: installedPlugins,
      marketplaces: [],
    });

    const fixture = dialogFixture({
      plugins: makeSnap,
      managePlugin: async action => {
        actions.push(action);
        if (action.type === 'recommended') return {ok: true, message: 'ok', entries: [], snapshot: makeSnap()};
        if (action.type === 'import-scan') {
          scanCalls++;
          return {ok: true, message: 'Scanned', importSources, snapshot: makeSnap()};
        }
        if (action.type === 'import') {
          const isExec = action.expectedId === 'hook-helper';
          const imported = makePlugin({
            id: action.expectedId ?? 'imported',
            name: action.expectedId ?? 'imported',
            trustState: isExec ? 'untrusted' : 'no-exec',
            trustedHash: null,
            contentHash: isExec ? 'feedface11223344' : '0011223344556677',
            grants: isExec ? [{kind: 'hook', summary: 'PreToolUse(Bash): verify.sh'}] : [],
          });
          installedPlugins = [...installedPlugins, imported];
          return {ok: true, message: `Imported ${imported.id}.`, plugin: imported, snapshot: makeSnap()};
        }
        return {ok: true, message: 'ok', snapshot: makeSnap()};
      },
    });
    const themeEngine = await createColorTheme();

    const view = await renderSolid(
      () => (
        <LiveDialog rows={32} fullScreen>
          <PluginsDialog width={116} initialTab="Import" />
        </LiveDialog>
      ),
      {client: fixture.client, themeEngine, width: 116, rows: 32},
    );

    try {
      await flushAsync(view);
      const frame = view.frame();
      expect(frame).toContain('Import (2)');
      expect(frame).toContain('CLAUDE CODE');
      expect(frame).toContain('CURSOR');
      expect(frame).toContain('hook-helper');
      expect(frame).toContain('Available · SHA-256');
      expect(frame).toContain('Already installed');
      expect(frame).toContain('doc-skills');

      // Enter imports hook-helper 1-click and auto-prompts SHA-256 trust (Esc keeps untrusted safely).
      await view.press(ENTER);
      await flushAsync(view);
      expect(mutatingActions(actions)).toEqual([
        {
          type: 'import',
          sourcePath: '/home/user/.claude/plugins/hook-helper',
          expectedId: 'hook-helper',
        },
      ]);
      expect(view.frame()).toContain('Approve SHA-256 Trust');
      expect(view.frame()).toContain('feedface11223344');
      await view.press(ESC);
      expect(view.frame()).toContain('Import (1)');

      // Ctrl+R triggers rescan.
      const beforeRescan = scanCalls;
      await view.press(CTRL_R);
      await flushAsync(view);
      expect(scanCalls).toBeGreaterThan(beforeRescan);
    } finally {
      await view.unmount();
    }
  });

  test('Marketplaces tab supports 1-click Browse marketplace, Refresh, Remove Confirm, and Ctrl+A Add Marketplace', async () => {
    const actions: PluginManagementAction[] = [];
    let markets: PluginMarketplaceView[] = [OFFICIAL_MARKETPLACE, COMMUNITY_MARKETPLACE];
    const makeSnap = (): PluginSnapshot => ({
      supported: true,
      directory: '/fixture/plugins',
      untrustedCount: 0,
      diagnostics: [],
      plugins: [makePlugin({id: 'alpha-pack'})],
      marketplaces: markets,
    });

    const fixture = dialogFixture({
      plugins: makeSnap,
      managePlugin: async action => {
        actions.push(action);
        if (action.type === 'recommended') return {ok: true, message: 'ok', entries: [], snapshot: makeSnap()};
        if (action.type === 'import-scan') return {ok: true, message: 'ok', importSources: [], snapshot: makeSnap()};
        if (action.type === 'marketplace_add') {
          markets = [
            ...markets,
            {
              name: 'custom-packs',
              description: 'Custom enterprise plugins',
              format: 'cosmew',
              source: action.source,
              updatedAt: '2026-12-08',
              plugins: [],
            },
          ];
          return {ok: true, message: 'Added custom-packs.', snapshot: makeSnap()};
        }
        if (action.type === 'marketplace_remove') {
          markets = markets.filter(m => m.name !== action.name);
          return {ok: true, message: `Removed ${action.name}.`, snapshot: makeSnap()};
        }
        return {ok: true, message: `Ran ${action.type}`, snapshot: makeSnap()};
      },
    });
    const themeEngine = await createColorTheme();

    const view = await renderSolid(
      () => (
        <LiveDialog rows={32} fullScreen>
          <PluginsDialog width={116} initialTab="Marketplaces" />
        </LiveDialog>
      ),
      {client: fixture.client, themeEngine, width: 116, rows: 32},
    );

    try {
      await flushAsync(view);
      const frame = view.frame();
      expect(frame).toContain('Marketplaces (2)');
      expect(frame).toContain('official');
      expect(frame).toContain('2 plugins');
      expect(frame).toContain('community');
      expect(frame).toContain('1 plugin');

      // Ctrl+A opens Add Marketplace prompt and registers a new catalog.
      await view.press(CTRL_A);
      expect(view.frame()).toContain('Add Marketplace');
      await view.mockInput.typeText('acme/custom-packs');
      await view.press(ENTER);
      await flushAsync(view);
      expect(mutatingActions(actions)).toContainEqual({type: 'marketplace_add', source: 'acme/custom-packs'});
      expect(view.frame()).toContain('Marketplaces (3)');
      expect(view.frame()).toContain('custom-packs');

      // Enter on official opens Marketplace Actions: Browse marketplace, Refresh marketplace, Remove marketplace.
      await view.press(ENTER);
      expect(view.frame()).toContain('Browse marketplace');
      expect(view.frame()).toContain('Refresh marketplace');
      expect(view.frame()).toContain('Remove marketplace');

      // Refresh marketplace calls backend refresh.
      await clickText(view, 'Refresh marketplace');
      await flushAsync(view);
      expect(mutatingActions(actions)).toContainEqual({type: 'marketplace_refresh', name: 'official'});

      // Browse marketplace switches straight to Browse filtered to official.
      await clickText(view, 'Browse marketplace');
      expect(view.frame()).toContain('Search official (2 plugins)…');
      expect(view.frame()).toContain('hookify');
      expect(view.frame()).not.toContain('sql-helper');

      // Switch back to Marketplaces via mouse click and remove official via OpenDialogConfirm.
      await clickText(view, 'Marketplaces (3)');
      await view.press(ENTER);
      await clickText(view, 'Remove marketplace');
      expect(view.frame()).toContain('Remove marketplace official?');
      await view.press('y');
      await flushAsync(view);
      expect(mutatingActions(actions)).toContainEqual({type: 'marketplace_remove', name: 'official'});
      expect(view.frame()).toContain('Marketplaces (2)');
    } finally {
      await view.unmount();
    }
  });

  test('Tab/Shift+Tab, 1-click mouse interactions, embedded subflow/fullscreen callbacks, and 40x15 NO_COLOR viewport stay safe', async () => {
    const subflowStates: boolean[] = [];
    const fullscreenStates: boolean[] = [];
    let closed = 0;
    const snap: PluginSnapshot = {
      supported: true,
      directory: '/fixture/plugins',
      untrustedCount: 0,
      diagnostics: [],
      plugins: [makePlugin({id: 'alpha-pack'}), makePlugin({id: 'beta-pack'})],
      marketplaces: [OFFICIAL_MARKETPLACE],
    };
    const fixture = dialogFixture({
      plugins: () => snap,
      managePlugin: async action => {
        if (action.type === 'recommended') return {ok: true, message: 'ok', entries: [], snapshot: snap};
        if (action.type === 'import-scan') return {ok: true, message: 'ok', importSources: [], snapshot: snap};
        return {ok: true, message: 'ok', snapshot: snap};
      },
    });
    const themeEngine = await createColorTheme();

    // 1. Standalone mouse 1-click + Tab/Shift+Tab cycling across all 4 tabs.
    const view = await renderSolid(
      () => (
        <LiveDialog rows={30} fullScreen>
          <PluginsDialog
            width={110}
            onClose={() => {
              closed++;
            }}
          />
        </LiveDialog>
      ),
      {client: fixture.client, themeEngine, width: 110, rows: 30},
    );
    try {
      await flushAsync(view);
      expect(view.frame()).toContain('alpha-pack');
      // Tab cycles Installed -> Browse -> Import -> Marketplaces -> Installed.
      await view.press(TAB);
      expect(view.frame()).toContain('hookify');
      await view.press(TAB);
      expect(view.frame()).toContain('No plugins or marketplaces found');
      await view.press(TAB);
      expect(view.frame()).toContain('2 plugins');
      await view.press(SHIFT_TAB);
      expect(view.frame()).toContain('No plugins or marketplaces found');
      await clickText(view, 'Installed (2)');
      expect(view.frame()).toContain('beta-pack');

      // 1-click mouse on beta-pack row opens Plugin Actions directly!
      await clickText(view, 'beta-pack');
      expect(view.frame()).toContain('Run Doctor');

      // Click `esc back` returns to Installed; click `esc` closes dialog.
      await clickText(view, 'esc back');
      expect(view.frame()).toContain('alpha-pack');
      await clickText(view, 'esc');
      expect(closed).toBe(1);
    } finally {
      await view.unmount();
    }

    // 2. Embedded callbacks (onSubflowChange + onFullscreenChange).
    const embeddedView = await renderSolid(
      () => (
        <LiveDialog rows={28} fullScreen>
          <PluginsDialog
            embedded
            width={104}
            onSubflowChange={locked => subflowStates.push(locked)}
            onFullscreenChange={fs => fullscreenStates.push(fs)}
          />
        </LiveDialog>
      ),
      {client: fixture.client, themeEngine, width: 104, rows: 28},
    );
    try {
      await flushAsync(embeddedView);
      expect(subflowStates.at(-1)).toBe(false);
      expect(fullscreenStates.at(-1)).toBe(false);

      await embeddedView.press(ENTER); // Opens Plugin Actions modal
      expect(subflowStates.at(-1)).toBe(true);
      expect(fullscreenStates.at(-1)).toBe(true);

      await embeddedView.press(ESC); // Closes modal
      expect(subflowStates.at(-1)).toBe(false);
      expect(fullscreenStates.at(-1)).toBe(false);
    } finally {
      await embeddedView.unmount();
    }

    // 3. Narrow 40x15 NO_COLOR viewport stays cleanly bounded.
    const noColorEngine = new ThemeEngine({env: {NO_COLOR: '1'}, systemDarkPreference: true});
    await noColorEngine.initialize();
    const narrow = await renderSolid(
      () => (
        <LiveDialog rows={15} fullScreen>
          <PluginsDialog width={40} />
        </LiveDialog>
      ),
      {client: fixture.client, themeEngine: noColorEngine, width: 40, rows: 15},
    );
    try {
      await flushAsync(narrow);
      const frame = narrow.frame();
      const lines = frame.split('\n');
      expect(frame).toContain('> ');
      expect(lines.length).toBeLessThanOrEqual(15);
      for (const line of lines) {
        expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);
      }
    } finally {
      await narrow.unmount();
    }
  });

  test('PluginTrustConfirmDialog defaults focus safely to Keep Paused (Cancel) and requires explicit confirmation for untrusted and trust-changed plugins', async () => {
    const themeEngine = await createColorTheme();
    const cases: Array<{label: string; plugin: InstalledPluginView; expectedMessage: string; previousHash?: string}> = [
      {
        label: 'untrusted',
        plugin: makePlugin({
          id: 'untrusted-exec@official',
          version: '1.0.0',
          trustState: 'untrusted',
          trustedHash: null,
          contentHash: 'deadbeef0011223344556677',
          grants: [{kind: 'hook', summary: 'PreToolUse(Bash): check.sh'}],
        }),
        expectedMessage: 'This plugin declares executable hooks, MCP servers, or LSP servers.',
      },
      {
        label: 'trust-changed',
        plugin: makePlugin({
          id: 'changed-exec@official',
          version: '1.1.0',
          trustState: 'trust-changed',
          trustedHash: '1111222233334444',
          contentHash: '9999888877776666',
          grants: [{kind: 'mcp', summary: 'stdio: remote-runner'}],
        }),
        expectedMessage: 'Plugin files changed on disk since previous approval.',
        previousHash: '1111222233334444',
      },
    ];

    for (const tc of cases) {
      let confirmed = 0;
      let cancelled = 0;
      const view = await renderSolid(
        () => (
          <LiveDialog rows={28} fullScreen>
            <PluginTrustConfirmDialog
              plugin={tc.plugin}
              width={100}
              onConfirm={() => {
                confirmed++;
              }}
              onCancel={() => {
                cancelled++;
              }}
            />
          </LiveDialog>
        ),
        {themeEngine, width: 100, rows: 28},
      );
      try {
        const frame = view.frame();
        expect(frame).toContain('Approve SHA-256 Trust');
        expect(frame).toContain(tc.plugin.contentHash);
        expect(frame).toContain(tc.expectedMessage);
        if (tc.previousHash) {
          expect(frame).toContain(`Previous trusted SHA-256: ${tc.previousHash}`);
        }

        // Pressing Enter immediately triggers Keep Paused (onCancel), NEVER onConfirm.
        await view.press(ENTER);
        expect(confirmed).toBe(0);
        expect(cancelled).toBe(1);

        // Explicitly moving focus with → then pressing Enter triggers onConfirm.
        await view.press(RIGHT);
        await view.press(ENTER);
        expect(confirmed).toBe(1);
        expect(cancelled).toBe(1);

        // Pressing 'y' explicitly confirms and 'n' / Esc cancels.
        await view.press('y');
        expect(confirmed).toBe(2);
        await view.press('n');
        expect(cancelled).toBe(2);
        await view.press(ESC);
        expect(cancelled).toBe(3);
      } finally {
        await view.unmount();
      }
    }
  });
});
