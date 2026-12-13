/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {
  McpManagementError,
  type McpImportCandidate,
  type McpImportSource,
  type McpManagedServer,
  type McpManagementAction,
  type McpManagementResult,
  type McpManagerSnapshot,
} from '@cosmew/sdk';
import {dialogFixture} from '../../../core/features/picker/test-fixture';
import {ThemeEngine} from '../../../theme/theme';
import {renderSolid, type SolidRender} from '../../testing/render-solid';
import {LiveDialog} from '../../ui';
import {McpManagerDialog} from '.';

const ENTER = '\r';
const UP = '\x1b[A';
const DOWN = '\x1b[B';
const RIGHT = '\x1b[C';
const ESC = '\x1b';
const CTRL_A = '\x01';
const CTRL_E = '\x05';
const CTRL_I = '\x1b[105;5u';
const CTRL_R = '\x12';
const CTRL_U = '\x15';

const empty: McpManagerSnapshot = {supported: true, configPath: '/fixture/mcp.json', problems: [], servers: []};

const makeServer = (name: string, overrides: Partial<McpManagedServer> = {}): McpManagedServer => ({
  name,
  transport: 'stdio',
  source: 'manual',
  enabled: false,
  connection: 'disabled',
  auth: {state: 'not-required'},
  installation: {state: 'unmanaged'},
  toolCount: 0,
  tools: [],
  ...overrides,
});

const remote: McpImportCandidate = {
  name: 'github',
  config: {transport: 'http', url: 'https://api.example.test/mcp', headers: {Authorization: ''}},
  needsValue: ['Authorization'],
  secretKeys: ['Authorization'],
};
const local: McpImportCandidate = {
  name: 'local-docs',
  config: {transport: 'stdio', command: 'npx', args: ['-y', '@example/docs'], env: {MODE: ''}},
  needsValue: [],
  secretKeys: [],
};
const past = {...local, name: 'existing'};
const needs = {
  ...local,
  name: 'search',
  config: {...local.config, env: {API_KEY: ''}} as McpImportCandidate['config'],
  needsValue: ['API_KEY'],
  secretKeys: ['API_KEY'],
};
const sources: McpImportSource[] = [
  {
    id: 'codex',
    label: 'Codex',
    path: '~/.codex/config.toml',
    problems: [],
    candidates: [
      {...needs, alreadyConfigured: false},
      {...past, alreadyConfigured: true},
    ],
  },
  {
    id: 'claude-desktop',
    label: 'Claude Desktop',
    path: '~/Library/Application Support/Claude/config.json',
    problems: [],
    candidates: [{...local, alreadyConfigured: false}],
  },
  {id: 'claude-code', label: 'Claude Code', path: '~/.claude.json', problems: [], candidates: []},
];

const setup = async (
  options: {
    width?: number;
    rows?: number;
    uiLanguage?: 'vi';
    snapshot?: McpManagerSnapshot;
    parse?: {candidates?: McpImportCandidate[]; problems?: string[]};
    sources?: McpImportSource[];
    manage?: (action: McpManagementAction, signal?: AbortSignal) => Promise<McpManagementResult | undefined>;
  } = {},
) => {
  const width = options.width ?? 90;
  const rows = options.rows ?? 24;
  const actions: McpManagementAction[] = [];
  let current = options.snapshot ?? empty;
  const fixture = dialogFixture({
    mcpManagerSnapshot: async () => current,
    manageMcp: async (action, signal) => {
      actions.push(action);
      const overridden = await options.manage?.(action, signal);
      if (overridden) {
        current = overridden.snapshot;
        return overridden;
      }
      if (action.type === 'import-scan') return {snapshot: current, importSources: options.sources ?? []};
      if (action.type === 'parse') return {snapshot: current, ...options.parse};
      if (action.type === 'add') {
        const {name, config} = action;
        current = {
          ...current,
          servers: [
            ...current.servers,
            makeServer(name, {
              transport: config.transport,
              ...(config.transport === 'http' ? {endpoint: config.url} : {}),
            }),
          ],
        };
      }
      return {snapshot: current};
    },
  });
  if (options.uiLanguage) fixture.client.updateUserPreferences({uiLanguage: options.uiLanguage});
  const themeEngine = new ThemeEngine({env: {COLORTERM: 'truecolor'}, systemDarkPreference: true});
  await themeEngine.initialize();
  const view = await renderSolid(
    () => (
      <LiveDialog rows={rows} fullScreen>
        <McpManagerDialog width={width} />
      </LiveDialog>
    ),
    {client: fixture.client, width, rows, themeEngine},
  );
  await Bun.sleep(10);
  await view.flush();
  return {view, actions};
};

