import type {ToolResult, WorkspaceDiffBase, WorkspaceDiffFile, WorkspaceDiffReport} from '@cosmew/sdk';
import type {DiffLine} from '../../ui/content/diff-logic';
import {graphemes, safeText, stringCells, wrapText} from '../../ui/primitives/text-layout';
export interface ChangeReceipt {
  changes: {path: string; action: string; diff: string}[];
  diagnostics: string[];
  details: string[];
  partial: boolean;
}
/** Chỉ biên nhận thực thi mới xác nhận thay đổi đã áp dụng; đề xuất đầu vào thì không bao giờ. */
export function changeReceipt(result: ToolResult | undefined): ChangeReceipt {
  const partial = result?.status === 'error' && result.code === 'PARTIAL_APPLY';
  const empty: ChangeReceipt = {changes: [], diagnostics: [], details: [], partial};
  if (!result || (result.status !== 'ok' && !partial)) return empty;
  try {
    const receipt: unknown = JSON.parse(result.content);
    if (!receipt || typeof receipt !== 'object') return empty;
    const value = receipt as Record<string, unknown>;
    const strings = (key: string) =>
      Array.isArray(value[key])
        ? value[key].filter((item): item is string => typeof item === 'string').slice(0, 100)
        : [];
    return {
      partial,
      changes: (Array.isArray(value.changes) ? value.changes : [])
        .filter((change): change is Record<string, unknown> => !!change && typeof change === 'object')
        .filter(
          change => typeof change.path === 'string' && ['add', 'update', 'delete'].includes(String(change.action)),
        )
        .slice(0, 64)
        .map(change => ({
          path: String(change.path),
          action: String(change.action),
          diff: typeof change.diff === 'string' ? change.diff : '',
        })),
      diagnostics: strings('diagnostics'),
      details: [
        ...strings('createdDirectories').map(path => `Created directory ${path}`),
        ...(partial ? strings('remaining').map(path => `Not applied: ${path}`) : []),
        ...(typeof value.failureCode === 'string' ? [value.failureCode] : []),
      ],
    };
  } catch {
    return empty;
  }
}
export function workspaceUnifiedDiff(file: WorkspaceDiffFile): string {
  return file.lines
    .map(
      line =>
        (line.type === 'add' ? '+' : line.type === 'del' ? '-' : line.type === 'context' ? ' ' : '') + line.content,
    )
    .join('\n');
}

/** Suy luận ngôn ngữ tường minh; phần mở rộng chưa hỗ trợ giữ nguyên văn bản thuần. */
export function diffLanguage(path: string): string {
  const extension = path.split('.').at(-1)?.toLowerCase() ?? '';
  return (
    (
      {
        ts: 'typescript',
        tsx: 'typescript',
        js: 'javascript',
        jsx: 'javascript',
        json: 'json',
        py: 'python',
        rs: 'rust',
        go: 'go',
        sh: 'bash',
        css: 'css',
        html: 'html',
        md: 'markdown',
        yaml: 'yaml',
        yml: 'yaml',
      } as Record<string, string>
    )[extension] ?? ''
  );
}

/** Giữ nguyên đánh số của SDK và tiêu đề hunk thực. Snapshot session có thể chỉ có các dòng nguồn đánh số. */
export function workspaceViewRows(file: WorkspaceDiffFile): DiffLine[] {
  const rows: DiffLine[] = [];
  let first = 0;
  let hasHeader = false;
  let oldStart: number | undefined;
  let newStart: number | undefined;
  let oldCount = 0;
  let newCount = 0;
  const flush = () => {
    if (first < rows.length && !hasHeader) {
      rows.splice(first, 0, {kind: 'hunk', text: `@@ -${oldStart ?? 0},${oldCount} +${newStart ?? 0},${newCount} @@`});
    }
    first = rows.length;
    hasHeader = false;
    oldStart = newStart = undefined;
    oldCount = newCount = 0;
  };
  for (const line of file.lines) {
    if (line.type === 'hunk') {
      flush();
      if (line.content.startsWith('@@ ')) {
        hasHeader = true;
        rows.push({kind: 'hunk', text: line.content});
      } else rows.push({kind: 'meta', text: line.content});
      first = rows.length;
      continue;
    }
    const oldLine = line.oldLine ?? undefined;
    const newLine = line.newLine ?? undefined;
    if (
      (oldLine !== undefined && oldStart !== undefined && oldLine !== oldStart + oldCount) ||
      (newLine !== undefined && newStart !== undefined && newLine !== newStart + newCount)
    )
      flush();
    if (oldLine !== undefined) {
      oldStart ??= oldLine;
      oldCount++;
    }
    if (newLine !== undefined) {
      newStart ??= newLine;
      newCount++;
    }
    const kind = line.type === 'add' ? 'added' : line.type === 'del' ? 'removed' : 'context';
    const sign = line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' ';
    rows.push({kind, oldLine, newLine, text: sign + line.content});
  }
  flush();
  return rows;
}

