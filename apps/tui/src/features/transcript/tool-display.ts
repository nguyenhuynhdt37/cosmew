import type {ToolCall, ToolResult} from '@cosmew/contracts';
import type {UiLanguage} from '@cosmew/sdk';
import {
  buildToolDetailSections,
  formatFileChangeLines,
  parseShellEnvelope,
  type ParsedShellEnvelope,
  type ToolDetailSections,
} from './tool-detail';

export {parseShellEnvelope};
export type {ParsedShellEnvelope, ToolDetailSections};

export function toolArgument(call: ToolCall): string {
  const input = call.input && typeof call.input === 'object' ? (call.input as Record<string, unknown>) : {};
  if (call.name === 'update_plan' && Array.isArray(input.plan)) {
    const steps = input.plan as {status?: unknown}[];
    return `${steps.filter(step => step?.status === 'completed').length}/${steps.length} completed`;
  }
  for (const key of ['cmd', 'path', 'pattern', 'description', 'url', 'name', 'id', 'session_id'])
    if (input[key] !== undefined) return String(input[key]);
  if (call.name === 'apply_patch' && typeof input.patch === 'string')
    return [...input.patch.matchAll(/^\*\*\* (?:Add File|Update File|Delete File): (.+)$/gm)]
      .map(match => match[1])
      .join(', ');
  return JSON.stringify(input).slice(0, 500);
}

export function toolState(result: ToolResult | undefined, live: boolean): string {
  if (!result) return live ? 'running' : 'stopped · no result';
  if (result.status === 'denied') return `denied${result.code ? ` · ${result.code}` : ''}`;
  if (
    result.status === 'error' ||
    (typeof result.exitCode === 'number' && result.exitCode !== 0) ||
    result.exitCode === null
  )
    return `error${result.code ? ` · ${result.code}` : ''}${result.exitCode !== undefined ? ` · exit ${result.exitCode ?? 'signal'}` : ''}`;
  return `${result.sessionId ? 'running' : 'ok'}${result.truncated ? ' · partial output' : ''}${result.sessionId ? ` · session ${result.sessionId}` : ''}${result.exitCode !== undefined ? ` · exit ${result.exitCode}` : ''}`;
}

export interface ToolDisplay {
  title: string;
  status: 'running' | 'ok' | 'error' | 'denied' | 'stopped';
  lines: string[];
}

export function toolDetailSections(
  call: ToolCall,
  result?: ToolResult,
  live = false,
  streamed = '',
  language: UiLanguage = 'en',
): ToolDetailSections {
  return buildToolDetailSections(
    call,
    result,
    toolDisplay(call, result, live, true, streamed, language),
    streamed,
    language,
  );
}

function firstLine(text: string): string {
  const [head = '', ...rest] = text.split('\n');
  return rest.length ? `${head}…` : head;
}

/** Các dòng `· Which color? → Red` của `request_user_input` đã trả lời; undefined nếu kết quả không phải câu trả lời. */
export function answeredQuestions(call: ToolCall, result?: ToolResult): string[] | undefined {
  if (call.name !== 'request_user_input' || result?.status !== 'ok') return undefined;
  try {
    const parsed = JSON.parse(result.content) as {answers?: Record<string, {answers?: unknown}>};
    if (!parsed.answers || typeof parsed.answers !== 'object') return undefined;
    const questions = (call.input as {questions?: {id?: string; question?: string}[]} | undefined)?.questions ?? [];
    return Object.entries(parsed.answers).map(([id, value]) => {
      const answers = Array.isArray(value?.answers) ? value.answers.map(String).join(', ') : '';
      return `· ${questions.find(question => question.id === id)?.question ?? id} → ${answers}`;
    });
  } catch {
    return undefined;
  }
}

export function formatMcpToolName(name: string): string | undefined {
  const match = /^mcp__(.+?)__(.+)$/.exec(name);
  return match ? `MCP(${match[1]} · ${match[2]})` : undefined;
}

export function resolveToolStatus(result: ToolResult | undefined, live: boolean): ToolDisplay['status'] {
  if (!result) return live ? 'running' : 'stopped';
  if (result.status === 'denied') return 'denied';
  if (
    result.status === 'error' ||
    (typeof result.exitCode === 'number' && result.exitCode !== 0) ||
    result.exitCode === null
  )
    return 'error';
  return result.sessionId ? 'running' : 'ok';
}

function inputArg(input: Record<string, unknown>, key: string, fallback = ''): string {
  return String(input[key] ?? fallback);
}