const isSelected = (line: string) => {
  const trimmed = line.trimStart();
  return trimmed.startsWith('┃ ') || trimmed.startsWith('> ');
};

const choose = async (view: SolidRender, label: string) => {
  for (let i = 0; i < 20; i++) await view.press(UP);
  for (let i = 0; i < 30; i++) {
    const row = view.frame().split('\n').find(isSelected);
    if (row?.includes(label)) {
      await view.press(ENTER);
      return;
    }
    await view.press(DOWN);
  }
  throw new Error(`Cannot select ${label} in\n${view.frame()}`);
};

const pasteAndSubmit = async (view: SolidRender, value: string) => {
  await view.mockInput.pasteBracketedText(value);
  await view.flush();
  await view.press(ENTER);
  await view.flush();
};

test('Vietnamese MCP setup keeps paste, review, confirmation and saved config connected', async () => {
  const {view, actions} = await setup({uiLanguage: 'vi', parse: {candidates: [local]}});
  try {
    await choose(view, 'Dán JSON hoặc URL');
    expect(view.frame()).toContain('Dán cấu hình MCP');
    await pasteAndSubmit(view, 'npx -y @example/docs');
    expect(view.frame()).toContain('Xem trước local-docs');
    expect(view.frame()).toContain('Tên: local-docs');
    await choose(view, 'Kiểm tra và xác nhận');
    expect(view.frame()).toContain('Xác nhận thiết lập');
    await choose(view, 'Lưu và kết nối sau');
    await view.flush();
    expect(view.frame()).toContain('Đã lưu local-docs.');
    expect(actions).toContainEqual({
      type: 'add',
      name: 'local-docs',
      config: expect.objectContaining({
        transport: 'stdio',
        command: 'npx',
        args: ['-y', '@example/docs'],
        enabled: false,
      }),
    });
  } finally {
    await view.unmount();
  }
});

test('empty MCP setup shows Smart Default actions, scans once without blocking, and stays usable at 40x15', async () => {
  let finish!: (result: McpManagementResult) => void;
  const pending = new Promise<McpManagementResult>(resolve => {
    finish = resolve;
  });
  const {view, actions} = await setup({
    width: 40,
    rows: 15,
    manage: async action => (action.type === 'import-scan' ? pending : undefined),
  });
  try {
    const frame = view.frame();
    expect(frame).toContain('Browse MCP');
    expect(frame).toContain('Paste JSON');
    expect(frame).toContain('Add local');
    await choose(view, 'Paste JSON');
    expect(view.frame()).toContain('Paste MCP setup');
    await view.press(ESC);
    expect(view.frame()).toContain('Search MCP servers…');
    finish({
      snapshot: empty,
      importSources: [sources[2]!, {...sources[0]!, candidates: [{...past, alreadyConfigured: true}]}],
    });
    await view.flush();
    expect(actions).toEqual([{type: 'import-scan'}]);
  } finally {
    await view.unmount();
  }
});

