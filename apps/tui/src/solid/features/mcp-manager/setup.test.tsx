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
import {renderSolid, type SolidRender} from '../../testing/render-solid';
import {LiveDialog} from '../../ui';
import {McpManagerDialog} from '.';

const enter = '\r';
const up = '\x1b[A';
const down = '\x1b[B';
const esc = '\x1b';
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
    snapshot?: McpManagerSnapshot;
    parse?: {candidates?: McpImportCandidate[]; problems?: string[]};
    sources?: McpImportSource[];
    manage?: (action: McpManagementAction, signal?: AbortSignal) => Promise<McpManagementResult | undefined>;
  } = {},
) => {
  const width = options.width ?? 80,
    rows = options.rows ?? 24;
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
  const view = await renderSolid(
    () => (
      <LiveDialog rows={rows}>
        <McpManagerDialog />
      </LiveDialog>
    ),
    {
      client: fixture.client,
      width,
      rows,
    },
  );
  await view.flush();
  return {view, actions};
};
const choose = async (view: SolidRender, label: string) => {
  for (let i = 0; i < 20; i++) await view.press(up);
  for (let i = 0; i < 30; i++) {
    const row = view
      .frame()
      .split('\n')
      .find(line => line.trimStart().startsWith('❯'));
    if (row?.includes(label)) return view.press(enter);
    await view.press(down);
  }
  throw new Error(`Cannot select ${label} in\n${view.frame()}`);
};
const paste = async (view: SolidRender, value: string) => {
  await view.mockInput.pasteBracketedText(value);
  await view.flush();
  await view.press(enter);
  await view.flush();
};

test('empty MCP setup shows ordered actions, hides empty and duplicate imports, and scans once without blocking', async () => {
  let finish!: (result: McpManagementResult) => void;
  const pending = new Promise<McpManagementResult>(resolve => {
    finish = resolve;
  });
  const {view, actions} = await setup({
    width: 40,
    rows: 15,
    manage: async action => (action.type === 'import-scan' ? pending : undefined),
  });
  const frame = view.frame();
  expect(frame).toContain('Browse popular MCP tools…');
  expect(frame).toContain('Paste a link, command, or JSON…');
  expect(frame.indexOf('Browse popular')).toBeLessThan(frame.indexOf('Paste a link'));
  expect(frame.indexOf('Paste a link')).toBeLessThan(frame.indexOf('Set up URL or command manually…'));
  expect(frame).not.toContain('Import ');
  await choose(view, 'Paste a link, command, or JSON…');
  expect(view.frame()).toContain('Paste URL, command, or JSON');
  await view.press(esc);
  expect(view.frame()).toContain('MCP Studio');
  finish({
    snapshot: empty,
    importSources: [
      sources[2]!,
      {
        ...sources[0]!,
        candidates: [{...past, alreadyConfigured: true}],
      },
    ],
  });
  await view.flush();
  expect(view.frame()).not.toContain('Import ');
  expect(actions).toEqual([{type: 'import-scan'}]);
});

test('Enter confirms pasted URL setup, sends a secret separately, and offers Connect', async () => {
  const {view, actions} = await setup({parse: {candidates: [remote]}});
  await choose(view, 'Paste a link, command, or JSON…');
  await paste(view, 'https://api.example.test/mcp');
  expect(view.frame()).toContain('Connects to: https://api.example.test/mcp');
  expect(view.frame()).toContain('Name: github');
  expect(view.frame()).toContain('❯ Authorization: required');
  await view.press(enter);
  const secret = 'Bearer fixture-secret';
  await view.press(secret);
  expect(view.frame()).not.toContain(secret);
  expect(view.frame()).toContain('••••');
  await view.press(enter);
  await view.press(down);
  await view.press(enter);
  expect(view.frame()).toContain("Add 'github'.");
  expect(view.frame()).toContain('your system keychain');
  expect(view.frame()).toMatch(/❯ +Add & Connect[^\n]*\n +Save without connecting[^\n]*\n +Back to review/);
  expect(actions.map(action => action.type)).toEqual(['import-scan', 'parse']);
  await view.press(enter);
  expect(actions[2]).toEqual({
    type: 'add',
    name: 'github',
    config: {transport: 'http', url: 'https://api.example.test/mcp', headers: {Authorization: ''}, enabled: true},
    secrets: {Authorization: secret},
  });
});

