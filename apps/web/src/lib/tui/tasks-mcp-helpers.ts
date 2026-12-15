import type {Locale} from '../site-config';
import {
  TERMINAL_TASK_STATUSES,
  type CommandExecutionContext,
  type CommandExecutionResult,
  type McpDoctorReport,
  type McpServerItem,
  type OutputTone,
  type SubagentFollowUpResult,
  type TaskItem,
  type TranscriptEntry,
} from '../tui-types';

export const txt = (locale: Locale, en: string, vi: string): string => (locale === 'vi' ? vi : en);

let uidCounter = 10;
export function nextTuiEntryId(prefix: string): string {
  uidCounter += 1;
  return `${prefix}-${uidCounter}`;
}

export function outEntry(tone: OutputTone, ...lines: string[]): TranscriptEntry {
  return {id: nextTuiEntryId('out'), kind: 'output', tone, lines};
}

export interface SlashInput {
  userEntry: TranscriptEntry;
  ctx: CommandExecutionContext;
  locale: Locale;
  rawCmd: string;
  argStr: string;
  argLower: string;
  rest: string[];
}

export type SlashHandler = (args: SlashInput) => CommandExecutionResult;

export const slashReply = (
  userEntry: TranscriptEntry,
  tone: OutputTone,
  lines: string[],
  extra: Omit<CommandExecutionResult, 'nextEntries'> = {},
): CommandExecutionResult => ({...extra, nextEntries: [userEntry, outEntry(tone, ...lines)]});

export function buildMcpDoctorReport(
  servers: readonly McpServerItem[],
  targetName: string,
  locale: Locale,
): McpDoctorReport {
  const server = servers.find(s => s.name === targetName);
  if (!server) {
    return {
      server: targetName,
      ok: false,
      line: txt(
        locale,
        `Server '${targetName}' not configured in ~/.cosmew/mcp.json`,
        `Không tìm thấy server '${targetName}' trong ~/.cosmew/mcp.json`,
      ),
    };
  }
  if (!server.enabled) {
    return {
      server: server.name,
      ok: false,
      line: txt(
        locale,
        `${server.name}: currently disabled — enable it in /mcp tab`,
        `${server.name}: đang tắt — bật lại trong tab /mcp để kết nối`,
      ),
    };
  }
  const authMsg =
    server.authKind === 'oauth'
      ? txt(locale, 'OAuth token valid (OS Keyring)', 'OAuth token hợp lệ (OS Keyring)')
      : txt(locale, 'transport ready · schema bounded (<= 8 KiB)', 'transport sẵn sàng · schema (<= 8 KiB)');
  return {
    server: server.name,
    ok: true,
    line: `${server.name}: ${txt(locale, 'status OK', 'trạng thái OK')} · ${server.toolsCount} tools · ${authMsg}`,
  };
}

export function createSubagentTask(
  tasks: readonly TaskItem[],
  opts: {
    target: string;
    status: 'running' | 'inspecting';
    elapsedSec: number;
    parentTurn: number;
    logs: (id: string) => readonly string[];
  },
): TaskItem {
  const id = `ag-0${tasks.filter(t => t.kind === 'subagent').length + 1}`;
  return {
    id,
    kind: 'subagent',
    label: 'subagent',
    target: opts.target,
    status: opts.status,
    elapsedSec: opts.elapsedSec,
    logs: opts.logs(id),
    rawPayload: `{"conversationId":"${id}","mode":"plan","parentTurn":${opts.parentTurn}}`,
  };
}

export function createShellTask(
  tasks: readonly TaskItem[],
  target: string,
  sandboxEnabled: boolean,
  locale: Locale = 'en',
): TaskItem {
  const id = `bg-0${tasks.filter(t => t.kind === 'shell').length + 1}`;
  return {
    id,
    kind: 'shell',
    label: txt(locale, 'shell (Ctrl+B)', 'shell (nền Ctrl+B)'),
    target,
    status: 'running',
    elapsedSec: 0.1,
    logs:
      locale === 'vi'
        ? [`$ ${target}`, `[ToolDispatcher] đã đẩy lệnh xuống nền /tasks (${id})`, 'đang chạy các tệp test...']
        : [`$ ${target}`, `[ToolDispatcher] moved command to background /tasks (${id})`, 'running test files...'],
    rawPayload: `{"taskId":"${id}","trigger":"Ctrl+B","sandbox":${sandboxEnabled}}`,
  };
}

const TASK_STATUS_VI: Record<TaskItem['status'], string> = {
  running: 'đang chạy',
  inspecting: 'đang kiểm tra',
  completed: 'hoàn tất',
  stopped: 'đã dừng',
  cancelled: 'đã hủy',
};

export function sendSubagentFollowUp(
  tasks: readonly TaskItem[],
  taskId: string,
  rawInstruction: string,
  locale: Locale,
): SubagentFollowUpResult {
  const instruction = rawInstruction.trim();
  if (!instruction) {
    return {
      accepted: false,
      tasks,
      notice: txt(locale, 'Follow-up instruction cannot be empty.', 'Nội dung chỉ thị không được để trống.'),
    };
  }

  const targetTask = tasks.find(task => task.id === taskId);
  if (!targetTask) {
    return {
      accepted: false,
      tasks,
      notice: txt(locale, `Subagent '${taskId}' was not found.`, `Không tìm thấy subagent '${taskId}'.`),
    };
  }

  if (targetTask.kind !== 'subagent') {
    return {
      accepted: false,
      tasks,
      notice: txt(
        locale,
        `Task '${targetTask.id}' is a shell process and cannot receive subagent instructions.`,
        `Tác vụ '${targetTask.id}' là shell nền, không phải subagent để nhận chỉ thị tiếp.`,
      ),
    };
  }

  if (TERMINAL_TASK_STATUSES.has(targetTask.status)) {
    const statusLabel = locale === 'vi' ? TASK_STATUS_VI[targetTask.status] : targetTask.status;
    return {
      accepted: false,
      tasks,
      notice: txt(
        locale,
        `Follow-up blocked: subagent ${targetTask.id} already terminated (status: ${statusLabel}). Spawn a new subagent instead.`,
        `Đã chặn gửi chỉ thị: subagent ${targetTask.id} đã kết thúc (trạng thái: ${statusLabel}). Hãy phái subagent mới nếu cần tiếp tục.`,
      ),
    };
  }

  const nextTasks = tasks.map(task =>
    task.id === taskId
      ? {
          ...task,
          status: 'completed' as const,
          logs: [
            ...task.logs,
            `[user -> ${task.id}] ${instruction}`,
            txt(
              locale,
              `[${task.id}] Verified follow-up instruction: 0 sandbox/symlink violations, checks green.`,
              `[${task.id}] Đã kiểm tra xong theo chỉ thị: 0 vi phạm sandbox/symlink, mọi test liên quan đạt.`,
            ),
          ],
        }
      : task,
  );

  return {
    accepted: true,
    tasks: nextTasks,
    notice: txt(locale, `Delivered follow-up to ${targetTask.id}.`, `Đã gửi chỉ thị tới ${targetTask.id}.`),
  };
}
