import type {McpManagedServer} from '@cosmew/sdk';
import {englishMcpText, type McpTranslate} from '../copy';
import {setupNameError} from '../setup';
import {remoteUrlError} from '../presentation-actions';
import type {McpFormCallbacks} from '../types';
import {parseMcpArgsInput} from './server-form-state';

export function buildManualServerForm(
  transport: 'http' | 'stdio',
  cb: McpFormCallbacks,
  tr: McpTranslate = englishMcpText,
): void {
  const nameError = (name: string) => setupNameError(name, cb.existingNames(), tr);
  if (transport === 'http') {
    cb.openForm(
      [tr('Web address (URL)', 'Địa chỉ web (URL)'), tr('Display name', 'Tên hiển thị')],
      values => {
        const url = new URL(values[0]!).href;
        cb.ask(
          {type: 'add', name: values[1]!, config: {transport, url, enabled: true}},
          tr(`Add and connect '${values[1]}' (${url})?`, `Thêm và kết nối '${values[1]}' (${url})?`),
          {
            title: tr('Add online MCP server', 'Thêm máy chủ MCP trực tuyến'),
            confirmLabel: tr('Add & connect', 'Thêm và kết nối'),
          },
        );
      },
      false,
      undefined,
      {
        title: tr('Add online MCP server', 'Thêm máy chủ MCP trực tuyến'),
        hints: [
          tr(
            'Paste the MCP URL, for example https://developers.openai.com/mcp',
            'Dán URL máy chủ MCP, ví dụ https://developers.openai.com/mcp',
          ),
          tr(
            'A friendly name for this tool. Auto-suggested from the URL — press Enter to keep it.',
            'Tên dễ nhớ của công cụ, được gợi ý từ URL. Nhấn Enter để giữ tên.',
          ),
        ],
        suggestName: true,
        validate: (values, at) => (at === 0 ? remoteUrlError(values[0]!, tr) : nameError(values[1]!)),
      },
    );
    return;
  }

  cb.openForm(
    [
      tr('Display name', 'Tên hiển thị'),
      tr('Command to run', 'Lệnh cần chạy'),
      tr('Arguments (optional)', 'Tham số (tùy chọn)'),
    ],
    values => {
      const parsed = parseMcpArgsInput(values[2] ?? '', tr);
      if (!parsed.ok) return;
      const args = parsed.args;
      cb.ask(
        {type: 'add', name: values[0]!, config: {transport, command: values[1]!, args, enabled: true}},
        tr(
          `Add and start local tool '${values[0]}' (${values[1]} ${args.join(' ')})?`,
          `Thêm và chạy công cụ cục bộ '${values[0]}' (${values[1]} ${args.join(' ')})?`,
        ),
        {title: tr('Add local MCP server', 'Thêm máy chủ MCP cục bộ'), confirmLabel: tr('Add & start', 'Thêm và chạy')},
      );
    },
    false,
    undefined,
    {
      title: tr('Add local MCP server', 'Thêm máy chủ MCP cục bộ'),
      hints: [
        tr('A short name you will recognize, for example local-docs', 'Tên ngắn dễ nhận ra, ví dụ local-docs'),
        tr('Program name, for example npx, uvx, or node', 'Tên chương trình, ví dụ npx, uvx hoặc node'),
        tr(
          'Extra options, for example -y @modelcontextprotocol/server-filesystem . (leave blank if none)',
          'Tham số bổ sung, ví dụ -y @modelcontextprotocol/server-filesystem . (bỏ trống nếu không có)',
        ),
      ],
      validate: (values, at) => {
        if (at === 0) return nameError(values[0]!);
        if (at === 1 && !values[1]?.trim()) return tr('Enter the command name to run.', 'Nhập tên lệnh cần chạy.');
        if (at === 2) {
          const parsed = parseMcpArgsInput(values[2] ?? '', tr);
          if (!parsed.ok) return parsed.error;
        }
      },
    },
  );
}

