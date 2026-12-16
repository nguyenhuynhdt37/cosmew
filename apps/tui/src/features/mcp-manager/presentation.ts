import type {McpOAuthIssue} from '@cosmew/contracts';
import type {McpManagedServer} from '@cosmew/sdk';
import {englishMcpText, type McpTranslate} from './copy';
import {describeMcpProblem} from './diagnose';
import type {UiThemeToken} from '../../ui/tokens/ui-theme';
import {shortPath} from './logic/studio-tabs';
import type {ServerStatusKind} from './types';

export type {ServerStatusKind} from './types';
export {
  catalogInstalledServer,
  looksLikeMcpSnippet,
  mcpActionProgressText,
  remoteUrlError,
  suggestedServerName,
} from './presentation-actions';

const MCP_AUTH_LABELS: Record<McpManagedServer['auth']['state'], string> = {
  'not-required': 'Not required',
  unknown: 'Not checked yet',
  'needs-login': 'Sign-in needed',
  authorized: 'Signed in',
  expired: 'Sign-in expired',
};

const MCP_AUTH_LABELS_VI: Record<McpManagedServer['auth']['state'], string> = {
  'not-required': 'Không yêu cầu',
  unknown: 'Chưa kiểm tra',
  'needs-login': 'Cần đăng nhập',
  authorized: 'Đã đăng nhập',
  expired: 'Hết hạn đăng nhập',
};

export function mcpAuthLabel(state: McpManagedServer['auth']['state'], tr: McpTranslate): string {
  return tr(MCP_AUTH_LABELS[state], MCP_AUTH_LABELS_VI[state]);
}

const MCP_OAUTH_ISSUE_DESCRIPTIONS: Record<McpOAuthIssue, string> = {
  'metadata-unavailable': 'This service uses an API key or manual token instead of automatic browser login.',
  'metadata-invalid': 'Browser login metadata could not be verified. Use an API key if the provider gives one.',
  'client-registration-required': 'This service expects a registered app or an API key.',
  'unsupported-flow': 'Automatic browser login is not supported here. Paste an API key instead.',
  'registration-failed': 'Browser app registration failed before sign-in. Check whether the provider supports Cosmew.',
  'authorization-failed': 'Browser sign-in did not finish. Try again or paste an API key.',
  'token-exchange-failed': 'Could not finish sign-in. Try signing in again.',
};

const MCP_OAUTH_ISSUE_DESCRIPTIONS_VI: Record<McpOAuthIssue, string> = {
  'metadata-unavailable': 'Dịch vụ này dùng khóa API hoặc token nhập tay.',
  'metadata-invalid':
    'Không xác minh được thông tin đăng nhập qua trình duyệt. Dùng khóa API nếu nhà cung cấp có hỗ trợ.',
  'client-registration-required': 'Dịch vụ này yêu cầu app đã đăng ký hoặc khóa API.',
  'unsupported-flow': 'Dịch vụ này chưa hỗ trợ đăng nhập tự động qua trình duyệt. Hãy dán khóa API.',
  'registration-failed':
    'Không đăng ký được ứng dụng trước khi đăng nhập. Kiểm tra xem nhà cung cấp có hỗ trợ Cosmew không.',
  'authorization-failed': 'Đăng nhập qua trình duyệt chưa hoàn tất. Thử lại hoặc dán khóa API.',
  'token-exchange-failed': 'Không hoàn tất được đăng nhập. Hãy thử đăng nhập lại.',
};

export function mcpOauthIssueDescription(issue: McpOAuthIssue, tr: McpTranslate): string {
  return tr(MCP_OAUTH_ISSUE_DESCRIPTIONS[issue], MCP_OAUTH_ISSUE_DESCRIPTIONS_VI[issue]);
}

export function serverStatus(
  server: McpManagedServer,
  tr: McpTranslate = englishMcpText,
): {
  icon: string;
  text: string;
  tone: 'foregroundMuted' | 'success' | 'error' | 'warning' | 'info';
  kind: ServerStatusKind;
} {
  if (!server.enabled || server.connection === 'disabled')
    return {icon: '○', text: tr('Disabled', 'Đã tắt'), tone: 'foregroundMuted', kind: 'disabled'};
  if (server.connection === 'connected')
    return {icon: '✓', text: tr('Connected', 'Đã kết nối'), tone: 'success', kind: 'connected'};
  if (server.connection === 'failed') return {icon: '!', text: tr('Failed', 'Thất bại'), tone: 'error', kind: 'failed'};
  if (server.connection === 'needs-auth' || ['needs-login', 'expired'].includes(server.auth.state))
    return {icon: '→', text: tr('Sign in required', 'Cần đăng nhập'), tone: 'warning', kind: 'auth'};
  if (server.connection === 'connecting' || server.connection === 'reconnecting')
    return {icon: '…', text: tr('Connecting', 'Đang kết nối'), tone: 'info', kind: 'connecting'};
  return {icon: '○', text: tr('Not connected', 'Chưa kết nối'), tone: 'foregroundMuted', kind: 'stopped'};
}

