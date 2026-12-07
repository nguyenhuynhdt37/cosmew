/** @jsxImportSource @opentui/solid */
import {describe, expect, test} from 'bun:test';
import type {
  InstalledPluginView,
  PluginManagementAction,
  PluginMarketplaceView,
  PluginSnapshot,
} from '@cosmew/contracts';
import {ThemeEngine} from '../../../theme/theme';
import {dialogFixture} from '../../../core/features/picker/test-fixture';
import {renderSolid, type SolidRender} from '../../testing/render-solid';
import {LiveDialog} from '../../ui';
import {ExtensionsDialog} from '../extensions';
import {PluginsDialog} from './plugins-dialog';

const ENTER = '\r';
const ESC = '\x1b';
const TAB = '\t';
const SHIFT_TAB = '\x1b[Z';
const DOWN = '\x1b[B';
const RIGHT = '\x1b[C';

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
      category: 'data',
      sourceSummary: './plugins/sql-helper',
    },
  ],
};

describe('Plugins Studio 4-tab GUI', () => {
  test('switches 4 tabs via mouse clicks, 1–4 hotkeys, and standalone Tab/Shift+Tab while protecting TextEntry and filter input', async () => {
    const snap: PluginSnapshot = {
      supported: true,
      directory: '/fixture/plugins',
      untrustedCount: 1,
      diagnostics: [],
      plugins: [
        makePlugin({id: 'alpha-pack', trustState: 'trusted', enabled: true}),
        makePlugin({
          id: 'beta-pack',
          trustState: 'untrusted',
          trustedHash: null,
          contentHash: 'deadbeef01234567',
          counts: {skills: 0, commands: 0, agents: 0, hooks: 1, mcpServers: 0},
          grants: [{kind: 'hook', summary: 'PreToolUse(Bash): check.sh'}],
        }),
      ],
      marketplaces: [OFFICIAL_MARKETPLACE],
    };
    const fixture = dialogFixture({plugins: () => snap});
    const view = await renderSolid(() => <PluginsDialog width={112} />, {
      client: fixture.client,
      width: 112,
      rows: 32,
    });

    try {
      const initial = view.frame();
      expect(initial).toContain('Plugins Studio');
      expect(initial).toContain('[Installed (2) !]');
      expect(initial).toContain('Browse (2)');
      expect(initial).toContain('Install');
      expect(initial).toContain('Marketplaces (1)');
      expect(initial).toContain('Tab/Shift+Tab switch · 1–4 jump · Click any tab');

      // Click each tab with mouse and confirm lazy mounting (hidden tabs leave the frame).
      await clickText(view, 'Browse (2)');
      expect(view.frame()).toContain('Marketplace · official (2/2)');
      expect(view.frame()).not.toContain('2 installed plugins');

      await clickText(view, 'Marketplaces (1)');
      expect(view.frame()).toContain('Plugin Marketplaces');
      expect(view.frame()).toContain('Catalog preview:');
      expect(view.frame()).not.toContain('Marketplace · official (2/2)');

      await clickText(view, ' Install ');
      expect(view.frame()).toContain('Supported plugin sources');
      expect(view.frame()).toContain('SHA-256 security gate');
      expect(view.frame()).not.toContain('Plugin Marketplaces');

      // Typing digits 1-4 inside Install TextEntry must insert characters, not jump tabs.
      await view.press('org/pack-1234');
      expect(view.frame()).toContain('org/pack-1234');
      expect(view.frame()).toContain('Supported plugin sources');

      // Esc from Install returns to Installed tab.
      await view.press(ESC);
      expect(view.frame()).toContain('2 installed plugins');

      // Filter input protects digits 1-4 from switching tabs.
      await view.press('/beta2');
      expect(view.frame()).toContain('No matching plugins');
      expect(view.frame()).not.toContain('Marketplace · official');
      await view.press(ESC);
      expect(view.frame()).toContain('● alpha-pack');

      // Hotkeys 2 -> 4 -> 3 -> Esc -> 1 jump directly between tabs.
      await view.press('2');
      expect(view.frame()).toContain('Marketplace · official (2/2)');
      await view.press('4');
      expect(view.frame()).toContain('Plugin Marketplaces');
      await view.press('3');
      expect(view.frame()).toContain('Supported plugin sources');
      await view.press(ESC);
      expect(view.frame()).toContain('2 installed plugins');

      // Standalone Tab / Shift+Tab cycles all 4 studio tabs.
      await view.press(TAB);
      expect(view.frame()).toContain('Marketplace · official (2/2)');
      await view.press(TAB);
      expect(view.frame()).toContain('Supported plugin sources');
      await view.press(TAB);
      expect(view.frame()).toContain('Plugin Marketplaces');
      await view.press(TAB);
      expect(view.frame()).toContain('2 installed plugins');

      await view.press(SHIFT_TAB);
      expect(view.frame()).toContain('Plugin Marketplaces');
      await view.press(SHIFT_TAB);
      expect(view.frame()).toContain('Supported plugin sources');
      await view.press(SHIFT_TAB);
      expect(view.frame()).toContain('Marketplace · official (2/2)');
      await view.press(SHIFT_TAB);
      expect(view.frame()).toContain('2 installed plugins');
    } finally {
      await view.unmount();
    }
  });

  test('embedded mode leaves Tab/Shift+Tab for ExtensionsDialog and locks parent only during subflows', async () => {
    const subflowStates: boolean[] = [];
    const snap: PluginSnapshot = {
      supported: true,
      directory: '/fixture/plugins',
      untrustedCount: 0,
      diagnostics: [],
      plugins: [makePlugin({id: 'qa-pack', trustState: 'trusted', enabled: true})],
      marketplaces: [OFFICIAL_MARKETPLACE, COMMUNITY_MARKETPLACE],
    };
    const fixture = dialogFixture({
      plugins: () => snap,
      hooks: () => ({
        supported: true,
        enabled: true,
        hooks: [{scope: 'user', event: 'PreToolUse', matcher: 'Bash', command: 'echo hi', timeoutMs: 5000}],
      }),
    });

    const view = await renderSolid(() => <ExtensionsDialog width={108} initialTab="Plugins" />, {
      client: fixture.client,
      width: 108,
      rows: 30,
    });
    try {
      expect(view.frame()).toContain('Click tab or press 1–4');
      expect(view.frame()).not.toContain('Tab/Shift+Tab switch · 1–4');

      // 1-4 switches Plugins Studio tabs inside ExtensionsDialog.
      await view.press('2');
      expect(view.frame()).toContain('Marketplace · official (2/2)');

      // Embedded Tab is NOT captured by PluginsDialog even on Browse with 2 marketplaces -> switches ExtensionsDialog to Hooks.
      await view.press(TAB);
      expect(view.frame()).toContain('PreToolUse (Bash)');

      // Shift+Tab returns to Plugins; entering Install tab locks ExtensionsDialog Tab switching.
      await view.press(SHIFT_TAB);
      expect(view.frame()).toContain('1 installed plugin');
      await view.press('3');
      expect(view.frame()).toContain('Supported plugin sources');
      await view.press(TAB);
      expect(view.frame()).toContain('Supported plugin sources');
      expect(view.frame()).not.toContain('PreToolUse (Bash)');
      await view.press(ESC);
      expect(view.frame()).toContain('1 installed plugin');
    } finally {
      await view.unmount();
    }

    // Verify onSubflowChange directly for actions modal, filter, and detailFocused.
    const direct = await renderSolid(
      () => <PluginsDialog embedded width={116} onSubflowChange={locked => subflowStates.push(locked)} />,
      {client: fixture.client, width: 116, rows: 30},
    );
    try {
      expect(subflowStates.at(-1)).toBe(false);
      await direct.press(RIGHT); // focus inspector detail pane
      expect(subflowStates.at(-1)).toBe(true);
      await direct.press(ESC); // back to master list
      expect(subflowStates.at(-1)).toBe(false);

      await direct.press('/');
      expect(subflowStates.at(-1)).toBe(true);
      await direct.press(ESC);
      expect(subflowStates.at(-1)).toBe(false);

      await direct.press(ENTER); // open actions modal
      expect(subflowStates.at(-1)).toBe(true);
      await direct.press(ESC);
      expect(subflowStates.at(-1)).toBe(false);
    } finally {
      await direct.unmount();
    }
  });

  test('renders StudioOverview semantic colors, StudioProblemCard clickable Quick fix, and ClickableFooterBar actions', async () => {
    const colorEngine = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
    await colorEngine.setTheme('dark');
    const tokens = colorEngine.getActiveTokens();
    const actions: PluginManagementAction[] = [];

    const snap: PluginSnapshot = {
      supported: true,
      directory: '/fixture/plugins',
      untrustedCount: 2,
      diagnostics: [],
      plugins: [
        makePlugin({id: 'active-pack', enabled: true, trustState: 'trusted'}),
        makePlugin({
          id: 'untrusted-pack',
          enabled: true,
          trustState: 'untrusted',
          trustedHash: null,
          contentHash: 'aaaa1111bbbb2222',
          counts: {skills: 0, commands: 1, agents: 0, hooks: 2, mcpServers: 0},
          grants: [{kind: 'hook', summary: 'PreToolUse(Bash): audit.sh'}],
        }),
        makePlugin({
          id: 'changed-pack',
          enabled: true,
          trustState: 'trust-changed',
          trustedHash: '0000111122223333',
          contentHash: 'cccc3333dddd4444',
          diagnostics: ['Files changed since approval'],
        }),
        makePlugin({
          id: 'disabled-pack',
          enabled: false,
          trustState: 'trusted',
        }),
      ],
      marketplaces: [OFFICIAL_MARKETPLACE],
    };
    const fixture = dialogFixture({
      plugins: () => snap,
      managePlugin: async action => {
        actions.push(action);
        return {ok: true, message: `Executed ${action.type}`, snapshot: snap};
      },
    });

    const view = await renderSolid(() => <PluginsDialog width={116} />, {
      client: fixture.client,
      themeEngine: colorEngine,
      width: 116,
      rows: 34,
    });
    try {
      const frame = view.frame();
      expect(frame).toContain('4 installed plugins · 1 active · 2 needs trust · 1 disabled · 1 issue');
      expect(hex(spanFor(view, '1 active').fg)).toBe(tokens.success.toLowerCase());
      expect(hex(spanFor(view, '2 needs trust').fg)).toBe(tokens.warning.toLowerCase());
      expect(hex(spanFor(view, '1 disabled').fg)).toBe(tokens.foregroundMuted.toLowerCase());
      expect(hex(spanFor(view, '1 issue').fg)).toBe(tokens.error.toLowerCase());

      // Select untrusted plugin -> StudioMetaGrid + StudioProblemCard render with clickable Quick fix.
      await view.press(DOWN);
      const untrustedFrame = view.frame();
      expect(untrustedFrame).toContain('Details');
      expect(untrustedFrame).toMatch(/Status\s+Enabled · Needs SHA-256 approval/);
      expect(untrustedFrame).toContain('SHA-256: aaaa1111bbbb · untrusted');
      expect(untrustedFrame).toContain('⚠ SHA-256 approval needed');
      expect(untrustedFrame).toContain('Quick fix: press t (Trust plugin)');

      await clickText(view, 'Quick fix: press t (Trust plugin)');
      expect(actions).toEqual([{type: 'trust', id: 'untrusted-pack', hash: 'aaaa1111bbbb2222'}]);

      // Select trust-changed plugin -> shows "Plugin files changed on disk" and Quick fix triggers trust.
      await view.press(DOWN);
      expect(view.frame()).toContain('⚠ Plugin files changed on disk');
      expect(view.frame()).toContain('Files changed since approval');
      await clickText(view, 'Quick fix: press t (Trust plugin)');
      expect(actions).toContainEqual({type: 'trust', id: 'changed-pack', hash: 'cccc3333dddd4444'});

      // ClickableFooterBar triggers Reload (r), Catalog (2), and Install (3).
      await clickText(view, 'Reload (r)');
      expect(actions).toContainEqual({type: 'reload'});

      await clickText(view, 'Catalog (2)');
      expect(view.frame()).toContain('Marketplace · official (2/2)');

      await clickText(view, 'Installed (4) !');
      await clickText(view, 'Install (3)');
      expect(view.frame()).toContain('Supported plugin sources');
    } finally {
      await view.unmount();
    }
  });

  test('Browse handles empty marketplace state, multi-marketplace PillBar clicks, and Browse -> Install -> SHA-256 trust flow', async () => {
    const actions: PluginManagementAction[] = [];
    let markets: PluginMarketplaceView[] = [];
    let installedPlugins: InstalledPluginView[] = [];

    const makeSnapshot = (): PluginSnapshot => ({
      supported: true,
      directory: '/fixture/plugins',
      untrustedCount: installedPlugins.filter(p => p.trustState === 'untrusted').length,
      diagnostics: [],
      plugins: installedPlugins,
      marketplaces: markets,
    });

    const fixture = dialogFixture({
      plugins: makeSnapshot,
      managePlugin: async action => {
        actions.push(action);
        if (action.type === 'marketplace_add') {
          markets = [OFFICIAL_MARKETPLACE, COMMUNITY_MARKETPLACE];
          return {ok: true, message: 'Added marketplace.', snapshot: makeSnapshot()};
        }
        if (action.type === 'install') {
          installedPlugins = [
            makePlugin({
              id: 'sql-helper@community',
              name: 'sql-helper',
              source: {kind: 'marketplace', marketplace: 'community', pluginName: 'sql-helper'},
              trustState: 'untrusted',
              trustedHash: null,
              contentHash: '9999888877776666',
              counts: {skills: 0, commands: 0, agents: 0, hooks: 1, mcpServers: 1},
              grants: [{kind: 'mcp', summary: 'stdio: sql-mcp'}],
            }),
          ];
          return {
            ok: true,
            message: 'Installed sql-helper.',
            plugin: installedPlugins[0],
            snapshot: makeSnapshot(),
          };
        }
        if (action.type === 'trust') {
          installedPlugins = installedPlugins.map(p =>
            p.id === action.id ? {...p, trustState: 'trusted', trustedHash: action.hash} : p,
          );
          return {ok: true, message: 'Trusted plugin.', snapshot: makeSnapshot()};
        }
        return {ok: true, message: 'ok', snapshot: makeSnapshot()};
      },
    });

    const view = await renderSolid(() => <PluginsDialog width={116} />, {
      client: fixture.client,
      width: 116,
      rows: 32,
    });
    try {
      // Empty Installed state shows StudioEmptyState and starter rows.
      expect(view.frame()).toContain('Extend Cosmew with curated skills, slash commands, hooks, and MCP packs.');
      expect(view.frame()).toContain('Add official Claude marketplace…');

      // Switch to Browse while 0 marketplaces exist -> StudioEmptyState + 2 choices.
      await view.press('2');
      const emptyBrowse = view.frame();
      expect(emptyBrowse).toContain('No plugin marketplaces configured yet.');
      expect(emptyBrowse).toContain('+ Add official Claude marketplace');
      expect(emptyBrowse).toContain('+ Add custom marketplace…');

      // Enter triggers adding official Claude marketplace and opens Browse with PillBar for 2 catalogs.
      await view.press(ENTER);
      await view.flush();
      expect(actions[0]).toEqual({type: 'marketplace_add', source: 'anthropics/claude-plugins-official'});
      expect(view.frame()).toContain('Marketplace · official (2/2)');
      expect(view.frame()).toContain('community (1)');

      // Click community PillBar item to switch catalogs.
      await clickText(view, 'community (1)');
      expect(view.frame()).toContain('Marketplace · community (1/1)');
      expect(view.frame()).toContain('+ sql-helper · data');

      // Press m to cycle marketplace back and forth.
      await view.press('m');
      expect(view.frame()).toContain('Marketplace · official (2/2)');
      await view.press('m');
      expect(view.frame()).toContain('Marketplace · community (1/1)');

      // Install sql-helper -> switches to Installed and immediately opens SHA-256 trust modal (hiding StudioTabs).
      await view.press(ENTER);
      await view.flush();
      expect(actions[1]).toEqual({type: 'install', sourcePath: 'sql-helper@community'});
      const modalFrame = view.frame();
      expect(modalFrame).toContain('sql-helper@community v1.0.0 · Actions');
      expect(modalFrame).toContain('SHA-256: 999988887777 · untrusted');
      expect(modalFrame).toContain('Trust plugin (SHA-256)');
      expect(modalFrame).not.toContain('Tab/Shift+Tab switch · 1–4');

      // Confirm Trust plugin (SHA-256) -> returns to Installed tab with StudioTabs visible and plugin trusted.
      await view.press(ENTER);
      await view.flush();
      expect(actions[2]).toEqual({type: 'trust', id: 'sql-helper@community', hash: '9999888877776666'});
      expect(view.frame()).toContain('[Installed (1)]');
      expect(view.frame()).toContain('1 installed plugin · 1 active');
    } finally {
      await view.unmount();
    }
  });

  test('renders cleanly in 40x15 narrow viewport and NO_COLOR mode without overflowing bounds', async () => {
    const noColorEngine = new ThemeEngine({env: {NO_COLOR: '1'}, systemDarkPreference: true});
    await noColorEngine.initialize();
    const fixture = dialogFixture({
      plugins: () => ({
        supported: true,
        directory: '/fixture/plugins',
        untrustedCount: 0,
        diagnostics: [],
        plugins: [],
        marketplaces: [],
      }),
    });

    const view = await renderSolid(
      () => (
        <LiveDialog rows={15}>
          <PluginsDialog width={40} />
        </LiveDialog>
      ),
      {client: fixture.client, themeEngine: noColorEngine, width: 40, rows: 15},
    );
    try {
      const frame = view.frame();
      const lines = frame.split('\n');
      expect(frame).toContain('[Mine(0)] Browse Install Catalogs');
      expect(frame).toContain('Extend Cosmew');
      expect(lines.length).toBeLessThanOrEqual(15);
      for (const line of lines) {
        expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);
      }
    } finally {
      await view.unmount();
    }
  });

  test('Marketplaces tab supports inspect, add, refresh hotkeys and hides StudioTabs during sub-modals while OptionList click stays highlight-only', async () => {
    const actions: PluginManagementAction[] = [];
    const snap: PluginSnapshot = {
      supported: true,
      directory: '/fixture/plugins',
      untrustedCount: 0,
      diagnostics: [],
      plugins: [makePlugin({id: 'first-pack'}), makePlugin({id: 'second-pack'})],
      marketplaces: [OFFICIAL_MARKETPLACE, COMMUNITY_MARKETPLACE],
    };
    const fixture = dialogFixture({
      plugins: () => snap,
      managePlugin: async action => {
        actions.push(action);
        return {ok: true, message: `Ran ${action.type}`, snapshot: snap};
      },
    });

    const view = await renderSolid(() => <PluginsDialog width={116} />, {
      client: fixture.client,
      width: 116,
      rows: 32,
    });
    try {
      // Clicking a plugin row in OptionList only moves highlight — never opens actions or runs mutations.
      await clickText(view, 'second-pack');
      expect(view.frame()).toContain('❯ ● second-pack');
      expect(view.frame()).not.toContain('· Actions');
      expect(actions).toEqual([]);

      // Jump to Marketplaces tab (4): inspect official, add modal hides StudioTabs, r refreshes all.
      await view.press('4');
      expect(view.frame()).toContain('Plugin Marketplaces');
      expect(view.frame()).toContain('Catalog preview:');
      expect(view.frame()).toContain('[Marketplaces (2)]');

      await view.press(ENTER); // Inspect official marketplace
      expect(view.frame()).toContain('← Marketplaces / official');
      expect(view.frame()).not.toContain('[Marketplaces (2)]');
      await view.press(ESC);
      expect(view.frame()).toContain('[Marketplaces (2)]');

      await view.press('a'); // Open AddMarketplaceView modal
      expect(view.frame()).toContain('Add plugin marketplace');
      expect(view.frame()).not.toContain('[Marketplaces (2)]');
      await view.press(ESC);
      expect(view.frame()).toContain('Plugin Marketplaces');

      await view.press('r'); // Refresh all marketplaces
      await view.flush();
      expect(actions).toEqual([{type: 'marketplace_refresh'}]);

      // Esc from Marketplaces returns to Installed tab.
      await view.press(ESC);
      expect(view.frame()).toContain('[Installed (2)]');
    } finally {
      await view.unmount();
    }
  });

  test('Full-height 120x40 renders pinned footerDivider, stretched inspector, StudioMetaGrid, expanded grants/preview, and clickable ✕ Esc via onClose', async () => {
    let closed = 0;
    const makeGrants = (count: number, prefix: string) =>
      Array.from({length: count}, (_, i) => ({
        kind: (i % 2 === 0 ? 'hook' : 'mcp') as 'hook' | 'mcp',
        summary: `${prefix}-grant-${String(i + 1).padStart(2, '0')}`,
      }));

    const largeCatalogPlugins = Array.from({length: 14}, (_, i) => ({
      name: i === 0 ? 'rich-pack' : i === 1 ? 'many-grants' : `catalog-plugin-${String(i + 1).padStart(2, '0')}`,
      version: '1.2.0',
      description: `Detailed multi-line description for marketplace plugin number ${i + 1} with curated workflow helpers.`,
      category: i % 2 === 0 ? 'security' : 'productivity',
      sourceSummary: `./plugins/item-${i + 1}`,
    }));

    const largeMarketplace: PluginMarketplaceView = {
      name: 'official',
      description: 'Official curated plugin catalog for full-height studio verification.',
      format: 'claude',
      source: 'anthropics/claude-plugins-official',
      updatedAt: '2026-12-07',
      plugins: largeCatalogPlugins,
    };

    const snap: PluginSnapshot = {
      supported: true,
      directory: '/fixture/plugins',
      untrustedCount: 1,
      diagnostics: [],
      plugins: [
        makePlugin({
          id: 'rich-pack@official',
          name: 'rich-pack',
          version: '2.4.0',
          source: {kind: 'marketplace', marketplace: 'official', pluginName: 'rich-pack'},
          format: 'claude',
          trustState: 'trust-changed',
          trustedHash: '11112222333344445555',
          contentHash: 'aaaabbbbccccdddd1111',
          counts: {skills: 2, commands: 1, agents: 1, hooks: 6, mcpServers: 2},
          grants: makeGrants(10, 'changed'),
          diagnostics: ['Files modified after approval'],
        }),
        makePlugin({
          id: 'many-grants@official',
          name: 'many-grants',
          version: '1.5.0',
          source: {kind: 'marketplace', marketplace: 'official', pluginName: 'many-grants'},
          format: 'claude',
          trustState: 'trusted',
          trustedHash: '9999888877776666',
          contentHash: '9999888877776666',
          counts: {skills: 3, commands: 2, agents: 0, hooks: 6, mcpServers: 6},
          grants: makeGrants(12, 'trusted'),
        }),
      ],
      marketplaces: [largeMarketplace],
    };

    const fixture = dialogFixture({plugins: () => snap});
    const view = await renderSolid(
      () => (
        <LiveDialog rows={40} fullScreen>
          <PluginsDialog
            width={120}
            onClose={() => {
              closed++;
            }}
          />
        </LiveDialog>
      ),
      {client: fixture.client, width: 120, rows: 40},
    );

    try {
      const assertPinnedChrome = (frame: string, footerNeedle: string) => {
        const lines = frame.split('\n');
        expect(lines).toHaveLength(40);
        expect(lines[1]).toContain('Plugins Studio');
        expect(lines[1]).toContain('✕ Esc');
        expect(lines[38]).toContain('─'.repeat(116));
        expect(lines[39]).toContain(footerNeedle);
        expect(lines[36]).toContain('│');
        expect(lines[37]).toMatch(/[│└]/);
      };

      // 1) Installed tab: full-height chrome, aligned StudioMetaGrid, and budget-fitted grants + "+N more" on trust-changed plugin
      const installedFrame = view.frame();
      assertPinnedChrome(installedFrame, 'Esc close');
      expect(installedFrame).toContain('SHA-256: aaaabbbbcccc · trust-changed');
      expect(installedFrame).toContain('Details');
      expect(installedFrame).toContain('Pending execution grants (10)');
      expect(installedFrame).toContain('changed-grant-01');
      expect(installedFrame).toContain('changed-grant-07');
      expect(installedFrame).toContain('… +3 more');
      expect(installedFrame).toContain('Actions (click or → then Enter):');

      // Verify StudioMetaGrid value columns align identically inside the right inspector.
      const installedLines = installedFrame.split('\n');
      const statusLine = installedLines.find(line => line.includes('Status') && line.includes('Enabled ·'));
      const sourceLine = installedLines.find(line => line.includes('Source') && line.includes('rich-pack@official'));
      const trustedLine = installedLines.find(
        line => line.includes('Trusted hash') && line.includes('1111222233334444'),
      );
      const providesLine = installedLines.find(line => line.includes('Provides') && line.includes('2 skills, 1 cmd'));
      if (!statusLine || !sourceLine || !trustedLine || !providesLine) {
        throw new Error(`Missing StudioMetaGrid row(s) in frame:\n${installedFrame}`);
      }
      const statusCol = statusLine!.indexOf('Enabled ·');
      expect(sourceLine!.indexOf('rich-pack@official')).toBe(statusCol);
      expect(trustedLine!.indexOf('1111222233334444')).toBe(statusCol);
      expect(providesLine!.indexOf('2 skills, 1 cmd')).toBe(statusCol);

      // 2) Trusted plugin with 12 grants displays 10 grants + "+2 more" on 40-row viewport.
      await view.press(DOWN);
      const trustedFrame = view.frame();
      assertPinnedChrome(trustedFrame, 'Esc close');
      expect(trustedFrame).toContain('Approved execution grants (12)');
      expect(trustedFrame).toContain('trusted-grant-01');
      expect(trustedFrame).toContain('trusted-grant-10');
      expect(trustedFrame).toContain('… +2 more');

      // 3) Sub-modal (Actions) keeps pinned footerDivider & stretched full-height inspector.
      await view.press(ENTER);
      const actionsFrame = view.frame();
      assertPinnedChrome(actionsFrame, 'Enter select · Esc back');
      expect(actionsFrame).toContain('SHA-256: 999988887777 · trusted');
      await view.press(ESC);

      // 4) Browse tab: StudioMetaGrid (Marketplace, Category, Status), SHA-256 security note, and pinned footer.
      await view.press('2');
      const browseFrame = view.frame();
      assertPinnedChrome(browseFrame, 'Esc back');
      expect(browseFrame).toContain('Marketplace · official (14/14)');
      expect(browseFrame).toContain('+ catalog-plugin-03 · security');
      expect(browseFrame).toMatch(/Marketplace\s+official/);
      expect(browseFrame).toMatch(/Category\s+security/);
      expect(browseFrame).toMatch(/Status\s+Installed/);
      expect(browseFrame).toContain('SHA-256 security');

      // 5) Install tab: StudioMetaGrid source formats + SHA-256 security gate + pinned footer.
      await view.press('3');
      const installFrame = view.frame();
      assertPinnedChrome(installFrame, 'Enter install · Esc back');
      expect(installFrame).toContain('Supported plugin sources');
      expect(installFrame).toMatch(/Marketplace\s+name@marketplace/);
      expect(installFrame).toMatch(/GitHub\s+owner\/repo/);
      expect(installFrame).toMatch(/Git URL\s+https:\/\//);
      expect(installFrame).toMatch(/Local path\s+\/local\/path/);
      expect(installFrame).toContain('SHA-256 security gate');
      await view.press(ESC);

      // 6) Marketplaces tab: StudioMetaGrid (Source, Plugins N installed / M total, Status) & 12-item Catalog preview.
      await view.press('4');
      const mktFrame = view.frame();
      assertPinnedChrome(mktFrame, 'Esc back');
      expect(mktFrame).toMatch(/Source\s+anthropics\/claude-plugins-official/);
      expect(mktFrame).toMatch(/Plugins\s+2 installed \/ 14 total/);
      expect(mktFrame).toMatch(/Status\s+Indexed · updated 2026-12-07/);
      expect(mktFrame).toContain('Catalog preview:');
      expect(mktFrame).toContain('catalog-plugin-12');
      expect(mktFrame).toContain('… +2 more plugins');

      // 7) Clicking top-right ✕ Esc closes via props.onClose.
      await clickText(view, '✕ Esc');
      expect(closed).toBe(1);
    } finally {
      await view.unmount();
    }
  });

  test('Full-height expands visible list rows beyond 10 on 40-row viewport and stays safe in 40x15 fullScreen', async () => {
    const manyPlugins = Array.from({length: 20}, (_, i) => makePlugin({id: `pack-${String(i + 1).padStart(2, '0')}`}));
    const fixture = dialogFixture({
      plugins: () => ({
        supported: true,
        directory: '/fixture/plugins',
        untrustedCount: 0,
        diagnostics: [],
        plugins: manyPlugins,
        marketplaces: [OFFICIAL_MARKETPLACE],
      }),
    });

    const tall = await renderSolid(
      () => (
        <LiveDialog rows={40} fullScreen>
          <PluginsDialog width={120} />
        </LiveDialog>
      ),
      {client: fixture.client, width: 120, rows: 40},
    );
    try {
      const frame = tall.frame();
      expect(frame).toContain('pack-01');
      expect(frame).toContain('pack-18');
      expect(frame).toContain('pack-20');
    } finally {
      await tall.unmount();
    }

    const noColorEngine = new ThemeEngine({env: {NO_COLOR: '1'}, systemDarkPreference: true});
    await noColorEngine.initialize();
    const narrowFull = await renderSolid(
      () => (
        <LiveDialog rows={15} fullScreen>
          <PluginsDialog width={40} />
        </LiveDialog>
      ),
      {client: fixture.client, themeEngine: noColorEngine, width: 40, rows: 15},
    );
    try {
      const assertNarrowSafe = (frame: string) => {
        const lines = frame.split('\n');
        expect(lines.length).toBeLessThanOrEqual(15);
        expect(frame).not.toContain('✕ Esc');
        expect(lines[13]?.trim()).not.toBe('─'.repeat(36));
        for (const line of lines) {
          expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);
        }
      };

      assertNarrowSafe(narrowFull.frame());
      expect(narrowFull.frame().split('\n')[14]).toContain('Esc close');

      await narrowFull.press('2');
      assertNarrowSafe(narrowFull.frame());
      expect(narrowFull.frame().split('\n')[14]).toContain('Esc back');

      await narrowFull.press('4');
      assertNarrowSafe(narrowFull.frame());
      expect(narrowFull.frame().split('\n')[14]).toContain('Esc back');

      await narrowFull.press('3');
      assertNarrowSafe(narrowFull.frame());
      expect(narrowFull.frame().split('\n')[14]).toContain('Esc back');
    } finally {
      await narrowFull.unmount();
    }
  });
});
