import {describe, expect, test} from 'bun:test';
import {suggestedServerName} from '@cosmew/sdk';
import {parseMcpSnippet} from '@cosmew/mcp';

describe('MCP snippet parser', () => {
  test.each([
    ['https://mcp.example.test/v1', 'mcp-example-test', {transport: 'http', url: 'https://mcp.example.test/v1'}],
    [
      'npx -y @modelcontextprotocol/server-github',
      'github',
      {command: 'npx', args: ['-y', '@modelcontextprotocol/server-github']},
    ],
    ['npx -y @playwright/mcp', 'playwright', {command: 'npx'}],
    ['uvx pkg', 'pkg', {command: 'uvx', args: ['pkg']}],
    ['docker run -i --rm -e KEY img', 'docker', {command: 'docker', args: ['run', '-i', '--rm', '-e', 'KEY', 'img']}],
    ['node path/server.js', 'node', {command: 'node', args: ['path/server.js']}],
    [
      `FLAG='value with spaces' "/path to/node" 'a;b | $(literal)' a\\ b ""`,
      'node',
      {command: '/path to/node', args: ['a;b | $(literal)', 'a b', ''], env: {FLAG: 'value with spaces'}},
    ],
    [
      'claude mcp add --transport stdio -s user -e KEY=xxx --env MODE=test claude-server -- npx -y pkg',
      'claude-server',
      {command: 'npx', args: ['-y', 'pkg'], env: {KEY: 'xxx', MODE: 'test'}},
    ],
    [
      'claude mcp add --transport http remote --header "Accept: application/json" https://example.test/mcp',
      'remote',
      {transport: 'http', headers: {Accept: 'application/json'}, url: 'https://example.test/mcp'},
    ],
    ['codex mcp add codex-server --env MODE=debug -- uvx pkg', 'codex-server', {command: 'uvx', env: {MODE: 'debug'}}],
    ['cosmew mcp add cosmew-server -- bun run mcp', 'cosmew-server', {command: 'bun', args: ['run', 'mcp']}],
    ['cosmew mcp add cosmew-remote --url https://example.test/mcp', 'cosmew-remote', {transport: 'http'}],
    ['gemini mcp add gemini-server npx -y pkg', 'gemini-server', {command: 'npx', args: ['-y', 'pkg']}],
    ['"named": {"command": "node", "args": ["script.js"]}', 'named', {command: 'node', args: ['script.js']}],
    ['{"url": "https://docs.example.test/mcp"}', 'docs-example-test', {transport: 'http'}],
    ['{"command": "npx", "args": ["-y", "@playwright/mcp"]}', 'playwright', {command: 'npx'}],
  ] as const)('parses %s', (input, name, config) => {
    const result = parseMcpSnippet(input);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({name, config});
  });

  test('JSONC accepts comments and trailing commas without touching strings', () => {
    const result = parseMcpSnippet(`// comment before object
    {
      "mcpServers": {
        "desktop": { "command": "node", "args": ["//literal", "/*literal*/",], },
        /* nested description */ "cursor": {"httpUrl":"https://cursor.example/mcp",},
        "gemini": {"serverUrl":"https://gemini.example/mcp"},
      },
    }`);
    expect(result.problems).toEqual([]);
    expect(result.candidates.map(item => item.name)).toEqual(['desktop', 'cursor', 'gemini']);
    expect(result.candidates[0]?.config).toMatchObject({args: ['//literal', '/*literal*/']});
    expect(result.candidates[2]?.config).toMatchObject({url: 'https://gemini.example/mcp'});
    expect(parseMcpSnippet('{/* unterminated').candidates).toEqual([]);
  });

  test('recognizes VS Code placeholders and reports Streamable HTTP fallback for legacy SSE', () => {
    const result = parseMcpSnippet(
      JSON.stringify({
        servers: {
          local: {type: 'stdio', command: 'node', env: {API_KEY: '${input:secret}', MODE: 'production'}},
          remote: {type: 'sse', url: 'https://example.test/mcp', headers: {Authorization: 'Bearer ${input:token}'}},
        },
      }),
    );
    expect(result.candidates).toMatchObject([
      {name: 'local', needsValue: ['API_KEY'], secretKeys: ['API_KEY']},
      {name: 'remote', needsValue: ['Authorization'], secretKeys: ['Authorization'], config: {transport: 'http'}},
    ]);
    expect(result.problems.join('\n')).toContain('SSE endpoint; will try Streamable HTTP');
  });

  test('supports both OpenCode transports inside a full configuration', () => {
    const result = parseMcpSnippet(
      JSON.stringify({
        model: 'example/a',
        mcp: {
          local: {type: 'local', command: ['uvx', 'pkg'], environment: {READY: 'yes'}, enabled: false},
          remote: {type: 'remote', url: 'https://example.test/mcp', headers: {'X-Client': 'sample'}},
        },
      }),
    );
    expect(result.candidates).toMatchObject([
      {config: {transport: 'stdio', command: 'uvx', args: ['pkg'], env: {READY: 'yes'}, enabled: false}},
      {config: {transport: 'http', headers: {'X-Client': 'sample'}}},
    ]);
  });

  test('supports Codex inline and nested TOML env, disabled state and bearer references', () => {
    const result = parseMcpSnippet(`
model = "sample"
[mcp_servers.inline]
command = "npx"
args = ["-y", "pkg"]
env = {MODE = "test"}
enabled = false
[mcp_servers.nested]
command = "uvx"
[mcp_servers.nested.env]
API_KEY = "<YOUR_KEY>"
[mcp_servers.remote]
url = "https://example.test/mcp"
bearer_token_env_var = "MY_TOKEN"
`);
    expect(result.problems).toHaveLength(1);
    expect(result.candidates).toMatchObject([
      {name: 'inline', config: {env: {MODE: 'test'}, enabled: false}},
      {name: 'nested', needsValue: ['API_KEY']},
      {name: 'remote', needsValue: [], config: {headers: {Authorization: 'Bearer ${MY_TOKEN}'}}},
    ]);
  });

  test('flags empty, documented placeholders, token shapes and credential-like keys', () => {
    const result = parseMcpSnippet(
      JSON.stringify({
        command: 'bun',
        env: {
          API_KEY: 'YOUR_API_KEY',
          SECOND: 'your-token-here',
          THIRD: '<YOUR_KEY>',
          FOURTH: 'xxx',
          EMPTY: '',
          SECRET: 'synthetic',
          G: 'ghp_fixtureValue',
          S: 'sk-fixtureValue',
          SLACK: 'xoxb-fixtureValue',
          HEX: 'ab12'.repeat(8),
          BASE64: 'Zml4dHVyZS1sb25nLXNhbXBsZS1kYXRhYmFzZTY0',
          NORMAL: 'plain',
        },
      }),
    );
    // EMPTY is not credential-named: an empty value is a deliberate setting, not a missing one.
    expect(result.candidates[0]?.needsValue).toEqual(['API_KEY', 'SECOND', 'THIRD', 'FOURTH']);
    expect(result.candidates[0]?.secretKeys).toEqual(['API_KEY', 'SECRET', 'G', 'S', 'SLACK', 'HEX', 'BASE64']);
  });

  test.each(['|', ';', '&', '>', '<', '$(cmd)', '(', ')', '`cmd`', '\n', '\r\n'])(
    'rejects unquoted shell syntax %j',
    operator => {
      const {candidates, problems} = parseMcpSnippet(`npx pkg ${operator} node server.js`);
      expect(candidates).toEqual([]);
      expect(problems).toHaveLength(1);
    },
  );

  test('rejects broken quoting and invalid names without repeating the supplied text', () => {
    expect(parseMcpSnippet('npx "bad').candidates).toEqual([]);
    for (const name of ['dots.not.allowed', 'x'.repeat(33), 'a__b', 'constructor']) {
      const result = parseMcpSnippet(JSON.stringify({mcpServers: {[name]: {command: 'node'}}}));
      expect(result.candidates).toEqual([]);
      expect(result.problems).toHaveLength(1);
    }
  });

  test('bounds UTF-8 bytes and candidates and shares names with the SDK', () => {
    expect(parseMcpSnippet('é'.repeat(32 * 1024 + 1)).problems[0]).toContain('64 KiB');
    const servers = Object.fromEntries(Array.from({length: 33}, (_, i) => [`s${i}`, {command: 'node'}]));
    const parsed = parseMcpSnippet(JSON.stringify({mcpServers: servers}));
    expect(parsed.candidates).toHaveLength(32);
    expect(parsed.problems[0]).toContain('32');
    expect(suggestedServerName('https://example.test/mcp', ['example-test'])).toBe('example-test-2');
  });
});
