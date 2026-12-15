import type {MouseEvent} from '@opentui/core';
import {createMemo} from 'solid-js';
import type {PermissionMode} from '@cosmew/contracts';
import {version} from '../../../../package.json';
import {useInputEnabled} from '../../../contexts/input-scope';
import {useTheme} from '../../../contexts/theme';
import {useTranslateText, useUiLanguage} from '../../../contexts/ui-language';
import {cosmewMascotWidth} from '../../../theme/cosmew-mascot';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {modeParts} from '../../status/logic';
import {COSMEW_WORDMARK, formatExtensionsSummary, heroWordmarkColors, permissionModeBadge} from '../hero/logic';
import {activateHeroAction, dispatchQuickStartKey, normalizeUpdateVersion, resolveWelcomeReadiness} from '../logic';
import type {HomeStageProps, StageQuickActionKey} from '../types';

export const STAGE_QUICK_ACTIONS: readonly (readonly [StageQuickActionKey, string, string])[] = [
  ['/model', 'model', 'mô hình'],
  ['/resume', 'sessions', 'phiên'],
  ['/view', 'view', 'chế độ xem'],
  ['/sandbox', '', ''],
  ['@file', 'files', 'tệp'],
  ['Shift+Tab', 'mode', 'chế độ'],
];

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

export function computeStageLayoutMetrics(width: number, rows: number, requestedStageWidth: number) {
  const pad = width >= 12 ? 2 : width >= 6 ? 1 : 0;
  const barWidth = Math.max(1, width - pad * 2);
  const stageWidth = Math.max(1, Math.min(requestedStageWidth, barWidth));
  const mascotWidth = cosmewMascotWidth(stageWidth);
  const maxRecent = rows >= 36 ? 4 : rows >= 29 ? 3 : 2;
  return {pad, barWidth, stageWidth, mascotWidth, maxRecent};
}

export function resolveStageModeColor(
  mode: PermissionMode,
  uiColor: (token: 'bypass' | 'planMode' | 'dim') => string | undefined,
  warningColor: string | undefined,
): string | undefined {
  if (mode === 'bypassPermissions') return uiColor('bypass');
  if (mode === 'plan') return uiColor('planMode');
  if (mode === 'acceptEdits') return warningColor;
  return uiColor('dim');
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

export function useHomeStage(props: HomeStageProps) {
  const theme = useTheme();
  const {language} = useUiLanguage();
  const tr = useTranslateText();
  const ui = useUiTheme();
  const inputEnabled = useInputEnabled();

  const layout = createMemo(() => computeStageLayoutMetrics(props.width, props.rows, props.stageWidth));
  const resolvedVersion = () => `v${props.version ?? process.env.COSMEW_TUI_VERSION_OVERRIDE ?? version}`;
  const latestUpdate = () => normalizeUpdateVersion(props.updateAvailable?.latestVersion);
  const state = createMemo(() => resolveWelcomeReadiness(props.status, tr));
  const permissions = () =>
    permissionModeBadge(props.status.permissionMode, !!props.status.sandbox?.enabled, language());
  const modeInfo = () => modeParts(props.status.permissionMode, language());
  const modeColor = () => resolveStageModeColor(props.status.permissionMode, ui.color, theme.color('warning'));
  const viewLabel = () =>
    props.displayMode === 'inline' ? tr('Inline', 'Trong terminal') : tr('Fullscreen', 'Toàn màn hình');
  const extensionsText = () =>
    formatExtensionsSummary(props.skillCount ?? 0, props.mcpConnected ?? 0, props.mcpTotal ?? 0, language());
  const capability = () => (theme.manifest.id.endsWith('-ansi') ? '16' : theme.engine.colorCapability);
  const wordmarkColors = createMemo(() => heroWordmarkColors(theme.tokens, theme.colors, capability()));
  const recent = createMemo(() =>
    !props.autocompleteOpen && props.rows >= 25 ? (props.recentSessions?.slice(0, layout().maxRecent) ?? []) : [],
  );
  const showStarters = () => !props.autocompleteOpen && recent().length === 0 && props.rows >= 29;
  const visibleQuickActions = createMemo(() =>
    props.autocompleteOpen || props.rows < 22 ? [] : computeVisibleQuickActions(layout().stageWidth, tr),
  );

  const trigger = (event: MouseEvent, value: string, callback?: (val: string) => void) => {
    if (!inputEnabled()) return;
    activateHeroAction(event, value, callback);
  };
  const triggerQuick = (event: MouseEvent, key: StageQuickActionKey) => {
    dispatchQuickStartKey(event, key, trigger, props);
  };

  return {
    ui,
    layout,
    resolvedVersion,
    latestUpdate,
    state,
    permissions,
    modeInfo,
    modeColor,
    viewLabel,
    extensionsText,
    wordmarkColors,
    recent,
    showStarters,
    visibleQuickActions,
    trigger,
    triggerQuick,
  };
}