test('pasted URL flows through CandidateReview, masks secret header, sends secrets separately, and offers Connect', async () => {
  const {view, actions} = await setup({parse: {candidates: [remote]}});
  try {
    await choose(view, 'Paste JSON / URL');
    await pasteAndSubmit(view, 'https://api.example.test/mcp');
    expect(view.frame()).toContain('Connects to: https://api.example.test/mcp');
    expect(view.frame()).toContain('Name: github');
    expect(view.frame()).toContain('Authorization');
    expect(view.frame()).toContain('Required !');

    await choose(view, 'Authorization');
    const secret = 'Bearer fixture-secret';
    await view.press(secret);
    expect(view.frame()).toContain('••••');
    expect(view.frame()).not.toContain(secret);
    await view.press(ENTER);

    await choose(view, 'Review & confirm');
    expect(view.frame()).toContain("Add 'github'.");
    expect(view.frame()).toContain('your system keychain');
    expect(view.frame()).toContain('Add & Connect');
    expect(view.frame()).toContain('Save without connecting');
    expect(actions.map(action => action.type)).toEqual(['import-scan', 'parse']);

    await view.press(ENTER);
    await view.flush();
    expect(actions[2]).toEqual({
      type: 'add',
      name: 'github',
      config: {transport: 'http', url: 'https://api.example.test/mcp', headers: {Authorization: ''}, enabled: true},
      secrets: {Authorization: secret},
    });
  } finally {
    await view.unmount();
  }
});

test('pasted multiline JSON opens checklist review and disables already configured candidates', async () => {
  const {view, actions} = await setup({
    snapshot: {...empty, servers: [makeServer('existing')]},
    parse: {candidates: [remote, past, local]},
  });
  try {
    const value = JSON.stringify(
      {
        mcpServers: {
          github: {url: 'https://api.example.test/mcp'},
          existing: {command: 'npx'},
          'local-docs': {command: 'npx', args: ['-y', '@example/docs']},
        },
      },
      null,
      2,
    );
    // Paste directly on Installed screen!
    await view.mockInput.pasteBracketedText(value);
    await Bun.sleep(10);
    await view.flush();
    expect(actions[1]).toEqual({type: 'parse', text: value});
    expect(view.frame()).toContain('[✓] github');
    expect(view.frame()).toContain('[ ] existing');
    expect(view.frame()).toContain('Already added');
    expect(view.frame()).toContain('[✓] local-docs');
    expect(view.frame()).toContain('2 selected');
    await view.press(' ');
    expect(view.frame()).toContain('1 selected');
  } finally {
    await view.unmount();
  }
});

test('shell operators show parser guidance and Escape asks before discarding non-empty paste draft', async () => {
  const problem = 'Enter one command with literal arguments and no shell operators.';
  const {view, actions} = await setup({parse: {problems: [problem]}});
  try {
    await choose(view, 'Paste JSON / URL');
    await pasteAndSubmit(view, 'npx -y @example/docs; other-command');
    expect(view.frame()).toContain(problem);
    expect(actions.map(action => action.type)).toEqual(['import-scan', 'parse']);

    await view.press(ESC);
    expect(view.frame()).toContain('Discard pasted setup?');
    await view.press(ESC); // keep editing
    expect(view.frame()).toContain('1 line entered');

    await view.press(ESC);
    await view.press(RIGHT); // focus Discard draft
    await view.press(ENTER);
    expect(view.frame()).toContain('Search MCP servers…');
    expect(actions).toHaveLength(2);
  } finally {
    await view.unmount();
  }
});

test('import groups sources, requests missing secrets, and reports partial results cleanly', async () => {
  const {view, actions} = await setup({
    sources,
    manage: async action => {
      if (action.type === 'add' && action.name === local.name) {
        throw new McpManagementError('CONFLICT', 'That server is no longer available.');
      }
    },
  });
  try {
    expect(view.frame()).toContain('Import 2 servers');
    await choose(view, 'Import 2 servers');
    expect(view.frame()).toContain('CODEX · ~/.CODEX/CONFIG.TOML');
    expect(view.frame()).toContain('CLAUDE DESKTOP');
    expect(view.frame()).not.toContain('CLAUDE CODE');

    // Ctrl+A toggles all/none
    await view.press(CTRL_A);
    expect(view.frame()).toContain('0 selected');
    await view.press(CTRL_A);
    expect(view.frame()).toContain('2 selected');

    await view.press(ENTER);
    expect(view.frame()).toContain('API_KEY');
    expect(view.frame()).toContain('Required !');
    await choose(view, 'API_KEY');
    await view.press('fixture-search-secret');
    expect(view.frame()).toContain('••••');
    expect(view.frame()).not.toContain('fixture-search-secret');
    await view.press(ENTER);

    await choose(view, 'Review & confirm');
    expect(view.frame()).toContain('Import 2 servers. 2 run local commands when connected.');
    expect(view.frame()).toContain('1 secret goes to your system keychain.');
    expect(actions).toEqual([{type: 'import-scan'}]);

    await choose(view, 'Save without connecting');
    await view.flush();
    expect(view.frame()).toContain('Import results');
    expect(view.frame()).toContain('search');
    expect(view.frame()).toContain('Saved ✓');
    expect(view.frame()).toContain('local-docs');
    expect(view.frame()).toContain('Failed !');
    expect(actions[1]).toMatchObject({
      type: 'add',
      name: 'search',
      config: {env: {API_KEY: ''}, enabled: false},
      secrets: {API_KEY: 'fixture-search-secret'},
    });
    expect(actions[2]).toMatchObject({type: 'add', name: 'local-docs', config: {env: {MODE: ''}, enabled: false}});

    await view.press(ESC);
    expect(view.frame()).toContain('search');
    expect(view.frame()).toContain('Import (1)');
  } finally {
    await view.unmount();
  }
});

