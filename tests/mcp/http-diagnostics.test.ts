import {expect, test} from 'bun:test';
import {McpHub} from '@cosmew/mcp';

for (const [path, diagnostic, state] of [
  ['/unauthorized', 'HTTP 401', 'needs-auth'],
  ['/forbidden', 'HTTP 403', 'failed'],
  ['/missing', 'HTTP 404', 'failed'],
  ['/tls', 'TLS certificate error', 'failed'],
] as const) {
  test(`HTTP startup reports ${diagnostic} without exposing response bodies or exception messages`, async () => {
    const hub = new McpHub([{name: 'fixture', transport: 'http', url: `https://example.test${path}`, headers: {}}], {
      redact: text => text,
      configPath: '/fixture/mcp.json',
      fetch: Object.assign(
        async () => {
          if (path === '/tls') throw Object.assign(new Error('fixture-private-detail'), {code: 'CERT_HAS_EXPIRED'});
          return new Response('fixture-private-detail', {status: Number(diagnostic.slice(5))});
        },
        {preconnect: () => {}},
      ),
    });
    try {
      const result = await hub.connect();
      expect(result.servers[0]).toMatchObject({state, error: diagnostic});
      expect(JSON.stringify(result)).not.toContain('fixture-private-detail');
    } finally {
      await hub.close();
    }
  });
}
