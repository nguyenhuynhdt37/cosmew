import type {MouseEvent} from '@opentui/core';
import {safeText, stringCells, truncateText, wrapText} from '../primitives/text-line';

export function isPrimaryClick(event: MouseEvent): boolean {
  return (
    (event.button === undefined || event.button === 0) &&
    !event.modifiers?.shift &&
    !event.modifiers?.alt &&
    !event.modifiers?.ctrl
  );
}

export function onPrimaryClick(enabled: () => boolean, action: () => void) {
  return (event: MouseEvent) => {
    if (!isPrimaryClick(event)) return;
    event.stopPropagation();
    if (enabled()) action();
  };
}

export type StudioTabTone = 'warning' | 'success' | 'info' | 'error';

export interface StudioTabItem<T extends string = string> {
  id: T;
  label: string;
  compactLabel?: string;
  count?: number;
  attention?: boolean;
  tone?: StudioTabTone;
  /** An action tab (e.g. "+ New"): clicking runs it, but Tab / Shift+Tab cycling steps over it. */
  skipCycle?: boolean;
}

export interface StudioTabsProps<T extends string = string> {
  tabs: readonly StudioTabItem<T>[];
  selected: T;
  onSelect: (tab: T) => void;
  width: number;
  embedded?: boolean;
  isActive?: boolean;
  showHint?: boolean;
  hint?: string;
  /**
   * Bind Tab / Shift+Tab (`tabs:next` / `tabs:previous`) to cycle through the tabs while true. Left/Right are
   * left alone so they keep moving focus between list and detail. Omit for studios that own their tab keys.
   */
  cycleKeys?: boolean;
}

export type StudioOverviewTone = 'success' | 'warning' | 'error' | 'info' | 'foregroundMuted' | 'accent';

export interface StudioOverviewSegment {
  label: string;
  tone?: StudioOverviewTone;
}

export interface StudioOverviewProps {
  total: string;
  segments?: readonly StudioOverviewSegment[];
  fallback?: string;
  width?: number;
}

export interface StudioProblemCardProps {
  title: string;
  explanation?: string;
  quickFixKey?: string;
  quickFixLabel?: string;
  onQuickFix?: () => void;
  tone?: 'warning' | 'error' | 'info';
  isActive?: boolean;
  width?: number;
}

export interface StudioEmptyStateProps {
  intro: string;
  width?: number;
}

export interface StudioCloseButtonProps {
  onClose: () => void;
  isActive?: boolean;
  label?: string;
}

export interface StudioMetaRow {
  label: string;
  value: string;
  tone?: StudioOverviewTone;
}

export interface StudioMetaGridProps {
  rows: readonly StudioMetaRow[];
  width: number;
  labelWidth?: number;
  marginTop?: number;
}

export function formatStudioTabLabel<T extends string>(item: StudioTabItem<T>, tight: boolean): string {
  const base = tight && item.compactLabel ? item.compactLabel : item.label;
  const countSuffix = item.count !== undefined ? (tight ? `(${item.count})` : ` (${item.count})`) : '';
  const attentionSuffix = item.attention && !tight ? ' !' : '';
  return safeText(`${base}${countSuffix}${attentionSuffix}`);
}

export function formatStudioTabCell(text: string, active: boolean, compact: boolean, colors: boolean): string {
  if (active && (compact || !colors)) return `[${text}]`;
  return compact ? text : ` ${text} `;
}

export function formatStudioTabsHint(count: number, embedded: boolean | undefined, hint: string | undefined): string {
  return (
    hint ?? (embedded ? `Click tab or press 1–${count}` : `Tab/Shift+Tab switch · 1–${count} jump · Click any tab`)
  );
}

export function cycleStudioTab<T extends string>(
  tabs: readonly StudioTabItem<T>[],
  selected: T,
  delta: 1 | -1,
): T | undefined {
  const ids = tabs.filter(tab => !tab.skipCycle || tab.id === selected).map(tab => tab.id);
  if (ids.length < 2) return undefined;
  const at = Math.max(0, ids.indexOf(selected));
  return ids[(at + delta + ids.length) % ids.length];
}

export function wrapStudioLines(text: string, wrapWidth: number): string {
  return wrapText(text, Math.max(10, wrapWidth))
    .map(line => line.trim())
    .filter(Boolean)
    .join('\n');
}

export function formatStudioQuickFix(label: string | undefined, key: string | undefined): string {
  if (!label) return '';
  const cleanLabel = safeText(label);
  return key ? `Quick fix: press ${safeText(key)} (${cleanLabel})` : `Quick fix: ${cleanLabel}`;
}

export function normalizeStudioMetaRows(rows: readonly StudioMetaRow[]): StudioMetaRow[] {
  return rows
    .map(row => ({
      label: safeText(row.label).replace(/\r?\n/g, ' '),
      value: safeText(row.value).replace(/\r?\n/g, ' ').trim(),
      tone: row.tone,
    }))
    .filter(row => row.value.length > 0);
}

export function computeStudioMetaLabelCols(rows: readonly StudioMetaRow[], explicitWidth: number | undefined): number {
  if (explicitWidth !== undefined) return Math.max(1, Math.floor(explicitWidth));
  let widest = 6;
  for (const row of rows) {
    const cells = stringCells(row.label);
    if (cells > widest) widest = cells;
  }
  return Math.min(18, widest);
}

export function formatStudioMetaLabel(label: string, limit: number): string {
  const base = stringCells(label) > limit ? truncateText(label, limit) : label;
  const pad = Math.max(0, limit - stringCells(base)) + 2;
  return `${base}${' '.repeat(pad)}`;
}
