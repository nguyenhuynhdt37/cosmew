import type {McpOAuthIssue} from '@cosmew/contracts';
import type {McpCatalogItem, McpManagedServer, McpManagementAction} from '@cosmew/sdk';
import {describeMcpProblem} from '../../../core/features/mcp-manager/diagnose';
import type {UiThemeToken} from '../../ui';
import {shortPath} from './import';

export type ServerStatusKind = 'disabled' | 'connected' | 'failed' | 'auth' | 'connecting' | 'stopped';

export const MCP_AUTH_LABELS: Record<McpManagedServer['auth']['state'], string> = {
  'not-required': 'Not required',
  unknown: 'Not checked yet',
  'needs-login': 'Sign-in needed',
  authorized: 'Signed in',
  expired: 'Sign-in expired',
};

export const MCP_OAUTH_ISSUE_DESCRIPTIONS: Record<McpOAuthIssue, string> = {
  'metadata-unavailable': 'This service uses an API key or manual token instead of automatic browser login.',
  'metadata-invalid': 'Browser login metadata could not be verified. Use an API key if the provider gives one.',
  'client-registration-required': 'This service expects a registered app or an API key.',
  'unsupported-flow': 'Automatic browser login is not supported here. Paste an API key instead.',
  'registration-failed': 'Browser app registration failed. Retry or use an API key.',
  'authorization-failed': 'Browser sign-in did not finish. Try again or paste an API key.',
  'token-exchange-failed': 'Could not finish sign-in. Try signing in again.',
};

export function serverStatus(server: McpManagedServer): {
  icon: string;
  text: string;
  tone: 'foregroundMuted' | 'success' | 'error' | 'warning' | 'info';
  kind: ServerStatusKind;
} {
  if (!server.enabled || server.connection === 'disabled')
    return {icon: '○', text: 'Disabled', tone: 'foregroundMuted', kind: 'disabled'};
  if (server.connection === 'connected') return {icon: '✓', text: 'Connected', tone: 'success', kind: 'connected'};
  if (server.connection === 'failed') return {icon: '!', text: 'Failed', tone: 'error', kind: 'failed'};
  if (server.connection === 'needs-auth' || ['needs-login', 'expired'].includes(server.auth.state))
    return {icon: '→', text: 'Sign in required', tone: 'warning', kind: 'auth'};
  if (server.connection === 'connecting' || server.connection === 'reconnecting')
    return {icon: '…', text: 'Connecting', tone: 'info', kind: 'connecting'};
  return {icon: '○', text: 'Not connected', tone: 'foregroundMuted', kind: 'stopped'};
}

export function mcpStatusBadge(
  server: McpManagedServer,
  pending = false,
): {
  text: string;
  tone: UiThemeToken;
  kind: ServerStatusKind;
  connected: boolean;
} {
  if (pending || server.connection === 'connecting' || server.connection === 'reconnecting') {
    return {text: 'Connecting …', tone: 'accent', kind: 'connecting', connected: false};
  }
  const status = serverStatus(server);
  switch (status.kind) {
    case 'connected':
      return {text: 'Connected ✓', tone: 'success', kind: 'connected', connected: true};
    case 'failed':
      return {text: 'Failed !', tone: 'error', kind: 'failed', connected: false};
    case 'auth':
      return {text: 'Sign in required →', tone: 'warning', kind: 'auth', connected: false};
    case 'disabled':
      return {text: 'Disabled ○', tone: 'dim', kind: 'disabled', connected: false};
    case 'stopped':
      return {text: 'Disabled ○', tone: 'dim', kind: 'stopped', connected: false};
    case 'connecting':
      return {text: 'Connecting …', tone: 'accent', kind: 'connecting', connected: false};
  }
}

export function needsServerAttention(server: McpManagedServer): boolean {
  const kind = serverStatus(server).kind;
  return server.enabled && (kind === 'auth' || kind === 'failed');
}

export function mcpServerDescription(server: McpManagedServer, staged = false): string {
  const status = serverStatus(server);
  const parts: string[] = [];
  if (server.source === 'plugin') parts.push('Plugin');
  parts.push(server.transport === 'http' ? 'HTTP' : 'stdio');
  if (status.kind === 'connected') {
    parts.push(`${server.toolCount} ${server.toolCount === 1 ? 'tool' : 'tools'}`);
  } else if (staged) {
    parts.push('Ready to connect');
  } else if (server.source === 'registry') {
    parts.push('registry');
  } else if (server.source === 'recommended') {
    parts.push('catalog');
  }
  return parts.join(' · ');
}