export function mcpStatusBadge(
  server: McpManagedServer,
  pending = false,
  tr: McpTranslate = englishMcpText,
): {
  text: string;
  tone: UiThemeToken;
  kind: ServerStatusKind;
  connected: boolean;
} {
  if (pending || server.connection === 'connecting' || server.connection === 'reconnecting') {
    return {text: tr('Connecting …', 'Đang kết nối …'), tone: 'accent', kind: 'connecting', connected: false};
  }
  const status = serverStatus(server, tr);
  switch (status.kind) {
    case 'connected':
      return {text: tr('Connected ✓', 'Đã kết nối ✓'), tone: 'success', kind: 'connected', connected: true};
    case 'failed':
      return {text: tr('Failed !', 'Thất bại !'), tone: 'error', kind: 'failed', connected: false};
    case 'auth':
      return {text: tr('Sign in required →', 'Cần đăng nhập →'), tone: 'warning', kind: 'auth', connected: false};
    case 'disabled':
      return {text: tr('Disabled ○', 'Đã tắt ○'), tone: 'dim', kind: 'disabled', connected: false};
    case 'stopped':
      return {text: tr('Disabled ○', 'Đã tắt ○'), tone: 'dim', kind: 'stopped', connected: false};
    case 'connecting':
      return {text: tr('Connecting …', 'Đang kết nối …'), tone: 'accent', kind: 'connecting', connected: false};
  }
}

export function needsServerAttention(server: McpManagedServer): boolean {
  const kind = serverStatus(server).kind;
  return server.enabled && (kind === 'auth' || kind === 'failed');
}

export function mcpServerDescription(
  server: McpManagedServer,
  staged = false,
  tr: McpTranslate = englishMcpText,
): string {
  const status = serverStatus(server, tr);
  const parts: string[] = [];
  if (server.source === 'plugin') parts.push('Plugin');
  parts.push(server.transport === 'http' ? 'HTTP' : 'stdio');
  if (status.kind === 'connected') {
    parts.push(tr(`${server.toolCount} ${server.toolCount === 1 ? 'tool' : 'tools'}`, `${server.toolCount} công cụ`));
  } else if (staged) {
    parts.push(tr('Ready to connect', 'Sẵn sàng kết nối'));
  } else if (server.source === 'registry') {
    parts.push(tr('registry', 'danh mục chính thức'));
  } else if (server.source === 'recommended') {
    parts.push(tr('catalog', 'danh mục'));
  }
  return parts.join(' · ');
}

export function mcpServerSpaceLabel(
  server: McpManagedServer | undefined,
  pending = false,
  tr: McpTranslate = englishMcpText,
): string | undefined {
  if (!server || pending) return undefined;
  const kind = serverStatus(server, tr).kind;
  if (kind === 'connecting') return undefined;
  if (kind === 'connected') return tr('disconnect', 'ngắt kết nối');
  if (kind === 'failed') return tr('retry', 'thử lại');
  if (kind === 'auth') return tr('sign in', 'đăng nhập');
  return tr('connect', 'kết nối');
}

export function mcpServerSelectLabel(server: McpManagedServer | undefined, tr: McpTranslate = englishMcpText): string {
  if (!server) return tr('select', 'chọn');
  const kind = serverStatus(server, tr).kind;
  if (kind === 'auth') return tr('sign in', 'đăng nhập');
  if (kind === 'failed') return tr('view error', 'xem lỗi');
  return tr('actions', 'thao tác');
}

export function estimateToolTokens(server: McpManagedServer): number {
  return Math.ceil(server.tools.reduce((chars, tool) => chars + tool.name.length + tool.description.length, 0) / 4);
}