test('import source labels keep a 48-character path and shorten a 49-character path to last three segments', async () => {
  const pathAtLimit = '/opt/dev/custom-config-1234567/Codex/config.toml';
  const pathOverLimit = '/opt/dev/custom-config-1234567/Claude/config.json';
  const {view} = await setup({
    width: 110,
    sources: [
      {...sources[0]!, path: pathAtLimit, candidates: [{...local, alreadyConfigured: false}]},
      {...sources[1]!, path: pathOverLimit, candidates: [{...local, name: 'other', alreadyConfigured: false}]},
    ],
  });
  try {
    await view.press(CTRL_I);
    await view.flush();
    expect(view.frame()).toContain(pathAtLimit);
    expect(view.frame()).toContain('…/custom-config-1234567/Claude/config.json');
    expect(view.frame()).not.toContain(pathOverLimit);
  } finally {
    await view.unmount();
  }
});

test('EnvEditor hides secrets, displays plain config values, adds variables, and confirms keychain migration & removal', async () => {
  const before: McpManagerSnapshot = {
    ...empty,
    servers: [
      makeServer('sample', {
        enabled: true,
        connection: 'connected',
        transport: 'stdio',
        env: [
          {key: 'MODE', kind: 'plain', value: ''},
          {key: 'API_KEY', kind: 'missing'},
          {key: 'AUTH_TOKEN', kind: 'plain'},
          {key: 'SERVICE_TOKEN', kind: 'keyring'},
          {key: 'PROFILE', kind: 'host-env', value: '${PROFILE_ALIAS}'},
        ],
      }),
    ],
  };
  const {view, actions} = await setup({
    snapshot: before,
    manage: async action => {
      if (action.type === 'secure-env') {
        return {
          snapshot: {
            ...before,
            servers: [
              {
                ...before.servers[0]!,
                env: before.servers[0]!.env!.map(item =>
                  item.key === 'AUTH_TOKEN' ? {key: 'AUTH_TOKEN', kind: 'keyring' as const} : item,
                ),
              },
            ],
          },
        };
      }
      if (action.type === 'set-env') {
        const [k, v] = Object.entries(action.env)[0]!;
        const list = before.servers[0]!.env!.filter(item => item.key !== k);
        if (v !== null)
          list.push({key: k, kind: action.secrets ? 'keyring' : 'plain', ...(action.secrets ? {} : {value: v})});
        return {snapshot: {...before, servers: [{...before.servers[0]!, env: list}]}};
      }
    },
  });
  try {
    await view.press(ENTER); // Server Actions
    await choose(view, 'Configure Env / Secrets (5)');
    expect(view.frame()).toContain('MODE');
    expect(view.frame()).toContain('API_KEY');
    expect(view.frame()).toContain('Required !');
    expect(view.frame()).toContain('SERVICE_TOKEN');
    expect(view.frame()).toContain('Keychain');
    expect(view.frame()).toContain('PROFILE');

    // Edit API_KEY (masked)
    await choose(view, 'API_KEY');
    await choose(view, 'Edit value…');
    await view.press('fixture-key');
    expect(view.frame()).toContain('••••');
    expect(view.frame()).not.toContain('fixture-key');
    await view.press(ENTER);
    await view.flush();
    expect(actions[1]).toEqual({
      type: 'set-env',
      name: 'sample',
      env: {API_KEY: ''},
      secrets: {API_KEY: 'fixture-key'},
    });

    // Move secrets to keychain requires explicit confirmation
    await choose(view, 'Move secrets to keychain');
    expect(view.frame()).toContain('mcp.json keeps only references');
    await view.press(RIGHT); // Move to keychain button (default focus is Go back)
    await view.press(ENTER);
    await view.flush();
    expect(actions[2]).toEqual({type: 'secure-env', name: 'sample'});

    // Add ordinary variable via Ctrl+A and verify plain value is visible (not masked)
    await view.press(CTRL_A);
    await view.press('PORT');
    await view.press(ENTER);
    await view.press('8080');
    expect(view.frame()).toContain('8080▏');
    expect(view.frame()).not.toContain('••••');
    await view.press(ENTER);
    await view.flush();
    expect(actions[3]).toEqual({type: 'set-env', name: 'sample', env: {PORT: '8080'}});
  } finally {
    await view.unmount();
  }
});