function resolveToolHeading(
  call: ToolCall,
  input: Record<string, unknown>,
  vi: boolean,
): {title: string; deniedLabel: string} {
  const tr = (en: string, vn: string) => (vi ? vn : en);
  switch (call.name) {
    case 'read': {
      const label = tr('Read', 'Đọc');
      return {title: `${label}(${toolArgument(call)})`, deniedLabel: label};
    }
    case 'glob': {
      const label = tr('Search', 'Tìm');
      return {
        title: `${label}(${tr('pattern', 'mẫu')}: ${JSON.stringify(inputArg(input, 'pattern', '**/*'))}, ${tr('path', 'đường dẫn')}: ${JSON.stringify(inputArg(input, 'path', '.'))})`,
        deniedLabel: label,
      };
    }
    case 'grep': {
      const label = tr('Search', 'Tìm');
      return {
        title: `${label}(${tr('pattern', 'mẫu')}: ${JSON.stringify(inputArg(input, 'pattern'))}, ${tr('path', 'đường dẫn')}: ${JSON.stringify(inputArg(input, 'path', '.'))})`,
        deniedLabel: label,
      };
    }
    case 'edit':
    case 'multiedit':
    case 'apply_patch': {
      const label = tr('Update', 'Sửa');
      return {title: `${label}(${toolArgument(call)})`, deniedLabel: label};
    }
    case 'write': {
      const label = tr('Write', 'Ghi');
      return {title: `${label}(${toolArgument(call)})`, deniedLabel: label};
    }
    case 'generate_image': {
      const label = tr('Generate Image', 'Tạo ảnh');
      return {title: `${label}(${toolArgument(call)})`, deniedLabel: label};
    }
    case 'exec_command':
      return {title: `Bash(${firstLine(inputArg(input, 'cmd'))})`, deniedLabel: 'Bash'};
    case 'write_stdin':
      return {title: 'Bash(stdin)', deniedLabel: 'Bash'};
    case 'web_fetch': {
      const label = tr('Fetch', 'Tải');
      return {title: `${label}(${inputArg(input, 'url')})`, deniedLabel: label};
    }
    case 'web_search': {
      const label = tr('Web Search', 'Tìm trên web');
      return {title: `${label}(${JSON.stringify(inputArg(input, 'query'))})`, deniedLabel: label};
    }
    case 'agent': {
      const label = tr('Task', 'Tác vụ');
      return {
        title: `${label}(${inputArg(input, 'description', inputArg(input, 'agent_type'))})`,
        deniedLabel: label,
      };
    }
    case 'update_plan': {
      const label = tr('Update Todos', 'Cập nhật việc cần làm');
      return {title: label, deniedLabel: label};
    }
    case 'enter_plan_mode': {
      const label = tr('Enter Plan Mode', 'Bật chế độ lập kế hoạch');
      return {title: label, deniedLabel: label};
    }
    case 'write_plan': {
      const label = tr('Write Plan', 'Ghi kế hoạch');
      return {title: label, deniedLabel: label};
    }
    case 'exit_plan_mode': {
      const label = tr('Propose Plan', 'Đề xuất kế hoạch');
      return {title: label, deniedLabel: label};
    }
    case 'lsp':
      return {title: `LSP(${inputArg(input, 'operation', inputArg(input, 'op'))})`, deniedLabel: 'LSP'};
    case 'skill':
      return {title: `Skill(${inputArg(input, 'name')})`, deniedLabel: 'Skill'};
    case 'request_user_input': {
      const label = tr('Questions', 'Câu hỏi');
      return {title: label, deniedLabel: label};
    }
    default: {
      const mcpTitle = formatMcpToolName(call.name);
      if (mcpTitle) return {title: mcpTitle, deniedLabel: mcpTitle};
      return {title: `${call.name}(${toolArgument(call)})`, deniedLabel: call.name};
    }
  }
}