test('pasted multiline JSON shows three checkboxes and disables previously configured candidates', async () => {
  const {view, actions} = await setup({
    snapshot: {...empty, servers: [makeServer('existing')]},
    parse: {candidates: [remote, past, local]},
  });
  await view.press('3');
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
  await paste(view, value);
  expect(actions[1]).toEqual({type: 'parse', text: value});
  expect(view.frame()).toContain('[✔] github');
  expect(view.frame()).toContain('[ ] existing');
  expect(view.frame()).toContain('already added');
  expect(view.frame()).toContain('[✔] local-docs');
  await view.press(down);
  await view.press(' ');
  expect(view.frame()).toContain('2 selected');
});

test('shell operators show parser guidance and Escape asks before discarding the paste', async () => {
  const problem = 'Enter one command with literal arguments and no shell operators.';
  const {view, actions} = await setup({parse: {problems: [problem]}});
  await choose(view, 'Paste a link, command, or JSON…');
  await paste(view, 'npx -y @example/docs; other-command');
  expect(view.frame()).toContain(problem);
  expect(actions.map(action => action.type)).toEqual(['import-scan', 'parse']);
  await view.press(esc);
  expect(view.frame()).toContain('Discard pasted setup?');
  await view.press(esc);
  expect(view.frame()).toContain('1 line entered');
  await view.press(esc);
  await view.press(down);
  await view.press(enter);
  expect(view.frame()).toContain('MCP Studio');
  expect(actions).toHaveLength(2);
});

test('import groups sources, requests missing values, and retains successful saves after Enter confirms', async () => {
  const {view, actions} = await setup({
    sources,
    manage: async action => {
      if (action.type === 'add' && action.name === local.name)
        throw new McpManagementError('CONFLICT', 'That server is no longer available.');
    },
  });
  expect(view.frame()).toContain('Import 2 tools from other apps…');
  await choose(view, 'Import 2 tools from other apps…');
  expect(view.frame()).toContain('Codex · ~/.codex/config.toml');
  expect(view.frame()).toContain('Claude Desktop ·');
  expect(view.frame()).not.toContain('Claude Code');
  await view.press(down);
  await view.press(' ');
  expect(view.frame()).toContain('[ ] existing');
  await view.press('a');
  expect(view.frame()).toContain('0 selected');
  await view.press('a');
  await view.press(enter);
  expect(view.frame()).toContain('❯ API_KEY: required');
  await view.press(enter);
  await view.press('fixture-search-secret');
  expect(view.frame()).toContain('••••');
  expect(view.frame()).not.toContain('fixture-search-secret');
  await view.press(enter);
  await view.press(down);
  await view.press(enter);
  expect(view.frame()).toContain('Import 2 servers. 2 run local commands when connected. 1 secret goes');
  expect(view.frame()).toMatch(/❯ +Import & Connect[^\n]*\n +Save without connecting[^\n]*\n +Back to review/);
  expect(actions).toEqual([{type: 'import-scan'}]);
  await view.press(down);
  await view.press(enter);
  expect(view.frame()).toContain('✔ search · saved (off)');
  expect(view.frame()).toContain('✘ local-docs · That server is no longer available.');
  expect(actions[1]).toMatchObject({
    type: 'add',
    name: 'search',
    config: {env: {API_KEY: ''}, enabled: false},
    secrets: {API_KEY: 'fixture-search-secret'},
  });
  expect(actions[2]).toMatchObject({type: 'add', name: 'local-docs', config: {env: {MODE: ''}, enabled: false}});
  await view.press(esc);
  expect(view.frame()).toContain('1 ready to connect');
  expect(view.frame()).toContain('search');
  expect(view.frame()).not.toContain('1 disabled');
  expect(view.frame()).toContain('Import (1)');
});

