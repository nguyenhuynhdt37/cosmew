/** @jsxImportSource @opentui/solid */
import {describe, expect, test} from 'bun:test';

import type {InstalledPluginView, PluginManagementAction} from '@cosmew/contracts';
import {ThemeEngine} from '../../../theme/theme';
import {settle} from '../../../solid/testing/wait';
import {dialogFixture} from '../../../core/features/picker/test-fixture';

import {SearchBox, LiveDialog} from '../../ui';
import {PanelTabs} from '../../ui/panel-tabs';
import {Usage, useUsage} from '../usage';
import {contextBlock, contextText, CONTEXT_COLUMNS, CONTEXT_ROWS} from '../../../core/features/usage/logic';
import {shortcutRows, HELP_SHORTCUT_COLUMNS} from '../../../core/features/help/logic';
import {renderSolid} from '../../testing/render-solid';
import {
  RewindDialog,
  McpDialog,
  HooksDialog,
  PluginsDialog,
  cancelledResult,
  commandResult,
  mcpRowText,
  notImplementedResult,
  rewindRows,
} from '.';

const normalize = (frame: string) =>
  frame
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trimEnd();

test('PanelTabs draws the title, one padded gap between tabs and a reversed selected tab', async () => {
  const engine = new ThemeEngine({env: {FORCE_COLOR: '3'}});
  await engine.initialize();
  const colored = await renderSolid(
    () => <PanelTabs title="Settings" tabs={['Status', 'Config', 'Usage', 'Stats']} selected="Config" />,
    {themeEngine: engine, width: 80, rows: 10},
  );
  try {
    expect(colored.frame()).toBe('Settings  Status   Config   Usage   Stats');
  } finally {
    await colored.unmount();
  }
  const plain = await renderSolid(
    () => <PanelTabs title="Settings" tabs={['Status', 'Config', 'Usage', 'Stats']} selected="Config" />,
    {width: 80, rows: 10},
  );
  try {
    expect(plain.frame()).toBe('Settings  Status  [Config]  Usage   Stats');
  } finally {
    await plain.unmount();
  }
});

test('SearchBox is a rounded 3-row box with the ⌕ placeholder, the caret while typing and exactly the requested width', async () => {
  const empty = await renderSolid(() => <SearchBox width={40} placeholder="Search settings…" />, {width: 80, rows: 10});
  try {
    const lines = empty.frame().split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe(`╭${'─'.repeat(38)}╮`);
    expect(lines[1]).toContain('│ ⌕ Search settings…');
    expect(lines[2]).toBe(`╰${'─'.repeat(38)}╯`);
    expect(lines.every(line => Array.from(line).length === 40)).toBe(true);
  } finally {
    await empty.unmount();
  }
  const typed = await renderSolid(() => <SearchBox width={40} value="mcp" />, {width: 80, rows: 10});
  try {
    expect(typed.frame()).toContain('│ ⌕ mcp▏');
  } finally {
    await typed.unmount();
  }
});

test('command result lines follow "❯ /export" + "  ⎿  Export cancelled" with the no-break space', () => {
  expect(cancelledResult('/export', 'Export')).toEqual({
    prompt: '❯ /export',
    result: ['  ⎿ \u00a0Export cancelled'],
  });
  expect(notImplementedResult('/hooks').result).toEqual(['  ⎿ \u00a0Not implemented']);
  expect(commandResult('/x', 'first', 'second').result).toEqual(['  ⎿ \u00a0first', '     second']);
});

test('MCP rows use the status glyphs and singular/plural tool counts', () => {
  expect(mcpRowText({name: 'easel', state: 'connected', tools: 1})).toBe('✔ easel  1 tool');
  expect(mcpRowText({name: 'db', state: 'connected', tools: 27})).toBe('✔ db  27 tools');
  expect(mcpRowText({name: 'gh', state: 'failed'})).toBe('✘ gh');
  expect(mcpRowText({name: 'x', state: 'needs-auth'})).toBe('⚠ x');
  expect(mcpRowText({name: 'cu', state: 'disabled'})).toBe('◯ cu');
});

