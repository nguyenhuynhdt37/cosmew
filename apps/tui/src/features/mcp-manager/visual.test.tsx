/** @jsxImportSource @opentui/solid */
import {describe, expect, test} from 'bun:test';
import type {McpManagedServer, McpManagerSnapshot} from '@cosmew/sdk';
import {dialogFixture} from '../../testing/dialog-fixture';
import {ThemeEngine} from '../../theme/engine';
import {renderSolid} from '../../testing/render-solid';
import {LiveDialog} from '../../ui/dialog/dialog-layout';
import {buildServerErrorLines, formatMcpOverviewSummary} from './presentation-diagnostics';
import {McpManagerDialog} from './main';

const server = (overrides: Partial<McpManagedServer> = {}): McpManagedServer => ({
  name: 'docs',
  transport: 'http',
  source: 'manual',
  enabled: true,
  connection: 'connected',
  auth: {state: 'not-required'},
  installation: {state: 'not-applicable'},
  toolCount: 5,
  tools: [],
  endpoint: 'https://example.test/mcp',
  ...overrides,
});

const states: McpManagedServer[] = [
  server({name: 'docs', source: 'registry'}),
  server({name: 'plug-tool', source: 'plugin', transport: 'stdio', endpoint: undefined, toolCount: 2}),
  server({name: 'login', connection: 'needs-auth', auth: {state: 'unknown'}, toolCount: 0}),
  server({name: 'failed', connection: 'failed', diagnostic: 'Connection timed out', toolCount: 0}),
  server({name: 'disabled', enabled: false, connection: 'disabled', toolCount: 0}),
  server({name: 'pending', connection: 'connecting', toolCount: 0}),
];

const snapshot: McpManagerSnapshot = {
  supported: true,
  configPath: '/fixture/mcp.json',
  problems: [],
  servers: states,
};

const rgbHex = (color: {toInts(): number[]}) =>
  '#' +
  color
    .toInts()
    .slice(0, 3)
    .map(value => value.toString(16).padStart(2, '0'))
    .join('');

