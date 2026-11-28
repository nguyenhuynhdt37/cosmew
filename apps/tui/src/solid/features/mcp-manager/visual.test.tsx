/** @jsxImportSource @opentui/solid */
import {describe, expect, test} from 'bun:test';
import {createElement} from 'react';
import type {McpManagedServer} from '@cosmew/sdk';
import {ThemeEngine} from '../../../theme/theme';
import {Box as InkBox} from '../../../ink/render';
import {renderInk, settle} from '../../../ink/testing';
import {
  Overview as InkOverview,
  ServerDetails as InkServerDetails,
  ServerLabel as InkServerLabel,
} from '../../../ink/features/mcp-manager/components';
import {renderSolid} from '../../testing/render-solid';
import {Box} from '../../ui';
import {Overview, ServerDetails, ServerLabel} from './components';

const normalize = (frame: string) =>
  frame
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trimEnd();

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

const states = [
  server(),
  server({name: 'login', connection: 'needs-auth', auth: {state: 'unknown'}}),
  server({name: 'failed', connection: 'failed'}),
  server({name: 'disabled', enabled: false}),
  server({name: 'pending', connection: 'connecting'}),
  server({name: 'unchecked', connection: 'stopped', auth: {state: 'unknown'}}),
];

test('disabled state overrides a stale connected flag in rows, overview and guidance', async () => {
  const disabled = server({enabled: false});
  const view = await renderSolid(
    () => (
      <Box flexDirection="column">
        <Overview servers={[disabled]} />
        <ServerLabel server={disabled} />
        <ServerDetails server={disabled} advanced={false} configPath="/fixture/mcp.json" />
      </Box>
    ),
    {width: 100, rows: 30},
  );
  try {
    const frame = view.frame();
    expect(frame).toContain('1 disabled');
    expect(frame).toContain('◯ docs');
    expect(frame).toContain('Disabled');
    expect(frame).toContain('Enable this server');
    expect(frame).not.toContain('5 tools');
    expect(frame).not.toContain('1 connected');
    expect(frame).not.toContain('Ready —');
  } finally {
    await view.unmount();
  }
});

test('a needs-auth connection requests sign-in while unknown auth alone remains unchecked', async () => {
  const view = await renderSolid(
    () => (
      <Box flexDirection="column">
        <Overview servers={[states[1]!, states[5]!]} />
        <ServerLabel server={states[1]!} />
        <ServerLabel server={states[5]!} />
        <ServerDetails server={states[1]!} advanced={false} configPath="/fixture/mcp.json" />
      </Box>
    ),
    {width: 100, rows: 30},
  );
  try {
    const frame = view.frame();
    expect(frame).toContain('1 needs sign-in');
    expect(frame).toContain('1 not connected');
    expect(frame).toContain('⚠ login');
    expect(frame).toContain('◯ unchecked');
    expect(frame).toContain('Authentication: Not checked');
    expect(frame).toContain('Authenticate in browser');
  } finally {
    await view.unmount();
  }
});

test('NO_COLOR preserves distinct state markers and actionable text', async () => {
  const engine = new ThemeEngine({env: {NO_COLOR: '1', FORCE_COLOR: '3'}});
  await engine.initialize();
  const view = await renderSolid(
    () => (
      <Box flexDirection="column">
        <Overview servers={states} />
        {states.map(item => (
          <ServerLabel server={item} />
        ))}
        <ServerDetails server={states[0]!} advanced={false} configPath="/fixture/mcp.json" />
      </Box>
    ),
    {themeEngine: engine, width: 100, rows: 30},
  );
  try {
    const frame = view.frame();
    for (const text of [
      '✔ docs',
      '⚠ login',
      '✘ failed',
      '◯ disabled',
      '◌ pending',
      '◯ unchecked',
      '5 tools',
      'Ready —',
    ])
      expect(frame).toContain(text);
    expect(frame).not.toMatch(/\x1b\[[0-9;]*m/);
  } finally {
    await view.unmount();
  }
});

for (const columns of [40, 60]) {
  test(`overview, rows and advanced details fit ${columns} terminal columns`, async () => {
    const long = server({
      name: 'documentation-server-with-a-long-name',
      endpoint: 'https://documentation.example.test/very/long/mcp/endpoint',
      diagnostic: 'Connection failed. Reconnect or open Advanced settings to run Doctor.',
      connection: 'failed',
    });
    const view = await renderSolid(
      () => (
        <Box flexDirection="column" width={columns}>
          <Overview servers={states} />
          <ServerLabel server={long} nameWidth={32} />
          <ServerDetails server={long} advanced configPath="/fixture/long-user-home/.cosmew/mcp.json" />
        </Box>
      ),
      {width: columns, rows: 40},
    );
    try {
      const frame = view.frame();
      expect(frame).toContain('6 servers');
      expect(frame).toContain('Authentication: Not required');
      expect(frame).toContain('Config:');
      expect(frame).toContain('Doctor');
      for (const line of frame.split('\n')) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(columns);
    } finally {
      await view.unmount();
    }
  });
}

describe('MCP manager components Ink/Solid frame equivalence', () => {
  for (const width of [40, 80, 120]) {
    test(`matches Ink frame at ${width} columns`, async () => {
      const ink = renderInk(
        createElement(
          InkBox,
          {flexDirection: 'column', width},
          createElement(InkOverview, {servers: states}),
          ...states.map(item => createElement(InkServerLabel, {key: item.name, server: item, nameWidth: 10})),
          createElement(InkServerDetails, {server: states[0]!, advanced: true, configPath: '/fixture/mcp.json'}),
        ),
      );
      Object.defineProperty(ink.stdout, 'columns', {value: width, configurable: true});
      ink.stdout.emit('resize');
      await settle();
      const solid = await renderSolid(
        () => (
          <Box flexDirection="column" width={width}>
            <Overview servers={states} />
            {states.map(item => (
              <ServerLabel server={item} nameWidth={10} />
            ))}
            <ServerDetails server={states[0]!} advanced configPath="/fixture/mcp.json" />
          </Box>
        ),
        {width, rows: 40},
      );
      try {
        if (width === 40) {
          const trimWrap = (s: string) =>
            s
              .split('\n')
              .map(line => line.trim())
              .join('\n');
          expect(trimWrap(normalize(solid.frame()))).toBe(trimWrap(normalize(ink.lastFrame() ?? '')));
        } else {
          expect(normalize(solid.frame())).toBe(normalize(ink.lastFrame() ?? ''));
        }
      } finally {
        ink.unmount();
        await solid.unmount();
      }
    });
  }
});