test('/mcp says no servers are configured and /hooks stays Not implemented', async () => {
  const fixture = dialogFixture();
  const mcp = await renderSolid(() => <McpDialog />, {client: fixture.client, width: 80, rows: 30});
  try {
    await Bun.sleep(10);
    await mcp.flush();
    expect(mcp.frame()).toContain('No servers configured.');
    expect(mcp.frame()).toContain('Project files are not started.');
    expect(mcp.frame()).toContain('Esc to close');
    expect(mcp.frame()).toContain('OAuth management: Not implemented');
    expect(mcp.frame()).not.toMatch(/✔|✘/);
  } finally {
    await mcp.unmount();
  }
  const hooks = await renderSolid(() => <HooksDialog />, {client: fixture.client, width: 80, rows: 30});
  try {
    expect(hooks.frame()).toContain('Not implemented');
    expect(hooks.frame()).toContain('No hooks configured');
    expect(hooks.frame()).toContain('Esc to close');
    expect(hooks.frame()).not.toMatch(/✔|✘/);
  } finally {
    await hooks.unmount();
  }
});

test('/hooks displays configured hooks, plan-mode pause state, and untrusted repository warning', async () => {
  const fixture = dialogFixture({
    hooks: () => ({
      supported: true,
      enabled: false,
      disabledReason: 'Hooks are disabled in plan mode (read-only).',
      untrustedPendingCount: 2,
      hooks: [
        {scope: 'user', event: 'PreToolUse', matcher: 'Bash', command: 'echo check', timeoutMs: 10000},
        {
          scope: 'plugin',
          pluginId: 'qa-pack',
          event: 'PostToolUse',
          matcher: 'Edit',
          handlerType: 'mcp_tool',
          command: 'mcp__qa__lint',
          async: false,
          onFailure: 'block',
          statusMessage: 'Checking lint',
          timeoutMs: 5000,
        },
        {
          scope: 'project',
          event: 'PostModelRequest',
          handlerType: 'command',
          command: 'echo telemetry',
          async: true,
          timeoutMs: 10000,
        },
      ],
    }),
  });
  const view = await renderSolid(() => <HooksDialog />, {client: fixture.client, width: 100, rows: 30});
  try {
    expect(view.frame()).toContain('3 active hooks on 3/20 events · paused');
    expect(view.frame()).toContain('Hooks are disabled in plan mode');
    expect(view.frame()).toContain('2 repository hooks ignored until trusted');
    expect(view.frame()).toContain('[user] PreToolUse (Bash)');
    expect(view.frame()).toContain('Target: echo check');
    expect(view.frame()).toContain('[plugin:qa-pack] PostToolUse (Edit) · 5s · mcp · fail-closed');
    expect(view.frame()).not.toContain('mcp__qa__lint (Checking lint)');
    expect(view.frame()).toContain('[project] PostModelRequest · 10s · async');
    await view.press('\x1b[B');
    expect(view.frame()).toContain('Target: mcp__qa__lint (Checking lint)');
  } finally {
    await view.unmount();
  }
});

test('/hooks displays http, prompt, and agent handler tags', async () => {
  const fixture = dialogFixture({
    hooks: () => ({
      supported: true,
      enabled: true,
      untrustedPendingCount: 0,
      hooks: [
        {
          scope: 'user',
          event: 'PostToolUseFailure',
          matcher: 'Bash',
          handlerType: 'http',
          command: 'https://hooks.example.com/fail',
          async: true,
          timeoutMs: 10000,
        },
        {
          scope: 'user',
          event: 'PermissionRequest',
          matcher: 'Write',
          handlerType: 'prompt',
          command: 'Verify write target',
          timeoutMs: 30000,
        },
        {
          scope: 'user',
          event: 'Stop',
          handlerType: 'agent',
          command: 'Run test verification',
          timeoutMs: 60000,
        },
      ],
    }),
  });
  const view = await renderSolid(() => <HooksDialog />, {client: fixture.client, width: 100, rows: 30});
  try {
    expect(view.frame()).toContain('3 active hooks on 3/20 events · active');
    expect(view.frame()).toContain('[user] PostToolUseFailure (Bash) · 10s · http · async');
    expect(view.frame()).toContain('[user] PermissionRequest (Write) · 30s · prompt');
    expect(view.frame()).toContain('[user] Stop · 60s · agent');
  } finally {
    await view.unmount();
  }
});

