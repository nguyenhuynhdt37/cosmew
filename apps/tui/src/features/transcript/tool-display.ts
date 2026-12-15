import {changeReceipt} from '../diff/logic';
import {diffStats, diffSummary} from '../../ui/content/diff-logic';
import type {ToolCall, ToolResult} from '@cosmew/contracts';
import type {UiLanguage} from '@cosmew/sdk';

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

export interface ToolDetailSections {
  /** Shown as a dedicated command block/line when expanded metadata or multiline command is present. */
  command?: string;
  cwd?: string;
  exitLabel?: string;
  exitError?: boolean;
  duration?: string;
  notes: string[];
  outputHeading?: string;
  outputLines: string[];
}

function formatToolDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;
}

function isShellEnvelopeLine(line: string): boolean {
  return (
    /^Exit code: -?\d+$/.test(line) ||
    /^Running session: /.test(line) ||
    /^Timed out /.test(line) ||
    /^The original session hard deadline expired/.test(line) ||
    /^Cancelled\b/.test(line) ||
    /^Process (?:exited|ended|completion)/.test(line) ||
    /^The sandbox likely denied /.test(line) ||
    /^Wall time: /.test(line) ||
    /^Leader exit: /.test(line) ||
    /^Descendant termination: /.test(line) ||
    /^Output capture: /.test(line)
  );
}

