import type {McpCatalogItem, McpManagedServer, McpManagementAction} from '@cosmew/sdk';
import {englishMcpText, type McpTranslate} from './copy';

export {suggestedServerName} from '@cosmew/sdk';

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