test('rewind uses durable checkpoints and requires a scope confirmation', async () => {
  const checkpoint = {
    id: 'cp-1',
    sessionId: 's',
    createdAt: '',
    conversationIndex: 0,
    prompt: 'first',
    promptId: 'p',
    text: 'first',
    fileChanges: [{path: 'a.txt', additions: 2, deletions: 1}],
    files: 1,
    restorable: true,
  };
  expect(rewindRows([checkpoint])[0]?.detail).toBe('a.txt +2 -1');
  expect(rewindRows([{...checkpoint, restorable: false}])[0]?.detail).toBe('⚠ No code restore');
  const calls: string[] = [];
  const fixture = dialogFixture({
    startSession: () => ({id: 's', selection: {accountId: 'a', modelId: 'm'}, messages: []}),
    checkpoints: () => [checkpoint],
    rewindCheckpoint: async (_session, id, scope, _signal, instructions) => {
      calls.push(`${id}:${scope}${instructions ? `:${instructions}` : ''}`);
      return {checkpointId: id, scope, restored: false, code: 'CONFLICT'};
    },
  });
  fixture.client.createSession();
  const view = await renderSolid(
    () => (
      <LiveDialog rows={12}>
        <RewindDialog width={80} />
      </LiveDialog>
    ),
    {client: fixture.client, width: 80, rows: 24},
  );
  try {
    expect(view.frame()).toContain('❯ Current state');
    await view.press('\x1b[A');
    await view.press('\r');
    expect(calls).toEqual([]);
    expect(view.frame()).toContain('Restore code and conversation');
    expect(view.frame()).toContain('Summarize from here');
    expect(view.frame()).toContain('Never mind');
    expect(view.frame().split('\n').length).toBeLessThanOrEqual(12);
    await view.press('\r');
    await Bun.sleep(10);
    await view.flush();
    expect(calls).toEqual(['cp-1:both']);
    expect(view.frame()).toContain('Restore failed: CONFLICT');
    for (let n = 0; n < 3; n++) await view.press('\x1b[B');
    await view.press('\r');
    expect(view.frame()).toContain('Optional focus');
    expect(calls).toEqual(['cp-1:both']);
    await view.press('pending tests');
    await view.press('\r');
    await Bun.sleep(10);
    await view.flush();
    expect(calls).toEqual(['cp-1:both', 'cp-1:summarize:pending tests']);
    expect(view.frame()).toContain('Restore failed: CONFLICT');
  } finally {
    await view.unmount();
  }
});

test('/context grid is 20x7 cells whose categories add up to the grid, from real SDK numbers', () => {
  const fixture = dialogFixture();
  const block = contextBlock(fixture.client);
  expect(block.rows).toHaveLength(CONTEXT_ROWS);
  expect(block.rows.every(row => row.length === CONTEXT_COLUMNS)).toBe(true);
  const counts = new Map<string, number>();
  for (const cell of block.rows.flat()) counts.set(cell, (counts.get(cell) ?? 0) + 1);
  expect([...counts.values()].reduce((a, b) => a + b, 0)).toBe(CONTEXT_COLUMNS * CONTEXT_ROWS);
  expect(block.categories.map(c => c.kind)).toEqual(['instructions', 'messages', 'free', 'buffer']);
  expect(block.limitTokens).toBe(100000);
  expect(block.categories.find(c => c.kind === 'buffer')?.tokens).toBe(15000);
  const text = contextText(block);
  expect(text[1]).toContain('Estimated usage by category');
  expect(text.join('\n')).toContain('Context window:  100k tokens');
  expect(text.join('\n')).toContain('MCP tools · /mcp\n└ User mcp.json');
  expect(text.join('\n')).toContain('System prompt and tool schemas are not measured.');
});

test('the /context view draws the grid with the legend', async () => {
  const fixture = dialogFixture();
  function Context() {
    return <Usage state={useUsage({kind: 'context', onClose: () => {}})} />;
  }
  const view = await renderSolid(() => <Context />, {client: fixture.client, width: 100, rows: 30});
  try {
    expect(view.frame()).toContain('⛶ ⛶ ⛶');
    expect(view.frame()).toContain('Estimated usage by category');
    expect(view.frame()).toContain('Free space: 85k tokens (85%)');
    expect(view.frame()).not.toContain('▔');
  } finally {
    await view.unmount();
  }
});

test('shortcut table has three columns when wide and stacks when narrow, and only lists real rows', () => {
  const wide = shortcutRows(100);
  expect(wide[0]).toMatch(/^! for shell mode\s+esc esc to clear input\s+ctrl\+shift\+_ to undo$/);
  expect(wide).toHaveLength(Math.max(...HELP_SHORTCUT_COLUMNS.map(c => c.length)));
  expect(shortcutRows(60)).toEqual(HELP_SHORTCUT_COLUMNS.flat());
  expect(HELP_SHORTCUT_COLUMNS.flat().join('\n')).not.toMatch(/\/btw|alt\+o|alt\+t/);
});