test('duplicate pasted name is editable and preserves previewOriginName for opaque credentials', async () => {
  const candidate: McpImportCandidate = {
    ...local,
    name: 'existing',
    config: {transport: 'stdio', command: 'npx', env: {API_KEY: 'cosmew-import:fixture-preview-reference'}},
    secretKeys: ['API_KEY'],
  };
  const {view, actions} = await setup({
    snapshot: {...empty, servers: [makeServer('existing')]},
    parse: {candidates: [candidate]},
  });
  try {
    await view.mockInput.pasteBracketedText('npx widget');
    await Bun.sleep(10);
    await view.flush();
    expect(view.frame()).toContain('This name is already used');
    expect(view.frame()).toContain('saved in your system keychain');
    expect(view.frame()).not.toContain('cosmew-import:');

    await choose(view, 'Name: existing');
    await view.press(CTRL_U);
    await view.press('new-name');
    await view.press(ENTER);
    expect(view.frame()).toContain('Name: new-name');
    await choose(view, 'Review & confirm');
    await view.press(ENTER);
    await view.flush();
    expect(actions[2]).toEqual({
      type: 'add',
      name: 'new-name',
      previewOriginName: 'existing',
      config: {
        transport: 'stdio',
        command: 'npx',
        env: {API_KEY: 'cosmew-import:fixture-preview-reference'},
        enabled: true,
      },
    });
  } finally {
    await view.unmount();
  }
});

test('Escape cancels parse in PasteSetup and restores the pasted draft', async () => {
  let started = false;
  const {view, actions} = await setup({
    manage: async (action, signal) => {
      if (action.type !== 'parse') return;
      started = true;
      return new Promise((_resolve, reject) =>
        signal?.addEventListener('abort', () => reject(signal.reason), {once: true}),
      );
    },
  });
  try {
    await choose(view, 'Paste JSON / URL');
    await pasteAndSubmit(view, 'npx @example/docs');
    expect(started).toBe(true);
    expect(view.frame()).toContain('Reading setup');
    await view.press(ESC);
    await view.flush();
    expect(view.frame()).toContain('Preview cancelled');
    expect(view.frame()).toContain('1 line entered');
    expect(actions).toHaveLength(2);
  } finally {
    await view.unmount();
  }
});

test('PasteSetup keeps plain URLs and npx commands readable while masking secrets and tokens', async () => {
  const {maskPasteSnippetLine} = await import('../../../core/features/mcp-manager/setup');
  expect(maskPasteSnippetLine('https://developers.openai.com/mcp')).toEqual({
    text: 'https://developers.openai.com/mcp',
    masked: false,
  });
  const secretJson = maskPasteSnippetLine('{"Authorization": "Bearer secret-abc", "url": "https://api.test/mcp"}');
  expect(secretJson.masked).toBe(true);
  expect(secretJson.text).toContain('"Authorization": "•••"');
  expect(secretJson.text).not.toContain('secret-abc');

  const {view} = await setup({width: 90, rows: 24});
  try {
    await choose(view, 'Paste JSON / URL');
    await view.mockInput.pasteBracketedText('npx -y @example/peekaboo\nGITHUB_TOKEN=ghp_1234567890abcdefghij');
    await view.flush();
    const frame = view.frame();
    expect(frame).toContain('npx -y @example/peekaboo');
    expect(frame).toContain('GITHUB_TOKEN=•••');
    expect(frame).not.toContain('ghp_1234567890abcdefghij');
    expect(frame).toContain('secrets masked');
  } finally {
    await view.unmount();
  }
});

