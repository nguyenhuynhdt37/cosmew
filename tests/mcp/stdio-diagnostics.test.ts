import {expect, test} from 'bun:test';
import {McpHub} from '@cosmew/mcp';

test('stdio failures distinguish a missing executable from a child exiting before initialize', async () => {
  const hub = new McpHub(
    [
      {name: 'missing', transport: 'stdio', command: '/nonexistent/cosmew-test-missing-mcp', args: [], env: {}},
      {
        name: 'exited',
        transport: 'stdio',
        command: process.execPath,
        args: ['-e', 'console.error(process.env.API_KEY); process.exit(27)'],
        env: {API_KEY: 'fixture-do-not-display'},
      },
    ],
    {redact: text => text, configPath: '/fixture/mcp.json', timeoutMs: 3000},
  );
  try {
    const snapshot = await hub.connect();
    expect(snapshot.servers.map(server => server.error)).toEqual([
      'command not found: cosmew-test-missing-mcp',
      'exited with code 27',
    ]);
    expect(JSON.stringify(snapshot)).not.toContain('fixture-do-not-display');
  } finally {
    await hub.close();
  }
});
