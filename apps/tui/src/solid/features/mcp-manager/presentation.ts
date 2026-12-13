import {englishMcpText, type McpTranslate} from '../../../core/features/mcp-manager/copy';
import type {McpOAuthIssue} from '@cosmew/contracts';
import type {McpCatalogItem, McpManagedServer, McpManagementAction} from '@cosmew/sdk';
import {describeMcpProblem} from '../../../core/features/mcp-manager/diagnose';
import type {UiThemeToken} from '../../ui';
import {shortPath} from './import';

export type ServerStatusKind = 'disabled' | 'connected' | 'failed' | 'auth' | 'connecting' | 'stopped';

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

export function mcpActionProgressText(action: McpManagementAction, tr: McpTranslate = englishMcpText): string {
  switch (action.type) {
    case 'reconnect':
      return tr('Reconnecting and checking tools…', 'Đang kết nối lại và kiểm tra công cụ…');
    case 'enable':
      return tr('Connecting and discovering tools…', 'Đang kết nối và tìm công cụ…');
    case 'disable':
      return tr('Disconnecting server…', 'Đang ngắt kết nối máy chủ…');
    case 'login':
      return action.bearer
        ? tr('Saving sign-in credentials…', 'Đang lưu thông tin đăng nhập…')
        : tr('Waiting for browser sign-in…', 'Đang chờ đăng nhập qua trình duyệt…');
    case 'logout':
      return tr('Signing out…', 'Đang đăng xuất…');
    case 'credentials':
      return action.bearer === null
        ? tr('Clearing saved API key…', 'Đang xóa khóa API đã lưu…')
        : tr('Saving API key securely…', 'Đang lưu khóa API vào kho khóa…');
    case 'doctor':
      return tr('Testing connection…', 'Đang kiểm tra kết nối…');
    case 'add':
      return action.config.enabled === false
        ? tr('Saving server configuration…', 'Đang lưu cấu hình máy chủ…')
        : tr('Adding and connecting server…', 'Đang thêm và kết nối máy chủ…');
    case 'edit':
      return tr('Updating server settings…', 'Đang cập nhật thiết lập máy chủ…');
    case 'remove':
      return tr('Removing server…', 'Đang gỡ máy chủ…');
    case 'install':
      return tr('Installing MCP tool and connecting…', 'Đang cài và kết nối công cụ MCP…');
    case 'update':
      return tr('Updating MCP tool…', 'Đang cập nhật công cụ MCP…');
    case 'rollback':
      return tr('Restoring previous version…', 'Đang khôi phục phiên bản trước…');
    case 'search':
      return tr('Searching MCP registry…', 'Đang tìm trong danh mục MCP…');
    case 'recommended':
      return tr('Loading popular MCP servers…', 'Đang tải máy chủ MCP phổ biến…');
    case 'parse':
      return tr('Reading setup…', 'Đang đọc cấu hình…');
    case 'import-scan':
      return tr('Scanning apps on this computer…', 'Đang quét ứng dụng trên máy này…');
    case 'set-env':
      return tr('Saving settings…', 'Đang lưu thiết lập…');
    case 'set-headers':
      return tr('Saving API keys and headers…', 'Đang lưu khóa API và tiêu đề HTTP…');
    case 'secure-env':
      return tr('Moving secrets to system keychain…', 'Đang chuyển giá trị bí mật vào kho khóa hệ thống…');
  }
}

export function remoteUrlError(value: string, tr: McpTranslate = englishMcpText): string | undefined {
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol)) throw new Error();
    if (url.username || url.password || url.search || url.hash)
      return tr(
        'Use a clean web address without embedded passwords, ?query parameters, or #fragments.',
        'Dùng địa chỉ web không chứa mật khẩu, tham số ?query hoặc phần #fragment.',
      );
  } catch {
    return tr(
      'Enter a valid http:// or https:// address, for example https://developers.openai.com/mcp',
      'Nhập địa chỉ http:// hoặc https:// hợp lệ, ví dụ https://developers.openai.com/mcp',
    );
  }
}