/** Chỉ dùng cho hiển thị: tóm tắt lấy từ kết quả thực tế, không bao giờ từ bản sửa đề xuất. */
export function toolDisplay(
  call: ToolCall,
  result?: ToolResult,
  live = false,
  expanded = false,
  streamed = '',
  language: UiLanguage = 'en',
): ToolDisplay {
  const vi = language === 'vi';
  const tr = (en: string, vn: string) => (vi ? vn : en);
  const more = (count: number) => tr(`… +${count} lines (ctrl+o to expand)`, `… +${count} dòng (ctrl+o để mở rộng)`);
  const statusText = (status: ToolDisplay['status']) =>
    status === 'running'
      ? tr('Awaiting result…', 'Đang chờ kết quả…')
      : status === 'stopped'
        ? tr('Stopped without a result', 'Đã dừng khi chưa có kết quả')
        : tr('Done', 'Hoàn tất');
  const input = call.input && typeof call.input === 'object' ? (call.input as Record<string, unknown>) : {};
  const answered = answeredQuestions(call, result);
  const status = resolveToolStatus(result, live);
  if (answered) {
    return {title: tr("Answered Cosmew's questions:", 'Đã trả lời câu hỏi của Cosmew:'), status, lines: answered};
  }
  const {title, deniedLabel} = resolveToolHeading(call, input, vi);
  const content = (result?.content ?? streamed).slice(0, 262144);
  if (status === 'denied') {
    const reason =
      result?.code === 'APPROVAL_REVOKED'
        ? tr('needs a new approval', 'cần cấp quyền lại')
        : tr('denied', 'bị từ chối');
    return {title, status, lines: [`${deniedLabel} ${reason}`, ...(content ? [content] : [])]};
  }
  if (call.name === 'exec_command' || call.name === 'write_stdin') {
    const raw = content ? content.replace(/\n$/, '').split('\n') : [];
    if (expanded) return {title, status, lines: raw};
    // Chỉ bóc khung bao dispatcher đã biết, không bao giờ cắt đầu ra chương trình trông giống metadata.
    const parsed = parseShellEnvelope(raw);
    const output = parsed.outputLines;
    const preview = output.length > 4 ? [...output.slice(0, 4), more(output.length - 4)] : output;
    const error =
      status === 'error'
        ? typeof result?.exitCode === 'number' && result.exitCode !== 0
          ? `${tr('Error: Exit code', 'Lỗi: Mã thoát')} ${result.exitCode}`
          : `${tr('Error', 'Lỗi')}: ${parsed.isEnvelope ? parsed.head[0] : (result?.code ?? tr('Tool failed', 'Công cụ thất bại'))}`
        : undefined;
    return {
      title,
      status,
      lines: [...(error ? [error] : []), ...preview, ...(!error && !preview.length ? [statusText(status)] : [])],
    };
  }
  if (status === 'error') {
    const exit = result?.exitCode !== undefined ? ` (exit ${result.exitCode ?? 'signal'})` : '';
    return {
      title,
      status,
      lines: [`${tr('Error', 'Lỗi')}: ${content || result?.code || tr('Tool failed', 'Công cụ thất bại')}${exit}`],
    };
  }
  if (['edit', 'multiedit', 'apply_patch', 'write'].includes(call.name) && result) {
    const lines = formatFileChangeLines(call.name, result, language);
    if (lines) return {title, status, lines};
  }
  const raw = content ? content.replace(/\n$/, '').split('\n') : [];
  let lines = raw;
  if (result && !expanded) {
    const entries = raw.filter(line => line && !line.startsWith('['));
    if (call.name === 'read' && raw.some(line => /^\s*\d+\t/.test(line)))
      lines = [
        `${tr('Read', 'Đã đọc')} ${raw.filter(line => /^\s*\d+\t/.test(line)).length} ${tr('lines (ctrl+o to expand)', 'dòng (ctrl+o để mở rộng)')}`,
      ];
    else if (call.name === 'glob' || call.name === 'grep') {
      const files = call.name === 'glob' || input.output_mode === 'files_with_matches';
      const count = /^No (files matched|matches)\./.test(content)
        ? 0
        : files
          ? entries.length
          : input.output_mode === 'count'
            ? entries.reduce((n, line) => n + Number(/:(\d+)$/.exec(line)?.[1] ?? 0), 0)
            : entries.filter(line => /^.+:\d+:/.test(line)).length;
      lines = [
        `${tr('Found', 'Tìm thấy')} ${count} ${files ? tr('files', 'tệp') : tr('lines', 'dòng')}${result.truncated ? tr(' (partial results)', ' (kết quả một phần)') : ''} ${tr('(ctrl+o to expand)', '(ctrl+o để mở rộng)')}`,
      ];
    }
  }
  if (!expanded && lines === raw && raw.length > 4) lines = [...raw.slice(0, 4), more(raw.length - 4)];
  if (!lines.length) lines = [statusText(status)];
  return {title, status, lines};
}
