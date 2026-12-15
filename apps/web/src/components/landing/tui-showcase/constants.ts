import type {CSSProperties} from 'react';
import {
  COSMEW_MASCOT_FRAMES,
  type PermissionModeId,
  type PermissionModeSpec,
  type TuiThemePreset,
} from '@/lib/cosmew-theme';
import type {Locale} from '@/lib/site-config';
import type {OutputTone, PendingApproval, TaskItem} from '@/lib/tui/main';
import type {MascotPixel} from './types';

export const DECODED_MASCOT_FRAMES: readonly (readonly MascotPixel[])[] = COSMEW_MASCOT_FRAMES.map(frame => {
  const cells: MascotPixel[] = [];
  for (let row = 0; row < frame.length; row++) {
    const chars = [...(frame[row] ?? '')];
    for (let col = 0; col < chars.length; col++) {
      const ch = chars[col];
      if (ch === '█' || ch === '▀') cells.push({x: col, y: row * 2});
      if (ch === '█' || ch === '▄') cells.push({x: col, y: row * 2 + 1});
    }
  }
  return cells;
});

export const OUTPUT_TONE_CLASSES: Record<OutputTone, string> = {
  success:
    'border-(--tui-diff-add)/45 bg-[color-mix(in_srgb,var(--tui-diff-add)_8%,transparent)] text-(--tui-diff-add)',
  error:
    'border-(--tui-diff-remove)/50 bg-[color-mix(in_srgb,var(--tui-diff-remove)_10%,transparent)] text-(--tui-diff-remove)',
  warn: 'border-(--tui-accent)/45 bg-[color-mix(in_srgb,var(--tui-accent)_8%,transparent)] text-(--tui-accent)',
  neutral: 'border-(--tui-border) bg-(--tui-bg) text-(--tui-fg)',
};

export const TASK_STATUS_COLORS: Record<TaskItem['status'], string> = {
  running: 'text-(--tui-diff-add)',
  inspecting: 'text-(--tui-info)',
  stopped: 'text-(--tui-diff-remove)',
  cancelled: 'text-(--tui-diff-remove)',
  completed: 'text-(--tui-diff-add)',
};

export const TASK_STATUS_LABELS: Record<TaskItem['status'], Record<Locale, string>> = {
  running: {en: 'running', vi: 'đang chạy'},
  inspecting: {en: 'inspecting', vi: 'đang kiểm tra'},
  stopped: {en: 'stopped', vi: 'đã dừng'},
  cancelled: {en: 'cancelled', vi: 'đã hủy'},
  completed: {en: 'completed', vi: 'hoàn tất'},
};

export const MCP_GRID_COLS = 'grid min-w-[600px] grid-cols-[110px_115px_1fr_95px_185px] gap-2';
export const TASKS_GRID_COLS = 'grid min-w-[520px] grid-cols-[80px_130px_1fr_135px] gap-2';
export const PILL_BTN_CLS =
  'rounded-full border-(--tui-border) bg-(--tui-bg) px-3 text-(--tui-muted) shadow-none hover:border-(--tui-accent) hover:text-(--tui-fg)';
export const MINI_BTN_CLS =
  'cursor-pointer rounded border border-(--tui-border) bg-(--tui-bg) px-2 py-0.5 text-[10.5px]';

export const STARFIELD_ASCII =
  '  .       +         .             *       .        +         .\n' +
  '      *       .          +            .        .        *     \n' +
  '  .        .      +          *     .       +        .         ';

export function buildTuiStyle(activeTheme: TuiThemePreset, activeMode: PermissionModeSpec): CSSProperties {
  return {
    '--tui-bg': activeTheme.bg,
    '--tui-panel': activeTheme.panel,
    '--tui-elevated': activeTheme.elevated,
    '--tui-fg': activeTheme.fg,
    '--tui-muted': activeTheme.muted,
    '--tui-accent': activeTheme.accent,
    '--tui-border': activeTheme.border,
    '--tui-diff-add': activeTheme.diffAdded,
    '--tui-diff-remove': activeTheme.diffRemoved,
    '--tui-info': activeTheme.info,
    '--tui-mode': activeTheme.mode === 'light' ? activeMode.lightColor : activeMode.darkColor,
  } as CSSProperties;
}

export function getGateMessage(
  modeId: PermissionModeId,
  pendingApproval: PendingApproval | null,
  locale: Locale,
): string {
  const isVi = locale === 'vi';
  if (modeId === 'default') return pendingApproval?.summary[locale] ?? '';
  if (modeId === 'acceptEdits') {
    if (pendingApproval?.capability === 'bash') return pendingApproval.summary[locale];
    return isVi
      ? 'Đã tự duyệt sửa file trong workspace · chỉ hỏi lệnh shell'
      : 'Workspace file edit auto-approved · shell command still prompts';
  }
  return isVi
    ? 'Đang ở chế độ /plan · chặn mọi sửa file & thực thi shell'
    : 'Active /plan policy · all mutations and shell commands denied';
}
