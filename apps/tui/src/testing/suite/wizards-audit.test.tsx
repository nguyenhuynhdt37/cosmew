/** @jsxImportSource @opentui/solid */
import {describe, expect, spyOn, test} from 'bun:test';
import {createSignal} from 'solid-js';
import type {
  InstalledPluginView,
  Lesson,
  MemoryInfo,
  PluginManagementAction,
  PluginSnapshot,
  SessionSummary,
} from '@cosmew/contracts';
import type {McpManagementAction, McpManagedServer, McpManagerSnapshot} from '@cosmew/sdk';
import {ThemeEngine} from '../../theme/engine';
import {child, dialogFixture, selection, session} from '../dialog-fixture';
import {renderSolid, type SolidRender} from '../render-solid';
import {LiveDialog} from '../../ui/dialog/dialog-layout';
import {ExtensionsDialog} from '../../features/extensions/main';
import {McpManagerDialog} from '../../features/mcp-manager/main';
import {EnvEditor} from '../../features/mcp-manager/form/env-editor-view';
import {isSensitiveEnvName} from '../../features/mcp-manager/form/env-helpers';
import {handleMcpFormKey} from '../../features/mcp-manager/form/server-form-state';
import type {McpForm} from '../../features/mcp-manager/types';
import {SkillsDialog} from '../../features/skills/main';
import {SandboxDialog} from '../../features/sandbox/main';
import {AgentConversation} from '../../features/background-tasks/conversation/main';
import {formatAgentComposeLine} from '../../features/background-tasks/conversation/helpers';
import {SessionsDialog} from '../../features/sessions/main';
import {MemoryDialog} from '../../features/memory/main';
import {Usage, useUsage} from '../../features/usage/main';
import {McpDialog} from '../../features/mcp-manager/mcp-dialog';
import {PluginsDialog} from '../../features/plugins/main';
import {RewindDialog} from '../../features/rewind/main';

const ENTER = '\r';
const ESC = '\x1b';
const UP = '\x1b[A';
const DOWN = '\x1b[B';