for (const [candidate, summary] of [
  [local, '1 runs a local command when connected.'],
  [
    {...remote, config: {transport: 'http', url: 'https://api.example.test/mcp'}, needsValue: [], secretKeys: []},
    'Nothing runs on your computer.',
  ],
] satisfies [McpImportCandidate, string][]) {
  test(`import confirmation describes what runs for a single ${candidate.config.transport} server`, async () => {
    const {view, actions} = await setup({
      sources: [{...sources[0]!, candidates: [{...candidate, alreadyConfigured: false}]}],
    });
    try {
      await choose(view, 'Import 1 tool');
      await view.press(enter);
      expect(view.frame()).toContain(`Import 1 server. ${summary}`);
      expect(actions).toEqual([{type: 'import-scan'}]);
    } finally {
      await view.unmount();
    }
  });
}

test('import source labels keep a 48-character path and shorten a 49-character absolute path to its last three segments', async () => {
  const pathAtLimit = '/opt/dev/custom-config-1234567/Codex/config.toml';
  const pathOverLimit = '/opt/dev/custom-config-1234567/Claude/config.json';
  const {view} = await setup({
    sources: [
      {...sources[0]!, path: pathAtLimit, candidates: [{...local, alreadyConfigured: false}]},
      {...sources[1]!, path: pathOverLimit, candidates: [{...local, name: 'other', alreadyConfigured: false}]},
    ],
  });
  try {
    await view.press('4');
    expect(view.frame()).toContain(`Codex · ${pathAtLimit}`);
    expect(view.frame()).toContain('Claude Desktop · …/custom-config-1234567/Claude/config.json');
    expect(view.frame()).not.toContain(pathOverLimit);
  } finally {
    await view.unmount();
  }
});

const configured = {
  ...empty,
  servers: [
    makeServer('sample', {
      enabled: true,
      connection: 'failed',
      diagnostic: 'Missing value for API_KEY',
      env: [
        {key: 'MODE', kind: 'plain', value: ''},
        {key: 'API_KEY', kind: 'missing'},
        {key: 'AUTH_TOKEN', kind: 'plain'},
        {key: 'SERVICE_TOKEN', kind: 'keyring'},
        {key: 'PROFILE', kind: 'host-env', value: '${PROFILE_ALIAS}'},
      ],
      toolCount: 1,
      tools: [{name: 'tool', description: 'description'}],
    }),
  ],
};

test('env editor marks empty values correctly, hides secrets, and saves only the edited key', async () => {
  const {view, actions} = await setup({snapshot: configured});
  await choose(view, 'sample');
  expect(view.frame()).toContain('Tools: 1 available (~4 tokens)');
  expect(view.frame()).toContain('API_KEY is required');
  await choose(view, 'API keys & settings (5)');
  expect(view.frame()).toContain('MODE · «empty»');
  expect(view.frame()).toContain('API_KEY · missing');
  expect(view.frame()).toContain('AUTH_TOKEN · •••');
  expect(view.frame()).toContain('SERVICE_TOKEN · keychain');
  expect(view.frame()).toContain('PROFILE · from your shell: $PROFILE_ALIAS');
  await choose(view, 'API_KEY');
  await view.press(enter);
  await view.press('fixture-key');
  expect(view.frame()).toContain('••••');
  expect(view.frame()).not.toContain('fixture-key');
  await view.press(enter);
  expect(actions[1]).toEqual({type: 'set-env', name: 'sample', env: {API_KEY: ''}, secrets: {API_KEY: 'fixture-key'}});
});

test('headers support the same editor and moving plaintext secrets to the keychain is explicit', async () => {
  const before: McpManagerSnapshot = {
    ...empty,
    servers: [
      makeServer('sample', {
        transport: 'http',
        headers: [{key: 'Authorization', kind: 'plain'}],
      }),
    ],
  };
  const after: McpManagerSnapshot = {
    ...empty,
    servers: [
      makeServer('sample', {
        transport: 'http',
        headers: [{key: 'Authorization', kind: 'keyring'}],
      }),
    ],
  };
  const {view, actions} = await setup({
    snapshot: before,
    manage: async action => (action.type === 'secure-env' ? {snapshot: after} : undefined),
  });
  await choose(view, 'sample');
  await choose(view, 'API keys & headers (1)');
  await choose(view, 'Move secrets to keychain');
  expect(view.frame()).toContain('mcp.json keeps only references');
  expect(actions).toHaveLength(1);
  await view.press(down);
  await view.press(enter);
  expect(actions[1]).toEqual({type: 'secure-env', name: 'sample'});
  expect(view.frame()).toContain('Authorization · keychain');
  expect(view.frame()).not.toContain('Move secrets to keychain');
  await view.press(enter);
  await view.press(enter);
  await view.press('Bearer replacement-fixture');
  await view.press(enter);
  expect(actions[2]).toEqual({
    type: 'set-headers',
    name: 'sample',
    headers: {Authorization: ''},
    secrets: {Authorization: 'Bearer replacement-fixture'},
  });
});

