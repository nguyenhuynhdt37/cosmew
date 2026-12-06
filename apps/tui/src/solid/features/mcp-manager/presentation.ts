import type {McpManagedServer, McpManagementAction} from '@cosmew/sdk';

export type ServerStatusKind = 'disabled' | 'connected' | 'failed' | 'auth' | 'connecting' | 'stopped';
export function serverStatus(server: McpManagedServer): {
  icon: string;
  text: string;
  tone: 'foregroundMuted' | 'success' | 'error' | 'warning' | 'info';
  kind: ServerStatusKind;
} {
  if (!server.enabled || server.connection === 'disabled')
    return {icon: '◯', text: 'Disabled', tone: 'foregroundMuted', kind: 'disabled'};
  if (server.connection === 'connected') return {icon: '✔', text: 'Connected', tone: 'success', kind: 'connected'};
  if (server.connection === 'failed') return {icon: '✘', text: 'Connection failed', tone: 'error', kind: 'failed'};
  if (server.connection === 'needs-auth' || ['needs-login', 'expired'].includes(server.auth.state))
    return {icon: '⚠', text: 'needs sign-in', tone: 'warning', kind: 'auth'};
  if (server.connection === 'connecting' || server.connection === 'reconnecting')
    return {icon: '◌', text: 'Connecting…', tone: 'info', kind: 'connecting'};
  return {icon: '◯', text: 'Not connected', tone: 'foregroundMuted', kind: 'stopped'};
}

export function serverRow(server: McpManagedServer): string {
  const status = serverStatus(server);
  const detail =
    status.kind === 'connected' ? `${server.toolCount} ${server.toolCount === 1 ? 'tool' : 'tools'}` : status.text;
  return `${status.icon} ${server.name}   ${detail}`;
}

export {suggestedServerName} from '@cosmew/sdk';

export function mcpActionProgressText(action: McpManagementAction): string {
  switch (action.type) {
    case 'reconnect':
      return 'Reconnecting and discovering tools…';
    case 'enable':
      return 'Connecting and discovering tools…';
    case 'disable':
      return 'Disconnecting server…';
    case 'login':
      return action.bearer ? 'Saving sign-in credentials…' : 'Waiting for browser sign-in…';
    case 'logout':
      return 'Signing out of server…';
    case 'credentials':
      return action.bearer === null ? 'Clearing bearer credential…' : 'Saving bearer credential…';
    case 'doctor':
      return 'Running connection diagnostics…';
    case 'add':
      return 'Saving server configuration…';
    case 'edit':
      return 'Updating server configuration…';
    case 'remove':
      return 'Removing server…';
    case 'install':
      return 'Installing MCP package…';
    case 'update':
      return 'Updating MCP package…';
    case 'rollback':
      return 'Rolling back MCP package…';
    case 'search':
      return 'Searching MCP registry…';
    case 'recommended':
      return 'Loading recommended servers…';
    case 'parse':
      return 'Reading setup…';
    case 'import-scan':
      return 'Scanning local configurations…';
    case 'set-env':
      return 'Saving environment variables…';
    case 'set-headers':
      return 'Saving HTTP headers…';
    case 'secure-env':
      return 'Moving secrets to keychain…';
  }
}

export function remoteUrlError(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol)) throw new Error();
    if (url.username || url.password || url.search || url.hash)
      return 'Use an endpoint without credentials, query parameters or a fragment.';
  } catch {
    return 'Enter a valid http:// or https:// URL, for example https://developers.openai.com/mcp';
  }
}
