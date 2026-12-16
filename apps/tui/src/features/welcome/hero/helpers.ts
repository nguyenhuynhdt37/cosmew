import {basename} from 'node:path';
import {cosmewMascotWidth} from '../../../theme/cosmew-mascot';
import {safeText} from '../../../ui/primitives/text-line';
import type {HeroQuickStartKey} from '../types';
import {COSMEW_WORDMARK, heroLayout} from './logic';

export const HERO_QUICK_START: readonly (readonly [HeroQuickStartKey, string, string])[] = [
  ['/model', 'Switch model & effort', 'Đổi mô hình và mức suy luận'],
  ['/resume', 'Continue a session', 'Tiếp tục phiên'],
  ['/view', 'Switch Inline / Fullscreen', 'Đổi chế độ hiển thị'],
  ['/sandbox', 'Toggle OS sandbox', 'Bật/tắt sandbox'],
  ['@file', 'Attach file context', 'Đính kèm tệp'],
  ['Shift+Tab', 'Cycle permission mode', 'Đổi chế độ quyền'],
];

export const HERO_HEADER_SHORTCUTS = [
  ['/help', 'All commands & guides', 'Lệnh và hướng dẫn'],
  ['/config', 'Settings & appearance', 'Cài đặt và giao diện'],
  ['/usage', 'Context & session cost', 'Ngữ cảnh và chi phí'],
] as const;

export const HERO_EXPLORE_COMMANDS = [
  ['/diff', 'Review workspace changes', 'Xem thay đổi trong dự án'],
  ['/mcp', 'Manage MCP servers', 'Quản lý máy chủ MCP'],
  ['/skills', 'Browse installed skills', 'Xem kỹ năng đã cài'],
  ['/memory', 'Project & user memories', 'Bộ nhớ dự án và người dùng'],
  ['/theme', 'Switch color theme', 'Đổi chủ đề màu'],
  ['/tasks', 'Background tasks & agents', 'Tác vụ nền và tác nhân'],
] as const;

export const WORDMARK_WIDTH = Bun.stringWidth(COSMEW_WORDMARK[0]);
export const MASCOT_HEIGHT = COSMEW_WORDMARK.length;
export const LABEL_WIDTH = 8;

export interface HeroLayoutMetrics {
  mode: ReturnType<typeof heroLayout>;
  full: boolean;
  padX: number;
  panelWidth: number;
  innerWidth: number;
  threeCol: boolean;
  middleWidth: number;
  rightWidth: number;
  leftWidth: number;
  thirdWidth: number;
  mascotWidth: number;
  brandWidth: number;
  headerAsideWidth: number;
}

export function computeHeroLayoutMetrics(width: number, rows: number): HeroLayoutMetrics {
  const mode = heroLayout(width, rows);
  const full = mode === 'full';
  const padX = width >= 12 ? 2 : width >= 6 ? 1 : 0;
  const panelWidth = Math.max(1, width - padX * 2);
  const innerWidth = panelWidth;
  const threeCol = full && innerWidth >= 132;
  const middleWidth = Math.min(40, Math.max(34, Math.floor(Math.max(1, innerWidth - 6) * 0.27)));
  const rightWidth = threeCol ? middleWidth : Math.min(42, Math.max(34, Math.floor((innerWidth - 3) * 0.38)));
  const leftWidth = threeCol
    ? Math.max(1, Math.floor(Math.max(1, innerWidth - 6 - middleWidth) * 0.52))
    : Math.max(1, innerWidth - rightWidth - 3);
  const thirdWidth = Math.max(1, innerWidth - 6 - leftWidth - middleWidth);
  const mascotWidth = cosmewMascotWidth(panelWidth);
  const brandWidth = mascotWidth + 2 + WORDMARK_WIDTH;
  const room = innerWidth - brandWidth - 3;
  const headerAsideWidth = full && room >= 30 ? Math.min(38, room) : 0;

  return {
    mode,
    full,
    padX,
    panelWidth,
    innerWidth,
    threeCol,
    middleWidth,
    rightWidth,
    leftWidth,
    thirdWidth,
    mascotWidth,
    brandWidth,
    headerAsideWidth,
  };
}

export function computeHeroTopPad(params: {
  inline?: boolean;
  availableRows?: number;
  rows: number;
  full: boolean;
  hasAction: boolean;
  recentCount: number;
}): number {
  if (params.inline || params.availableRows === undefined) return 0;
  const bodyRows = params.full ? 1 + HERO_QUICK_START.length : 5;
  const contentHeight =
    1 + // đường kẻ trên
    MASCOT_HEIGHT +
    (params.full ? 1 + Number(params.hasAction) : 0) +
    1 + // đường chia giữa
    bodyRows +
    (params.recentCount ? 2 + params.recentCount : 0) +
    1; // đường kẻ dưới
  const slack = Math.max(0, params.rows - contentHeight);
  return Math.max(0, Math.floor(slack * 0.36));
}

export function resolveWorkspaceName(workspace: string): string {
  const raw = workspace || '.';
  return safeText(basename(raw) || raw)
    .replace(/\s+/g, ' ')
    .trim();
}
