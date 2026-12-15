import {afterEach, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {discoverMcpImports} from '../../apps/cli/src/mcp/import';
import {parseMcpCli} from '../../apps/cli/src/cli/commands/mcp-cli';

const directories: string[] = [];
afterEach(() => {
  for (const path of directories.splice(0)) rmSync(path, {recursive: true, force: true});
});

function fixture() {
  const home = mkdtempSync(join(process.env.HOME!, 'mcp-import-'));
  directories.push(home);
  const write = (path: string, content: string | object) => {
    const file = join(home, path);
    mkdirSync(dirname(file), {recursive: true});
    writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
    return file;
  };
  return {home, write};
}

test('discovers user files only, respects CODEX_HOME, and matches by name, argv, or URL', () => {
  const {home, write} = fixture();
  const project = join(home, 'project');
  write('project/.mcp.json', {mcpServers: {projectOnly: {command: 'node'}}});
  write('project/.cursor/mcp.json', {mcpServers: {projectCursor: {command: 'node'}}});
  write('.claude.json', {
    mcpServers: {sameName: {command: 'bun'}, sameArgv: {command: 'bun', args: ['stdio.ts']}},
    projects: {[project]: {mcpServers: {scoped: {command: 'bun'}}}},
  });
  write('Library/Application Support/Claude/claude_desktop_config.json', {
    mcpServers: {sameUrl: {url: 'https://example.test/mcp'}},
  });
  write('.cursor/mcp.json', {mcpServers: {cursor: {command: 'uvx', args: ['docs']}}});
  write('codex-alt/config.toml', '[mcp_servers.codex]\ncommand = "codex-tool"');
  write('.codex/config.toml', '[mcp_servers.wrong]\ncommand = "ignored"');
  write('Library/Application Support/Code/User/mcp.json', {servers: {code: {command: 'bun'}}});
  write('Library/Application Support/Code/User/settings.json', {
    mcp: {servers: {codeSettings: {command: 'node'}}},
  });
  write('.gemini/settings.json', {mcpServers: {gemini: {command: 'local-tool'}}});
  write('.config/opencode/opencode.jsonc', '{"mcp":{"opencode":{"type":"local","command":["uvx","pkg"],},},}');

  const scan = discoverMcpImports(
    [
      {name: 'sameName', transport: 'stdio', command: 'other', args: [], env: {}},
      {name: 'existingLocal', transport: 'stdio', command: 'bun', args: ['stdio.ts'], env: {}},
      {name: 'existingRemote', transport: 'http', url: 'https://example.test/mcp', headers: {}},
    ],
    project,
    {home, platform: 'darwin', environment: {CODEX_HOME: join(home, 'codex-alt')}},
  );
  expect(scan.find(source => source.id === 'codex')?.path).toBe('~/codex-alt/config.toml');
  const all = scan.flatMap(source => source.candidates);
  expect(all.map(candidate => candidate.name)).toEqual([
    'sameName',
    'sameArgv',
    'sameUrl',
    'cursor',
    'codex',
    'code',
    'codeSettings',
    'gemini',
    'opencode',
  ]);
  expect(all.filter(candidate => candidate.alreadyConfigured).map(candidate => candidate.name)).toEqual([
    'sameName',
    'sameArgv',
    'sameUrl',
  ]);
});

test('refuses symbolic links, workspace paths including linked parents, and oversized files', () => {
  const {home, write} = fixture();
  const workspace = join(home, 'project');
  const file = write('project/original.json', {mcpServers: {hidden: {command: 'node'}}});
  symlinkSync(file, join(home, '.claude.json'));
  write('.gemini/settings.json', ' '.repeat(1024 * 1024 + 1));
  write('project/config.toml', '[mcp_servers.hidden]\ncommand = "node"');
  symlinkSync(workspace, join(home, '.cursor'));
  write('project/mcp.json', {mcpServers: {alsoHidden: {command: 'node'}}});
  const sources = discoverMcpImports([], workspace, {home, environment: {CODEX_HOME: workspace}});
  expect(sources.flatMap(source => source.candidates)).toEqual([]);
  const problem = (id: string) => sources.find(source => source.id === id)!.problems.join(' ');
  expect(problem('claude-code')).toContain('symbolic link');
  expect(problem('gemini')).toContain('1024 KiB');
  expect(problem('cursor')).toContain('inside the workspace');
  expect(problem('codex')).toContain('inside the workspace');
});

test('discovery still reads user configuration between the snippet and file size limits', () => {
  const {home, write} = fixture();
  write('.claude.json', {history: 'a'.repeat(70 * 1024), mcpServers: {allowed: {command: 'node'}}});
  const source = discoverMcpImports([], resolve('.'), {home, environment: {}})[0];
  expect(source?.candidates.map(candidate => candidate.name)).toEqual(['allowed']);
});

test('new MCP CLI commands validate selectors, stdin mode and env operations', () => {
  expect(parseMcpCli(['import', '--from', 'codex', '--all', '--yes', '--json'])).toMatchObject({
    command: 'import',
    values: {from: 'codex', all: true, yes: true, json: true},
  });
  expect(parseMcpCli(['add', '--from-stdin'])).toMatchObject({command: 'add', values: {'from-stdin': true}});
  expect(parseMcpCli(['env', 'docs'])).toMatchObject({command: 'env', name: 'docs'});
  expect(parseMcpCli(['env', 'docs', 'MODE=debug=1']).action).toEqual({
    type: 'set-env',
    name: 'docs',
    env: {MODE: 'debug=1'},
  });
  expect(parseMcpCli(['env', 'docs', 'MODE=']).action).toEqual({type: 'set-env', name: 'docs', env: {MODE: null}});
  expect(parseMcpCli(['env', 'docs', 'API_KEY', '--secret'])).toMatchObject({
    command: 'env',
    envKey: 'API_KEY',
    values: {secret: true},
  });
  for (const args of [
    ['import', '--from', 'unknown'],
    ['import', 'extra'],
    ['import', '--secret'],
    ['add', 'pasted-argv', '--from-stdin'],
    ['add', '--from-stdin', '--url', 'https://example.test'],
    ['env', 'docs', 'KEY'],
    ['env', 'docs', 'KEY=in-argv', '--secret'],
    ['env', 'docs', 'BAD.KEY=invalid'],
  ])
    expect(() => parseMcpCli(args)).toThrow();
});

test('headless CLI previews without changing MCP settings and saves after explicit --yes', async () => {
  const {home, write} = fixture();
  write('.claude.json', {mcpServers: {fixture: {command: 'node', args: ['server.js'], enabled: false}}});
  const state = join(home, 'state');
  async function run(args: string[], stdin?: string) {
    const child = Bun.spawn([process.execPath, '--config=/dev/null', 'apps/cli/src/index.ts', 'mcp', ...args], {
      stdin: stdin === undefined ? 'ignore' : new Blob([stdin]),
      stdout: 'pipe',
      stderr: 'pipe',
      env: {...process.env, HOME: home, COSMEW_HOME: state, CODEX_HOME: join(home, '.codex')},
    });
    const [code, out, err] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(err).not.toContain('Error:');
    expect(code).toBe(0);
    return JSON.parse(out);
  }
  const preview = await run(['import', '--from', 'claude-code', '--json']);
  expect(preview).toMatchObject({
    preview: [{name: 'fixture', source: 'Claude Code', runs: 'node "server.js"'}],
    imported: [],
  });
  expect(await Bun.file(join(state, 'mcp.json')).exists()).toBe(false);
  const confirmed = await run(['import', '--from', 'claude-code', '--all', '--yes', '--json']);
  expect(confirmed.imported).toEqual(['fixture']);
  const snippet = JSON.stringify({mcpServers: {pasted: {command: 'bun', enabled: false}}});
  expect((await run(['add', '--from-stdin', '--json'], snippet)).imported).toEqual([]);
  expect((await run(['add', '--from-stdin', '--json', '--yes'], snippet)).imported).toEqual(['pasted']);
});