export function mcpServerSpaceLabel(server: McpManagedServer | undefined, pending = false): string | undefined {
  if (!server || pending) return undefined;
  const kind = serverStatus(server).kind;
  if (kind === 'connecting') return undefined;
  if (kind === 'connected') return 'disconnect';
  if (kind === 'failed') return 'retry';
  if (kind === 'auth') return 'sign in';
  return 'connect';
}

export function mcpServerSelectLabel(server: McpManagedServer | undefined): string {
  if (!server) return 'select';
  const kind = serverStatus(server).kind;
  if (kind === 'auth') return 'sign in';
  if (kind === 'failed') return 'view error';
  return 'actions';
}

export function estimateToolTokens(server: McpManagedServer): number {
  return Math.ceil(server.tools.reduce((chars, tool) => chars + tool.name.length + tool.description.length, 0) / 4);
}

export function mcpServerDetailLines(
  server: McpManagedServer,
  configPath: string,
  opts?: {staged?: boolean; compactHeight?: boolean},
): string[] {
  const status = serverStatus(server);
  const pkg = server.installation.packageName
    ? `${server.installation.packageName}${server.installation.version ? `@${server.installation.version}` : ''}`
    : '';
  const target = server.endpoint || pkg;
  const kindLabel = server.transport === 'http' ? 'Online service' : 'Local tool';
  const sourceBadge =
    server.source === 'plugin'
      ? 'Plugin'
      : server.source === 'registry'
        ? 'Registry'
        : server.source === 'recommended'
          ? 'Catalog'
          : undefined;
  const toolSummary =
    status.kind === 'connected'
      ? server.tools.length > 0
        ? `${server.toolCount} ${server.toolCount === 1 ? 'tool' : 'tools'} (~${estimateToolTokens(server)} tokens)`
        : `${server.toolCount} ${server.toolCount === 1 ? 'tool' : 'tools'}`
      : undefined;

  const line1Parts = [
    sourceBadge,
    kindLabel,
    target,
    toolSummary,
    server.transport === 'http' ? `Account: ${MCP_AUTH_LABELS[server.auth.state]}` : undefined,
  ].filter((part): part is string => Boolean(part));

  const problem = describeMcpProblem(server);
  const issueLine =
    server.auth.issue && status.kind !== 'connected' ? MCP_OAUTH_ISSUE_DESCRIPTIONS[server.auth.issue] : undefined;

  let line2 = '';
  if (problem) {
    line2 = `⚠ ${problem.title}${problem.explanation ? ` — ${problem.explanation}` : ''}`;
  } else if (issueLine) {
    line2 = issueLine;
  } else if (opts?.staged) {
    line2 = 'Saved off — press Space to connect or Enter for actions.';
  } else if (status.kind === 'connected') {
    line2 = 'Ready — Cosmew can use these tools in your chats.';
  } else if (status.kind === 'auth') {
    line2 =
      server.auth.method === 'github-pat'
        ? 'Press Enter or Space to sign in with your GitHub access token.'
        : 'Sign in with your browser or enter an API key (Enter / Space).';
  } else if (status.kind === 'failed') {
    line2 = 'Connection failed — press Enter for details or Space to retry.';
  } else if (status.kind === 'connecting') {
    line2 = 'Connecting and discovering tools…';
  } else if (status.kind === 'disabled') {
    line2 = 'Disabled — press Space to connect or Enter for actions.';
  } else {
    line2 = 'Not connected — press Space to connect or Enter for actions.';
  }

  const lines = [line1Parts.join(' · '), line2].filter(Boolean);
  if (!opts?.compactHeight) {
    const meta3 = [
      pkg && server.endpoint ? `Package: ${pkg}` : '',
      configPath ? `Config: ${shortPath(configPath)}` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    if (meta3) lines.push(meta3);
  }
  return lines;
}

export function serverRow(server: McpManagedServer): string {
  const badge = mcpStatusBadge(server);
  const desc = mcpServerDescription(server);
  return `${server.name} · ${desc} · ${badge.text}`;
}

export function looksLikeMcpSnippet(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return true;
  if (/^https?:\/\/\S+/i.test(trimmed)) return true;
  if (/^(?:npx|uvx|bunx|pnpx|node|deno|python3?|docker)\s+\S+/i.test(trimmed)) return true;
  if (trimmed.includes('\n') && /mcpServers|"command"|"url"|https?:\/\/|npx\s|uvx\s/i.test(trimmed)) return true;
  return false;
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
      return 'Disconnecting server…';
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
      return 'Searching MCP registry…';
    case 'recommended':
      return 'Loading popular MCP servers…';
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
