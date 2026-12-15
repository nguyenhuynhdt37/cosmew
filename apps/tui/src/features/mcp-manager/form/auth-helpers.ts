import {MCP_OAUTH_ISSUES} from '@cosmew/contracts';
import type {McpManagedServer} from '@cosmew/sdk';
import type {McpTranslate} from '../copy';
import type {OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';

export const UNSUPPORTED_OAUTH_MESSAGES = [
  MCP_OAUTH_ISSUES['metadata-unavailable'],
  MCP_OAUTH_ISSUES['metadata-invalid'],
  MCP_OAUTH_ISSUES['client-registration-required'],
  MCP_OAUTH_ISSUES['unsupported-flow'],
];

export const supportsBrowserSignIn = (server: McpManagedServer): boolean =>
  server.auth.method !== 'github-pat' &&
  !['metadata-unavailable', 'metadata-invalid', 'client-registration-required', 'unsupported-flow'].some(
    issue => issue === server.auth.issue,
  );

export function shouldFallbackAuthToToken(server: McpManagedServer, message: string): boolean {
  return (
    !supportsBrowserSignIn(server) ||
    UNSUPPORTED_OAUTH_MESSAGES.some(issue => message.includes(issue)) ||
    /personal access token/i.test(message)
  );
}

export function buildAuthChooseOptions(opts: {
  tr: McpTranslate;
  onBrowser: () => void;
  onToken: () => void;
  onBack: () => void;
}): readonly OpenDialogSelectOption<string>[] {
  const {tr} = opts;
  return [
    {
      value: 'browser',
      title: tr('Sign in with browser (recommended)', 'Đăng nhập qua trình duyệt (khuyên dùng)'),
      description: tr('Open OAuth authorization in your web browser', 'Mở trang cấp quyền OAuth trong trình duyệt'),
      footer: 'OAuth',
      footerTone: 'accent',
      onSelect: opts.onBrowser,
    },
    {
      value: 'token',
      title: tr('Enter an API key or token…', 'Nhập khóa API hoặc token…'),
      description: tr(
        'Masked input locked in your OS keychain',
        'Giá trị nhập được che và lưu trong kho khóa hệ thống',
      ),
      footer: tr('Keychain', 'Kho khóa'),
      footerTone: 'dim',
      onSelect: opts.onToken,
    },
    {
      value: 'later',
      title: tr('Later', 'Để sau'),
      description: tr('Return to MCP servers without signing in', 'Quay lại danh sách máy chủ MCP'),
      onSelect: opts.onBack,
    },
  ];
}

export function buildAuthBrowserOptions(opts: {
  tr: McpTranslate;
  onUseToken: () => void;
  onCancel: () => void;
}): readonly OpenDialogSelectOption<string>[] {
  const {tr} = opts;
  return [
    {
      value: 'use-token',
      title: tr('Use an API key or token instead', 'Dùng khóa API hoặc token'),
      description: tr(
        'Stop browser wait and paste a token securely',
        'Dừng chờ trình duyệt và dán token ở chế độ an toàn',
      ),
      onSelect: opts.onUseToken,
    },
    {
      value: 'cancel-browser',
      title: tr('Cancel sign-in', 'Hủy đăng nhập'),
      description: tr('Return to sign-in methods', 'Quay lại các cách đăng nhập'),
      onSelect: opts.onCancel,
    },
  ];
}

export function buildAuthTokenDescription(opts: {
  server: McpManagedServer;
  notice: string;
  noticeTone: 'info' | 'warning' | 'error';
  autoTriggered?: boolean;
  tr: McpTranslate;
}): string[] {
  const {tr} = opts;
  const lines: string[] = [];
  if (opts.notice && opts.noticeTone !== 'error') {
    lines.push(opts.notice);
  } else if (opts.autoTriggered) {
    lines.push(
      tr(
        `Added ${opts.server.name}! Paste your key below to finish connecting.`,
        `Đã thêm ${opts.server.name}. Dán khóa bên dưới để kết nối.`,
      ),
    );
  }
  lines.push(
    opts.server.auth.method === 'github-pat'
      ? tr(
          'Paste a GitHub personal access token (PAT). Cosmew masks it and locks it in your system keychain.',
          'Dán token truy cập cá nhân GitHub (PAT). Cosmew che và lưu token trong kho khóa hệ thống.',
        )
      : tr(
          'Paste the API key or access token from this service. Cosmew masks it and saves it in your system keychain.',
          'Dán khóa API hoặc token truy cập của dịch vụ. Cosmew che và lưu giá trị trong kho khóa hệ thống.',
        ),
  );
  return lines;
}
