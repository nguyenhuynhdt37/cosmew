import type {ToolCall, ToolResult} from '@cosmew/contracts';
import type {UiLanguage} from '@cosmew/sdk';
import {buildToolDetailSections, formatFileChangeLines, type ToolDetailSections} from './tool-detail';

export type {ToolDetailSections};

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

/** `· Which color? → Red` lines of an answered `request_user_input`; undefined when the result is not an answer. */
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

/** Presentation only: summaries come from results, never from proposed edits. */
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
  const arg = (key: string, fallback = '') => String(input[key] ?? fallback);
  const path = toolArgument(call);
  const titles: Record<string, string> = {
    read: `${tr('Read', 'Đọc')}(${path})`,
    glob: `${tr('Search', 'Tìm')}(${tr('pattern', 'mẫu')}: ${JSON.stringify(arg('pattern', '**/*'))}, ${tr('path', 'đường dẫn')}: ${JSON.stringify(arg('path', '.'))})`,
    grep: `${tr('Search', 'Tìm')}(${tr('pattern', 'mẫu')}: ${JSON.stringify(arg('pattern'))}, ${tr('path', 'đường dẫn')}: ${JSON.stringify(arg('path', '.'))})`,
    edit: `${tr('Update', 'Sửa')}(${path})`,
    multiedit: `${tr('Update', 'Sửa')}(${path})`,
    apply_patch: `${tr('Update', 'Sửa')}(${path})`,
    write: `${tr('Write', 'Ghi')}(${path})`,
    generate_image: `${tr('Generate Image', 'Tạo ảnh')}(${path})`,
    exec_command: `Bash(${firstLine(arg('cmd'))})`,
    write_stdin: 'Bash(stdin)',
    web_fetch: `${tr('Fetch', 'Tải')}(${arg('url')})`,
    web_search: `${tr('Web Search', 'Tìm trên web')}(${JSON.stringify(arg('query'))})`,
    agent: `${tr('Task', 'Tác vụ')}(${arg('description', arg('agent_type'))})`,
    update_plan: tr('Update Todos', 'Cập nhật việc cần làm'),
    enter_plan_mode: tr('Enter Plan Mode', 'Bật chế độ lập kế hoạch'),
    write_plan: tr('Write Plan', 'Ghi kế hoạch'),
    exit_plan_mode: tr('Propose Plan', 'Đề xuất kế hoạch'),
    lsp: `LSP(${arg('operation', arg('op'))})`,
    skill: `Skill(${arg('name')})`,
    request_user_input: tr('Questions', 'Câu hỏi'),
  };
  const answered = answeredQuestions(call, result);
  const mcpTitle = formatMcpToolName(call.name);
  const title = answered
    ? tr("Answered Cosmew's questions:", 'Đã trả lời câu hỏi của Cosmew:')
    : (titles[call.name] ?? mcpTitle ?? `${call.name}(${path})`);
  const state = toolState(result, live);
  const status: ToolDisplay['status'] = state.startsWith('denied')
    ? 'denied'
    : state.startsWith('error')
      ? 'error'
      : state.startsWith('running')
        ? 'running'
        : result
          ? 'ok'
          : 'stopped';
  const content = (result?.content ?? streamed).slice(0, 262144);
  if (answered) return {title, status, lines: answered};
  if (status === 'denied') {
    const label = titles[call.name]?.split('(')[0] ?? mcpTitle ?? call.name;
    const reason =
      result?.code === 'APPROVAL_REVOKED'
        ? tr('needs a new approval', 'cần cấp quyền lại')
        : tr('denied', 'bị từ chối');
    return {title, status, lines: [`${label} ${reason}`, ...(content ? [content] : [])]};
  }
  if (call.name === 'exec_command' || call.name === 'write_stdin') {
    const raw = content ? content.replace(/\n$/, '').split('\n') : [];
    if (expanded) return {title, status, lines: raw};
    // Only strip the known dispatcher envelope, never metadata-like program output.
    const marker = raw.findIndex(line => /^Output(?: \(.*\))?:$/.test(line));
    const envelope =
      marker > 0 &&
      raw.slice(0, marker).some(line => line.startsWith('Wall time: ')) &&
      raw.slice(0, marker).some(line => line.startsWith('Output capture: '));
    const output = envelope ? raw.slice(marker + 1) : raw;
    const preview = output.length > 4 ? [...output.slice(0, 4), more(output.length - 4)] : output;
    const error =
      status === 'error'
        ? typeof result?.exitCode === 'number' && result.exitCode !== 0
          ? `${tr('Error: Exit code', 'Lỗi: Mã thoát')} ${result.exitCode}`
          : `${tr('Error', 'Lỗi')}: ${envelope ? raw[0] : (result?.code ?? tr('Tool failed', 'Công cụ thất bại'))}`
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