export function buildEditServerForm(
  server: McpManagedServer,
  cb: McpFormCallbacks,
  tr: McpTranslate = englishMcpText,
): void {
  let endpoint = '';
  if (server.transport === 'http' && server.endpoint) {
    try {
      const url = new URL(server.endpoint);
      if (!url.username && !url.password && !url.search && !url.hash) endpoint = url.href;
    } catch {
      /* Endpoint đã bị redact hoặc không khả dụng: yêu cầu nhập thay thế tường minh. */
    }
  }
  cb.openForm(
    server.transport === 'http'
      ? [tr('New web address (URL)', 'Địa chỉ web mới (URL)')]
      : [tr('New command to run', 'Lệnh mới cần chạy'), tr('New arguments (optional)', 'Tham số mới (tùy chọn)')],
    values => {
      try {
        if (server.transport === 'http') {
          const url = new URL(values[0]!);
          if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
            throw new Error();
          cb.ask(
            {type: 'edit', name: server.name, config: {transport: 'http', url: url.href, enabled: server.enabled}},
            tr(
              `Replace ${server.name} endpoint with ${url.href}? Old headers are cleared; stored credential handling follows host policy.`,
              `Đổi điểm cuối của ${server.name} sang ${url.href}? Các tiêu đề HTTP cũ sẽ bị xóa. Thông tin xác thực đã lưu được xử lý theo chính sách của máy chủ.`,
            ),
            {title: tr(`Edit ${server.name}`, `Sửa ${server.name}`), confirmLabel: tr('Replace', 'Thay thế')},
          );
        } else {
          const parsed = parseMcpArgsInput(values[1] ?? '', tr);
          if (!values[0] || !parsed.ok) throw new Error();
          const args = parsed.args;
          cb.ask(
            {
              type: 'edit',
              name: server.name,
              config: {transport: 'stdio', command: values[0]!, args, enabled: server.enabled},
            },
            tr(
              `Replace ${server.name} with ${values[0]} ${args.join(' ')}? Existing environment variables are kept. Connecting starts this executable.`,
              `Thay lệnh của ${server.name} bằng ${values[0]} ${args.join(' ')}? Các biến môi trường hiện tại sẽ được giữ. Khi kết nối, chương trình này sẽ chạy.`,
            ),
            {title: tr(`Edit ${server.name}`, `Sửa ${server.name}`), confirmLabel: tr('Replace', 'Thay thế')},
          );
        }
      } catch {
        cb.setNoticeTone?.('error');
        cb.setMessage(
          tr(
            'Invalid replacement. Use a credential-free HTTP URL or executable and valid arguments.',
            'Giá trị thay thế không hợp lệ. Dùng URL HTTP không chứa thông tin xác thực hoặc chương trình và tham số hợp lệ.',
          ),
        );
      }
    },
    false,
    server.transport === 'http' ? [endpoint] : ['', ''],
    {
      title: tr(`Edit ${server.name}`, `Sửa ${server.name}`),
      hints:
        server.transport === 'stdio'
          ? [
              tr('The program to start, for example node or npx', 'Tên chương trình cần chạy, ví dụ node hoặc npx'),
              tr(
                'For example ["--port", "3000"] or --port 3000 "/my path". Leave empty for none.',
                'Ví dụ ["--port", "3000"] hoặc --port 3000 "/my path". Bỏ trống nếu không có.',
              ),
            ]
          : [
              tr(
                'Enter the replacement http:// or https:// endpoint URL.',
                'Nhập URL điểm cuối http:// hoặc https:// mới.',
              ),
            ],
      validate: (values, at) => {
        if (server.transport === 'http') return remoteUrlError(values[0]!, tr);
        if (at === 0 && !values[0]?.trim())
          return tr('Enter the executable to start.', 'Nhập tên chương trình cần chạy.');
        if (at === 1) {
          const parsed = parseMcpArgsInput(values[1] ?? '', tr);
          if (!parsed.ok) return parsed.error;
        }
      },
    },
  );
}