function rgbHex(color: {r: number; g: number; b: number}): string {
  const byte = (n: number) =>
    Math.round(n * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${byte(color.r)}${byte(color.g)}${byte(color.b)}`;
}

function rowIndex(view: SolidRender, needle: string): number {
  const index = view
    .frame()
    .split('\n')
    .findIndex(line => line.includes(needle));
  expect(index).toBeGreaterThanOrEqual(0);
  return index;
}

function paintedColor(view: SolidRender, needle: string): string {
  const cells = view
    .captureSpans()
    .lines.flatMap(line => [
      ...line.spans.flatMap(span => Array.from(span.text, char => ({char, color: rgbHex(span.fg)}))),
      {char: '\n', color: ''},
    ]);
  const text = cells.map(cell => cell.char).join('');
  const at = text.indexOf(needle);
  expect(at).toBeGreaterThanOrEqual(0);
  const start = Array.from(text.slice(0, at)).length;
  const foregrounds = new Set(
    cells
      .slice(start, start + Array.from(needle).length)
      .filter(cell => cell.char.trim())
      .map(cell => cell.color),
  );
  expect(foregrounds.size).toBe(1);
  return [...foregrounds][0]!;
}

async function chooseMenu(view: SolidRender, label: string) {
  for (let i = 0; i < 30; i++) {
    const active = view
      .frame()
      .split('\n')
      .find(
        line =>
          line.trimStart().startsWith('❯') ||
          line.trimStart().startsWith('┃') ||
          line.trimStart().startsWith('> ') ||
          /│\s*❯\s/.test(line),
      );
    if (active?.includes(label)) {
      await view.press(ENTER);
      return;
    }
    await view.press(DOWN);
  }
  throw new Error(`Choice not found: ${label}\n${view.frame()}`);
}

describe('MCP manager audit fixes', () => {
  const baseServer: McpManagedServer = {
    name: 'remote',
    transport: 'http',
    source: 'manual',
    enabled: true,
    connection: 'connected',
    auth: {state: 'not-required'},
    installation: {state: 'not-applicable'},
    toolCount: 1,
    tools: [{name: 'search', description: 'Search docs'}],
    endpoint: 'https://example.test/mcp',
    env: [],
    headers: [],
  };
  const baseSnapshot: McpManagerSnapshot = {
    supported: true,
    configPath: '/fixture/mcp.json',
    problems: [],
    servers: [baseServer],
  };

  test('server-form supports usePaste, Ctrl+V/Cmd+V clipboard paste, and Unicode grapheme backspace', async () => {
    const [form, setForm] = createSignal<McpForm | undefined>({
      labels: ['Server URL', 'Server name'],
      values: ['https://example.test/mcp', ''],
      at: 0,
      finish: () => {},
    });
    const messages: string[] = [];
    handleMcpFormKey(
      'v',
      {ctrl: true, meta: false, super: false, shift: false} as never,
      setForm,
      msg => messages.push(msg),
      {readClipboard: async () => '/v2\n'},
    );
    await Bun.sleep(0);
    expect(form()?.values[0]).toBe('https://example.test/mcp/v2');

    handleMcpFormKey(
      'v',
      {ctrl: false, meta: true, super: false, shift: false} as never,
      setForm,
      msg => messages.push(msg),
      {readClipboard: async () => '?ignored'},
    );
    await Bun.sleep(0);
    expect(form()?.values[0]).toBe('https://example.test/mcp/v2?ignored');

    setForm(curr => (curr ? {...curr, at: 1, values: [curr.values[0]!, 'cafe\u0301']} : curr));
    handleMcpFormKey('', {backspace: true, delete: false} as never, setForm, () => {});
    expect(form()?.values[1]).toBe('caf');

    setForm(curr => (curr ? {...curr, at: 1, values: [curr.values[0]!, 'hi👨‍👩‍👧']} : curr));
    handleMcpFormKey('', {backspace: true, delete: false} as never, setForm, () => {});
    expect(form()?.values[1]).toBe('hi');

    const emptySnapshot: McpManagerSnapshot = {...baseSnapshot, servers: []};
    const fixture = dialogFixture({
      mcpManagerSnapshot: async () => emptySnapshot,
      manageMcp: async action => ({
        snapshot: emptySnapshot,
        importSources: action.type === 'import-scan' ? [] : undefined,
      }),
    });
    const view = await renderSolid(() => <McpManagerDialog width={90} />, {
      client: fixture.client,
      width: 90,
      rows: 30,
    });
    try {
      await Bun.sleep(10);
      await view.flush();
      await chooseMenu(view, 'Add local or remote server');
      await chooseMenu(view, 'Online service (HTTP URL)');
      await view.mockInput.pasteBracketedText('https://api.example.test/mcp\n');
      await view.flush();
      expect(view.frame()).toContain('https://api.example.test/mcp');
    } finally {
      await view.unmount();
    }
  });

  test('edit forms validate invalid URL or JSON before closing and keep typed input intact', async () => {
    const actions: McpManagementAction[] = [];
    const localServer: McpManagedServer = {
      ...baseServer,
      name: 'local-srv',
      transport: 'stdio',
      endpoint: undefined,
      installation: {state: 'unmanaged'},
    };
    const fixture = dialogFixture({
      mcpManagerSnapshot: async () => ({...baseSnapshot, servers: [baseServer, localServer]}),
      manageMcp: async action => {
        actions.push(action);
        return {
          snapshot: baseSnapshot,
          importSources: [],
          entries:
            action.type === 'search'
              ? [
                  {
                    id: 'docs-pkg',
                    name: 'Docs Catalog',
                    description: 'Docs server',
                    registryListed: true,
                    tested: false,
                    recipes: [{kind: 'remote', url: 'https://docs.example.test/mcp'}],
                  },
                ]
              : undefined,
        };
      },
    });
    const view = await renderSolid(() => <McpManagerDialog width={100} />, {
      client: fixture.client,
      width: 100,
      rows: 36,
    });
    try {
      await Bun.sleep(10);
      await view.flush();
      await chooseMenu(view, 'remote');
      await chooseMenu(view, 'Edit server');
      await view.press('\x15'); // Ctrl+U clears initial endpoint
      await view.mockInput.typeText('not-a-valid-url');
      await view.flush();
      await view.press(ENTER);
      expect(view.frame()).toContain('New web address (URL)');
      expect(view.frame()).toContain('not-a-valid-url');
      expect(view.frame()).toContain('Enter a valid http:// or https:// address');
      expect(actions.filter(a => a.type !== 'import-scan')).toHaveLength(0);

      await view.press(ESC);
      expect(view.frame()).toContain('Discard this draft?');
      await view.press('\x1b[C'); // move to Confirm / Discard
      await view.press(ENTER);
      await view.press(ESC);

      await chooseMenu(view, 'local-srv');
      await chooseMenu(view, 'Edit server');
      await view.mockInput.typeText('node');
      await view.flush();
      await view.press(ENTER);
      await view.mockInput.typeText('["broken-json');
      await view.flush();
      await view.press(ENTER);
      expect(view.frame()).toContain('New arguments (optional)');
      expect(view.frame()).toContain('["broken-json');
      expect(view.frame()).toContain('Arguments must be a JSON array of strings');
      expect(actions.filter(a => a.type !== 'import-scan')).toHaveLength(0);

      // Catalog install name validation also preserves input instead of closing the form
      await view.press(ESC); // Step 1 -> Step 0
      await view.press(ESC); // Step 0 -> Discard confirmation
      expect(view.frame()).toContain('Discard this draft?');
      await view.press('\x1b[C');
      await view.press(ENTER);
      await view.press(ESC);
      await view.press('\x02'); // Ctrl+B -> Browse tab
      await Bun.sleep(10);
      await view.flush();
      await view.mockInput.typeText('docs');
      await view.flush();
      await view.press(ENTER); // triggers Search MCP registry for "docs"
      await Bun.sleep(10);
      await view.flush();
      await chooseMenu(view, 'Docs Catalog');
      await chooseMenu(view, 'Change display name');
      await view.press('\x15');
      await view.mockInput.typeText('bad.name');
      await view.flush();
      await view.press(ENTER);
      expect(view.frame()).toContain('bad.name');
      expect(view.frame()).toContain('Use 1–32 letters');
    } finally {
      await view.unmount();
    }
  });

  test('list.query() keeps onSubflowChange locked after Enter so Escape clears filter before closing', async () => {
    const subflows: boolean[] = [];
    const mixed: McpManagerSnapshot = {
      ...baseSnapshot,
      servers: [baseServer, {...baseServer, name: 'docs', endpoint: 'https://docs.example.test/mcp'}],
    };
    const fixture = dialogFixture({
      mcpManagerSnapshot: async () => mixed,
      manageMcp: async () => ({snapshot: mixed, importSources: []}),
      plugins: () => ({supported: true, directory: '/tmp/p', plugins: [], untrustedCount: 0, diagnostics: []}),
    });
    const view = await renderSolid(
      () => (
        <LiveDialog rows={30}>
          <ExtensionsDialog width={100} initialTab="MCP" />
        </LiveDialog>
      ),
      {client: fixture.client, width: 100, rows: 30},
    );
    try {
      await Bun.sleep(10);
      await view.flush();
      await view.mockInput.typeText('docs');
      await view.flush();
      expect(view.frame()).toContain('docs▏');
      expect(view.frame()).not.toContain('remote');
      // Tab must remain locked on MCP while filter query is active
      await view.press('\t');
      expect(view.frame()).toContain('docs▏');
      expect(view.frame()).not.toContain('Browse (');
      // Esc clears filter instead of closing the dialog
      await view.press(ESC);
      expect(view.frame()).toContain('remote');
      expect(view.frame()).not.toContain('docs▏');
    } finally {
      await view.unmount();
    }

    const standalone = await renderSolid(
      () => <McpManagerDialog width={90} onSubflowChange={locked => subflows.push(locked)} />,
      {client: fixture.client, width: 90, rows: 30},
    );
    try {
      await Bun.sleep(10);
      await standalone.flush();
      await standalone.mockInput.typeText('docs');
      await standalone.flush();
      expect(subflows.at(-1)).toBe(true);
      await standalone.press(ESC);
      expect(subflows.at(-1)).toBe(false);
    } finally {
      await standalone.unmount();
    }
  });

  test('env-editor only masks sensitive env names and shows plain config values like PORT and HOST', async () => {
    for (const key of [
      'API_KEY',
      'AUTH_TOKEN',
      'CLIENT_SECRET',
      'DB_PASSWORD',
      'X_AUTH',
      'CREDENTIAL_ID',
      'BEARER_VAL',
      'PRIVATE_KEY',
    ]) {
      expect(isSensitiveEnvName(key)).toBe(true);
    }
    for (const key of ['PORT', 'HOST', 'NODE_ENV', 'LOG_LEVEL', 'PATH']) {
      expect(isSensitiveEnvName(key)).toBe(false);
    }

    const fixture = dialogFixture({
      manageMcp: async () => ({snapshot: baseSnapshot}),
    });
    const server: McpManagedServer = {
      ...baseServer,
      transport: 'stdio',
      endpoint: undefined,
      env: [
        {key: 'PORT', kind: 'plain', value: ''},
        {key: 'HOST', kind: 'plain', value: ''},
        {key: 'NODE_ENV', kind: 'plain', value: ''},
        {key: 'LOG_LEVEL', kind: 'plain', value: ''},
        {key: 'PRIVATE_TOKEN', kind: 'missing'},
      ],
    };
    const view = await renderSolid(
      () => <EnvEditor server={server} width={90} onSnapshot={() => {}} onBack={() => {}} />,
      {client: fixture.client, width: 90, rows: 30},
    );
    try {
      await chooseMenu(view, 'PORT');
      await chooseMenu(view, 'Edit value…');
      await view.mockInput.typeText('8080');
      await view.flush();
      expect(view.frame()).toContain('8080▏');
      expect(view.frame()).not.toContain('••••');
      await view.press('\x15');
      await view.press(ESC);
      await view.press(ESC);

      await chooseMenu(view, 'LOG_LEVEL');
      await chooseMenu(view, 'Edit value…');
      await view.mockInput.typeText('debug');
      await view.flush();
      expect(view.frame()).toContain('debug▏');
      await view.press('\x15');
      await view.press(ESC);
      await view.press(ESC);

      await chooseMenu(view, 'PRIVATE_TOKEN');
      await chooseMenu(view, 'Edit value…');
      await view.mockInput.typeText('super-secret-value');
      await view.flush();
      expect(view.frame()).toContain('••••');
      expect(view.frame()).not.toContain('super-secret-value');
    } finally {
      await view.unmount();
    }
  });
});

describe('Panels plugins, marketplaces, rewind, and legacy MCP audit fixes', () => {
  const samplePlugin: InstalledPluginView = {
    id: 'qa-pack',
    name: 'qa-pack',
    version: '1.0.0',
    description: 'QA pack',
    path: '/fixture/plugins/qa-pack',
    trustedHash: 'abcdef123456',
    installedAt: '2026-12-01T00:00:00Z',
    enabled: true,
    trustState: 'trusted',
    contentHash: 'abcdef123456',
    counts: {skills: 1, commands: 0, agents: 0, hooks: 0, mcpServers: 0},
    grants: [],
    diagnostics: [],
  };

  const makeSnap = (overrides: Partial<PluginSnapshot> = {}): PluginSnapshot => ({
    supported: true,
    directory: '/fixture/plugins',
    plugins: [samplePlugin],
    untrustedCount: 0,
    diagnostics: [],
    marketplaces: [
      {
        name: 'demo-market',
        description: 'Demo catalog',
        format: 'claude',
        source: 'example/demo-market',
        updatedAt: '2026-12-01T00:00:00Z',
        plugins: [{name: 'lint', description: 'Lint helper', category: 'qa', sourceSummary: './lint'}],
      },
    ],
    ...overrides,
  });

  test('plugins errors paint in error color (not success), stay on current step on failure, confirm marketplace removal, and omit No matches in text-entry views', async () => {
    const themeEngine = new ThemeEngine({env: {FORCE_COLOR: '3'}});
    await themeEngine.initialize();
    const tokens = themeEngine.getActiveTokens();
    const errorHex = tokens.error;
    const successHex = tokens.success;
    expect(errorHex).not.toBe(successHex);

    const actions: PluginManagementAction[] = [];
    let failAction: false | 'reject' | 'throw' = 'reject';
    const snap = makeSnap();
    const fixture = dialogFixture({
      plugins: () => snap,
      managePlugin: async action => {
        actions.push(action);
        if (failAction === 'throw') {
          throw new Error(`THROWN_${action.type}`);
        }
        if (failAction === 'reject') {
          return {ok: false, message: `FAILED_${action.type}`, snapshot: snap};
        }
        return {ok: true, message: `OK_${action.type}`, snapshot: snap};
      },
    });

    const view = await renderSolid(() => <PluginsDialog width={100} />, {
      client: fixture.client,
      themeEngine,
      width: 100,
      rows: 36,
    });
    try {
      // 1. Install prompt has no "No matches" and stays on screen with error color on failure
      await view.press('\x01'); // Ctrl+A -> Install plugin prompt
      expect(view.frame()).not.toContain('No matches');
      await view.mockInput.typeText('example/bad-pack');
      await view.flush();
      await view.press(ENTER);
      await view.flush();
      expect(view.frame()).toContain('Install Plugin');
      expect(view.frame()).toContain('FAILED_install');
      expect(paintedColor(view, 'FAILED_install')).toBe(errorHex);
      expect(paintedColor(view, 'FAILED_install')).not.toBe(successHex);
      await view.press(ESC);

      // 2. Marketplaces tab -> Add marketplace prompt stays on screen with error color on failure
      const mktRow = rowIndex(view, 'Marketplaces (1)');
      const mktX = view.frame().split('\n')[mktRow]!.indexOf('Marketplaces (1)') + 2;
      await view.mockMouse.click(mktX, mktRow);
      await view.flush();
      await view.press('\x01'); // Ctrl+A -> Add marketplace prompt
      expect(view.frame()).not.toContain('No matches');
      await view.mockInput.typeText('example/bad-market');
      await view.flush();
      await view.press(ENTER);
      await view.flush();
      expect(view.frame()).toContain('Add Marketplace');
      expect(view.frame()).toContain('FAILED_marketplace_add');
      expect(paintedColor(view, 'FAILED_marketplace_add')).toBe(errorHex);
      await view.press(ESC);

      // 3. Marketplace remove requires confirmation and stays on confirm view on failure, then pops on success
      await chooseMenu(view, 'demo-market');
      await chooseMenu(view, 'Refresh marketplace');
      await view.flush();
      expect(view.frame()).toContain('FAILED_marketplace_refresh');
      expect(view.frame()).toContain('Refresh marketplace');
      await chooseMenu(view, 'Remove marketplace');
      expect(view.frame()).toContain('Remove marketplace');
      expect(actions.filter(a => a.type === 'marketplace_remove')).toHaveLength(0);
      await view.press(ENTER); // default focus is Cancel / Keep marketplace
      expect(view.frame()).toContain('Refresh marketplace');
      expect(actions.filter(a => a.type === 'marketplace_remove')).toHaveLength(0);

      await chooseMenu(view, 'Remove marketplace');
      await view.press('\x1b[C'); // move focus to Remove
      await view.press(ENTER);
      await view.flush();
      expect(view.frame()).toContain('Remove marketplace');
      expect(view.frame()).toContain('FAILED_marketplace_remove');
      expect(paintedColor(view, 'FAILED_marketplace_remove')).toBe(errorHex);

      failAction = false;
      await view.press(ENTER); // Retry Remove demo-market
      await view.flush();
      expect(view.frame()).toContain('OK_marketplace_remove');
      expect(paintedColor(view, 'OK_marketplace_remove')).toBe(successHex);

      // 4. Plugin actions stay on actions/uninstall view on failure (including thrown errors) and paint in error color
      const instRow = rowIndex(view, 'Installed (1)');
      const instX = view.frame().split('\n')[instRow]!.indexOf('Installed (1)') + 2;
      await view.mockMouse.click(instX, instRow);
      await view.flush();
      failAction = 'throw';
      await chooseMenu(view, 'qa-pack');
      await chooseMenu(view, 'Disable plugin');
      await view.flush();
      expect(view.frame()).toContain('qa-pack');
      expect(view.frame()).toContain('THROWN_disable');
      expect(paintedColor(view, 'THROWN_disable')).toBe(errorHex);
      failAction = 'reject';
      await chooseMenu(view, 'Uninstall plugin');
      await view.press('\x1b[C'); // move focus from Cancel to Uninstall
      await view.press(ENTER);
      await view.flush();
      expect(view.frame()).toContain('Uninstall');
      expect(view.frame()).toContain('FAILED_uninstall');
      expect(paintedColor(view, 'FAILED_uninstall')).toBe(errorHex);
    } finally {
      await view.unmount();
    }
  });

  test('RewindDialog defaults to Current state, ignores hover, updates on click, and Summarize supports usePaste and backspaceUnicode', async () => {
    const checkpoint = {
      id: 'cp-1',
      sessionId: 's',
      createdAt: '',
      conversationIndex: 0,
      prompt: 'first',
      promptId: 'p',
      text: 'first checkpoint',
      fileChanges: [{path: 'a.txt', additions: 2, deletions: 1}],
      files: 1,
      restorable: true,
    };
    const rewindCalls: string[] = [];
    const fixture = dialogFixture({
      startSession: () => ({id: 's', selection, messages: []}),
      checkpoints: () => [checkpoint],
      rewindCheckpoint: async (_session, id, scope, _signal, instructions) => {
        rewindCalls.push(`${id}:${scope}:${instructions ?? ''}`);
        return {checkpointId: id, scope, restored: true};
      },
    });
    fixture.client.createSession();
    const view = await renderSolid(() => <RewindDialog width={80} />, {client: fixture.client, width: 80, rows: 24});
    try {
      expect(view.frame()).toContain('❯ Current state');
      const cpRow = rowIndex(view, 'first checkpoint');
      await view.mockMouse.moveTo(4, cpRow);
      await view.flush();
      expect(view.frame()).toContain('❯ Current state');
      await view.mockMouse.click(4, cpRow);
      await view.flush();
      expect(view.frame()).toContain('❯ first checkpoint');

      await view.press(ENTER);
      await chooseMenu(view, 'Summarize from here');
      await view.mockInput.pasteBracketedText('focus hi👨‍👩‍👧');
      await view.flush();
      await view.press('\x7f');
      expect(view.frame()).toContain('focus hi▏');
      await view.press(ENTER);
      await view.flush();
      expect(rewindCalls).toEqual(['cp-1:summarize:focus hi']);
    } finally {
      await view.unmount();
    }
  });

  test('Legacy McpDialog ignores hover and switches selection only on click', async () => {
    const fixture = dialogFixture({
      mcpStatus: () => ({
        configPath: '/user/mcp.json',
        problems: [],
        servers: [
          {name: 'alpha-srv', transport: 'stdio', state: 'connected', tools: 1},
          {name: 'beta-srv', transport: 'stdio', state: 'connected', tools: 2},
        ],
      }),
    });
    const view = await renderSolid(() => <McpDialog width={80} />, {client: fixture.client, width: 80, rows: 24});
    try {
      await Bun.sleep(10);
      await view.flush();
      expect(view.frame()).toContain('❯ ✔ alpha-srv');
      const betaRow = rowIndex(view, 'beta-srv');
      await view.mockMouse.moveTo(4, betaRow);
      await view.flush();
      expect(view.frame()).toContain('❯ ✔ alpha-srv');
      await view.mockMouse.click(4, betaRow);
      await view.flush();
      expect(view.frame()).toContain('❯ ✔ beta-srv');
    } finally {
      await view.unmount();
    }
  });
});

describe('Skills, Sandbox, AgentCompose, Sessions, Memory, and Usage audit fixes', () => {
  test('SkillsDialog allows spaces inside search query without toggling the highlighted skill', async () => {
    const changes: unknown[] = [];
    const fixture = dialogFixture({
      skills: () => ({
        skills: [
          {
            path: '/fixture/a/SKILL.md',
            directory: '/fixture/a',
            shortPath: 'skills/a',
            name: 'alpha-one',
            description: 'my skill tool',
            source: 'project',
            disableModelInvocation: false,
          },
          {
            path: '/fixture/b/SKILL.md',
            directory: '/fixture/b',
            shortPath: 'skills/b',
            name: 'beta-two',
            description: 'other helper',
            source: 'project',
            disableModelInvocation: false,
          },
        ],
        errors: [],
        warnings: [],
      }),
    });
    const view = await renderSolid(() => <SkillsDialog width={100} onChange={c => changes.push(c)} />, {
      client: fixture.client,
      width: 100,
      rows: 30,
    });
    try {
      await view.mockInput.typeText('my skill');
      await view.flush();
      expect(changes).toEqual([]);
      expect(view.frame()).toContain('alpha-one');
      expect(view.frame()).toContain('Enabled ✓');
      expect(view.frame()).not.toContain('beta-two');
    } finally {
      await view.unmount();
    }
  });

  test('SandboxDialog serializes async updates via useDialogTask and supports mouse clicks on tabs and options', async () => {
    let calls = 0;
    let release!: () => void;
    const pending = new Promise<void>(resolve => {
      release = resolve;
    });
    const fixture = dialogFixture();
    const initialSettings = fixture.client.permissionSettings();
    const updateSpy = spyOn(fixture.client, 'updateSandbox').mockImplementation((async () => {
      calls++;
      await pending;
      return initialSettings;
    }) as unknown as typeof fixture.client.updateSandbox);
    const view = await renderSolid(() => <SandboxDialog width={80} />, {client: fixture.client, width: 80, rows: 24});
    try {
      const overridesRow = rowIndex(view, 'Overrides');
      const overridesX = view.frame().split('\n')[overridesRow]!.indexOf('Overrides') + 1;
      await view.mockMouse.click(overridesX, overridesRow);
      await view.flush();
      expect(view.frame()).toContain('Allow unsandboxed fallback');
      const strictRow = rowIndex(view, 'Strict sandbox mode');
      await view.mockMouse.click(4, strictRow);
      await view.flush();
      expect(view.frame()).toContain('❯ Strict sandbox mode');

      await view.press(ENTER);
      await view.press(ENTER);
      expect(calls).toBe(1);
    } finally {
      release();
      updateSpy.mockRestore();
      await view.unmount();
    }
  });

  test('AgentCompose supports usePaste, backspaceUnicode, and preserves cursor ▏ + trailing hints when draft is long', async () => {
    expect(formatAgentComposeLine('a'.repeat(90) + 'TAIL', 60, 'enter', 'esc')).toMatch(
      /^Message: …a+TAIL▏ · enter send · esc cancel$/,
    );

    const owned = {...child, parentConversationId: 'parent', steps: [], summary: ''};
    const fixture = dialogFixture({
      startSession: () => ({id: 'parent', selection, messages: []}),
      subagents: () => [owned],
      getSession: id => ({...session, id, messages: []}),
    });
    fixture.client.createSession();
    const view = await renderSolid(
      () => (
        <AgentConversation
          task={{id: owned.id, kind: 'agent', status: 'running', description: 'Worker', outputTail: '', startedAt: ''}}
          width={60}
          onBack={() => {}}
          onStop={() => {}}
        />
      ),
      {client: fixture.client, width: 60, rows: 20},
    );
    try {
      await view.press('i');
      await view.mockInput.pasteBracketedText('hello👨‍👩‍👧');
      await view.flush();
      expect(view.frame()).toContain('Message: hello👨‍👩‍👧▏ · enter send · esc cancel');
      await view.press('\x7f');
      expect(view.frame()).toContain('Message: hello▏ · enter send · esc cancel');
      await view.mockInput.pasteBracketedText(' ' + 'x'.repeat(80) + 'END');
      await view.flush();
      expect(view.frame()).toContain('END▏ · enter send · esc cancel');
    } finally {
      await view.unmount();
    }
  });

  test('SessionsDialog and MemoryDialog step back on Escape and disable filtering on short action submenus', async () => {
    const sess: SessionSummary = {
      id: 'sess-1',
      title: 'Session One',
      preview: 'Preview text',
      selection,
      messageCount: 1,
      revision: 1,
      lastState: 'committed',
    };
    const mem: MemoryInfo = {
      name: 'notes',
      description: 'Project notes',
      type: 'project',
      usage_count: 1,
      last_usage: null,
      updated_at: '2026-12-01T00:00:00Z',
      unused: false,
    };
    const lesson: Lesson = {
      id: 'lesson-1',
      kind: 'freshReadBeforeEdit',
      scope: {kind: 'path', glob: 'src/**'},
      level: 'reminder',
      stats: {detections: 1, triggers: 0, complied: 0, violated: 0, lastSeen: '2026-12-01T00:00:00Z'},
      evidenceRefs: ['ev-1'],
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    };
    const fixture = dialogFixture({
      listSessions: () => [sess],
      memories: () => [mem],
      memoryDirectory: () => '/fixture-mem',
      lessons: () => [lesson],
    });

    const sessView = await renderSolid(() => <SessionsDialog width={80} />, {
      client: fixture.client,
      width: 80,
      rows: 30,
    });
    try {
      await sessView.press(ENTER);
      expect(sessView.frame()).toContain('Resume session');
      await sessView.press('zzz'); // Short action menu has filterable={false}
      expect(sessView.frame()).toContain('Resume session');
      expect(sessView.frame()).not.toContain('No matches');
      await sessView.press(DOWN);
      await sessView.press(ENTER);
      expect(sessView.frame()).toContain('Delete session?');
      await sessView.press('zzz');
      expect(sessView.frame()).toContain('Keep session');
      await sessView.press(ESC);
      expect(sessView.frame()).toContain('Resume session');
      await sessView.press(ESC);
      expect(sessView.frame()).toContain('Resume session');
      expect(sessView.frame()).toContain('Session One');
    } finally {
      await sessView.unmount();
    }

    const memView = await renderSolid(() => <MemoryDialog width={80} />, {client: fixture.client, width: 80, rows: 30});
    try {
      await memView.press(ENTER);
      expect(memView.frame()).toContain('Read memory');
      await memView.press('zzz');
      expect(memView.frame()).toContain('Read memory');
      expect(memView.frame()).not.toContain('No matches');
      await memView.press(DOWN);
      await memView.press(ENTER);
      expect(memView.frame()).toContain('Delete memory?');
      await memView.press(ESC);
      expect(memView.frame()).toContain('Read memory');
      await memView.press(ESC);
      expect(memView.frame()).toContain('Open memory folder');

      await chooseMenu(memView, 'Lessons');
      expect(memView.frame()).toContain('reminder · src/**');
      await memView.press(ENTER);
      expect(memView.frame()).toContain('View evidence');
      await memView.press('zzz');
      expect(memView.frame()).toContain('View evidence');
      await memView.press(ENTER);
      expect(memView.frame()).toContain('ev-1');
      await memView.press(ESC);
      expect(memView.frame()).toContain('View evidence');
      await memView.press(ESC);
      expect(memView.frame()).toContain('Back to memories');
      await memView.press(ESC);
      expect(memView.frame()).toContain('Open memory folder');
    } finally {
      await memView.unmount();
    }
  });

  test('Usage defaults to details === false and wires d toggle and scroll offset on /context', async () => {
    const fixture = dialogFixture();
    let state: ReturnType<typeof useUsage> | undefined;
    function ContextHarness() {
      state = useUsage({kind: 'context', onClose: () => {}});
      return <Usage state={state} width={80} visibleRows={6} />;
    }
    const view = await renderSolid(() => <ContextHarness />, {client: fixture.client, width: 80, rows: 24});
    try {
      expect(state!.details).toBe(false);
      expect(state!.offset).toBe(0);
      expect(view.frame()).toContain('Estimated usage by category');

      await view.press('d');
      expect(state!.details).toBe(true);
      expect(state!.offset).toBe(0);
      expect(view.frame()).toContain('Context · details');
      expect(view.frame()).toContain('CONTEXT WINDOW');
      expect(view.frame()).toContain('1–6/');

      await view.press(DOWN);
      expect(state!.offset).toBe(1);
      expect(view.frame()).toContain('2–7/');

      await view.press('\x1b[6~'); // PageDown
      expect(state!.offset).toBe(9);
      expect(view.frame()).toContain('10–15/');

      await view.press(UP);
      expect(state!.offset).toBe(8);

      await view.press('d');
      expect(state!.details).toBe(false);
      expect(state!.offset).toBe(0);
      expect(view.frame()).toContain('Estimated usage by category');
    } finally {
      await view.unmount();
    }
  });
});
