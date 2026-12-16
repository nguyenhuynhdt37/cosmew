import {isFileChangeTool, type ToolCall} from '@cosmew/contracts';
import type {UiLanguage} from '@cosmew/sdk';
import {changeReceipt} from '../diff/logic';
import {diffStats} from '../../ui/content/diff-logic';
import {safeText, truncateText} from '../../ui/primitives/text-layout';
import type {TranscriptItem} from './model';
import {toolArgument} from './tool-display';

export interface ActiveProgressDescription {
  verb: string;
  activeTools: number;
}

export interface TurnFileChangeSummary {
  files: readonly string[];
  additions: number;
  deletions: number;
}

function compactArg(raw: string, maxChars = 34): string {
  const clean = safeText(raw).replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return truncateText(clean, maxChars);
}

function compactPath(raw: string, maxChars = 32): string {
  const clean = safeText(raw).replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= maxChars) return clean;
  const parts = clean.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 2) return truncateText(clean, maxChars);
  const tail = parts.slice(-2).join('/');
  return tail.length <= maxChars - 2 ? `…/${tail}` : truncateText(parts.at(-1)!, maxChars);
}

export function formatSingleToolProgress(call: ToolCall, language: UiLanguage = 'en'): string {
  const arg = toolArgument(call);
  const label = (en: string, vi: string) => (language === 'vi' ? vi : en);
  switch (call.name) {
    case 'read':
      return `${label('Reading', 'Đang đọc')} ${arg ? compactPath(arg) : label('file', 'tệp')}`;
    case 'edit':
    case 'apply_patch':
      return `${label('Editing', 'Đang sửa')} ${arg ? compactPath(arg) : label('file', 'tệp')}`;
    case 'write':
      return `${label('Writing', 'Đang ghi')} ${arg ? compactPath(arg) : label('file', 'tệp')}`;
    case 'generate_image': {
      const input = call.input && typeof call.input === 'object' ? (call.input as Record<string, unknown>) : {};
      const target = typeof input.path === 'string' && input.path.trim() ? compactPath(input.path) : '';
      return target
        ? `${label('Generating image', 'Đang tạo ảnh')} ${target}`
        : label('Generating image', 'Đang tạo ảnh');
    }
    case 'exec_command':
    case 'write_stdin':
      return `${label('Running', 'Đang chạy')} ${arg ? compactArg(arg, 30) : label('command', 'lệnh')}`;
    case 'grep':
      return `${label('Searching', 'Đang tìm')} ${arg ? compactArg(arg, 28) : label('codebase', 'trong mã nguồn')}`;
    case 'glob':
      return `${label('Finding', 'Đang tìm')} ${arg ? compactArg(arg, 28) : label('files', 'tệp')}`;
    case 'web_search':
      return `${label('Searching web', 'Đang tìm trên web')}${arg ? `: ${compactArg(arg, 24)}` : ''}`;
    case 'web_fetch':
      return `${label('Fetching', 'Đang tải')} ${arg ? compactArg(arg, 28) : label('page', 'trang')}`;
    case 'agent':
      return arg
        ? `${label('Subagent', 'Tác nhân phụ')}: ${compactArg(arg, 28)}`
        : label('Running subagent', 'Đang chạy tác nhân phụ');
    case 'lsp':
    case 'lsp_rename':
      return `${label('Analyzing', 'Đang phân tích')} ${arg ? compactPath(arg) : label('code', 'mã nguồn')}`;
    case 'update_plan':
      return label('Updating plan', 'Đang cập nhật kế hoạch');
    default: {
      if (call.name.startsWith('mcp__')) {
        const segments = call.name.split('__').filter(Boolean);
        const shortName = segments.length >= 3 ? `${segments[1]}:${segments.slice(2).join('_')}` : call.name;
        return `${label('Running', 'Đang chạy')} ${compactArg(shortName, 30)}`;
      }
      return `${label('Running', 'Đang chạy')} ${call.name}${arg ? ` (${compactArg(arg, 22)})` : ''}`;
    }
  }
}

