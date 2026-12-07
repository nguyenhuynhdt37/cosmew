import type {McpManagedServer} from '@cosmew/sdk';

export interface McpProblem {
  title: string;
  explanation: string;
  fixLabel?: string;
  fixAction?: 'retry' | 'sign-in' | 'values' | 'endpoint';
}

const retry = {fixLabel: 'Retry', fixAction: 'retry'} as const;
const signIn = {fixLabel: 'Sign in', fixAction: 'sign-in'} as const;

export function describeMcpProblem(server: McpManagedServer): McpProblem | undefined {
  if (!server.enabled || server.connection === 'connected' || server.connection === 'disabled') return;
  const diagnostic = server.diagnostic ?? '';
  const missing = /^Missing value for (.+)$/i.exec(diagnostic);
  if (missing) {
    return {
      title: 'Missing API key or setting',
      explanation: `${missing[1]} is required before ${server.name} can start.`,
      fixLabel: 'Enter value',
      fixAction: 'values',
    };
  }
  const command = /^command not found: (.+)$/i.exec(diagnostic)?.[1];
  if (command) {
    const program = command.toLowerCase().replace(/\.(exe|cmd)$/i, '');
    const explanation =
      program === 'npx'
        ? "Node.js isn't installed or not on PATH. Install Node.js from nodejs.org, then press r to retry."
        : program === 'uvx' || program === 'uv'
          ? "uv isn't installed or not on PATH. Install uv from docs.astral.sh/uv, then press r to retry."
          : program === 'docker'
            ? "Docker isn't installed or not on PATH. Install Docker Desktop, then press r to retry."
            : `Cosmew can't find '${command}'. Install it or check your PATH, then press r to retry.`;
    return {title: 'Program not found', explanation, ...retry};
  }
  if (/\b403\b|\bforbidden\b/i.test(diagnostic))
    return {
      title: 'Access denied (403)',
      explanation: 'Your account or API key lacks permission. Check your account access, then sign in again.',
      ...(server.transport === 'http' ? signIn : retry),
    };
  if (/\b401\b|\bunauthorized\b/i.test(diagnostic))
    return {
      title: 'Sign-in expired or rejected (401)',
      explanation: 'Sign in again or update your API key.',
      ...signIn,
    };
  if (
    server.connection === 'needs-auth' ||
    ['needs-login', 'expired'].includes(server.auth.state) ||
    /authentication required/i.test(diagnostic)
  )
    return {
      title: 'Sign-in needed',
      explanation: 'Sign in with your browser or paste an API key to finish connecting.',
      ...signIn,
    };
  if (/\b404\b|\bnot found\b/i.test(diagnostic) && server.transport === 'http')
    return {
      title: 'Web address not found (404)',
      explanation: 'Check that the service URL matches the provider’s MCP instructions.',
      fixLabel: 'Edit URL',
      fixAction: 'endpoint',
    };
  if (/timed out|timeout/i.test(diagnostic))
    return {
      title: 'Connection timed out',
      explanation: 'The server took too long to respond. Check that it’s available, then press r to retry.',
      ...retry,
    };
  if (/\bTLS\b|\bSSL\b|certificate/i.test(diagnostic))
    return {
      title: 'Secure connection failed',
      explanation: 'Check the server URL and its HTTPS certificate, then press r to retry.',
      ...retry,
    };
  if (/exited with code|connection closed/i.test(diagnostic))
    return {
      title: server.transport === 'stdio' ? 'Server stopped' : 'Connection closed',
      explanation: /^exited with code \d+$/i.test(diagnostic)
        ? `The server ${diagnostic} before it was ready. Check its setup instructions, then press r to retry.`
        : 'The connection closed. Check that the server is running, then press r to retry.',
      ...retry,
    };
  if (diagnostic) return {title: diagnostic, explanation: ''};
}