export const DIFF_PANEL_MIN_COLUMNS = 110;
export const DIFF_PANEL_WIDTH = 54;
export const DIFF_PANEL_RESIZE_MESSAGE = 'Diff needs 110 columns (resize).';
export const DIFF_BASE_UNSUPPORTED = 'Comparison bases unavailable: this host does not expose diff base capabilities.';
export const DIFF_BASE_LABELS = {session: 'Current', uncommitted: 'Uncommitted', branch: 'Branch'} as const;
export const DIFF_FILE_STATUS_LABELS = {
  added: 'added',
  deleted: 'deleted',
  modified: 'modified',
  renamed: 'renamed',
  untracked: 'untracked',
} as const;
/** Bao gồm thanh ngăn dọc và một ô cuối: phần thân tham chiếu rộng 52 ô ở màn hình 120 cột. */
export function diffPanelLayout(columns: number, open: boolean) {
  const visible = open && columns >= DIFF_PANEL_MIN_COLUMNS;
  return {
    visible,
    mainWidth: Math.max(1, columns - (visible ? DIFF_PANEL_WIDTH : 0)),
    panelWidth: visible ? DIFF_PANEL_WIDTH : 0,
  };
}

export const diffFileStatusStyles = {
  added: {marker: 'A', token: 'diffAdded'},
  deleted: {marker: 'D', token: 'diffRemoved'},
  modified: {marker: 'M', token: 'warning'},
  renamed: {marker: 'R', token: 'info'},
  untracked: {marker: '?', token: 'info'},
} as const;

/** Cắt theo ô terminal, ưu tiên giữ tên tệp trước khi rút gọn đường dẫn thư mục. */
export function clipDiffPath(path: string, width: number) {
  const text = safeText(path).replace(/\n/g, ' ');
  if (stringCells(text) <= width) return text;
  let tail = '';
  let remaining = width - 1;
  for (const {segment} of Array.from(graphemes.segment(text)).reverse()) {
    remaining -= stringCells(segment);
    if (remaining < 0) break;
    tail = segment + tail;
  }
  return width > 0 ? `…${tail}` : '';
}

export const DIFF_LAYERS = ['all', 'staged', 'unstaged', 'untracked'] as const;
export type DiffLayer = (typeof DIFF_LAYERS)[number];

/** Tính mốc so sánh khả dụng tiếp theo và lý do bỏ qua (nếu có) để hiển thị thông báo nội tuyến. */
export function resolveNextDiffBase(
  report: WorkspaceDiffReport,
  direction: 1 | -1 = 1,
  canChangeBase = true,
): {base?: WorkspaceDiffBase; notice?: string} {
  if (!report.capabilities || !canChangeBase) {
    return {notice: report.message ?? DIFF_BASE_UNSUPPORTED};
  }
  const bases: WorkspaceDiffBase[] = ['session', 'uncommitted', 'branch'];
  const start = bases.indexOf(report.base ?? 'session');
  const skipped: string[] = [];
  for (let step = 1; step <= bases.length; step++) {
    const next = bases[(start + direction * step + bases.length) % bases.length]!;
    const capability = report.capabilities[next];
    if (capability.available) {
      return {base: next, notice: skipped.length ? skipped.join('; ') : undefined};
    }
    skipped.push(`${DIFF_BASE_LABELS[next]} unavailable: ${capability.reason ?? 'Unsupported'}`);
  }
  const reasons = [...new Set(bases.map(base => report.capabilities![base].reason ?? 'Unsupported'))];
  return {notice: reasons.length === 1 ? reasons[0]! : skipped.join('; ')};
}

/** Xuống dòng chuỗi thông báo thành các dòng terminal vật lý vừa với bề rộng `width` ô. */
export function wrapDiffNotice(notice: string | undefined, width: number): string[] {
  if (!notice) return [];
  const clean = safeText(notice);
  if (!clean.trim()) return [];
  return wrapText(clean, Math.max(1, Math.floor(width)));
}

/** Cân đối số dòng danh sách tệp và số dòng viewport diff trong thân hộp thoại có giới hạn. */
export function computeDiffDialogBodyLayout(options: {
  availableRows: number;
  fileCount: number;
  hasFile: boolean;
  hasGeneratedGroup: boolean;
  expanded: boolean;
}): {listRows: number; maxLines: number} {
  const budget = Math.max(1, Math.floor(options.availableRows));
  const generatedRows = options.hasGeneratedGroup ? 1 : 0;
  if (options.expanded) {
    return {listRows: 0, maxLines: Math.max(1, budget - (options.hasFile ? 2 : 0))};
  }
  if (!options.hasFile || options.fileCount <= 0) {
    return {listRows: 1, maxLines: Math.max(1, budget - generatedRows - 1)};
  }
  const diffChrome = 2;
  const room = Math.max(1, budget - diffChrome - generatedRows);
  const minDiffRows = room >= 5 ? 3 : room >= 3 ? 2 : 1;
  const maxListBudget = Math.max(1, Math.min(8, Math.floor(budget * 0.45), room - minDiffRows));
  if (options.fileCount <= maxListBudget) {
    const actualListRows = options.fileCount + generatedRows;
    return {listRows: options.fileCount, maxLines: Math.max(1, budget - actualListRows - diffChrome)};
  }
  const listRows = maxListBudget >= 3 ? maxListBudget - 2 : 1;
  const actualListRows = (maxListBudget >= 3 ? maxListBudget : 3) + generatedRows;
  return {listRows, maxLines: Math.max(1, budget - actualListRows - diffChrome)};
}