/** Structured sections for expanded / Ctrl+O tool views without altering compact `toolDisplay` contracts. */
export function toolDetailSections(
  call: ToolCall,
  result?: ToolResult,
  live = false,
  streamed = '',
  language: UiLanguage = 'en',
): ToolDetailSections {
  const vi = language === 'vi';
  const display = toolDisplay(call, result, live, true, streamed, language);
  const input = call.input && typeof call.input === 'object' ? (call.input as Record<string, unknown>) : {};
  const shell = call.name === 'exec_command' || call.name === 'write_stdin';
  if (!shell) {
    const duration = typeof result?.durationMs === 'number' ? formatToolDuration(result.durationMs) : undefined;
    return {
      ...(duration ? {duration} : {}),
      notes: [],
      outputLines: display.lines,
    };
  }
  const cmd = call.name === 'exec_command' && typeof input.cmd === 'string' ? input.cmd : undefined;
  const rawCwd =
    typeof input.workdir === 'string' && input.workdir.trim()
      ? input.workdir.trim()
      : typeof input.cwd === 'string' && input.cwd.trim()
        ? input.cwd.trim()
        : undefined;
  const content = (result?.content ?? streamed).slice(0, 262144);
  const raw = content ? content.replace(/\n$/, '').split('\n') : [];
  const marker = raw.findIndex(line => /^Output(?: \(.*\))?:$/.test(line));
  const head = marker > 0 ? raw.slice(0, marker) : [];
  const envelope =
    marker > 0 &&
    head.every(isShellEnvelopeLine) &&
    head.some(
      line => line.startsWith('Wall time: ') || line.startsWith('Output capture: ') || line.startsWith('Exit code: '),
    );
  const outputLines = envelope ? raw.slice(marker + 1) : raw;
  const exitMatch = head.find(line => /^Exit code: (-?\d+)$/.test(line));
  const parsedExit = exitMatch ? Number(/^Exit code: (-?\d+)$/.exec(exitMatch)![1]) : undefined;
  const exitCode = result?.exitCode !== undefined ? result.exitCode : parsedExit;
  const wallLine = head.find(line => line.startsWith('Wall time: '));
  const duration = wallLine
    ? wallLine.slice('Wall time: '.length).trim()
    : typeof result?.durationMs === 'number'
      ? formatToolDuration(result.durationMs)
      : undefined;
  const notes = envelope
    ? head.filter(
        line =>
          !line.startsWith('Exit code: ') &&
          !line.startsWith('Wall time: ') &&
          !line.startsWith('Leader exit: ') &&
          !line.startsWith('Descendant termination: ') &&
          !line.startsWith('Output capture: '),
      )
    : [];
  let exitLabel: string | undefined;
  let exitError = false;
  if (result?.status === 'denied') {
    exitLabel =
      result.code === 'APPROVAL_REVOKED'
        ? vi
          ? 'Cần cấp quyền lại'
          : 'Needs a new approval'
        : vi
          ? 'Bị từ chối'
          : 'Denied';
    exitError = true;
  } else if (exitCode === null) {
    exitLabel = vi ? 'Đã thoát do tín hiệu' : 'Exited by signal';
    exitError = true;
  } else if (typeof exitCode === 'number') {
    exitLabel = `${vi ? 'Mã thoát' : 'Exit'} ${exitCode}`;
    exitError = exitCode !== 0;
  } else if (result?.status === 'error') {
    exitLabel = [vi ? 'Lỗi' : 'Error', result.code].filter(Boolean).join(' · ');
    exitError = true;
  }
  const hasMeta = Boolean(rawCwd || exitLabel || duration || notes.length || envelope);
  const outputHeading =
    envelope && raw[marker]
      ? vi
        ? raw[marker] === 'Output:'
          ? 'Đầu ra:'
          : 'Đầu ra (một phần):'
        : raw[marker]
      : hasMeta && outputLines.length > 0
        ? result?.truncated
          ? vi
            ? 'Đầu ra (một phần):'
            : 'Output (partial):'
          : vi
            ? 'Đầu ra:'
            : 'Output:'
        : undefined;
  return {
    ...(cmd && (cmd.includes('\n') || hasMeta) ? {command: cmd} : {}),
    ...(rawCwd ? {cwd: rawCwd} : {}),
    ...(exitLabel ? {exitLabel, exitError} : {}),
    ...(duration ? {duration} : {}),
    notes,
    ...(outputHeading ? {outputHeading} : {}),
    outputLines:
      result?.status === 'denied' && !outputLines.length
        ? display.lines
        : !outputLines.length && hasMeta
          ? [
              display.status === 'running'
                ? vi
                  ? 'Đang chờ kết quả…'
                  : 'Awaiting result…'
                : vi
                  ? '(không có đầu ra)'
                  : '(no output)',
            ]
          : outputLines,
  };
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
  const status = state.startsWith('denied')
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
  if (status === 'denied')
    return {
      title,
      status,
      lines: [
        `${titles[call.name]?.split('(')[0] ?? mcpTitle ?? call.name} ${result?.code === 'APPROVAL_REVOKED' ? tr('needs a new approval', 'cần cấp quyền lại') : tr('denied', 'bị từ chối')}`,
        ...(content ? [content] : []),
      ],
    };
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
  if (status === 'error')
    return {
      title,
      status,
      lines: [
        `${tr('Error', 'Lỗi')}: ${content || result?.code || tr('Tool failed', 'Công cụ thất bại')}${result?.exitCode !== undefined ? ` (exit ${result.exitCode ?? 'signal'})` : ''}`,
      ],
    };
  if (['edit', 'multiedit', 'apply_patch', 'write'].includes(call.name) && result) {
    const receipt = changeReceipt(result);
    if (receipt.changes.length)
      return {
        title,
        status,
        lines: receipt.changes.map(change => {
          const stats = diffStats(change.diff);
          const text =
            call.name === 'write' && change.action === 'add'
              ? `${tr('Wrote', 'Đã ghi')} ${stats.added} ${tr(stats.added === 1 ? 'line' : 'lines', 'dòng')} ${tr('to', 'vào')} ${change.path}`
              : change.action === 'delete'
                ? `${tr('Deleted', 'Đã xóa')} ${change.path}`
                : vi
                  ? [stats.added ? `Thêm ${stats.added} dòng` : '', stats.removed ? `xóa ${stats.removed} dòng` : '']
                      .filter(Boolean)
                      .join(', ') || 'Không có thay đổi'
                  : diffSummary(stats);
          return receipt.changes.length > 1 && change.action !== 'delete' && !text.includes(change.path)
            ? `${change.path}: ${text}`
            : text;
        }),
      };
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
