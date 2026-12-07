import type {McpCatalogItem, McpManagedServer, McpManagementAction} from '@cosmew/sdk';

export type ServerStatusKind = 'disabled' | 'connected' | 'failed' | 'auth' | 'connecting' | 'stopped';

export function serverStatus(server: McpManagedServer): {
  icon: string;
  text: string;
  tone: 'foregroundMuted' | 'success' | 'error' | 'warning' | 'info';
  kind: ServerStatusKind;
} {
  if (!server.enabled || server.connection === 'disabled')
    return {icon: '◯', text: 'Off', tone: 'foregroundMuted', kind: 'disabled'};
  if (server.connection === 'connected') return {icon: '✔', text: 'Connected', tone: 'success', kind: 'connected'};
  if (server.connection === 'failed') return {icon: '✘', text: 'Issue', tone: 'error', kind: 'failed'};
  if (server.connection === 'needs-auth' || ['needs-login', 'expired'].includes(server.auth.state))
    return {icon: '⚠', text: 'Needs sign-in', tone: 'warning', kind: 'auth'};
  if (server.connection === 'connecting' || server.connection === 'reconnecting')
    return {icon: '◌', text: 'Connecting…', tone: 'info', kind: 'connecting'};
  return {icon: '◯', text: 'Not connected', tone: 'foregroundMuted', kind: 'stopped'};
}

export function needsServerAttention(server: McpManagedServer): boolean {
  const kind = serverStatus(server).kind;
  return server.enabled && (kind === 'auth' || kind === 'failed');
}

export function serverRow(server: McpManagedServer): string {
  const status = serverStatus(server);
  const detail =
    status.kind === 'connected' ? `${server.toolCount} ${server.toolCount === 1 ? 'tool' : 'tools'}` : status.text;
  return `${status.icon} ${server.name}   ${detail}`;
}

function normalizedEndpoint(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    return (parsed.origin + parsed.pathname).replace(/\/+$/, '');
  } catch {
    return undefined;
  }
}

/** Find an existing configured server that matches a catalog entry so Browse shows "Installed". */
export function catalogInstalledServer(
  entry: McpCatalogItem,
  servers: readonly McpManagedServer[],
): McpManagedServer | undefined {
  const idLower = entry.id.toLowerCase();
  const nameLower = entry.name.toLowerCase();
  const remoteTargets = new Set(
    entry.recipes
      .filter(
        (recipe): recipe is Extract<McpCatalogItem['recipes'][number], {kind: 'remote'}> => recipe.kind === 'remote',
      )
      .map(recipe => normalizedEndpoint(recipe.url))
      .filter((value): value is string => Boolean(value)),
  );
  return servers.find(
    server =>
      server.catalogId === entry.id ||
      server.name.toLowerCase() === idLower ||
      server.name.toLowerCase() === nameLower ||
      (server.endpoint ? remoteTargets.has(normalizedEndpoint(server.endpoint) ?? '') : false),
  );
}

export {suggestedServerName} from '@cosmew/sdk';

export function mcpActionProgressText(action: McpManagementAction): string {
  switch (action.type) {
    case 'reconnect':
      return 'Reconnecting and checking tools…';
    case 'enable':
      return 'Connecting and discovering tools…';
    case 'disable':
      return 'Turning server off…';
    case 'login':
      return action.bearer ? 'Saving sign-in credentials…' : 'Waiting for browser sign-in…';
    case 'logout':
      return 'Signing out…';
    case 'credentials':
      return action.bearer === null ? 'Clearing saved API key…' : 'Saving API key securely…';
    case 'doctor':
      return 'Testing connection…';
    case 'add':
      return action.config.enabled === false ? 'Saving server configuration…' : 'Adding and connecting server…';
    case 'edit':
      return 'Updating server settings…';
    case 'remove':
      return 'Removing server…';
    case 'install':
      return 'Installing MCP tool and connecting…';
    case 'update':
      return 'Updating MCP tool…';
    case 'rollback':
      return 'Restoring previous version…';
    case 'search':
      return 'Searching MCP directory…';
    case 'recommended':
      return 'Loading popular MCP tools…';
    case 'parse':
      return 'Reading setup…';
    case 'import-scan':
      return 'Scanning apps on this computer…';
    case 'set-env':
      return 'Saving settings…';
    case 'set-headers':
      return 'Saving API keys and headers…';
    case 'secure-env':
      return 'Moving secrets to system keychain…';
  }
}

export function remoteUrlError(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol)) throw new Error();
    if (url.username || url.password || url.search || url.hash)
      return 'Use a clean web address without embedded passwords, ?query parameters, or #fragments.';
  } catch {
    return 'Enter a valid http:// or https:// address, for example https://developers.openai.com/mcp';
  }
}
