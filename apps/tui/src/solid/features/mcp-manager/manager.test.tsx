/** @jsxImportSource @opentui/solid */
import {describe, expect, test} from 'bun:test';

import type {McpManagementAction, McpManagerSnapshot, McpCatalogItem} from '@cosmew/sdk';
import {settle} from '../../../solid/testing/wait';
import {dialogFixture as createFixture} from '../../../core/features/picker/test-fixture';

import {renderSolid, type SolidRender} from '../../testing/render-solid';
import {openSolid} from '../../testing/solid-session';
import {LiveDialog, Text} from '../../ui';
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
      .find(line => line.trimStart().startsWith('❯') || /│\s*❯\s/.test(line));
    if (active?.includes(label)) {
      await view.press(enter);
      return;
    }
    await view.press(down);
  }
  throw new Error(`Menu choice missing: ${label}\n${view.frame()}`);
};
const right = '\x1b[C';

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
    expect(view.frame()).toContain('Account: Sign-in needed');
    await choose(view, 'Turn off');
    await waitLoaded(view);
    expect(actions).toEqual([{type: 'disable', name: 'remote'}]);
    expect(view.frame()).toContain('◯ Off');
    await view.press('\x1b');
    expect(view.frame()).toContain('1 disabled');
    expect(view.frame()).toMatch(/remote · Off/);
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
    await view.press('2');
    await waitLoaded(view);
    expect(actions).toEqual([{type: 'recommended'}]);
    await view.press(enter);
    expect(view.frame()).toContain('Runs locally via npm: @fixture/mcp@1.0.0');
    expect(actions).toHaveLength(1);
    await choose(view, 'Change display name');
    await replaceField(view, 'chosen');
    await view.press(enter);
    expect(view.frame()).toContain("Add & Connect as 'chosen'");
    expect(actions).toHaveLength(1);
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

test('credential entry in AuthWizard is masked and failures do not print raw secrets', async () => {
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
    await choose(view, 'Sign in…');
    await choose(view, 'Enter an API key or token…');
    await view.press('private-secret');
    seenFrames.push(view.frame());
    expect(view.frame()).toContain('••••');
    expect(view.frame()).not.toContain('private-secret');
    await view.press(enter);
    await waitLoaded(view);
    seenFrames.push(view.frame());
    expect(actions).toEqual([{type: 'credentials', name: 'remote', bearer: 'private-secret'}]);
    expect(view.frame()).toContain('Could not save the API key.');
    expect(seenFrames.join('\n')).not.toContain('private-secret');
  } finally {
    await view.unmount();
  }
});

test('GitHub sign-in opens a direct masked token prompt without browser login', async () => {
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
    await choose(view, 'Sign in with GitHub token…');
    expect(view.frame()).not.toContain('Sign in with browser');
    await view.press('fixture-pat');
    seenFrames.push(view.frame());
    expect(view.frame()).toContain('••••');
    await view.press(enter);
    await waitLoaded(view);
    seenFrames.push(view.frame());
    expect(actions).toEqual([{type: 'login', name: 'remote', bearer: 'fixture-pat'}]);
    expect(seenFrames.join('\n')).not.toContain('fixture-pat');
  } finally {
    await view.unmount();
  }
});

