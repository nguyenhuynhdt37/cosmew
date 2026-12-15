/** @jsxImportSource @opentui/solid */
import {createMemo} from 'solid-js';
import type {McpManagedServer, McpManagementAction} from '@cosmew/sdk';
import {englishMcpText, type McpTranslate} from '../copy';
import {describeMcpProblem} from '../diagnose';
import {useTerminalSize} from '../../../contexts/terminal-size';
import {useTranslateText} from '../../../contexts/ui-language';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import type {OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import type {OpenDialogStatusNotice} from '../../../ui/dialog/open-dialog';
import {supportsBrowserSignIn} from '../form/auth-helpers';
import {mcpServerDetailLines, mcpStatusBadge} from '../presentation';
import type {McpConfirmRequest} from '../types';

export const browserSignInAvailable = supportsBrowserSignIn;

export function buildRemoveServerConfirm(
  server: McpManagedServer,
  tr: McpTranslate = englishMcpText,
): McpConfirmRequest {
  const details = [
    tr(
      'Its saved API keys and sign-in tokens are deleted from your keychain.',
      'Khóa API và token đăng nhập đã lưu sẽ bị xóa khỏi kho khóa.',
    ),
    server.transport === 'http'
      ? tr('Cosmew also tries to sign you out of this server.', 'Cosmew cũng sẽ thử đăng xuất bạn khỏi máy chủ này.')
      : '',
    server.installation.state === 'ready' || server.installation.state === 'missing'
      ? tr('The managed package installed for it is removed too.', 'Gói cài đặt được Cosmew quản lý cũng sẽ bị gỡ.')
      : '',
  ].filter(Boolean);
  return {
    title: tr(`Remove ${server.name}?`, `Gỡ ${server.name}?`),
    message: tr(`Remove ${server.name} from your MCP configuration?`, `Gỡ ${server.name} khỏi cấu hình MCP?`),
    details,
    confirmLabel: tr('Remove', 'Gỡ'),
    confirmTone: 'error',
    defaultFocus: 'cancel',
    action: {type: 'remove', name: server.name},
  };
}

/** Full-viewport OpenCode Server Actions menu (pushed onto dialog stack on Enter). */
export function McpServerActionsView(props: {
  server: McpManagedServer;
  configPath: string;
  staged: boolean;
  pending: boolean;
  width: number;
  embedded?: boolean;
  busy: boolean;
  notice?: OpenDialogStatusNotice;
  onRun: (action: McpManagementAction) => void;
  onConfirm: (request: McpConfirmRequest) => void;
  onOpenTools: () => void;
  onOpenEnv: (initialKey?: string) => void;
  onOpenAuth: () => void;
  onEdit: () => void;
  onClose: () => void;
}) {
  const tr = useTranslateText();
  const terminal = useTerminalSize();
  const badge = createMemo(() => mcpStatusBadge(props.server, props.pending, tr));
  const problem = createMemo(() => describeMcpProblem(props.server, tr));
  const missingKey = createMemo(() => /^Missing value for (.+)$/i.exec(props.server.diagnostic ?? '')?.[1]);
  const needsSignIn = createMemo(
    () =>
      props.server.transport === 'http' &&
      !props.staged &&
      (problem()?.fixAction === 'sign-in' || ['needs-login', 'expired'].includes(props.server.auth.state)),
  );
  const valueCount = createMemo(
    () => (props.server.transport === 'http' ? props.server.headers?.length : props.server.env?.length) ?? 0,
  );

  const options = createMemo<readonly OpenDialogSelectOption<string>[]>(() => {
    const server = props.server;
    const prob = problem();
    const list: OpenDialogSelectOption<string>[] = [];

    if (needsSignIn()) {
      list.push({
        value: 'auth-primary',
        title:
          server.auth.method === 'github-pat'
            ? tr('Sign in with GitHub token…', 'Đăng nhập bằng token GitHub…')
            : tr('Sign in / OAuth…', 'Đăng nhập hoặc dùng OAuth…'),
        description: tr(
          'Authenticate via browser OAuth or masked API key',
          'Xác thực bằng OAuth qua trình duyệt hoặc bằng khóa API được che',
        ),
        footer: tr('Required →', 'Bắt buộc →'),
        footerTone: 'warning',
        onSelect: props.onOpenAuth,
      });
    }

    if (prob?.fixAction === 'values') {
      list.push({
        value: 'fix-values',
        title: tr(`Enter ${missingKey() ?? 'missing value'}…`, `Nhập ${missingKey() ?? 'giá trị còn thiếu'}…`),
        description: prob.explanation,
        footer: tr('Fix →', 'Sửa →'),
        footerTone: 'warning',
        onSelect: () => props.onOpenEnv(missingKey()),
      });
    }

    if (prob?.fixAction === 'endpoint' && !server.installation.id) {
      list.push({
        value: 'fix-endpoint',
        title: tr('Edit web address…', 'Sửa địa chỉ web…'),
        description: prob.explanation,
        footer: tr('Fix →', 'Sửa →'),
        footerTone: 'warning',
        onSelect: props.onEdit,
      });
    }

    if (props.staged || server.connection !== 'connected') {
      const connectAction: McpManagementAction = {
        type: props.staged || !server.enabled ? 'enable' : 'reconnect',
        name: server.name,
      };
      list.push({
        value: 'connect',
        title:
          props.staged || !server.enabled || server.connection === 'stopped'
            ? tr('Connect now', 'Kết nối ngay')
            : tr('Reconnect', 'Kết nối lại'),
        description: tr('Start connection and discover available tools', 'Kết nối và tìm các công cụ khả dụng'),
        footer: tr('Connect', 'Kết nối'),
        footerTone: 'accent',
        onSelect: () => props.onRun(connectAction),
      });
    }

    list.push({
      value: 'tools',
      title: tr(`Inspect Tools (${server.toolCount})`, `Xem công cụ (${server.toolCount})`),
      description: tr('Search and read loaded MCP tool schemas', 'Tìm kiếm và xem lược đồ công cụ MCP đã nạp'),
      footer:
        server.toolCount > 0
          ? tr(`${server.toolCount} ready`, `${server.toolCount} sẵn sàng`)
          : tr('0 loaded', 'Chưa nạp công cụ'),
      footerTone: server.toolCount > 0 ? 'success' : 'dim',
      onSelect: props.onOpenTools,
    });

    list.push({
      value: 'env',
      title: tr(`Configure Env / Secrets (${valueCount()})`, `Cấu hình biến môi trường và bí mật (${valueCount()})`),
      description:
        server.transport === 'http'
          ? tr('API keys & HTTP headers', 'Khóa API và tiêu đề HTTP')
          : tr('API keys & environment variables', 'Khóa API và biến môi trường'),
      footer: tr('Keychain', 'Kho khóa'),
      footerTone: 'dim',
      onSelect: () => props.onOpenEnv(),
    });

    if (server.transport === 'http' && !needsSignIn()) {
      list.push({
        value: 'auth',
        title: tr('Auth / OAuth…', 'Xác thực hoặc OAuth…'),
        description: tr(
          'Sign in with browser OAuth or save an API key',
          'Đăng nhập bằng OAuth qua trình duyệt hoặc lưu khóa API',
        ),
        footer: server.auth.state === 'authorized' ? tr('Signed in', 'Đã đăng nhập') : tr('Auth', 'Xác thực'),
        footerTone: server.auth.state === 'authorized' ? 'success' : 'dim',
        onSelect: props.onOpenAuth,
      });
    }

    if (server.transport === 'http' && server.auth.state === 'authorized') {
      list.push({
        value: 'logout',
        title: tr('Sign out', 'Đăng xuất'),
        description: tr(
          'Clear OAuth session and revoke remote access when supported',
          'Xóa phiên OAuth và thu hồi quyền truy cập từ xa nếu được hỗ trợ',
        ),
        onSelect: () => props.onRun({type: 'logout', name: server.name}),
      });
      if (server.auth.method !== 'github-pat') {
        list.push({
          value: 'clear-key',
          title: tr('Clear saved API key', 'Xóa khóa API đã lưu'),
          description: tr(
            'Remove bearer credential stored in your OS keychain',
            'Xóa thông tin xác thực bearer khỏi kho khóa hệ thống',
          ),
          footer: tr('Keychain', 'Kho khóa'),
          footerTone: 'warning',
          onSelect: () =>
            props.onConfirm({
              title: tr(`Clear saved API key for ${server.name}?`, `Xóa khóa API đã lưu cho ${server.name}?`),
              message: tr(
                `Remove the saved API key for ${server.name} from your system keychain?`,
                `Xóa khóa API của ${server.name} khỏi kho khóa hệ thống?`,
              ),
              confirmLabel: tr('Clear key', 'Xóa khóa'),
              confirmTone: 'warning',
              defaultFocus: 'cancel',
              action: {type: 'credentials', name: server.name, bearer: null},
            }),
        });
      }
    }

    if (server.connection === 'connected') {
      list.push({
        value: 'reconnect',
        title: tr('Reconnect', 'Kết nối lại'),
        description: tr('Restart connection and refresh available tools', 'Kết nối lại và làm mới công cụ khả dụng'),
        onSelect: () => props.onRun({type: 'reconnect', name: server.name}),
      });
    }

    list.push({
      value: 'doctor',
      title: tr('Test connection', 'Kiểm tra kết nối'),
      description: tr('Run MCP health check and diagnostics', 'Kiểm tra tình trạng MCP và chạy chẩn đoán'),
      onSelect: () => props.onRun({type: 'doctor', name: server.name}),
    });

    if (!server.installation.id) {
      list.push({
        value: 'edit',
        title: tr('Edit server', 'Sửa máy chủ'),
        description:
          server.transport === 'http'
            ? tr('Edit web address (URL)', 'Sửa địa chỉ web (URL)')
            : tr('Edit command and arguments', 'Sửa lệnh và tham số'),
        onSelect: props.onEdit,
      });
    }

    if (!props.staged) {
      list.push({
        value: 'toggle-enabled',
        title: server.enabled ? tr('Disable server', 'Tắt máy chủ') : tr('Enable server', 'Bật máy chủ'),
        description: server.enabled
          ? tr('Disconnect and keep saved configuration', 'Ngắt kết nối và giữ cấu hình')
          : tr('Enable and connect this server', 'Bật và kết nối máy chủ này'),
        footer: server.enabled ? tr('Off', 'Tắt') : tr('On', 'Bật'),
        footerTone: 'dim',
        onSelect: () => props.onRun({type: server.enabled ? 'disable' : 'enable', name: server.name}),
      });
    }

    list.push({
      value: 'remove',
      title: tr('Remove server…', 'Gỡ máy chủ…'),
      description: tr(
        'Delete configuration and clear keychain credentials',
        'Xóa cấu hình và thông tin xác thực trong kho khóa',
      ),
      footer: tr('Danger', 'Nguy hiểm'),
      footerTone: 'error',
      onSelect: () => props.onConfirm(buildRemoveServerConfirm(server, tr)),
    });

    return list;
  });

  const subtitle = () =>
    [
      props.server.source === 'plugin' ? 'Plugin' : undefined,
      props.server.transport === 'http' ? 'HTTP' : 'stdio',
      badge().text,
    ]
      .filter(Boolean)
      .join(' · ');

  return (
    <OpenDialogSelect
      width={props.width}
      embedded={props.embedded}
      filterable={false}
      isActive={!props.busy}
      title={props.server.name}
      subtitle={subtitle()}
      closeLabel={tr('esc back', 'esc quay lại')}
      options={options()}
      notice={props.notice}
      detailLines={() =>
        mcpServerDetailLines(
          props.server,
          props.configPath,
          {
            staged: props.staged,
            compactHeight: (terminal().rows ?? 24) <= 16,
          },
          tr,
        )
      }
      onClose={props.onClose}
    />
  );
}