test('MCP metadata is grouped by real source and preserves all status glyphs', async () => {
  const fixture = dialogFixture({
    mcpStatus: () => ({
      configPath: '/user/mcp.json',
      problems: [],
      servers: [{name: 'user-server', transport: 'stdio', state: 'connected', tools: 2}],
    }),
    searchMcpStatus: () => [{name: 'search-server', status: 'needs-auth', toolCount: 0, source: 'Search provider'}],
  });
  const view = await renderSolid(() => <McpDialog />, {client: fixture.client, width: 100, rows: 30});
  try {
    await Bun.sleep(10);
    await view.flush();
    expect(view.frame()).toContain('/user/mcp.json');
    expect(view.frame()).toContain('Search provider');
    expect(view.frame()).toContain('✔ user-server');
    expect(view.frame()).toContain('⚠ search-server');
  } finally {
    await view.unmount();
  }
});

describe('Panels Ink/Solid frame equivalence', () => {
  const hooksFixture = () =>
    dialogFixture({
      hooks: () => ({
        supported: true,
        enabled: true,
        hooks: [{scope: 'user', event: 'PreToolUse', matcher: 'Bash', command: 'echo check', timeoutMs: 10000}],
      }),
    });
  const checkpoint = {
    id: 'cp-1',
    sessionId: 's',
    createdAt: '',
    conversationIndex: 0,
    prompt: 'first',
    promptId: 'p',
    text: 'first',
    fileChanges: [{path: 'a.txt', additions: 2, deletions: 1}],
    files: 1,
    restorable: true,
  };
  for (const width of [40, 80, 120]) {
    test(`HooksDialog matches Ink at ${width} columns`, async () => {
      const fixture = hooksFixture();

      await settle();
      const solid = await renderSolid(() => <HooksDialog width={width} />, {client: fixture.client, width, rows: 40});
      try {
        expect(normalize(solid.frame())).toMatchSnapshot();
      } finally {
        await solid.unmount();
      }
    });

    test(`PluginsDialog matches Ink at ${width} columns`, async () => {
      const fixture = dialogFixture();

      await settle();
      const solid = await renderSolid(() => <PluginsDialog width={width} />, {client: fixture.client, width, rows: 40});
      try {
        expect(normalize(solid.frame())).toMatchSnapshot();
      } finally {
        await solid.unmount();
      }
    });

    test(`RewindDialog matches Ink at ${width} columns`, async () => {
      const fixture = dialogFixture({
        startSession: () => ({id: 's', selection: {accountId: 'a', modelId: 'm'}, messages: []}),
        checkpoints: () => [checkpoint],
      });
      fixture.client.createSession();

      await settle();
      const solid = await renderSolid(() => <RewindDialog width={width} />, {client: fixture.client, width, rows: 40});
      try {
        expect(normalize(solid.frame())).toMatchSnapshot();
      } finally {
        await solid.unmount();
      }
    });
  }
});

