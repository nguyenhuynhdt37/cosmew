/** @jsxImportSource @opentui/solid */
import {describe, expect, test} from 'bun:test';

import type {McpManagementAction, McpManagerSnapshot, McpCatalogItem} from '@cosmew/sdk';
import {settle} from '../../../solid/testing/wait';
import {dialogFixture as createFixture} from '../../../core/features/picker/test-fixture';

import {renderSolid, type SolidRender} from '../../testing/render-solid';
import {openSolid} from '../../testing/solid-session';
import {Text} from '../../ui';
import {McpManagerDialog} from '.';

const normalize = (frame: string) =>
  frame
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trimEnd();

const snapshot: McpManagerSnapshot = {
  supported: true,
  configPath: '/fixture/mcp.json',
  problems: [],
  servers: [
    {
      name: 'remote',
      transport: 'http',
      source: 'manual',
      enabled: true,
      connection: 'stopped',
      auth: {state: 'needs-login'},
      installation: {state: 'not-applicable'},
      toolCount: 0,
      tools: [],
      diagnostic: 'Not connected',
    },
  ],
};

// These legacy action tests track mutations and catalog browsing. Setup tests
// exercise the independent scan on open.
const dialogFixture = (overrides: Parameters<typeof createFixture>[0] = {}) =>
  createFixture({
    ...overrides,
    manageMcp: async (action, signal) => {
      if (action.type === 'import-scan') return {snapshot, importSources: []};
      return overrides.manageMcp?.(action, signal) ?? {snapshot};
    },
  });

const entry: McpCatalogItem = {
  id: 'fixture',
  name: 'Fixture package',
  description: 'Local fixture only',
  registryListed: true,
  tested: false,
  sourceUrl: 'https://example.test/source',
  recipes: [{kind: 'npm', packageName: '@fixture/mcp', version: '1.0.0', integrity: 'sha512-fixture'}],
};

const down = '\x1b[B';
const enter = '\r';

async function waitLoaded(view: SolidRender) {
  await Bun.sleep(10);
  await view.flush();
}

const choose = async (view: SolidRender, label: string) => {
  for (let i = 0; i < 24; i++) await view.press('\x1b[A');
  for (let n = 0; n < 32; n++) {
    const active = view
      .frame()
      .split('\n')
      .find(line => line.trimStart().startsWith('❯'));
    if (active?.includes(label)) {
      await view.press(enter);
      return;
    }
    await view.press(down);
  }
  throw new Error(`Menu choice missing: ${label}\n${view.frame()}`);
};

const replaceField = async (view: SolidRender, value: string) => {
  for (let i = 0; i < 40; i++) await view.press('\x7f');
  await view.press(value);
};

test('configured details preserve independent states and disabling uses selected server', async () => {
  const actions: McpManagementAction[] = [];
  const fixture = dialogFixture({
    mcpManagerSnapshot: async () => snapshot,
    manageMcp: async action => {
      actions.push(action);
      return {
        snapshot: {
          ...snapshot,
          servers: snapshot.servers.map(server => ({...server, enabled: false, connection: 'disabled'})),
        },
      };
    },
  });
  const view = await renderSolid(() => <McpManagerDialog width={100} />, {
    client: fixture.client,
    width: 100,
    rows: 40,
  });
  try {
    await waitLoaded(view);
    await choose(view, 'remote');
    expect(view.frame()).toContain('Authentication: Sign-in required');
    await choose(view, 'Disable');
    await waitLoaded(view);
    expect(actions).toEqual([{type: 'disable', name: 'remote'}]);
    expect(view.frame()).toContain('◯ Disabled');
    await view.press('\x1b');
    expect(view.frame()).toContain('1 disabled');
    expect(view.frame()).toMatch(/remote +Remote · Disabled/);
    expect(view.frame()).not.toContain('ready to connect');
  } finally {
    await view.unmount();
  }
});

