import {expect, test} from 'bun:test';
import type {McpManagedServer} from '@cosmew/sdk';
import {describeMcpProblem} from './diagnose';

const local: McpManagedServer = {
  name: 'docs',
  transport: 'stdio',
  source: 'manual',
  enabled: true,
  connection: 'failed',
  auth: {state: 'not-required'},
  installation: {state: 'unmanaged'},
  toolCount: 0,
  tools: [],
};

for (const [diagnostic, transport, title, explanation, fixAction] of [
  ['command not found: npx', 'stdio', 'Program not found', 'nodejs.org', 'retry'],
  ['command not found: uvx', 'stdio', 'Program not found', 'docs.astral.sh/uv', 'retry'],
  ['command not found: uv', 'stdio', 'Program not found', 'docs.astral.sh/uv', 'retry'],
  ['command not found: docker', 'stdio', 'Program not found', 'Docker Desktop', 'retry'],
  ['command not found: widget', 'stdio', 'Program not found', "can't find 'widget'", 'retry'],
  ['Missing value for API_KEY', 'stdio', 'Missing API key or setting', 'API_KEY is required', 'values'],
  ['authentication required', 'http', 'Sign-in needed', 'Sign in', 'sign-in'],
  ['HTTP 401', 'http', 'Sign-in expired or rejected (401)', 'Sign in again', 'sign-in'],
  ['HTTP 403', 'http', 'Access denied (403)', 'lacks permission', 'sign-in'],
  ['HTTP 404', 'http', 'Web address not found (404)', 'service URL matches', 'endpoint'],
  ['timed out', 'http', 'Connection timed out', 'took too long', 'retry'],
  ['TLS certificate expired', 'http', 'Secure connection failed', 'HTTPS certificate', 'retry'],
  ['exited with code 27', 'stdio', 'Server stopped', 'exited with code 27', 'retry'],
  ['connection closed', 'stdio', 'Server stopped', 'Check that the server is running', 'retry'],
  ['protocol error', 'http', 'protocol error', '', undefined],
  ['failed to start', 'stdio', 'failed to start', '', undefined],
] as const) {
  test(`describes ${diagnostic}`, () => {
    const problem = describeMcpProblem({...local, diagnostic, transport});
    expect(problem?.title).toBe(title);
    expect(problem?.explanation).toContain(explanation);
    expect(problem?.fixAction).toBe(fixAction);
  });
}

test('projects authentication state and ignores stale diagnostics on disabled or connected servers', () => {
  expect(describeMcpProblem({...local, transport: 'http', connection: 'needs-auth'})?.fixLabel).toBe('Sign in');
  for (const connection of ['disabled', 'connected'] as const)
    expect(describeMcpProblem({...local, connection, diagnostic: 'command not found: npx'})).toBeUndefined();
});
