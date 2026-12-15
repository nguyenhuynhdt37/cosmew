import type {JSX} from '@opentui/solid';
import type {DisplayMode, FutrynClient} from '@cosmew/sdk';
import {COSMEW_WORDMARK, type HeroSessionSummary} from './hero-logic';
import type {WelcomeUpdateHint} from './types';
import {safeText} from '../../ui/primitives/text-line';
import type {TranscriptNotice} from '../../ui/feedback/notices';

export const STAGE_QUICK_ACTIONS = [
  ['/model', 'model', 'mô hình'],
  ['/resume', 'sessions', 'phiên'],
  ['/view', 'view', 'chế độ xem'],
  ['/sandbox', '', ''],
  ['@file', 'files', 'tệp'],
  ['Shift+Tab', 'mode', 'chế độ'],
] as const;

export type StageQuickActionKey = (typeof STAGE_QUICK_ACTIONS)[number][0];

export const STARTER_PROMPTS = {
  en: ['Explain this codebase architecture', 'Review uncommitted git changes', 'Run tests and diagnose failures'],
  vi: [
    'Giải thích kiến trúc của mã nguồn này',
    'Xem lại các thay đổi Git chưa commit',
    'Chạy kiểm thử và tìm nguyên nhân lỗi',
  ],
} as const;

export const WORDMARK_WIDTH = Bun.stringWidth(COSMEW_WORDMARK[0]);
export const MASCOT_HEIGHT = COSMEW_WORDMARK.length;

export interface HomeStageProps {
  status: ReturnType<FutrynClient['status']>;
  width: number;
  rows: number;
  stageWidth: number;
  version?: string;
  displayMode?: DisplayMode;
  updateAvailable?: WelcomeUpdateHint | null;
  recentSessions?: readonly HeroSessionSummary[];
  skillCount?: number;
  mcpConnected?: number;
  mcpTotal?: number;
  animateMascot?: boolean;
  autocompleteOpen?: boolean;
  notices?: readonly TranscriptNotice[];
  toast?: string;
  warning?: string;
  exitKey?: string;
  textSelection?: boolean;
  selectionMessage?: string;
  sandboxBlockedOperations?: number;
  goalChip?: {label: string; active: boolean};
  composer: JSX.Element;
  onCommand?: (command: string) => void;
  onResumeSession?: (sessionId: string) => void;
  onPrefill?: (text: string) => void;
  onCycleMode?: () => void;
  onWarningClick?: () => void;
  onSandboxClick?: () => void;
  onGoalClick?: () => void;
}

export function normalizeLatestVersion(latestVersion?: string): string {
  return safeText(latestVersion ?? '')
    .replace(/^v/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function computeVisibleQuickActions(
  budget: number,
  tr: (en: string, vi: string) => string,
): [StageQuickActionKey, string][] {
  const out: [StageQuickActionKey, string][] = [];
  let used = 0;
  for (const [key, en, vi] of STAGE_QUICK_ACTIONS) {
    const label = tr(en, vi);
    const text = label ? `${key} ${label}` : key;
    const needed = Bun.stringWidth(text) + (out.length > 0 ? 3 : 0);
    if (used + needed > budget) continue;
    out.push([key, label]);
    used += needed;
  }
  return out;
}