/** Suy ra nhãn hoạt động cụ thể, trung thực trực tiếp từ các tool call đang chạy và pha của provider. */
export function describeActiveProgress(
  item: TranscriptItem | undefined,
  phase: string | undefined,
  thinking: boolean,
  language: UiLanguage = 'en',
): ActiveProgressDescription {
  const calls = item?.toolCalls;
  if (calls?.length) {
    const completed = new Set((item?.toolResults ?? []).map(result => result.callId));
    const pending = calls.filter(call => !completed.has(call.id));
    if (pending.length === 1) {
      return {verb: formatSingleToolProgress(pending[0]!, language), activeTools: 1};
    }
    if (pending.length > 1) {
      return {
        verb: `${formatSingleToolProgress(pending[0]!, language)} (+${pending.length - 1} ${language === 'vi' ? 'nữa' : 'more'})`,
        activeTools: pending.length,
      };
    }
  }
  const vi = language === 'vi';
  if (phase === 'streaming') return {verb: vi ? 'Đang trả lời' : 'Responding', activeTools: 0};
  if (phase === 'reasoning' || thinking) return {verb: vi ? 'Đang suy nghĩ' : 'Thinking', activeTools: 0};
  if (phase === 'tool') return {verb: vi ? 'Đang chạy công cụ' : 'Running tools', activeTools: 0};
  return {verb: vi ? 'Đang làm việc' : 'Working', activeTools: 0};
}

/** Tổng hợp các thay đổi tệp thực tế đã ghi nhận trong một turn trợ lý đã hoàn tất. */
export function summarizeTurnFileChanges(item: TranscriptItem): TurnFileChangeSummary | undefined {
  if (item.role !== 'assistant' || item.streaming || !item.toolResults?.length) return undefined;
  const files: string[] = [];
  const seen = new Set<string>();
  let additions = 0;
  let deletions = 0;
  for (const result of item.toolResults) {
    if (!isFileChangeTool(result.name)) continue;
    if (result.status !== 'ok' && result.code !== 'PARTIAL_APPLY') continue;
    const receipt = changeReceipt(result);
    for (const change of receipt.changes) {
      const path = safeText(change.path).trim();
      if (path && !seen.has(path)) {
        seen.add(path);
        files.push(path);
      }
      const stats = diffStats(change.diff);
      additions += stats.added;
      deletions += stats.removed;
    }
  }
  if (!files.length) return undefined;
  return {files, additions, deletions};
}

/** Định dạng dải tóm tắt thay đổi tệp gọn gàng, dễ quét kèm các hành động tiếp theo dễ khám phá. */
export function formatTurnFileChanges(
  summary: TurnFileChangeSummary,
  width: number,
  language: UiLanguage = 'en',
): string {
  const vi = language === 'vi';
  const countLabel = `${summary.files.length} ${vi ? 'tệp' : summary.files.length === 1 ? 'file' : 'files'}`;
  const statLabel = `+${summary.additions} -${summary.deletions}`;
  const header = `${vi ? 'Đã sửa' : 'Changed'} ${countLabel} (${statLabel})`;
  const actions =
    width >= 62
      ? vi
        ? ' · /diff để xem · /undo để hoàn tác'
        : ' · /diff to review · /undo to revert'
      : width >= 44
        ? ' · /diff · /undo'
        : '';
  if (width < 52) return truncateText(`${header}${actions}`, Math.max(1, width));
  const maxShown = summary.files.length <= 3 ? summary.files.length : 2;
  const listed = summary.files.slice(0, maxShown).map(file => compactPath(file, 26));
  const extra = summary.files.length - listed.length;
  const filePart = extra > 0 ? `${listed.join(', ')} +${extra} ${vi ? 'tệp nữa' : 'more'}` : listed.join(', ');
  const full = `${header}: ${filePart}${actions}`;
  if (Bun.stringWidth(full) <= width) return full;
  return truncateText(`${header}${actions}`, Math.max(1, width));
}
