import {effectiveAutoCompactThreshold, type PermissionMode} from '@cosmew/contracts';
import type {CosmewClient} from '@cosmew/sdk';
import {graphemes, textWidth} from '../../platform/input/text';

function clipCells(text: string, maxWidth: number): string {
  if (textWidth(text) <= maxWidth) return text;
  if (maxWidth <= 0) return '';
  if (maxWidth === 1) return '…';
  let result = '';
  let used = 0;
  for (const {segment} of graphemes(text)) {
    const size = textWidth(segment);
    if (used + size > maxWidth - 1) break;
    result += segment;
    used += size;
  }
  return `${result}…`;
}

export function compactShortcutLine(line: string): string {
  return line
    .replace('backslash (\\) then enter for newline', '\\ Enter newline')
    .replace(' for shell mode', ' shell')
    .replace(' for commands', ' commands')
    .replace(' for file paths', ' files')
    .replace(' for side question', ' side question')
    .replace(' to search history', ' history')
    .replace(' for newline', ' newline')
    .replace(' to clear input', ' clear / rewind')
    .replace(' to see full transcript', ' transcript')
    .replace(' to cycle modes', ' mode')
    .replace(' to change effort', ' effort')
    .replace(' to toggle tasks', ' tasks')
    .replace(' to switch model', ' model')
    .replace(' to stash prompt', ' stash')
    .replace(' to edit in $EDITOR', ' edit')
    .replace(' to send now', ' send now')
    .replace(' to ', ' ');
}

/** Phân bổ động độ rộng phím tắt 3 cột từ văn bản cột thực tế nhưng vẫn giữ khoảng cách cột >=2 ô. */
export function fitShortcutWidths(columns: readonly (readonly string[])[], contentWidth: number): number[] {
  if (!columns.length) return [];
  const room = Math.max(columns.length, Math.floor(contentWidth));
  const desired = columns.map((column, index) => {
    const maxLine = column.reduce((max, line) => Math.max(max, textWidth(line)), 1);
    return maxLine + (index < columns.length - 1 ? 2 : 0);
  });
  const totalDesired = desired.reduce((sum, w) => sum + w, 0);
  if (totalDesired <= room) {
    const extra = room - totalDesired;
    const perColumn = Math.floor(extra / columns.length);
    const widths = desired.map(w => w + perColumn);
    widths[widths.length - 1]! += extra - perColumn * columns.length;
    return widths;
  }
  const widths = desired.map(w => Math.max(1, Math.floor((w * room) / totalDesired)));
  let assigned = widths.reduce((sum, w) => sum + w, 0);
  for (let i = 0; assigned < room; i++) {
    widths[i % widths.length]!++;
    assigned++;
  }
  return widths;
}