test('Escape returns from confirmation with edits intact and asks before discarding typed changes', async () => {
  const {view, actions} = await setup({parse: {candidates: [local]}});
  await view.press('3');
  await paste(view, 'npx -y @example/docs');
  await view.press(enter);
  await view.press('\x15');
  await view.press('renamed');
  await view.press(esc);
  expect(view.frame()).toContain('Discard these changes?');
  await view.press(esc);
  expect(view.frame()).toContain('renamed');
  await view.press(enter);
  await choose(view, 'Review and confirm');
  expect(view.frame()).toContain("Add 'renamed'.");
  await view.press(down);
  await view.press(down);
  expect(view.frame()).toContain('❯ Back to review');
  await view.press(enter);
  expect(view.frame()).toContain('Name: renamed');
  await choose(view, 'Review and confirm');
  await view.press(esc);
  expect(view.frame()).toContain('Name: renamed');
  expect(actions).toHaveLength(2);
});

test('a duplicate pasted name is editable and preserves an opaque credential via previewOriginName', async () => {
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
  await view.press('3');
  await paste(view, 'npx widget');
  expect(view.frame()).toContain('This name is already used');
  expect(view.frame()).toContain('••• · saved in your system keychain');
  expect(view.frame()).not.toContain('cosmew-import:');
  await view.press(enter);
  await view.press('\x15');
  await view.press('new-name');
  await view.press(enter);
  expect(view.frame()).toContain('••• · saved in your system keychain');
  expect(view.frame()).not.toContain('Enter the secret again');
  await choose(view, 'Review and confirm');
  expect(view.frame()).toContain("Add 'new-name'.");
  await view.press(enter);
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
});

test('Escape cancels parse and restores the pasted draft after the host settles', async () => {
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
  await view.press('3');
  await paste(view, 'npx @example/docs');
  expect(started).toBe(true);
  expect(view.frame()).toContain('Reading setup');
  await view.press(esc);
  expect(view.frame()).toContain('Preview cancelled');
  expect(view.frame()).toContain('1 line entered');
  expect(actions).toHaveLength(2);
});

