import type {ToolCall, ToolResult} from '@cosmew/contracts';
import type {UiLanguage} from '@cosmew/sdk';
import {diffStats, diffSummary} from '../../ui/content/diff-logic';
import {changeReceipt} from '../diff/logic';

export function formatFileChangeLines(
  callName: string,
  result: ToolResult,
  language: UiLanguage,
): string[] | undefined {
  const receipt = changeReceipt(result);
  if (!receipt.changes.length) return undefined;
  const vi = language === 'vi';
  const tr = (en: string, vn: string) => (vi ? vn : en);
  return receipt.changes.map(change => {
    const stats = diffStats(change.diff);
    const text =
      callName === 'write' && change.action === 'add'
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
  });
}

export interface ToolDetailSections {
  /** Hiển thị thành khối/dòng lệnh riêng khi có metadata mở rộng hoặc lệnh nhiều dòng. */
  command?: string;
  cwd?: string;
  exitLabel?: string;
  exitError?: boolean;
  duration?: string;
  notes: string[];
  outputHeading?: string;
  outputLines: string[];
}

export function formatToolDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;
}

export interface ParsedShellEnvelope {
  isEnvelope: boolean;
  marker: number;
  head: string[];
  outputHeading?: string;
  outputLines: string[];
}

export function isShellEnvelopeLine(line: string): boolean {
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

/** Bộ phân tích thuần dùng chung để chế độ shell gọn và mở rộng bóc cùng một khung bao của dispatcher. */
export function parseShellEnvelope(raw: readonly string[]): ParsedShellEnvelope {
  const marker = raw.findIndex(line => /^Output(?: \(.*\))?:$/.test(line));
  const head = marker > 0 ? raw.slice(0, marker) : [];
  const isEnvelope =
    marker > 0 &&
    head.every(isShellEnvelopeLine) &&
    head.some(
      line => line.startsWith('Wall time: ') || line.startsWith('Output capture: ') || line.startsWith('Exit code: '),
    );
  return {
    isEnvelope,
    marker,
    head: isEnvelope ? head : [],
    outputHeading: isEnvelope ? raw[marker] : undefined,
    outputLines: isEnvelope ? raw.slice(marker + 1) : [...raw],
  };
}

/** Các phần có cấu trúc cho chế độ xem tool mở rộng / Ctrl+O mà không đổi hợp đồng `toolDisplay` rút gọn. */
export function buildToolDetailSections(
  call: ToolCall,
  result: ToolResult | undefined,
  display: {status: 'running' | 'ok' | 'error' | 'denied' | 'stopped'; lines: string[]},
  streamed = '',
  language: UiLanguage = 'en',
): ToolDetailSections {
  const vi = language === 'vi';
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
  const parsed = parseShellEnvelope(raw);
  const {isEnvelope: envelope, head, outputLines} = parsed;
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
    envelope && parsed.outputHeading
      ? vi
        ? parsed.outputHeading === 'Output:'
          ? 'Đầu ra:'
          : 'Đầu ra (một phần):'
        : parsed.outputHeading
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
