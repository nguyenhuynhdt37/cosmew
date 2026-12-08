import type {McpManagedServer} from '@cosmew/sdk';
import {describeMcpProblem} from '../../../core/features/mcp-manager/diagnose';
import type {OpenDialogErrorLine} from '../../ui';
import {shortPath} from './import';
import {
  estimateToolTokens,
  MCP_AUTH_LABELS,
  MCP_OAUTH_ISSUE_DESCRIPTIONS,
  mcpStatusBadge,
  serverStatus,
  type ServerStatusKind,
} from './presentation';

/** Concise one-line status summary for dialog subtitles or detail strips. */
export function formatMcpOverviewSummary(servers: readonly McpManagedServer[], staged: readonly string[] = []): string {
  if (!servers.length) return 'No servers configured';
  const counts: Record<ServerStatusKind, number> = {
    connected: 0,
    auth: 0,
    failed: 0,
    disabled: 0,
    connecting: 0,
    stopped: 0,
  };
  let ready = 0;
  for (const server of servers) {
    if (!server.enabled && staged.includes(server.name)) ready++;
    else counts[serverStatus(server).kind]++;
  }
  const parts = [
    counts.connected ? `${counts.connected} connected` : '',
    ready ? `${ready} ready` : '',
    counts.auth ? `${counts.auth} sign-in` : '',
    counts.failed ? `${counts.failed} failed` : '',
    counts.connecting ? `${counts.connecting} connecting` : '',
    counts.disabled ? `${counts.disabled} disabled` : '',
    counts.stopped ? `${counts.stopped} stopped` : '',
  ].filter(Boolean);
  return `${servers.length} ${servers.length === 1 ? 'server' : 'servers'}${parts.length ? ` · ${parts.join(' · ')}` : ''}`;
}

/** Structured diagnostic lines for OpenDialogErrorDetails when inspecting a failed or misconfigured server. */
export function buildServerErrorLines(
  server: McpManagedServer,
  configPath: string,
  opts?: {notice?: string; noticeTone?: 'info' | 'success' | 'error'; progress?: string},
): {summary: string; lines: OpenDialogErrorLine[]} {
  const problem = describeMcpProblem(server);
  const badge = mcpStatusBadge(server);
  const summary = problem?.title ?? server.diagnostic ?? 'MCP connection failed';
  const lines: OpenDialogErrorLine[] = [];

  if (opts?.progress) {
    lines.push({text: `… ${opts.progress}`, tone: 'accent', bold: true});
    lines.push({text: ''});
  } else if (opts?.notice) {
    lines.push({
      text: opts.notice,
      tone: opts.noticeTone === 'error' ? 'error' : opts.noticeTone === 'success' ? 'success' : 'accent',
    });
    lines.push({text: ''});
  }

  if (problem?.explanation) {
    lines.push({text: problem.explanation});
  }
  if (server.diagnostic && server.diagnostic !== summary) {
    lines.push({text: `Diagnostic: ${server.diagnostic}`, tone: 'warning'});
  }
  if (server.auth.issue) {
    const issueDesc = MCP_OAUTH_ISSUE_DESCRIPTIONS[server.auth.issue];
    if (issueDesc) lines.push({text: issueDesc, tone: 'warning'});
  }

  lines.push({text: ''});
  lines.push({text: `Status: ${badge.text}`, tone: badge.tone});
  lines.push({
    text: `Transport: ${server.transport === 'http' ? 'Online service (HTTP)' : 'Local tool (stdio)'}`,
  });
  lines.push({
    text: `Source: ${server.source === 'plugin' ? 'Plugin MCP' : server.source}`,
  });
  if (server.endpoint) {
    lines.push({text: `${server.transport === 'http' ? 'Endpoint' : 'Command'}: ${server.endpoint}`});
  }
  if (server.installation.packageName) {
    const pkg = `${server.installation.packageName}${server.installation.version ? `@${server.installation.version}` : ''}`;
    lines.push({text: `Package: ${pkg}`});
  }
  if (server.transport === 'http') {
    lines.push({text: `Account: ${MCP_AUTH_LABELS[server.auth.state]}`});
  }
  if (server.tools.length > 0) {
    lines.push({text: `Tools: ${server.toolCount} loaded (~${estimateToolTokens(server)} tokens)`});
  }
  if (configPath) {
    lines.push({text: `Config: ${shortPath(configPath)}`});
  }

  return {summary, lines};
}