test('a server requiring registered OAuth exposes a masked API key prompt directly', async () => {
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
    expect(view.frame().replace(/│/g, ' ').replace(/\s+/g, ' ')).toContain(
      'This service expects a registered app or an API key.',
    );
    await choose(view, 'Sign in…');
    expect(view.frame()).not.toContain('Sign in with browser');
    await view.press('fixture-user-token');
    seenFrames.push(view.frame());
    expect(view.frame()).toContain('••••');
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
    expect(view.frame()).toContain('Reconnecting and checking tools…');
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
    await view.press('3');
    await view.press(down);
    await view.press(right);
    await view.press(enter);
    await view.press('https://example.test/mcp');
    await view.press(enter);
    await replaceField(view, 'added');
    await view.press(enter);
    expect(actions).toHaveLength(0);
    expect(view.frame()).toContain("Add and connect 'added' (https://example.test/mcp)");
    await choose(view, 'Confirm');
    await waitLoaded(view);
    expect(actions[0]).toEqual({
      type: 'add',
      name: 'added',
      config: {transport: 'http', url: 'https://example.test/mcp', enabled: true},
    });
    await choose(view, 'remote');
    await choose(view, 'Remove…');
    expect(view.frame().replace(/\s+/g, ' ')).toContain(
      'Remove remote? Its saved API keys and sign-in tokens are deleted from your keychain. Cosmew also tries to sign you out of this server.',
    );
    expect(view.frame()).not.toContain('The package Cosmew installed');
    expect(actions).toHaveLength(1);
    await choose(view, 'Cancel');
    expect(actions).toHaveLength(1);
    await choose(view, 'Remove…');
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
    await ui.waitFor('Paste any MCP link');
    await ui.type('npx -y @example/peekaboo');
    await ui.press(enter);
    await ui.waitFor('Runs on your computer: npx -y @example/peekaboo');
    await ui.press(down);
    await ui.press(enter);
    await ui.waitFor('Runs on your computer when connected.');
    expect(ui.frame()).toMatch(/❯ +Add & Connect[^\n]*\n +Save without connecting[^\n]*\n +Back to review/);
    expect(actions).toEqual([{type: 'parse', text: 'npx -y @example/peekaboo'}]);
    await ui.press(down);
    await ui.press(enter);
    await ui.waitFor('Saved peekaboo.');
    expect(actions[1]).toEqual({
      type: 'add',
      name: 'peekaboo',
      config: {...config, env: {}, enabled: false},
    });
    expect(ui.frame()).toContain('Connect now');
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
    await view.press('2');
    await waitLoaded(view);
    await view.press('/');
    await view.press('fixture query');
    expect(actions.filter(a => a.type === 'search')).toHaveLength(0);
    await view.press(enter);
    await waitLoaded(view);
    expect(actions.filter(a => a.type === 'search')).toEqual([{type: 'search', query: 'fixture query'}]);
    await view.press('3');
    await view.press(down);
    await view.press(right);
    await view.press(right);
    await view.press(enter);
    await view.press('local');
    await view.press(enter);
    await view.press('/fixture/server');
    await view.press(enter);
    await view.press('["argument with spaces", "--flag"]');
    await view.press(enter);
    expect(actions.filter(a => a.type === 'add')).toHaveLength(0);
    await choose(view, 'Confirm');
    await waitLoaded(view);
    expect(actions.at(-1)).toEqual({
      type: 'add',
      name: 'local',
      config: {transport: 'stdio', command: '/fixture/server', args: ['argument with spaces', '--flag'], enabled: true},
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
    await choose(view, 'Edit web address…');
    expect(view.frame()).toContain('https://example.test/old');
    await view.press(enter);
    expect(actions).toHaveLength(0);
    expect(view.frame()).toContain('Old headers are cleared');
    await choose(view, 'Confirm');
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
      await view.press('3');
      await view.press(down);
      await view.press(right);
      await view.press(enter);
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
      const searchCalls = actions.filter(a => a.type === 'search').length;
      return {snapshot, entries: [], ...(searchCalls === 1 ? {nextCursor: 'opaque:page2'} : {})};
    },
  });
  const view = await renderSolid(() => <McpManagerDialog width={100} />, {
    client: fixture.client,
    width: 100,
    rows: 40,
  });
  try {
    await waitLoaded(view);
    await view.press('2');
    await waitLoaded(view);
    await view.press('/');
    await view.press('docs');
    await view.press(enter);
    await waitLoaded(view);
    expect(view.frame()).toContain('Load more MCPs…');
    await choose(view, 'Load more MCPs…');
    await waitLoaded(view);
    expect(actions.filter(a => a.type === 'search')).toEqual([
      {type: 'search', query: 'docs'},
      {type: 'search', query: 'docs', cursor: 'opaque:page2'},
    ]);
    expect(view.frame()).not.toContain('Load more MCPs…');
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
    await choose(view, 'Edit command…');
    expect(view.frame()).toContain('New command to run');
    await view.press('/fixture/replacement');
    await view.press(enter);
    await view.press('["space here"]');
    await view.press(enter);
    expect(view.frame()).toContain('Existing environment variables are kept');
    expect(actions).toHaveLength(0);
    await choose(view, 'Confirm');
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

test('MCP opens the MCP Studio tabbed header without legacy shortcuts', async () => {
  const fixture = dialogFixture({mcpManagerSnapshot: async () => snapshot});
  const view = await renderSolid(() => <McpManagerDialog width={80} />, {client: fixture.client, width: 80, rows: 40});
  try {
    await waitLoaded(view);
    expect(view.frame()).toContain('MCP Studio');
    expect(view.frame()).toContain('Installed (1) !');
    expect(view.frame()).toContain('Browse');
    expect(view.frame()).toContain('Add Server');
    expect(view.frame()).toContain('Import');
    expect(view.frame()).toContain('1 MCP · 1 needs sign-in');
    expect(view.frame()).toContain('remote');
    expect(view.frame()).toContain('Needs sign-in');
    expect(view.frame()).not.toContain('c Configured · d Discover');
    expect(view.frame()).toContain('Enter manage');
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
    await choose(view, 'Set up URL or command manually…');
    await choose(view, 'Online service (URL)');
    expect(view.frame()).toContain('Web address (URL)');
    expect(view.frame()).toContain('https://developers.openai.com/mcp');
    await view.press('not-a-url');
    await view.press(enter);
    expect(view.frame()).toContain('Enter a valid http:// or https:// address');
    expect(view.frame()).toContain('not-a-url');
    expect(actions).toHaveLength(0);
    for (let n = 0; n < 9; n++) await view.press('\x7f');
    await view.press('https://developers.openai.com/mcp');
    await view.press(enter);
    expect(view.frame()).toContain('Display name');
    expect(view.frame()).toContain('developers-openai-com');
    await view.press(enter);
    expect(view.frame()).toContain("Add and connect 'developers-openai-com'");
    expect(actions).toHaveLength(0);
    await choose(view, 'Cancel');
    expect(actions).toHaveLength(0);
  } finally {
    await view.unmount();
  }
});

test('auth-free server details put tools first and place sign-in at bottom', async () => {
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
    expect(view.frame()).toContain('Account: Not required');
    expect(view.frame()).toContain('https://developers.openai.com/mcp');
    expect(view.frame()).not.toContain('Set bearer credential');
    expect(view.frame()).not.toContain('Advanced settings');
    expect(view.frame()).toContain('View tools (5)');
    expect(view.frame()).toContain('Test connection');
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
    await choose(view, 'Set up URL or command manually…');
    await choose(view, 'Online service (URL)');
    await view.press('\t');
    await view.press('chosen');
    await view.press(enter);
    expect(view.frame()).toContain('Enter a valid http:// or https:// address');
    expect(view.frame()).toContain('Display name: chosen');
    expect(actions).toHaveLength(0);
    await view.press('https://example.test/mcp');
    await view.press(enter);
    await view.press('\x1b[Z');
    expect(view.frame()).toContain('❯ Web address (URL): https://example.test/mcp');
    await view.press(enter);
    await view.press(enter);
    expect(view.frame()).toContain("Add and connect 'chosen'");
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
    await view.press('3');
    await view.press(down);
    await view.press(right);
    await view.press(right);
    await view.press(enter);
    expect(view.frame()).toContain('Command to run');
    await view.press('remote');
    await view.press(enter);
    expect(view.frame()).toContain('This name is already used');
    expect(view.frame()).toContain('Display name: remote');
    expect(actions).toHaveLength(0);
  } finally {
    await view.unmount();
  }
});

test('Escape backs out of tools and detail focus before returning to the list', async () => {
  const fixture = dialogFixture({mcpManagerSnapshot: async () => snapshot});
  const view = await renderSolid(() => <McpManagerDialog width={80} />, {client: fixture.client, width: 80, rows: 40});
  try {
    await waitLoaded(view);
    await choose(view, 'remote');
    await choose(view, 'View tools');
    expect(view.frame()).toContain('remote · Tools');
    await view.press('\x1b');
    expect(view.frame()).toContain('View tools (0)');
    await view.press('\x1b');
    expect(view.frame()).toContain('MCP Studio');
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
    expect(view.frame()).toContain('1 of 3 tools');
    expect(view.frame()).not.toContain('⚠ github');
    expect(actions).toHaveLength(0);
    await view.press(enter);
    await view.press(enter);
    expect(view.frame()).toContain('Ready — Cosmew can use these tools');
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
    expect(view.frame()).toContain('remote · Tools');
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
    await choose(view, 'Remove…');
    expect(view.frame()).toContain(
      'Remove local? Its saved API keys and sign-in tokens are deleted from your keychain.',
    );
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
    expect(view.frame()).not.toContain('Edit command…');
    expect(view.frame()).toContain('1.0.0');
    await choose(view, 'Remove…');
    expect(view.frame().replace(/\s+/g, ' ')).toContain(
      'Remove managed? Its saved API keys and sign-in tokens are deleted from your keychain. The managed package installed for it is removed too.',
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
    expect(view.frame()).toContain('3 config issues');
    await choose(view, 'Configuration issues');
    expect(view.frame()).toContain('Third issue');
    await view.press('\x1b');
    expect(view.frame()).toContain('MCP Studio');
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
    expect(view.frame()).toContain('Could not load MCP tools');
    expect(view.frame()).not.toContain('Legacy read-only fallback');
    expect(view.frame()).not.toContain('private endpoint');
    await view.press('f');
    await waitLoaded(view);
    expect(view.frame()).toContain('remote');
    expect(view.frame()).not.toContain('Could not load MCP tools');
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

test('single-key tab and quick-fix navigation never steals keys in detail, tools, or filter view', async () => {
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
    await view.press('2');
    await view.press('a');
    expect(view.frame()).toContain('View tools (1)');
    expect(view.frame()).not.toContain('Search MCP directory');

    await choose(view, 'View tools (1)');
    await view.press('2');
    await view.press('r');
    expect(view.frame()).toContain('docs · Tools');
    expect(view.frame()).toContain('search_docs');
    expect(actions).toHaveLength(0);

    await view.press('\x1b');
    await view.press('\x1b');
    await view.press('/docs');
    await view.press(enter);
    await view.press('2');
    expect(view.frame()).toContain('1 of 1 tools');
  } finally {
    await view.unmount();
  }
});

test('friendly progress text, Configuration issues first item, mid-line cursor editing, and natural stdio args', async () => {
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
    expect(view.frame()).toContain('❯ 1. ⚠ Configuration issues (1)');

    await choose(view, 'remote');
    await choose(view, 'Turn off');
    expect(view.frame()).toContain('Turning server off…');
    finishAction();
    await waitLoaded(view);

    await choose(view, 'Sign in…');
    await choose(view, 'Sign in with browser');
    expect(view.frame()).toContain('Waiting for browser sign-in to remote…');
    finishAction();
    await waitLoaded(view);

    await view.press('\x1b');
    await view.press('3');
    await view.press(down);
    await view.press(right);
    await view.press(right);
    await view.press(enter);
    await view.press('nat-srv');
    await view.press(enter);
    await view.press('nodx');
    await view.press('\x1b[D');
    await view.press('e');
    await view.press('\x1b[C');
    await view.press('\x7f');
    await view.press(enter);
    await view.press('-y @example/srv --root "my dir"');
    await view.press(enter);
    expect(view.frame()).toContain("Add and start local tool 'nat-srv' (node -y @example/srv --root my dir)");
  } finally {
    await view.unmount();
  }
});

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

test('mouse clicks switch all 4 Studio tabs and trigger right-pane actions directly', async () => {
  const actions: McpManagementAction[] = [];
  const fixture = dialogFixture({
    mcpManagerSnapshot: async () => snapshot,
    manageMcp: async action => {
      actions.push(action);
      if (action.type === 'recommended') return {snapshot, entries: [entry]};
      if (action.type === 'import-scan') {
        return {
          snapshot,
          importSources: [
            {
              id: 'claude-code',
              label: 'Claude Code',
              path: '~/.claude.json',
              problems: [],
              candidates: [
                {
                  name: 'imported-tool',
                  config: {transport: 'stdio', command: 'npx', args: ['-y', '@example/tool']},
                  needsValue: [],
                  secretKeys: [],
                  alreadyConfigured: false,
                },
              ],
            },
          ],
        };
      }
      if (action.type === 'disable') {
        return {
          snapshot: {
            ...snapshot,
            servers: snapshot.servers.map(s => ({...s, enabled: false, connection: 'disabled'})),
          },
        };
      }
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
    const browseBtn = findTextCellCoords(view, 'Browse');
    await view.mockMouse.click(browseBtn.col, browseBtn.row);
    await waitLoaded(view);
    expect(view.frame()).toContain('Search MCP directory');

    const addBtn = findTextCellCoords(view, 'Add Server');
    await view.mockMouse.click(addBtn.col, addBtn.row);
    await waitLoaded(view);
    expect(view.frame()).toContain('Paste any MCP link');

    const importBtn = findTextCellCoords(view, 'Import');
    await view.mockMouse.click(importBtn.col, importBtn.row);
    await waitLoaded(view);
    expect(view.frame()).toContain('Claude Code');

    const installedBtn = findTextCellCoords(view, 'Installed (1)');
    await view.mockMouse.click(installedBtn.col, installedBtn.row);
    await waitLoaded(view);
    expect(view.frame()).toContain('Actions (click or → then Enter):');

    const turnOffBtn = findTextCellCoords(view, 'Turn off');
    await view.mockMouse.click(turnOffBtn.col, turnOffBtn.row);
    await waitLoaded(view);
    expect(actions.some(a => a.type === 'disable' && a.name === 'remote')).toBe(true);
    expect(view.frame()).toContain('◯ Off');
  } finally {
    await view.unmount();
  }
});

test('responsive layout toggles between 1-column at width 40 and Master-Detail 2-column at width 100', async () => {
  const fixture = dialogFixture({mcpManagerSnapshot: async () => snapshot});
  const narrow = await renderSolid(() => <McpManagerDialog width={40} />, {
    client: fixture.client,
    width: 40,
    rows: 24,
  });
  try {
    await waitLoaded(narrow);
    expect(narrow.frame()).not.toContain('Actions (click or → then Enter):');
    expect(narrow.frame()).not.toContain('┌');
    await narrow.press(enter);
    expect(narrow.frame()).toContain('Status: ⚠ Needs sign-in');
    expect(narrow.frame()).toContain('View tools (0)');
  } finally {
    await narrow.unmount();
  }

  const wide = await renderSolid(() => <McpManagerDialog width={100} />, {
    client: fixture.client,
    width: 100,
    rows: 30,
  });
  try {
    await waitLoaded(wide);
    expect(wide.frame()).toContain('Actions (click or → then Enter):');
    expect(wide.frame()).toContain('┌');
    expect(wide.frame()).toContain('Sign in…');
  } finally {
    await wide.unmount();
  }
});

test('AuthWizard automatically falls back to API key entry when browser OAuth is unsupported', async () => {
  const {MCP_OAUTH_ISSUES} = await import('@cosmew/contracts');
  const {McpManagementError} = await import('@cosmew/sdk');
  const actions: McpManagementAction[] = [];
  const seenFrames: string[] = [];
  const httpServer: McpManagerSnapshot = {
    ...snapshot,
    servers: [{...snapshot.servers[0]!, endpoint: 'https://api.example.test/mcp'}],
  };
  const fixture = dialogFixture({
    mcpManagerSnapshot: async () => httpServer,
    manageMcp: async action => {
      actions.push(action);
      if (action.type === 'login' && !action.bearer) {
        throw new McpManagementError('INVALID_INPUT', MCP_OAUTH_ISSUES['client-registration-required']);
      }
      return {
        snapshot: {
          ...httpServer,
          servers: [{...httpServer.servers[0]!, connection: 'connected', auth: {state: 'authorized'}}],
        },
      };
    },
  });
  const view = await renderSolid(() => <McpManagerDialog width={100} />, {
    client: fixture.client,
    width: 100,
    rows: 36,
  });
  try {
    await waitLoaded(view);
    await choose(view, 'remote');
    await choose(view, 'Sign in…');
    await choose(view, 'Sign in with browser');
    await waitLoaded(view);
    seenFrames.push(view.frame());
    expect(view.frame()).toContain('Browser sign-in isn’t available for remote.');
    expect(view.frame()).toContain('API key or token for remote');
    await view.press('fallback-token-xyz');
    seenFrames.push(view.frame());
    expect(view.frame()).toContain('••••');
    await view.press(enter);
    await waitLoaded(view);
    expect(actions.at(-1)).toEqual({
      type: 'credentials',
      name: 'remote',
      bearer: 'fallback-token-xyz',
      expectedEndpoint: 'https://api.example.test/mcp',
    });
    expect(seenFrames.join('\n')).not.toContain('fallback-token-xyz');
  } finally {
    await view.unmount();
  }
});

test('Browse Playwright manual recipe launches PasteSetup with suggestedSnippet and auto-parses it', async () => {
  const actions: McpManagementAction[] = [];
  const playwrightItem: McpCatalogItem = {
    id: 'playwright',
    name: 'Playwright',
    description: 'Automate a real Chromium browser.',
    registryListed: false,
    tested: false,
    recipes: [
      {
        kind: 'manual',
        reason: 'Run Playwright locally with npx.',
        suggestedSnippet: 'npx @playwright/mcp@latest',
      },
    ],
  };
  const parsedCandidate = {
    name: 'playwright',
    config: {transport: 'stdio' as const, command: 'npx', args: ['@playwright/mcp@latest']},
    needsValue: [],
    secretKeys: [],
  };
  const fixture = dialogFixture({
    mcpManagerSnapshot: async () => snapshot,
    manageMcp: async action => {
      actions.push(action);
      if (action.type === 'recommended') return {snapshot, entries: [playwrightItem]};
      if (action.type === 'parse') return {snapshot, candidates: [parsedCandidate]};
      return {snapshot};
    },
  });
  const view = await renderSolid(() => <McpManagerDialog width={100} />, {
    client: fixture.client,
    width: 100,
    rows: 36,
  });
  try {
    await waitLoaded(view);
    await view.press('2');
    await waitLoaded(view);
    expect(view.frame()).toContain('Playwright');
    await view.press(enter);
    await waitLoaded(view);
    expect(actions).toContainEqual({type: 'parse', text: 'npx @playwright/mcp@latest'});
    expect(view.frame()).toContain('Preview playwright');
    expect(view.frame()).toContain('npx @playwright/mcp@latest');
  } finally {
    await view.unmount();
  }
});

test('full-height LiveDialog (120x40) stretches split inspector to pinned footer divider, supports ✕ Esc and clickable footer, and previews tools', async () => {
  const manyTools = Array.from({length: 14}, (_, index) => ({
    name: index === 0 ? 'mcp__github__list_issues' : `mcp__github__tool_${index + 1}`,
    description: index === 0 ? 'List repository issues' : `Helper tool #${index + 1}`,
  }));
  const manyServers: McpManagerSnapshot = {
    supported: true,
    configPath: '/fixture/mcp.json',
    problems: [],
    servers: [
      {
        name: 'github',
        transport: 'http',
        source: 'registry',
        enabled: true,
        connection: 'connected',
        auth: {state: 'authorized'},
        installation: {state: 'not-applicable'},
        toolCount: manyTools.length,
        tools: manyTools,
        endpoint: 'https://api.githubcopilot.com/mcp',
      },
      ...Array.from({length: 17}, (_, index) => ({
        ...snapshot.servers[0]!,
        name: `server-${String(index + 2).padStart(2, '0')}`,
        connection: 'connected' as const,
        auth: {state: 'not-required' as const},
        toolCount: 2,
        tools: [],
      })),
    ],
  };
  let closed = 0;
  const fixture = dialogFixture({
    mcpManagerSnapshot: async () => manyServers,
    manageMcp: async () => ({snapshot: manyServers, importSources: []}),
  });
  const view = await renderSolid(
    () => (
      <LiveDialog rows={40} fullScreen>
        <McpManagerDialog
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
    await waitLoaded(view);
    const frame = view.frame();
    const lines = frame.split('\n');
    expect(lines).toHaveLength(40);
    expect(lines[1]).toContain('MCP Studio');
    expect(lines[1]).toContain('✕ Esc');
    expect(lines[38]).toContain('─'.repeat(116));
    expect(lines[39]).toContain('→ actions');
    expect(lines[39]).toContain('/ filter');
    expect(lines[39]).toContain('f refresh');
    expect(lines[39]).toContain('Esc close');
    // Inspector frame stretches all the way down to the rows directly above the footer divider.
    expect(lines[36]).toContain('│');
    expect(lines[37]).toMatch(/[│└]/);
    // List window expands past the legacy 10-row cap on a 40-row full-height terminal.
    expect(frame).toContain('18. ✔ server-18');
    // StudioMetaGrid metadata rows in right Inspector.
    expect(frame).toContain('Status');
    expect(frame).toContain('✔ Connected');
    expect(frame).toContain('Transport');
    expect(frame).toContain('Online service');
    expect(frame).toContain('Endpoint');
    expect(frame).toContain('https://api.githubcopilot.com/mcp');
    expect(frame).toContain('Auth');
    expect(frame).toContain('Account: Signed in');
    expect(frame).toContain('Tools');
    expect(frame).toContain('14 available');
    expect(frame).toContain('Config');
    expect(frame).toContain('/fixture/mcp.json');
    // Tools preview section in right Inspector with truncation hint.
    expect(frame).toContain('Available tools (14)');
    expect(frame).toContain('mcp__github__list_issues');
    expect(frame).toMatch(/\+\d+ more — press Enter\/Tools to inspect/);

    // Clickable footer buttons work directly with left click.
    const filterBtn = findTextCellCoords(view, '/ filter');
    await view.mockMouse.click(filterBtn.col, filterBtn.row);
    await view.flush();
    expect(view.frame()).toContain('Filter installed MCPs…');
    const clearBtn = findTextCellCoords(view, 'Esc clear');
    await view.mockMouse.click(clearBtn.col, clearBtn.row);
    await view.flush();
    expect(view.frame()).not.toContain('Filter installed MCPs…');

    const actionsBtn = findTextCellCoords(view, '→ actions');
    await view.mockMouse.click(actionsBtn.col, actionsBtn.row);
    await view.flush();
    expect(view.frame()).toContain('←/Esc back to list');
    const backBtn = findTextCellCoords(view, '←/Esc back to list');
    await view.mockMouse.click(backBtn.col, backBtn.row);
    await view.flush();
    expect(view.frame()).toContain('→ actions');

    // Top-right ✕ Esc button triggers onClose.
    const closeBtn = findTextCellCoords(view, '✕ Esc');
    await view.mockMouse.click(closeBtn.col, closeBtn.row);
    await view.flush();
    expect(closed).toBe(1);
  } finally {
    await view.unmount();
  }
});

test('full-height Browse tab renders CatalogInspector StudioMetaGrid + multiline description, and 40x15 fullScreen stays compact', async () => {
  const richCatalog: McpCatalogItem = {
    id: 'postgres-mcp',
    name: 'PostgreSQL Inspector',
    version: '2.1.0',
    description:
      'Inspect database schemas, explain query plans safely, and run read-only analytical queries across development PostgreSQL databases directly from Cosmew.',
    registryListed: true,
    tested: true,
    sourceUrl: 'https://registry.example.test/postgres',
    recipes: [{kind: 'npm', packageName: '@example/postgres-mcp', version: '2.1.0', integrity: 'sha512-pg'}],
  };
  const fixture = dialogFixture({
    mcpManagerSnapshot: async () => snapshot,
    manageMcp: async action => ({
      snapshot,
      importSources: [],
      entries: action.type === 'recommended' ? [richCatalog] : undefined,
    }),
  });
  const view = await renderSolid(
    () => (
      <LiveDialog rows={40} fullScreen>
        <McpManagerDialog width={120} />
      </LiveDialog>
    ),
    {client: fixture.client, width: 120, rows: 40},
  );
  try {
    await waitLoaded(view);
    await view.press('2');
    await waitLoaded(view);
    const frame = view.frame();
    const lines = frame.split('\n');
    expect(lines).toHaveLength(40);
    expect(lines[1]).toContain('✕ Esc');
    expect(lines[38]).toContain('─'.repeat(116));
    expect(lines[35]).toContain('│');
    expect(lines[36]).toMatch(/[│└]/);
    expect(frame).toContain('PostgreSQL Inspector');
    expect(frame).toContain('Status');
    expect(frame).toContain('Available');
    expect(frame).toContain('Type');
    expect(frame).toContain('Local npm package');
    expect(frame).toContain('Package');
    expect(frame).toContain('@example/postgres-mcp@2.1.0');
    expect(frame).toContain('Install as');
    expect(frame).toContain('postgres-mcp');
    expect(frame).toContain('Registry');
    expect(frame).toContain('Official Registry · v2.1.0');
    expect(frame).toContain('Description');
    expect(frame).toContain('Inspect database schemas');
    expect(frame).toContain('PostgreSQL databases');
  } finally {
    await view.unmount();
  }

  const narrow = await renderSolid(
    () => (
      <LiveDialog rows={15} fullScreen>
        <McpManagerDialog width={40} />
      </LiveDialog>
    ),
    {client: fixture.client, width: 40, rows: 15},
  );
  try {
    await waitLoaded(narrow);
    const frame = narrow.frame();
    const lines = frame.split('\n');
    expect(lines.length).toBeLessThanOrEqual(15);
    expect(frame).not.toContain('✕ Esc');
    expect(lines[14]).toContain('Esc close');
    expect(lines[13]?.trim()).not.toBe('─'.repeat(36));
    for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);
  } finally {
    await narrow.unmount();
  }
});