/** Các hàng 2 cột cân bằng cho terminal rộng 64..95 cột, giữ khoảng cách >=2 dấu cách giữa các cột. */
export function twoColumnShortcutRows(columns: readonly (readonly string[])[], width: number): string[] {
  const all = columns.flat();
  if (!all.length) return [];
  const gap = 2;
  const leftWidth = Math.max(1, Math.floor((width - gap) / 2));
  const rightWidth = Math.max(1, width - gap - leftWidth);
  const mid = Math.ceil(all.length / 2);
  const left = all.slice(0, mid);
  const right = all.slice(mid);
  const fit = (text: string, limit: number) =>
    clipCells(textWidth(text) <= limit ? text : compactShortcutLine(text), limit);
  return Array.from({length: mid}, (_, row) => {
    const leftText = fit(left[row] ?? '', leftWidth);
    const rightRaw = right[row];
    if (!rightRaw) return leftText;
    const rightText = fit(rightRaw, rightWidth);
    return `${leftText}${' '.repeat(Math.max(gap, leftWidth + gap - textWidth(leftText)))}${rightText}`;
  });
}
/** Mười ô ký tự, cùng ký hiệu với báo cáo ngữ cảnh, để phần trăm hiện dạng thanh thay vì con số khó thấy. */
export function contextCells(percent: number | null, cells = 10): string {
  const room = Math.max(1, cells);
  if (percent == null || !Number.isFinite(percent)) return '-'.repeat(room);
  const filled = Math.round((Math.max(0, Math.min(100, percent)) / 100) * room);
  return `${'='.repeat(filled)}${'-'.repeat(room - filled)}`;
}
export function formatTokens(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '?';
  const n = Math.max(0, Math.floor(value));
  if (n < 1000) return String(n);
  if (n < 10_000) return `${(n / 1000).toFixed(1)}k`;
  return `${Math.round(n / 1000)}k`;
}
/** Nhãn chế độ (có màu) và gợi ý xoay vòng mờ theo sau; câu chữ theo bản tham chiếu (spec 2). */
export function modeParts(mode: PermissionMode, language: 'en' | 'vi' = 'en'): {label: string; hint: string} {
  if (language === 'vi') {
    const hint = ' (Shift+Tab để đổi chế độ)';
    switch (mode) {
      case 'acceptEdits':
        return {label: '⏵⏵ tự duyệt sửa tệp', hint};
      case 'plan':
        return {label: '⏸ lập kế hoạch', hint};
      case 'bypassPermissions':
        return {label: '⏵⏵ bỏ qua hỏi quyền', hint};
      default:
        return {label: '⏸ hỏi quyền', hint: ''};
    }
  }
  switch (mode) {
    case 'acceptEdits':
      return {label: '⏵⏵ accept edits on', hint: ' (shift+tab to cycle)'};
    case 'plan':
      return {label: '⏸ plan mode on', hint: ' (shift+tab to cycle)'};
    case 'bypassPermissions':
      return {label: '⏵⏵ bypass permissions on', hint: ' (shift+tab to cycle)'};
    default:
      return {label: '⏸ manual mode on', hint: ''};
  }
}
export function modeLine(mode: PermissionMode): string {
  const {label, hint} = modeParts(mode);
  return label + hint;
}
/** Các phần `← 1 agent` / `2 shells` đứng sau chế độ và `esc to interrupt`, nối nhau bằng ` · `. */
export function footerSuffix(
  options: {busy?: boolean; agents?: number; shells?: number},
  language: 'en' | 'vi' = 'en',
): string[] {
  const parts: string[] = [];
  if (options.busy) parts.push(language === 'vi' ? 'Esc để dừng' : 'esc to interrupt');
  const agents = Math.max(0, Math.floor(options.agents ?? 0));
  const shells = Math.max(0, Math.floor(options.shells ?? 0));
  if (shells) parts.push(`${shells} shell${shells === 1 ? '' : 's'}`);
  if (agents) parts.push(language === 'vi' ? `← ${agents} tác nhân` : `← ${agents} agent${agents === 1 ? '' : 's'}`);
  if (shells || agents) parts.push(language === 'vi' ? '↓ để quản lý' : '↓ to manage');
  return parts;
}
/** Độ rộng cột của bảng `?`: 24 và 35 ô ở độ rộng tham chiếu, chia ba khi hẹp hơn. */
export function shortcutWidths(contentWidth: number): [number, number, number] {
  if (contentWidth >= 24 + 35 + 26) return [24, 35, contentWidth - 59];
  const third = Math.floor(contentWidth / 3);
  return [third, third, contentWidth - third * 2];
}
/** Chỉ số đo hiện tại từ SDK mới được kích hoạt cảnh báo; ước lượng không phải mức sử dụng thực. */
export function contextLeft(context: ReturnType<CosmewClient['context']>): number | null {
  const measured = context.lastMeasured;
  if (
    context.autoCompact === false ||
    !context.measuredCurrentHistory ||
    measured?.source === 'estimate' ||
    measured?.usedTokens == null ||
    measured.limitTokens == null ||
    !Number.isFinite(measured.usedTokens) ||
    !Number.isFinite(measured.limitTokens)
  )
    return null;
  const usable = measured.limitTokens - context.outputReserve;
  if (usable <= 0) return null;
  const sameLimit = context.limitTokens == null || context.limitTokens === measured.limitTokens;
  const threshold =
    sameLimit && context.autoCompactThresholdTokens != null && context.autoCompactThresholdTokens > 0
      ? context.autoCompactThresholdTokens
      : effectiveAutoCompactThreshold(usable);
  if (threshold <= 0) return null;
  const left = Math.max(0, Math.min(100, Math.floor(((threshold - measured.usedTokens) / threshold) * 100)));
  return left < 20 ? left : null;
}
