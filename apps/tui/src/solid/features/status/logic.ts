import {effectiveAutoCompactThreshold, type PermissionMode} from '@cosmew/contracts';
import type {FutrynClient} from '@cosmew/sdk';
export {compactShortcutLine, fitShortcutWidths, twoColumnShortcutRows} from '../../../core/features/status/logic';
/** Ten cells, same marks as the context report, so a percent is a bar instead of a buried number. */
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
/** Mode label (coloured) and the dim cycle hint that follows it; wording is the reference's (spec 2). */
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
/** `← 1 agent` / `2 shells` pieces that follow the mode and `esc to interrupt`, joined by ` · `. */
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
/** Column widths of the `?` table: 24 and 35 cells at the reference width, thirds when narrower. */
export function shortcutWidths(contentWidth: number): [number, number, number] {
  if (contentWidth >= 24 + 35 + 26) return [24, 35, contentWidth - 59];
  const third = Math.floor(contentWidth / 3);
  return [third, third, contentWidth - third * 2];
}
/** Only a current SDK measurement may trigger the warning; estimates are not usage. */
export function contextLeft(context: ReturnType<FutrynClient['context']>): number | null {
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