export function mcpServerDetailLines(
  server: McpManagedServer,
  configPath: string,
  opts?: {staged?: boolean; compactHeight?: boolean},
  tr: McpTranslate = englishMcpText,
): string[] {
  const status = serverStatus(server, tr);
  const pkg = server.installation.packageName
    ? `${server.installation.packageName}${server.installation.version ? `@${server.installation.version}` : ''}`
    : '';
  const target = server.endpoint || pkg;
  const kindLabel =
    server.transport === 'http' ? tr('Online service', 'Dịch vụ trực tuyến') : tr('Local tool', 'Công cụ cục bộ');
  const sourceBadge =
    server.source === 'plugin'
      ? 'Plugin'
      : server.source === 'registry'
        ? tr('Registry', 'Danh mục chính thức')
        : server.source === 'recommended'
          ? tr('Catalog', 'Danh mục')
          : undefined;
  const toolSummary =
    status.kind === 'connected'
      ? server.tools.length > 0
        ? tr(
            `${server.toolCount} ${server.toolCount === 1 ? 'tool' : 'tools'} (~${estimateToolTokens(server)} tokens)`,
            `${server.toolCount} công cụ (~${estimateToolTokens(server)} token)`,
          )
        : tr(`${server.toolCount} ${server.toolCount === 1 ? 'tool' : 'tools'}`, `${server.toolCount} công cụ`)
      : undefined;

  const line1Parts = [
    sourceBadge,
    kindLabel,
    target,
    toolSummary,
    server.transport === 'http' ? `${tr('Account', 'Tài khoản')}: ${mcpAuthLabel(server.auth.state, tr)}` : undefined,
  ].filter((part): part is string => Boolean(part));

  const problem = describeMcpProblem(server, tr);
  const issueLine =
    server.auth.issue && status.kind !== 'connected' ? mcpOauthIssueDescription(server.auth.issue, tr) : undefined;

  let line2 = '';
  if (problem) {
    line2 = `⚠ ${problem.title}${problem.explanation ? ` — ${problem.explanation}` : ''}`;
  } else if (issueLine) {
    line2 = issueLine;
  } else if (opts?.staged) {
    line2 = tr(
      'Saved off — press Space to connect or Enter for actions.',
      'Đã lưu ở trạng thái tắt. Nhấn Space để kết nối hoặc Enter để xem thao tác.',
    );
  } else if (status.kind === 'connected') {
    line2 = tr(
      'Ready — Cosmew can use these tools in your chats.',
      'Sẵn sàng. Cosmew có thể dùng các công cụ này trong cuộc trò chuyện.',
    );
  } else if (status.kind === 'auth') {
    line2 =
      server.auth.method === 'github-pat'
        ? tr(
            'Press Enter or Space to sign in with your GitHub access token.',
            'Nhấn Enter hoặc Space để đăng nhập bằng token truy cập GitHub.',
          )
        : tr(
            'Sign in with your browser or enter an API key (Enter / Space).',
            'Đăng nhập qua trình duyệt hoặc nhập khóa API (Enter hoặc Space).',
          );
  } else if (status.kind === 'failed') {
    line2 = tr(
      'Connection failed — press Enter for details or Space to retry.',
      'Kết nối thất bại. Nhấn Enter để xem chi tiết hoặc Space để thử lại.',
    );
  } else if (status.kind === 'connecting') {
    line2 = tr('Connecting and discovering tools…', 'Đang kết nối và tìm công cụ…');
  } else if (status.kind === 'disabled') {
    line2 = tr(
      'Disabled — press Space to connect or Enter for actions.',
      'Đã tắt. Nhấn Space để kết nối hoặc Enter để xem thao tác.',
    );
  } else {
    line2 = tr(
      'Not connected — press Space to connect or Enter for actions.',
      'Chưa kết nối. Nhấn Space để kết nối hoặc Enter để xem thao tác.',
    );
  }

  const lines = [line1Parts.join(' · '), line2].filter(Boolean);
  if (!opts?.compactHeight) {
    const meta3 = [
      pkg && server.endpoint ? tr(`Package: ${pkg}`, `Gói: ${pkg}`) : '',
      configPath ? tr(`Config: ${shortPath(configPath)}`, `Cấu hình: ${shortPath(configPath)}`) : '',
    ]
      .filter(Boolean)
      .join(' · ');
    if (meta3) lines.push(meta3);
  }
  return lines;
}

export function serverRow(server: McpManagedServer, tr: McpTranslate = englishMcpText): string {
  const badge = mcpStatusBadge(server, false, tr);
  const desc = mcpServerDescription(server, false, tr);
  return `${server.name} · ${desc} · ${badge.text}`;
}

/** Ký hiệu trạng thái của `/mcp`: đã kết nối, cần đăng nhập, lỗi, chưa kết nối. */
export const MCP_GLYPH = {
  connected: '✔',
  'needs-auth': '⚠',
  failed: '✘',
  disabled: '◯',
  stopped: '◯',
  connecting: '…',
  reconnecting: '…',
} as const;

export type McpState = keyof typeof MCP_GLYPH;

export interface McpServerRow {
  name: string;
  state: McpState;
  tools?: number;
}

export const mcpRowText = (row: McpServerRow) =>
  `${MCP_GLYPH[row.state]} ${row.name}${row.tools == null ? '' : `  ${row.tools} ${row.tools === 1 ? 'tool' : 'tools'}`}`;