test('metadata browsing never installs; pinned recipe needs a name and explicit confirmation', async () => {
  const actions: McpManagementAction[] = [];
  const fixture = dialogFixture({
    mcpManagerSnapshot: async () => snapshot,
    manageMcp: async action => {
      actions.push(action);
      return {snapshot, entries: action.type === 'recommended' ? [entry] : undefined};
    },
  });
  const view = await renderSolid(() => <McpManagerDialog width={100} />, {
    client: fixture.client,
    width: 100,
    rows: 40,
  });
  try {
    await waitLoaded(view);
    await view.press('r');
    await waitLoaded(view);
    expect(actions).toEqual([{type: 'recommended'}]);
    await view.press(enter);
    expect(view.frame()).toContain('Cosmew-tested: false');
    expect(actions).toHaveLength(1);
    await view.press(enter);
    await view.press('chosen');
    await view.press(enter);
    expect(view.frame()).toContain('Install @fixture/mcp@1.0.0 as chosen');
    expect(actions).toHaveLength(1);
    await view.press(down);
    await view.press(enter);
    await waitLoaded(view);
    expect(actions[1]).toEqual({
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

test('credential entry is masked and requires separate confirmation; failures do not print raw secrets', async () => {
  const actions: McpManagementAction[] = [];
  const seenFrames: string[] = [];
  const fixture = dialogFixture({
    mcpManagerSnapshot: async () => snapshot,
    manageMcp: async action => {
      actions.push(action);
      throw new Error('Bearer private-secret https://auth.test/?code=private-secret');
    },
  });
  const view = await renderSolid(() => <McpManagerDialog width={100} />, {
    client: fixture.client,
    width: 100,
    rows: 40,
  });
  try {
    await waitLoaded(view);
    await choose(view, 'remote');
    await choose(view, 'Advanced settings');
    await choose(view, 'Set bearer credential');
    await view.press('private-secret');
    seenFrames.push(view.frame());
    expect(view.frame()).toContain('••••');
    expect(view.frame()).not.toContain('private-secret');
    await view.press(enter);
    seenFrames.push(view.frame());
    expect(actions).toHaveLength(0);
    expect(view.frame()).not.toContain('private-secret');
    await view.press(down);
    await view.press(enter);
    await waitLoaded(view);
    seenFrames.push(view.frame());
    expect(actions).toEqual([{type: 'credentials', name: 'remote', bearer: 'private-secret'}]);
    expect(view.frame()).toContain('MCP action failed');
    expect(seenFrames.join('\n')).not.toContain('private-secret');
  } finally {
    await view.unmount();
  }
});

test('GitHub sign-in opens a masked PAT prompt and confirms before saving', async () => {
  const actions: McpManagementAction[] = [];
  const seenFrames: string[] = [];
  const github: McpManagerSnapshot = {
    ...snapshot,
    servers: [{...snapshot.servers[0]!, auth: {state: 'needs-login', method: 'github-pat'}}],
  };
  const fixture = dialogFixture({
    mcpManagerSnapshot: async () => github,
    manageMcp: async action => {
      actions.push(action);
      return {snapshot: github};
    },
  });
  const view = await renderSolid(() => <McpManagerDialog width={100} />, {
    client: fixture.client,
    width: 100,
    rows: 40,
  });
  try {
    await waitLoaded(view);
    await choose(view, 'remote');
    expect(view.frame()).not.toContain('Authenticate in browser');
    await choose(view, 'Set GitHub personal access token');
    await view.press('fixture-pat');
    seenFrames.push(view.frame());
    await view.press(enter);
    seenFrames.push(view.frame());
    expect(actions).toEqual([]);
    await view.press(down);
    await view.press(enter);
    await waitLoaded(view);
    seenFrames.push(view.frame());
    expect(actions).toEqual([{type: 'login', name: 'remote', bearer: 'fixture-pat'}]);
    expect(seenFrames.join('\n')).not.toContain('fixture-pat');
  } finally {
    await view.unmount();
  }
});

test('a server requiring registered OAuth exposes a masked bearer fallback in details', async () => {
  const actions: McpManagementAction[] = [];
  const seenFrames: string[] = [];
  const remote: McpManagerSnapshot = {
    ...snapshot,
    servers: [
      {
        ...snapshot.servers[0]!,
        endpoint: 'https://fixture.test/mcp',
        auth: {state: 'needs-login', issue: 'client-registration-required'},
      },
    ],
  };
  const fixture = dialogFixture({
    mcpManagerSnapshot: async () => remote,
    manageMcp: async action => {
      actions.push(action);
      return {snapshot: remote};
    },
  });
  const view = await renderSolid(() => <McpManagerDialog width={100} />, {
    client: fixture.client,
    width: 100,
    rows: 40,
  });
  try {
    await waitLoaded(view);
    await choose(view, 'remote');
    expect(view.frame()).toContain('requires a registered OAuth client');
    expect(view.frame()).not.toContain('Authenticate in browser');
    await choose(view, 'Set bearer credential');
    await view.press('fixture-user-token');
    seenFrames.push(view.frame());
    await view.press(enter);
    seenFrames.push(view.frame());
    expect(actions).toEqual([]);
    await view.press(down);
    await view.press(enter);
    await waitLoaded(view);
    seenFrames.push(view.frame());
    expect(actions).toEqual([
      {
        type: 'credentials',
        name: 'remote',
        bearer: 'fixture-user-token',
        expectedEndpoint: 'https://fixture.test/mcp',
      },
    ]);
    expect(seenFrames.join('\n')).not.toContain('fixture-user-token');
  } finally {
    await view.unmount();
  }
});

test('Esc aborts once and drains pending operation before permitting another action', async () => {
  let signal: AbortSignal | undefined;
  let finish!: () => void;
  let calls = 0;
  const fixture = dialogFixture({
    mcpManagerSnapshot: async () => snapshot,
    manageMcp: async (_action, currentSignal) => {
      calls++;
      signal = currentSignal;
      await new Promise<void>(resolve => {
        finish = resolve;
      });
      return {snapshot};
    },
  });
  const view = await renderSolid(() => <McpManagerDialog width={100} />, {
    client: fixture.client,
    width: 100,
    rows: 40,
  });
  try {
    await waitLoaded(view);
    await choose(view, 'remote');
    await choose(view, 'Connect');
    expect(view.frame()).toContain('Reconnecting and discovering tools…');
    await view.press('\x1b');
    expect(signal?.aborted).toBe(true);
    expect(view.frame()).toContain('waiting for cleanup');
    await view.press(enter);
    expect(calls).toBe(1);
    finish();
    await waitLoaded(view);
    expect(view.frame()).toContain('Cancelled. Check current state');
  } finally {
    await view.unmount();
  }
});

test('manual remote setup and removal each show the concrete target before mutation', async () => {
  const actions: McpManagementAction[] = [];
  const fixture = dialogFixture({
    mcpManagerSnapshot: async () => snapshot,
    manageMcp: async action => {
      actions.push(action);
      return {snapshot};
    },
  });
  const view = await renderSolid(() => <McpManagerDialog width={100} />, {
    client: fixture.client,
    width: 100,
    rows: 40,
  });
  try {
    await waitLoaded(view);
    await choose(view, 'Set up manually');
    await choose(view, 'Remote server');
    await view.press('https://example.test/mcp');
    await view.press(enter);
    await replaceField(view, 'added');
    await view.press(enter);
    expect(actions).toHaveLength(0);
    expect(view.frame()).toContain('Add remote added at https://example.test/mcp');
    await choose(view, 'Confirm');
    await waitLoaded(view);
    expect(actions[0]).toEqual({
      type: 'add',
      name: 'added',
      config: {transport: 'http', url: 'https://example.test/mcp'},
    });
    await view.press('\x1b');
    await choose(view, 'remote');
    await choose(view, 'Advanced settings');
    await choose(view, 'Remove server');
    expect(view.frame().replace(/\s+/g, ' ')).toContain(
      'Remove remote? Its saved secrets are deleted from your keychain. Cosmew also tries to sign you out of this server.',
    );
    expect(view.frame()).not.toContain('The package Cosmew installed');
    expect(actions).toHaveLength(1);
    await view.press(enter);
    expect(actions).toHaveLength(1);
    await choose(view, 'Remove server');
    await choose(view, 'Confirm');
    await waitLoaded(view);
    expect(actions[1]).toEqual({type: 'remove', name: 'remote'});
  } finally {
    await view.unmount();
  }
});

test('/mcp add saves a local server with Enter and shows it as ready to connect', async () => {
  const actions: McpManagementAction[] = [];
  const config = {transport: 'stdio' as const, command: 'npx', args: ['-y', '@example/peekaboo']};
  const {client} = dialogFixture({
    mcpManagerSnapshot: async () => snapshot,
    manageMcp: async action => {
      actions.push(action);
      if (action.type === 'parse')
        return {snapshot, candidates: [{name: 'peekaboo', config, needsValue: [], secretKeys: []}]};
      return {
        snapshot: {
          ...snapshot,
          servers: [
            ...snapshot.servers,
            {
              ...snapshot.servers[0]!,
              name: 'peekaboo',
              transport: 'stdio',
              enabled: false,
              connection: 'disabled',
              auth: {state: 'not-required'},
            },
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
    await ui.press(enter);
    await ui.waitFor('Runs on your computer: npx -y @example/peekaboo');
    await ui.press(down);
    await ui.press(enter);
    await ui.waitFor('when you connect it');
    expect(ui.frame()).toMatch(/❯ +Add selected servers[^\n]*\n +Back to review/);
    expect(actions).toEqual([{type: 'parse', text: 'npx -y @example/peekaboo'}]);
    await ui.press(enter);
    await ui.waitFor('Ready to connect');
    expect(actions[1]).toEqual({
      type: 'add',
      name: 'peekaboo',
      config: {...config, env: {}, enabled: false},
    });
    expect(ui.frame()).toContain('Ready to connect · Local · User scope');
  } finally {
    await ui.close();
  }
});

test('Discover sends only an explicit metadata query and manual local setup preserves argument boundaries', async () => {
  const actions: McpManagementAction[] = [];
  const fixture = dialogFixture({
    mcpManagerSnapshot: async () => snapshot,
    manageMcp: async action => {
      actions.push(action);
      return {snapshot, entries: []};
    },
  });
  const view = await renderSolid(() => <McpManagerDialog width={100} />, {
    client: fixture.client,
    width: 100,
    rows: 40,
  });
  try {
    await waitLoaded(view);
    await view.press('d');
    await view.press('fixture query');
    expect(actions).toHaveLength(0);
    await view.press(enter);
    await waitLoaded(view);
    expect(actions).toEqual([{type: 'search', query: 'fixture query'}]);
    await view.press('c');
    await choose(view, 'Set up manually');
    await choose(view, 'Local server');
    await view.press('local');
    await view.press(enter);
    await view.press('/fixture/server');
    await view.press(enter);
    await view.press('["argument with spaces", "--flag"]');
    await view.press(enter);
    expect(actions).toHaveLength(1);
    await view.press(down);
    await view.press(enter);
    await waitLoaded(view);
    expect(actions[1]).toEqual({
      type: 'add',
      name: 'local',
      config: {transport: 'stdio', command: '/fixture/server', args: ['argument with spaces', '--flag']},
    });
  } finally {
    await view.unmount();
  }
});

test('edit remote endpoint keeps identity, omits secret config and confirms full replacement', async () => {
  const actions: McpManagementAction[] = [];
  const fixture = dialogFixture({
    mcpManagerSnapshot: async () => ({
      ...snapshot,
      servers: snapshot.servers.map(server => ({...server, endpoint: 'https://example.test/old'})),
    }),
    manageMcp: async action => {
      actions.push(action);
      return {snapshot};
    },
  });
  const view = await renderSolid(() => <McpManagerDialog width={100} />, {
    client: fixture.client,
    width: 100,
    rows: 40,
  });
  try {
    await waitLoaded(view);
    await choose(view, 'remote');
    await choose(view, 'Advanced settings');
    await choose(view, 'Edit remote endpoint');
    expect(view.frame()).toContain('https://example.test/old');
    await view.press(enter);
    expect(actions).toHaveLength(0);
    expect(view.frame()).toContain('Old headers are cleared');
    await view.press(down);
    await view.press(enter);
    await waitLoaded(view);
    expect(actions[0]).toEqual({
      type: 'edit',
      name: 'remote',
      config: {transport: 'http', url: 'https://example.test/old', enabled: true},
    });
    expect(view.frame()).not.toContain('Bearer');
  } finally {
    await view.unmount();
  }
});

test('invalid dotted or oversized names stay editable and never reach the backend', async () => {
  const actions: McpManagementAction[] = [];
  const fixture = dialogFixture({
    mcpManagerSnapshot: async () => snapshot,
    manageMcp: async action => {
      actions.push(action);
      return {snapshot};
    },
  });
  for (const name of ['invalid.name', 'a'.repeat(33)]) {
    const view = await renderSolid(() => <McpManagerDialog width={100} />, {
      client: fixture.client,
      width: 100,
      rows: 40,
    });
    try {
      await waitLoaded(view);
      await choose(view, 'Set up manually');
      await choose(view, 'Remote server');
      await view.press('https://example.test/mcp');
      await view.press(enter);
      await replaceField(view, name);
      await view.press(enter);
      expect(view.frame()).toContain('Use 1–32 letters');
      expect(view.frame()).toContain(name);
      expect(actions).toHaveLength(0);
    } finally {
      await view.unmount();
    }
  }
});

test('registry Next page uses the current query and opaque cursor without installing', async () => {
  const actions: McpManagementAction[] = [];
  const fixture = dialogFixture({
    mcpManagerSnapshot: async () => snapshot,
    manageMcp: async action => {
      actions.push(action);
      return {snapshot, entries: [], ...(actions.length === 1 ? {nextCursor: 'opaque:page2'} : {})};
    },
  });
  const view = await renderSolid(() => <McpManagerDialog width={100} />, {
    client: fixture.client,
    width: 100,
    rows: 40,
  });
  try {
    await waitLoaded(view);
    await view.press('d');
    await view.press('docs');
    await view.press(enter);
    await waitLoaded(view);
    expect(view.frame()).toContain('Next page');
    await view.press(down);
    await view.press(enter);
    await waitLoaded(view);
    expect(actions).toEqual([
      {type: 'search', query: 'docs'},
      {type: 'search', query: 'docs', cursor: 'opaque:page2'},
    ]);
    expect(view.frame()).not.toContain('Next page');
  } finally {
    await view.unmount();
  }
});

test('local edit requests new arguments without exposing old environment and preserves disabled state', async () => {
  const actions: McpManagementAction[] = [];
  const local: McpManagerSnapshot = {
    ...snapshot,
    servers: snapshot.servers.map(server => ({
      ...server,
      transport: 'stdio',
      enabled: false,
      installation: {state: 'unmanaged'},
    })),
  };
  const fixture = dialogFixture({
    mcpManagerSnapshot: async () => local,
    manageMcp: async action => {
      actions.push(action);
      return {snapshot: local};
    },
  });
  const view = await renderSolid(() => <McpManagerDialog width={100} />, {
    client: fixture.client,
    width: 100,
    rows: 40,
  });
  try {
    await waitLoaded(view);
    await choose(view, 'remote');
    await choose(view, 'Advanced settings');
    await choose(view, 'Replace local executable');
    expect(view.frame()).toContain('Replacement local executable');
    await view.press('/fixture/replacement');
    await view.press(enter);
    await view.press('["space here"]');
    await view.press(enter);
    expect(view.frame()).toContain('Existing environment variables are kept');
    expect(actions).toHaveLength(0);
    await view.press(down);
    await view.press(enter);
    await waitLoaded(view);
    expect(actions).toEqual([
      {
        type: 'edit',
        name: 'remote',
        config: {transport: 'stdio', command: '/fixture/replacement', args: ['space here'], enabled: false},
      },
    ]);
  } finally {
    await view.unmount();
  }
});

test('MCP opens the Claude-style server list without a tabbed manager header', async () => {
  const fixture = dialogFixture({mcpManagerSnapshot: async () => snapshot});
  const view = await renderSolid(() => <McpManagerDialog width={80} />, {client: fixture.client, width: 80, rows: 40});
  try {
    await waitLoaded(view);
    expect(view.frame()).toContain('MCP servers');
    expect(view.frame()).toContain('1 server');
    expect(view.frame()).toContain('1 server · 1 needs sign-in');
    expect(view.frame()).toContain('remote');
    expect(view.frame()).toContain('needs sign-in');
    expect(view.frame()).not.toContain('c Configured · d Discover');
    expect(view.frame()).toContain('Enter view');
  } finally {
    await view.unmount();
  }
});

test('remote setup asks for URL first, suggests a name, and retains invalid input for correction', async () => {
  const actions: McpManagementAction[] = [];
  const fixture = dialogFixture({
    mcpManagerSnapshot: async () => ({...snapshot, servers: []}),
    manageMcp: async action => {
      actions.push(action);
      return {snapshot};
    },
  });
  const view = await renderSolid(() => <McpManagerDialog width={80} />, {client: fixture.client, width: 80, rows: 40});
  try {
    await waitLoaded(view);
    await choose(view, 'Set up manually');
    await choose(view, 'Remote server');
    expect(view.frame()).toContain('Server URL');
    expect(view.frame()).toContain('https://developers.openai.com/mcp');
    await view.press('not-a-url');
    await view.press(enter);
    expect(view.frame()).toContain('Enter a valid http:// or https:// URL');
    expect(view.frame()).toContain('not-a-url');
    expect(actions).toHaveLength(0);
    for (let n = 0; n < 9; n++) await view.press('\x7f');
    await view.press('https://developers.openai.com/mcp');
    await view.press(enter);
    expect(view.frame()).toContain('Server name');
    expect(view.frame()).toContain('developers-openai-com');
    await view.press(enter);
    expect(view.frame()).toContain('Add remote developers-openai-com');
    expect(actions).toHaveLength(0);
    await view.press(enter);
    expect(actions).toHaveLength(0);
  } finally {
    await view.unmount();
  }
});

test('auth-free server details put tools first and hide credential controls in Advanced settings', async () => {
  const connected: McpManagerSnapshot = {
    ...snapshot,
    servers: snapshot.servers.map(server => ({
      ...server,
      connection: 'connected',
      auth: {state: 'not-required'},
      toolCount: 5,
      endpoint: 'https://developers.openai.com/mcp',
    })),
  };
  const fixture = dialogFixture({mcpManagerSnapshot: async () => connected});
  const view = await renderSolid(() => <McpManagerDialog width={80} />, {client: fixture.client, width: 80, rows: 40});
  try {
    await waitLoaded(view);
    expect(view.frame()).toContain('✔ remote');
    expect(view.frame()).toContain('5 tools');
    await choose(view, 'remote');
    expect(view.frame()).toContain('✔ Connected');
    expect(view.frame()).toContain('Authentication: Not required');
    expect(view.frame()).toContain('https://developers.openai.com/mcp');
    expect(view.frame()).not.toContain('Set bearer credential');
    expect(view.frame()).toContain('Advanced settings');
    expect(view.frame()).toContain('View tools');
  } finally {
    await view.unmount();
  }
});

test('Tab navigation preserves fields and cannot skip URL validation before confirming', async () => {
  const actions: McpManagementAction[] = [];
  const fixture = dialogFixture({
    mcpManagerSnapshot: async () => ({...snapshot, servers: []}),
    manageMcp: async action => {
      actions.push(action);
      return {snapshot};
    },
  });
  const view = await renderSolid(() => <McpManagerDialog width={60} />, {client: fixture.client, width: 60, rows: 40});
  try {
    await waitLoaded(view);
    await choose(view, 'Set up manually');
    await choose(view, 'Remote server');
    await view.press('\t');
    await view.press('chosen');
    await view.press(enter);
    expect(view.frame()).toContain('Enter a valid http:// or https:// URL');
    expect(view.frame()).toContain('Server name: chosen');
    expect(actions).toHaveLength(0);
    await view.press('https://example.test/mcp');
    await view.press(enter);
    await view.press('\x1b[Z');
    expect(view.frame()).toContain('❯ Server URL: https://example.test/mcp');
    await view.press(enter);
    await view.press(enter);
    expect(view.frame()).toContain('Add remote chosen');
    expect(actions).toHaveLength(0);
  } finally {
    await view.unmount();
  }
});

test('duplicate server names are explained inline, and list navigation stops at the last action', async () => {
  const actions: McpManagementAction[] = [];
  const fixture = dialogFixture({
    mcpManagerSnapshot: async () => snapshot,
    manageMcp: async action => {
      actions.push(action);
      return {snapshot};
    },
  });
  const view = await renderSolid(() => <McpManagerDialog width={80} visibleRows={3} />, {
    client: fixture.client,
    width: 80,
    rows: 40,
  });
  try {
    await waitLoaded(view);
    await choose(view, 'Set up manually');
    for (let i = 0; i < 20; i++) await view.press(down);
    await view.press(enter);
    expect(view.frame()).toContain('Local executable');
    await view.press('remote');
    await view.press(enter);
    expect(view.frame()).toContain('This name is already used');
    expect(view.frame()).toContain('Server name: remote');
    expect(actions).toHaveLength(0);
  } finally {
    await view.unmount();
  }
});

test('Escape backs out of tools and advanced settings to the server before returning to the list', async () => {
  const fixture = dialogFixture({mcpManagerSnapshot: async () => snapshot});
  const view = await renderSolid(() => <McpManagerDialog width={80} />, {client: fixture.client, width: 80, rows: 40});
  try {
    await waitLoaded(view);
    await choose(view, 'remote');
    await choose(view, 'View tools');
    expect(view.frame()).toContain('remote tools');
    await view.press('\x1b');
    expect(view.frame()).toContain('View tools');
    await choose(view, 'Advanced settings');
    await view.press('\x1b');
    expect(view.frame()).toContain('View tools');
    await view.press('\x1b');
    expect(view.frame()).toContain('MCP servers');
  } finally {
    await view.unmount();
  }
});

test('overview summarizes connection states and local search filters servers without calling the backend', async () => {
  const actions: McpManagementAction[] = [];
  const mixed: McpManagerSnapshot = {
    ...snapshot,
    servers: [
      {...snapshot.servers[0]!, name: 'docs', connection: 'connected', auth: {state: 'not-required'}, toolCount: 5},
      {...snapshot.servers[0]!, name: 'github'},
      {...snapshot.servers[0]!, name: 'offline', enabled: false, connection: 'disabled'},
    ],
  };
  const fixture = dialogFixture({
    mcpManagerSnapshot: async () => mixed,
    manageMcp: async action => {
      actions.push(action);
      return {snapshot: mixed};
    },
  });
  const view = await renderSolid(() => <McpManagerDialog width={90} />, {client: fixture.client, width: 90, rows: 40});
  try {
    await waitLoaded(view);
    expect(view.frame()).toContain('1 connected');
    expect(view.frame()).toContain('1 needs sign-in');
    expect(view.frame()).toContain('1 disabled');
    await view.press('/');
    await view.press('docs');
    expect(view.frame()).toContain('1 of 3 servers');
    expect(view.frame()).not.toContain('⚠ github');
    expect(actions).toHaveLength(0);
    await view.press(enter);
    await view.press(enter);
    expect(view.frame()).toContain('Ready — ask Cosmew');
    await choose(view, 'View tools');
    expect(actions).toHaveLength(0);
  } finally {
    await view.unmount();
  }
});

test('tools filter by name and description, and Esc clears a filter before leaving the tool list', async () => {
  const connected: McpManagerSnapshot = {
    ...snapshot,
    servers: [
      {
        ...snapshot.servers[0]!,
        connection: 'connected',
        auth: {state: 'not-required'},
        toolCount: 2,
        tools: [
          {name: 'mcp__remote__search', description: 'Find documentation pages'},
          {name: 'mcp__remote__fetch', description: 'Read a page URL'},
        ],
      },
    ],
  };
  const fixture = dialogFixture({mcpManagerSnapshot: async () => connected});
  const view = await renderSolid(() => <McpManagerDialog width={80} />, {client: fixture.client, width: 80, rows: 40});
  try {
    await waitLoaded(view);
    await choose(view, 'remote');
    await choose(view, 'View tools');
    await view.press('/');
    await view.press('documentation');
    expect(view.frame()).toContain('mcp__remote__search');
    expect(view.frame()).not.toContain('mcp__remote__fetch');
    await view.press('\x1b');
    expect(view.frame()).toContain('mcp__remote__fetch');
    expect(view.frame()).toContain('remote tools');
  } finally {
    await view.unmount();
  }
});

test('refresh reads fresh manager state without reconnecting or installing anything', async () => {
  let reads = 0;
  const actions: McpManagementAction[] = [];
  const fixture = dialogFixture({
    mcpManagerSnapshot: async () => {
      reads++;
      return snapshot;
    },
    manageMcp: async action => {
      actions.push(action);
      return {snapshot};
    },
  });
  const view = await renderSolid(() => <McpManagerDialog width={80} />, {client: fixture.client, width: 80, rows: 40});
  try {
    await waitLoaded(view);
    await view.press('f');
    await waitLoaded(view);
    expect(reads).toBe(2);
    expect(actions).toHaveLength(0);
    expect(view.frame()).toContain('Status refreshed');
  } finally {
    await view.unmount();
  }
});

test('removing an unmanaged local server only describes keychain cleanup', async () => {
  const local: McpManagerSnapshot = {
    ...snapshot,
    servers: [
      {
        ...snapshot.servers[0]!,
        name: 'local',
        transport: 'stdio',
        auth: {state: 'not-required'},
        installation: {state: 'unmanaged'},
      },
    ],
  };
  const fixture = dialogFixture({mcpManagerSnapshot: async () => local});
  const view = await renderSolid(() => <McpManagerDialog width={100} />, {
    client: fixture.client,
    width: 100,
    rows: 40,
  });
  try {
    await waitLoaded(view);
    await choose(view, 'local');
    await choose(view, 'Advanced settings');
    await choose(view, 'Remove server');
    expect(view.frame()).toContain('Remove local? Its saved secrets are deleted from your keychain.');
    expect(view.frame()).not.toContain('The package Cosmew installed');
    expect(view.frame()).not.toContain('tries to sign you out');
  } finally {
    await view.unmount();
  }
});

test('managed installations omit executable replacement and removal describes package cleanup', async () => {
  const managed: McpManagerSnapshot = {
    ...snapshot,
    servers: [
      {
        ...snapshot.servers[0]!,
        name: 'managed',
        transport: 'stdio',
        auth: {state: 'not-required'},
        installation: {state: 'ready', id: 'managed-1', packageName: '@fixture/mcp', version: '1.0.0'},
      },
    ],
  };
  const fixture = dialogFixture({mcpManagerSnapshot: async () => managed});
  const view = await renderSolid(() => <McpManagerDialog width={90} />, {client: fixture.client, width: 90, rows: 40});
  try {
    await waitLoaded(view);
    await choose(view, 'managed');
    await choose(view, 'Advanced settings');
    expect(view.frame()).not.toContain('Replace local executable');
    expect(view.frame()).toContain('1.0.0');
    await choose(view, 'Remove server');
    expect(view.frame().replace(/\s+/g, ' ')).toContain(
      'Remove managed? Its saved secrets are deleted from your keychain. The package Cosmew installed for it is removed too.',
    );
    expect(view.frame()).not.toContain('tries to sign you out');
  } finally {
    await view.unmount();
  }
});

test('all configuration problems are reachable rather than silently truncating to two', async () => {
  const fixture = dialogFixture({
    mcpManagerSnapshot: async () => ({...snapshot, problems: ['First issue', 'Second issue', 'Third issue']}),
  });
  const view = await renderSolid(() => <McpManagerDialog width={80} />, {client: fixture.client, width: 80, rows: 40});
  try {
    await waitLoaded(view);
    expect(view.frame()).toContain('3 configuration issues');
    await choose(view, 'Configuration diagnostics');
    expect(view.frame()).toContain('Third issue');
    await view.press('\x1b');
    expect(view.frame()).toContain('MCP servers');
  } finally {
    await view.unmount();
  }
});

test('temporary load errors offer retry instead of falsely showing an unsupported backend', async () => {
  let reads = 0;
  const fixture = dialogFixture({
    mcpManagerSnapshot: async () => {
      if (++reads === 1) throw new Error('private endpoint error');
      return snapshot;
    },
  });
  const view = await renderSolid(
    () => <McpManagerDialog width={80} fallback={<Text>Legacy read-only fallback</Text>} />,
    {client: fixture.client, width: 80, rows: 40},
  );
  try {
    await waitLoaded(view);
    expect(view.frame()).toContain('Could not load MCP servers');
    expect(view.frame()).not.toContain('Legacy read-only fallback');
    expect(view.frame()).not.toContain('private endpoint');
    await view.press('f');
    await waitLoaded(view);
    expect(view.frame()).toContain('remote');
    expect(view.frame()).not.toContain('Could not load MCP servers');
  } finally {
    await view.unmount();
  }
});

describe('McpManagerDialog Ink/Solid frame equivalence', () => {
  for (const width of [40, 80, 120]) {
    test(`matches Ink frame at ${width} columns`, async () => {
      const fixture = dialogFixture({mcpManagerSnapshot: async () => snapshot});

      await settle();
      const solid = await renderSolid(() => <McpManagerDialog width={width} visibleRows={8} />, {
        client: fixture.client,
        width,
        rows: 40,
      });
      await waitLoaded(solid);
      try {
        expect(normalize(solid.frame())).toMatchSnapshot();
      } finally {
        await solid.unmount();
      }
    });
  }
});

test('single-key c/d/r navigation only fires at top-level list without active filter and never steals keys in detail or tools view', async () => {
  const actions: McpManagementAction[] = [];
  const connected: McpManagerSnapshot = {
    ...snapshot,
    servers: [
      {
        ...snapshot.servers[0]!,
        name: 'docs',
        connection: 'connected',
        auth: {state: 'not-required'},
        toolCount: 1,
        tools: [{name: 'search_docs', description: 'Search docs'}],
      },
    ],
  };
  const fixture = dialogFixture({
    mcpManagerSnapshot: async () => connected,
    manageMcp: async action => {
      actions.push(action);
      return {snapshot: connected};
    },
  });
  const view = await renderSolid(() => <McpManagerDialog width={90} />, {client: fixture.client, width: 90, rows: 30});
  try {
    await waitLoaded(view);
    await choose(view, 'docs');
    await view.press('d');
    await view.press('r');
    await view.press('c');
    expect(view.frame()).toContain('View tools');
    expect(view.frame()).not.toContain('Search official registry');

    await choose(view, 'View tools');
    await view.press('d');
    await view.press('r');
    expect(view.frame()).toContain('docs tools');
    expect(view.frame()).toContain('search_docs');
    expect(actions).toHaveLength(0);

    await view.press('\x1b');
    await view.press('\x1b');
    await view.press('/docs');
    await view.press(enter);
    await view.press('d');
    expect(view.frame()).toContain('1 of 1 servers');
  } finally {
    await view.unmount();
  }
});

test('friendly progress text, Configuration diagnostics first item, mid-line cursor editing, and natural stdio args', async () => {
  const {parseMcpArgsInput} = await import('./server-form');
  expect(parseMcpArgsInput('-y @org/mcp --dir "my folder" --flag=\'a b\'')).toEqual({
    ok: true,
    args: ['-y', '@org/mcp', '--dir', 'my folder', '--flag=a b'],
  });
  expect(parseMcpArgsInput('["--port" "3000"]')).toEqual({ok: true, args: ['--port', '3000']});
  expect(parseMcpArgsInput('--dir "unclosed').ok).toBe(false);

  const actions: McpManagementAction[] = [];
  let finishAction!: () => void;
  const fixture = dialogFixture({
    mcpManagerSnapshot: async () => ({...snapshot, problems: ['Invalid server entry']}),
    manageMcp: async action => {
      actions.push(action);
      if (action.type === 'login' || action.type === 'disable') {
        await new Promise<void>(resolve => {
          finishAction = resolve;
        });
      }
      return {snapshot};
    },
  });
  const view = await renderSolid(() => <McpManagerDialog width={90} />, {client: fixture.client, width: 90, rows: 30});
  try {
    await waitLoaded(view);
    // Configuration diagnostics appears at the very top before servers
    expect(view.frame()).toContain('❯ Configuration diagnostics (1)');

    await choose(view, 'remote');
    await choose(view, 'Disable');
    expect(view.frame()).toContain('Disconnecting server…');
    finishAction();
    await waitLoaded(view);

    await choose(view, 'Advanced settings');
    await choose(view, 'Sign in');
    expect(view.frame()).toContain('Waiting for browser sign-in…');
    finishAction();
    await waitLoaded(view);

    await view.press('\x1b');
    await view.press('\x1b');
    await choose(view, 'Set up manually');
    await choose(view, 'Local server');
    await view.press('nat-srv');
    await view.press(enter);
    // Mid-line cursor editing with Left arrow + Backspace + insert
    await view.press('nodx');
    await view.press('\x1b[D'); // Left before x
    await view.press('e');
    await view.press('\x1b[C'); // Right after x
    await view.press('\x7f'); // Backspace deletes x -> 'node'
    await view.press(enter);
    await view.press('-y @example/srv --root "my dir"');
    await view.press(enter);
    expect(view.frame()).toContain('Add local nat-srv: node -y @example/srv --root my dir');
  } finally {
    await view.unmount();
  }
});
