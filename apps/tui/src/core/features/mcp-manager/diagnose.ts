import {englishMcpText, type McpTranslate} from './copy';
import type {McpManagedServer} from '@cosmew/sdk';

export interface McpProblem {
  title: string;
  explanation: string;
  fixLabel?: string;
  fixAction?: 'retry' | 'sign-in' | 'values' | 'endpoint';
}

const retry = {fixLabel: 'Retry', fixAction: 'retry'} as const;
const signIn = {fixLabel: 'Sign in', fixAction: 'sign-in'} as const;

export function describeMcpProblem(
  server: McpManagedServer,
  tr: McpTranslate = englishMcpText,
): McpProblem | undefined {
  if (!server.enabled || server.connection === 'connected' || server.connection === 'disabled') return;
  const diagnostic = server.diagnostic ?? '';
  const missing = /^Missing value for (.+)$/i.exec(diagnostic);
  if (missing) {
    return {
      title: tr('Missing API key or setting', 'Thiếu khóa API hoặc thiết lập'),
      explanation: tr(
        `${missing[1]} is required before ${server.name} can start.`,
        `Cần ${missing[1]} để khởi động ${server.name}.`,
      ),
      fixLabel: tr('Enter value', 'Nhập giá trị'),
      fixAction: 'values',
    };
  }
  const command = /^command not found: (.+)$/i.exec(diagnostic)?.[1];
  if (command) {
    const program = command.toLowerCase().replace(/\.(exe|cmd)$/i, '');
    const explanation =
      program === 'npx'
        ? tr(
            "Node.js isn't installed or not on PATH. Install Node.js from nodejs.org, then press r to retry.",
            'Chưa cài Node.js hoặc Node.js không có trong PATH. Cài từ nodejs.org, rồi nhấn r để thử lại.',
          )
        : program === 'uvx' || program === 'uv'
          ? tr(
              "uv isn't installed or not on PATH. Install uv from docs.astral.sh/uv, then press r to retry.",
              'Chưa cài uv hoặc uv không có trong PATH. Cài từ docs.astral.sh/uv, rồi nhấn r để thử lại.',
            )
          : program === 'docker'
            ? tr(
                "Docker isn't installed or not on PATH. Install Docker Desktop, then press r to retry.",
                'Chưa cài Docker hoặc Docker không có trong PATH. Cài Docker Desktop, rồi nhấn r để thử lại.',
              )
            : tr(
                `Cosmew can't find '${command}'. Install it or check your PATH, then press r to retry.`,
                `Cosmew không tìm thấy '${command}'. Cài chương trình hoặc kiểm tra PATH, rồi nhấn r để thử lại.`,
              );
    return {title: tr('Program not found', 'Không tìm thấy chương trình'), explanation, ...retry};
  }
  if (/\b403\b|\bforbidden\b/i.test(diagnostic))
    return {
      title: tr('Access denied (403)', 'Truy cập bị từ chối (403)'),
      explanation: tr(
        'Your account or API key lacks permission. Check your account access, then sign in again.',
        'Tài khoản hoặc khóa API thiếu quyền. Kiểm tra quyền truy cập tài khoản rồi đăng nhập lại.',
      ),
      ...(server.transport === 'http' ? signIn : retry),
    };
  if (/\b401\b|\bunauthorized\b/i.test(diagnostic))
    return {
      title: tr('Sign-in expired or rejected (401)', 'Phiên đăng nhập hết hạn hoặc bị từ chối (401)'),
      explanation: tr('Sign in again or update your API key.', 'Đăng nhập lại hoặc cập nhật khóa API.'),
      ...signIn,
    };
  if (
    server.connection === 'needs-auth' ||
    ['needs-login', 'expired'].includes(server.auth.state) ||
    /authentication required/i.test(diagnostic)
  )
    return {
      title: tr('Sign-in needed', 'Cần đăng nhập'),
      explanation: tr(
        'Sign in with your browser or paste an API key to finish connecting.',
        'Đăng nhập qua trình duyệt hoặc dán khóa API để hoàn tất kết nối.',
      ),
      ...signIn,
    };
  if (/\b404\b|\bnot found\b/i.test(diagnostic) && server.transport === 'http')
    return {
      title: tr('Web address not found (404)', 'Không tìm thấy địa chỉ web (404)'),
      explanation: tr(
        'Check that the service URL matches the provider’s MCP instructions.',
        'Kiểm tra URL dịch vụ theo hướng dẫn MCP của nhà cung cấp.',
      ),
      fixLabel: tr('Edit URL', 'Sửa URL'),
      fixAction: 'endpoint',
    };
  if (/timed out|timeout/i.test(diagnostic))
    return {
      title: tr('Connection timed out', 'Kết nối hết thời gian chờ'),
      explanation: tr(
        'The server took too long to respond. Check that it’s available, then press r to retry.',
        'Máy chủ phản hồi quá lâu. Kiểm tra máy chủ có hoạt động rồi nhấn r để thử lại.',
      ),
      ...retry,
    };
  if (/\bTLS\b|\bSSL\b|certificate/i.test(diagnostic))
    return {
      title: tr('Secure connection failed', 'Kết nối bảo mật thất bại'),
      explanation: tr(
        'Check the server URL and its HTTPS certificate, then press r to retry.',
        'Kiểm tra URL máy chủ và chứng chỉ HTTPS rồi nhấn r để thử lại.',
      ),
      ...retry,
    };
  if (/exited with code|connection closed/i.test(diagnostic))
    return {
      title:
        server.transport === 'stdio'
          ? tr('Server stopped', 'Máy chủ đã dừng')
          : tr('Connection closed', 'Kết nối đã đóng'),
      explanation: /^exited with code \d+$/i.test(diagnostic)
        ? tr(
            `The server ${diagnostic} before it was ready. Check its setup instructions, then press r to retry.`,
            `Máy chủ dừng trước khi sẵn sàng (${diagnostic}). Kiểm tra hướng dẫn thiết lập rồi nhấn r để thử lại.`,
          )
        : tr(
            'The connection closed. Check that the server is running, then press r to retry.',
            'Kết nối đã đóng. Kiểm tra máy chủ có đang chạy rồi nhấn r để thử lại.',
          ),
      ...retry,
    };
  if (diagnostic) return {title: diagnostic, explanation: ''};
}