test('diagnostic shortcuts retry a local command and focus the missing value editor', async () => {
  const failed = makeServer('local-docs', {enabled: true, connection: 'failed', diagnostic: 'command not found: npx'});
  const {view, actions} = await setup({
    width: 40,
    rows: 15,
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
  const tooltip = view.frame();
  expect(tooltip).toContain('Program not found');
  expect(tooltip).toContain('nodejs.org');
  expect(tooltip).toContain('Esc close');
  await view.press('r');
  expect(actions[1]).toEqual({type: 'reconnect', name: 'local-docs'});
  expect(view.frame()).toContain('Value for API_KEY');
  expect(view.frame()).toContain('Enter save · Esc back');
  await view.press(esc);
  await view.press(esc);
  expect(view.frame()).toContain('API_KEY is required');
  await view.press('e');
  expect(view.frame()).toContain('Value for API_KEY');
  expect(view.frame()).toContain('Enter save · Esc back');
});

test('env editor adds an empty ordinary value and asks before removing it', async () => {
  const server = makeServer('sample', {env: []});
  const {view, actions} = await setup({
    snapshot: {...empty, servers: [server]},
    manage: async action => {
      if (action.type === 'set-env')
        return {
          snapshot: {
            ...empty,
            servers: [{...server, env: action.env.MODE === null ? [] : [{key: 'MODE', kind: 'plain', value: ''}]}],
          },
        };
    },
  });
  await choose(view, 'sample');
  await choose(view, 'API keys & settings');
  await view.press(enter);
  await view.press('MODE');
  await view.press(enter);
  await view.press(enter);
  expect(actions[1]).toEqual({type: 'set-env', name: 'sample', env: {MODE: ''}});
  expect(view.frame()).toContain('MODE · «empty»');
  await view.press(enter);
  await view.press(down);
  await view.press(enter);
  expect(view.frame()).toContain('Remove MODE?');
  expect(actions).toHaveLength(2);
  await view.press(down);
  await view.press(enter);
  expect(actions[2]).toEqual({type: 'set-env', name: 'sample', env: {MODE: null}});
});

for (const [width, rows] of [
  [40, 15],
  [80, 24],
  [120, 40],
] as const) {
  test(`MCP empty state, paste preview and import list fit ${width}x${rows}`, async () => {
    const {view} = await setup({width, rows, parse: {candidates: [remote]}, sources});
    const emptyFrame = view.frame();
    expect(emptyFrame).toContain('Set up URL or command manually…');
    await choose(view, 'Paste a link, command, or JSON…');
    await paste(view, 'https://api.example.test/mcp');
    const preview = view.frame();
    expect(preview).toContain('Authorization: required');
    expect(preview).toContain('Review and confirm');
    await view.press(esc);
    await view.press(esc);
    await view.press(down);
    await view.press(enter);
    await choose(view, 'Import 2 tools');
    const imports = view.frame();
    expect(imports).toContain('Codex · ~/.codex/config.toml');
    expect(imports).toContain('already added');
    for (const [name, frame] of [
      ['empty', emptyFrame],
      ['paste preview', preview],
      ['import list', imports],
    ] as const) {
      expect(frame).toContain('Esc ');
      const lines = frame.split('\n');
      expect(lines.length).toBeLessThanOrEqual(rows);
      expect(lines.every(line => Bun.stringWidth(line) <= width)).toBe(true);
      expect(frame).toMatchSnapshot(name);
    }
  });
}

test('PasteSetup keeps plain URLs and npx commands readable while masking secret keys, tokens, and auth headers', async () => {
  const {maskPasteSnippetLine} = await import('../../../core/features/mcp-manager/setup');
  expect(maskPasteSnippetLine('https://developers.openai.com/mcp')).toEqual({
    text: 'https://developers.openai.com/mcp',
    masked: false,
  });
  expect(maskPasteSnippetLine('npx -y @example/peekaboo --port 3000')).toEqual({
    text: 'npx -y @example/peekaboo --port 3000',
    masked: false,
  });
  const secretJson = maskPasteSnippetLine('{"Authorization": "Bearer secret-abc", "url": "https://api.test/mcp"}');
  expect(secretJson.masked).toBe(true);
  expect(secretJson.text).toContain('"url": "https://api.test/mcp"');
  expect(secretJson.text).toContain('"Authorization": "•••"');
  expect(secretJson.text).not.toContain('secret-abc');

  const {view} = await setup({width: 90, rows: 24});
  try {
    await view.press('3');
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

test('Save without connecting stores server disabled and exposes Connect now', async () => {
  const readyLocal: McpImportCandidate = {...local, needsValue: []};
  const {view, actions} = await setup({width: 100, rows: 24, parse: {candidates: [readyLocal]}});
  try {
    await view.press('3');
    await paste(view, 'npx -y @example/docs');
    await choose(view, 'Review and confirm');
    expect(view.frame()).toContain('❯ Add & Connect');
    expect(view.frame()).toContain('Save without connecting');
    await view.press(down);
    await view.press(enter);
    expect(actions.find(action => action.type === 'add')).toEqual({
      type: 'add',
      name: 'local-docs',
      config: {transport: 'stdio', command: 'npx', args: ['-y', '@example/docs'], env: {MODE: ''}, enabled: false},
    });
    expect(view.frame()).toContain('Saved local-docs.');
    expect(view.frame()).toContain('Connect now');
    await view.press(enter);
    expect(actions.at(-1)).toEqual({type: 'enable', name: 'local-docs'});
  } finally {
    await view.unmount();
  }
});