describe('MCP manager OpenCode visual semantics & responsiveness', () => {
  test('formatMcpOverviewSummary and buildServerErrorLines summarize every state cleanly', () => {
    const summary = formatMcpOverviewSummary(states);
    expect(summary).toContain('6 servers');
    expect(summary).toContain('2 connected');
    expect(summary).toContain('1 sign-in');
    expect(summary).toContain('1 failed');
    expect(summary).toContain('1 disabled');
    expect(summary).toContain('1 connecting');

    const disabledStale = server({enabled: false, connection: 'connected'});
    expect(formatMcpOverviewSummary([disabledStale])).toContain('1 disabled');
    expect(formatMcpOverviewSummary([disabledStale])).not.toContain('connected');

    const err = buildServerErrorLines(states[3]!, '/fixture/mcp.json');
    expect(err.summary).toBe('Connection timed out');
    expect(err.lines.some(l => l.text.includes('Status: Failed !'))).toBe(true);
    expect(err.lines.some(l => l.text.includes('Config: /fixture/mcp.json'))).toBe(true);
  });

  for (const mode of ['dark', 'light'] as const) {
    test(`${mode} theme paints OpenCode status badges with semantic feedback colors`, async () => {
      const themeEngine = new ThemeEngine({env: {FORCE_COLOR: '3'}});
      await themeEngine.setTheme(mode);
      const tokens = themeEngine.getActiveTokens();
      const fixture = dialogFixture({
        mcpManagerSnapshot: async () => snapshot,
        manageMcp: async () => ({snapshot, importSources: []}),
      });
      const view = await renderSolid(
        () => (
          <LiveDialog rows={24} fullScreen>
            <McpManagerDialog width={100} />
          </LiveDialog>
        ),
        {client: fixture.client, themeEngine, width: 100, rows: 24},
      );
      try {
        await Bun.sleep(10);
        await view.flush();
        const frame = view.frame();
        expect(frame).toContain('Connected ✓');
        expect(frame).toContain('Sign in required →');
        expect(frame).toContain('Failed !');
        expect(frame).toContain('Disabled ○');
        expect(frame).toContain('Connecting …');
        expect(frame).toContain('Plugin');

        const cells = view
          .captureSpans()
          .lines.flatMap(line => [
            ...line.spans.flatMap(span => Array.from(span.text, char => ({char, color: rgbHex(span.fg)}))),
            {char: '\n', color: ''},
          ]);
        const text = cells.map(cell => cell.char).join('');
        const painted = (needle: string, expectedColor: string) => {
          const at = text.indexOf(needle);
          expect(at).toBeGreaterThanOrEqual(0);
          const start = Array.from(text.slice(0, at)).length;
          const colors = cells
            .slice(start, start + Array.from(needle).length)
            .filter(cell => cell.char.trim())
            .map(cell => cell.color);
          expect(new Set(colors)).toEqual(new Set([expectedColor]));
        };

        painted('Connected ✓', tokens.success);
        painted('Sign in required →', tokens.warning);
        painted('Failed !', tokens.error);
        painted('Disabled ○', tokens.foregroundMuted);
        painted('Connecting …', tokens.accent);
      } finally {
        await view.unmount();
      }
    });
  }

  test('NO_COLOR degrades cleanly with > active marker and distinct text badges without ANSI escapes', async () => {
    const themeEngine = new ThemeEngine({env: {FORCE_COLOR: '3', NO_COLOR: '1'}});
    await themeEngine.initialize();
    const fixture = dialogFixture({
      mcpManagerSnapshot: async () => snapshot,
      manageMcp: async () => ({snapshot, importSources: []}),
    });
    const view = await renderSolid(
      () => (
        <LiveDialog rows={24} fullScreen>
          <McpManagerDialog width={100} />
        </LiveDialog>
      ),
      {client: fixture.client, themeEngine, width: 100, rows: 24},
    );
    try {
      await Bun.sleep(10);
      await view.flush();
      const frame = view.frame();
      expect(frame).toContain('> ');
      expect(frame).toContain('Connected ✓');
      expect(frame).toContain('Sign in required →');
      expect(frame).toContain('Failed !');
      expect(frame).toContain('Disabled ○');
      expect(frame).toContain('Connecting …');
      expect(frame).not.toMatch(/\x1b\[[0-9;]*m/);
      const colors = view
        .captureSpans()
        .lines.flatMap(line => line.spans.filter(span => span.text.trim()).map(span => rgbHex(span.fg)));
      expect(new Set(colors).size).toBe(1);
    } finally {
      await view.unmount();
    }
  });

  for (const [width, rows] of [
    [40, 15],
    [80, 24],
    [120, 40],
  ] as const) {
    test(`renders long server names and diagnostics cleanly within ${width}x${rows}`, async () => {
      const longSnap: McpManagerSnapshot = {
        supported: true,
        configPath: '/fixture/very-long-user-home-directory/.cosmew/mcp.json',
        problems: [],
        servers: [
          server({
            name: 'documentation-server-with-a-very-long-name',
            endpoint: 'https://documentation.example.test/very/long/mcp/endpoint',
            diagnostic: 'Connection failed. Reconnect or run Test connection.',
            connection: 'failed',
          }),
          ...states,
        ],
      };
      const fixture = dialogFixture({
        mcpManagerSnapshot: async () => longSnap,
        manageMcp: async () => ({snapshot: longSnap, importSources: []}),
      });
      const themeEngine = new ThemeEngine({env: {COLORTERM: 'truecolor'}, systemDarkPreference: true});
      await themeEngine.initialize();
      const view = await renderSolid(
        () => (
          <LiveDialog rows={rows} fullScreen>
            <McpManagerDialog width={width} />
          </LiveDialog>
        ),
        {client: fixture.client, themeEngine, width, rows},
      );
      try {
        await Bun.sleep(10);
        await view.flush();
        const lines = view.frame().split('\n');
        expect(lines.length).toBeLessThanOrEqual(rows);
        for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(width);
        expect(view.frame()).toContain('Failed !');
      } finally {
        await view.unmount();
      }
    });
  }
});