test('failed server ErrorDetails retry updates to missing env prompt and Ctrl+E opens Env editor directly', async () => {
  const failed = makeServer('local-docs', {enabled: true, connection: 'failed', diagnostic: 'command not found: npx'});
  const {view, actions} = await setup({
    width: 80,
    rows: 24,
    snapshot: {...empty, servers: [failed]},
    manage: async action =>
      action.type === 'reconnect'
        ? {
            snapshot: {
              ...empty,
              servers: [{...failed, diagnostic: 'Missing value for API_KEY', env: [{key: 'API_KEY', kind: 'missing'}]}],
            },
          }
        : undefined,
  });
  try {
    await view.press(ENTER); // Failed server -> OpenDialogErrorDetails
    expect(view.frame()).toContain('Program not found');
    expect(view.frame()).toContain('nodejs.org');
    await view.press(CTRL_R);
    await view.flush();
    expect(actions[1]).toEqual({type: 'reconnect', name: 'local-docs'});
    expect(view.frame()).toContain('Value for API_KEY');
    await view.press(ESC);
    await view.press(ESC);
    expect(view.frame()).toContain('Missing API key or setting');
    await view.press(CTRL_E);
    expect(view.frame()).toContain('Value for API_KEY');
  } finally {
    await view.unmount();
  }
});

for (const [width, rows] of [
  [40, 15],
  [80, 24],
  [120, 40],
] as const) {
  test(`empty state, paste preview, and import checklist fit cleanly in ${width}x${rows}`, async () => {
    const {view} = await setup({width, rows, parse: {candidates: [remote]}, sources});
    try {
      const emptyFrame = view.frame();
      expect(emptyFrame).toContain('Browse MCP');
      await choose(view, 'Paste JSON');
      await pasteAndSubmit(view, 'https://api.example.test/mcp');
      const previewFrame = view.frame();
      expect(previewFrame).toContain('Authorization');

      // Step back to Installed -> Import
      await view.press(ESC); // back to paste
      await view.press(ESC); // discard prompt
      await view.press(RIGHT);
      await view.press(ENTER);
      await choose(view, 'Import 2');
      const importFrame = view.frame();
      expect(importFrame).toContain('CODEX');

      for (const frame of [emptyFrame, previewFrame, importFrame]) {
        const lines = frame.split('\n');
        expect(lines.length).toBeLessThanOrEqual(rows);
        expect(lines.every(line => Bun.stringWidth(line) <= width)).toBe(true);
      }
    } finally {
      await view.unmount();
    }
  });
}

test('CandidateReview handles empty/problem-only import source (e.g. VS Code mcp.json) without crashing', async () => {
  const brokenSource: McpImportSource = {
    id: 'vscode',
    label: 'VS Code',
    path: '/Users/dev/Library/Application Support/Code/User/mcp.json',
    candidates: [],
    problems: ['Invalid JSON syntax in mcp.json'],
  };
  const {view} = await setup({width: 100, rows: 24, sources: [brokenSource]});
  try {
    await view.press('\x09'); // Installed -> Browse
    await view.press('\x09'); // Browse -> Import
    await view.flush();
    expect(view.frame()).toContain('VS Code');
    await view.press(ENTER); // Opens CandidateReview with 0 candidates + 1 problem
    await view.flush();
    expect(view.frame()).toContain('No importable MCP servers found');
    expect(view.frame()).toContain('Invalid JSON syntax in mcp.json');
    await view.press(ESC); // Cleanly returns to Import tab without throwing
    expect(view.frame()).toContain('VS Code');
  } finally {
    await view.unmount();
  }
});
