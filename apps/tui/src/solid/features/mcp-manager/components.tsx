import {englishMcpText, type McpTranslate} from '../../../core/features/mcp-manager/copy';
import type {McpManagedServer} from '@cosmew/sdk';
import {describeMcpProblem} from '../../../core/features/mcp-manager/diagnose';
import type {OpenDialogErrorLine} from '../../ui';
import {shortPath} from './import';
import {
  estimateToolTokens,
  mcpAuthLabel,
  mcpOauthIssueDescription,
  mcpStatusBadge,
  serverStatus,
  type ServerStatusKind,
} from './presentation';

/** Concise one-line status summary for dialog subtitles or detail strips. */
export function formatMcpOverviewSummary(
  servers: readonly McpManagedServer[],
  staged: readonly string[] = [],
  tr: McpTranslate = englishMcpText,
): string {
  if (!servers.length) return tr('No servers configured', 'Chưa cấu hình máy chủ nào');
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
    else counts[serverStatus(server, tr).kind]++;
  }
  const parts = [
    counts.connected ? tr(`${counts.connected} connected`, `${counts.connected} đã kết nối`) : '',
    ready ? tr(`${ready} ready`, `${ready} sẵn sàng`) : '',
    counts.auth ? tr(`${counts.auth} sign-in`, `${counts.auth} cần đăng nhập`) : '',
    counts.failed ? tr(`${counts.failed} failed`, `${counts.failed} lỗi`) : '',
    counts.connecting ? tr(`${counts.connecting} connecting`, `${counts.connecting} đang kết nối`) : '',
    counts.disabled ? tr(`${counts.disabled} disabled`, `${counts.disabled} đã tắt`) : '',
    counts.stopped ? tr(`${counts.stopped} stopped`, `${counts.stopped} đã dừng`) : '',
  ].filter(Boolean);
  const noun = tr(servers.length === 1 ? 'server' : 'servers', 'máy chủ');
  return `${servers.length} ${noun}${parts.length ? ` · ${parts.join(' · ')}` : ''}`;
}

/** Structured diagnostic lines for OpenDialogErrorDetails when inspecting a failed or misconfigured server. */
export function buildServerErrorLines(
  server: McpManagedServer,
  configPath: string,
  opts?: {notice?: string; noticeTone?: 'info' | 'success' | 'error'; progress?: string},
  tr: McpTranslate = englishMcpText,
): {summary: string; lines: OpenDialogErrorLine[]} {
  const problem = describeMcpProblem(server, tr);
  const badge = mcpStatusBadge(server, false, tr);
  const summary = problem?.title ?? server.diagnostic ?? tr('MCP connection failed', 'Kết nối MCP thất bại');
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
    lines.push({text: tr(`Diagnostic: ${server.diagnostic}`, `Chẩn đoán: ${server.diagnostic}`), tone: 'warning'});
  }
  if (server.auth.issue) {
    const issueDesc = mcpOauthIssueDescription(server.auth.issue, tr);
    if (issueDesc) lines.push({text: issueDesc, tone: 'warning'});
  }

  lines.push({text: ''});
  lines.push({text: tr(`Status: ${badge.text}`, `Trạng thái: ${badge.text}`), tone: badge.tone});
  lines.push({
    text: tr(
      `Transport: ${server.transport === 'http' ? 'Online service (HTTP)' : 'Local tool (stdio)'}`,
      `Giao thức: ${server.transport === 'http' ? 'Dịch vụ trực tuyến (HTTP)' : 'Công cụ cục bộ (stdio)'}`,
    ),
  });
  lines.push({
    text: tr(
      `Source: ${server.source === 'plugin' ? 'Plugin MCP' : server.source}`,
      `Nguồn: ${server.source === 'plugin' ? 'Plugin MCP' : server.source}`,
    ),
  });
  if (server.endpoint) {
    lines.push({
      text: `${server.transport === 'http' ? tr('Endpoint', 'Điểm cuối') : tr('Command', 'Lệnh')}: ${server.endpoint}`,
    });
  }
  if (server.installation.packageName) {
    const pkg = `${server.installation.packageName}${server.installation.version ? `@${server.installation.version}` : ''}`;
    lines.push({text: tr(`Package: ${pkg}`, `Gói: ${pkg}`)});
  }
  if (server.transport === 'http') {
    lines.push({
      text: `${tr('Account', 'Tài khoản')}: ${mcpAuthLabel(server.auth.state, tr)}`,
    });
  }
  if (server.tools.length > 0) {
    lines.push({
      text: tr(
        `Tools: ${server.toolCount} loaded (~${estimateToolTokens(server)} tokens)`,
        `Công cụ: đã nạp ${server.toolCount} (~${estimateToolTokens(server)} token)`,
      ),
    });
  }
  if (configPath) {
    lines.push({text: tr(`Config: ${shortPath(configPath)}`, `Cấu hình: ${shortPath(configPath)}`)});
  }

  return {summary, lines};
}