test('PluginsDialog Esc cancels pending install, locks TextEntry while busy, matches name@marketplace, and paints semantic status colors', async () => {
  const themeEngine = new ThemeEngine({env: {FORCE_COLOR: '3'}});
  await themeEngine.initialize();
  const tokens = themeEngine.getActiveTokens();
  let aborted = false;
  let release!: () => void;
  const pluginsList: InstalledPluginView[] = [
    {
      id: 'lint@official',
      name: 'lint',
      version: '1.0.0',
      description: 'Lint plugin',
      source: {kind: 'marketplace', marketplace: 'official', pluginName: 'lint'},
      path: '/fixture/plugins/lint',
      trustedHash: 'abcd1234',
      installedAt: '2026-12-01T00:00:00Z',
      enabled: true,
      trustState: 'trusted',
      contentHash: 'abcd1234',
      counts: {skills: 1, commands: 0, agents: 0, hooks: 0, mcpServers: 0},
      grants: [],
      diagnostics: [],
    },
    {
      id: 'warn-pack',
      name: 'warn-pack',
      version: '0.2.0',
      description: 'Needs trust',
      path: '/fixture/plugins/warn-pack',
      trustedHash: null,
      installedAt: '2026-12-01T00:00:00Z',
      enabled: true,
      trustState: 'untrusted',
      contentHash: 'deadbeef',
      counts: {skills: 0, commands: 0, agents: 0, hooks: 1, mcpServers: 0},
      grants: [],
      diagnostics: [],
    },
  ];
  const actions: PluginManagementAction[] = [];
  const fixture = dialogFixture({
    plugins: () => ({
      supported: true,
      directory: '/fixture/plugins',
      untrustedCount: 1,
      diagnostics: [],
      plugins: pluginsList,
      marketplaces: [
        {
          name: 'official',
          description: 'Official',
          format: 'claude',
          source: 'org/official',
          updatedAt: '2026-12-01T00:00:00Z',
          plugins: [{name: 'lint', description: 'Lint plugin', sourceSummary: './lint'}],
        },
        {
          name: 'community',
          description: 'Community',
          format: 'claude',
          source: 'org/community',
          updatedAt: '2026-12-01T00:00:00Z',
          plugins: [{name: 'lint', description: 'Other lint', sourceSummary: './lint'}],
        },
      ],
    }),
    managePlugin: async (action, signal) => {
      actions.push(action);
      if (action.type === 'install') {
        signal?.addEventListener('abort', () => {
          aborted = true;
        });
        await new Promise<void>(resolve => {
          release = resolve;
        });
      }
      return {ok: true, message: 'done', snapshot: fixture.client.plugins()};
    },
  });

  const view = await renderSolid(() => <PluginsDialog width={90} />, {
    client: fixture.client,
    themeEngine,
    width: 90,
    rows: 30,
  });
  try {
    expect(view.frame()).toContain('● lint@official');
    expect(view.frame()).toContain('⚠ warn-pack');
    const spans = view
      .captureSpans()
      .lines.flatMap(l => l.spans)
      .filter(s => s.text.includes('●') || s.text.includes('⚠'));
    const hex = (c: {toInts(): number[]}) =>
      '#' +
      c
        .toInts()
        .slice(0, 3)
        .map(v => v.toString(16).padStart(2, '0'))
        .join('');
    expect(spans.some(s => s.text.includes('●') && hex(s.fg) === tokens.success.toLowerCase())).toBe(true);
    expect(spans.some(s => s.text.includes('⚠') && hex(s.fg) === tokens.warning.toLowerCase())).toBe(true);

    // Marketplace matches name@marketplace without confusing another marketplace's same-named entry
    await view.press('m');
    expect(view.frame()).toContain('✔ lint (installed)');
    await view.press('\t'); // switch to community marketplace
    expect(view.frame()).toContain('+ lint');
    expect(view.frame()).not.toContain('(installed)');
    await view.press('\x1b');

    // Esc cancels pending install and TextEntry is locked while busy
    await view.press('i');
    await view.press('example/slow-pack');
    await view.press('\r');
    expect(view.frame()).toContain('Installing plugin… · Esc cancel');
    await view.press('EXTRA');
    expect(view.frame()).not.toContain('EXTRA');
    await view.press('\x1b');
    expect(aborted).toBe(true);
    expect(view.frame()).toContain('Cancelling…');
    release();
    await view.flush();
    expect(view.frame()).toContain('Cancelled.');
    expect(actions).toEqual([{type: 'install', sourcePath: 'example/slow-pack'}]);
  } finally {
    await view.unmount();
  }
});

test('HooksDialog shows Installed/Active labels and subtracts SearchBox height from visible rows', async () => {
  const hooks = Array.from({length: 10}, (_, i) => ({
    scope: 'user' as const,
    event: 'PreToolUse' as const,
    matcher: `Tool${i}`,
    command: `echo ${i}`,
    timeoutMs: 5000,
  }));
  const fixture = dialogFixture({
    hooks: () => ({
      supported: true,
      enabled: true,
      hooks,
    }),
  });
  const view = await renderSolid(
    () => (
      <LiveDialog rows={16}>
        <HooksDialog width={80} />
      </LiveDialog>
    ),
    {client: fixture.client, width: 80, rows: 16},
  );
  try {
    await view.press('/');
    expect(view.frame()).toContain('Filter hooks…');
    expect(view.frame().split('\n').length).toBeLessThanOrEqual(16);
    await view.press('\x1b');
    await view.press('v');
    expect(view.frame()).toContain('Installed  Active');
    expect(view.frame()).toContain('v active hooks');
  } finally {
    await view.unmount();
  }
});
