/** @jsxImportSource @opentui/solid */
import {createMemo, For, Show} from 'solid-js';
import type {MouseEvent} from '@opentui/core';
import type {JSX} from '@opentui/solid';
import {useInputEnabled} from '../contexts/input-scope';
import {createKeybindings} from '../contexts/keymap';
import {useTheme} from '../contexts/theme';
import {Box, Text} from './primitives';
import {safeText, stringCells, TextLine, truncateText, wrapText} from './text-line';
import {useUiTheme} from './ui-theme';

function isPrimaryClick(event: MouseEvent): boolean {
  return (
    (event.button === undefined || event.button === 0) &&
    !event.modifiers?.shift &&
    !event.modifiers?.alt &&
    !event.modifiers?.ctrl
  );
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

function formatTabLabel<T extends string>(item: StudioTabItem<T>, tight: boolean): string {
  const base = tight && item.compactLabel ? item.compactLabel : item.label;
  const countSuffix = item.count !== undefined ? (tight ? `(${item.count})` : ` (${item.count})`) : '';
  const attentionSuffix = item.attention && !tight ? ' !' : '';
  return safeText(`${base}${countSuffix}${attentionSuffix}`);
}

/** Shared Studio tab bar with mouse click, NO_COLOR brackets, and narrow-width compaction. */
export function StudioTabs<T extends string = string>(props: StudioTabsProps<T>) {
  const theme = useTheme();
  const ui = useUiTheme();
  const enabled = useInputEnabled(() => props.isActive !== false);
  const compact = () => props.width < 68;
  const tight = () => props.width < 52;
  const cycle = (delta: 1 | -1) => {
    const ids = props.tabs.filter(tab => !tab.skipCycle || tab.id === props.selected).map(tab => tab.id);
    if (ids.length < 2) return;
    const at = Math.max(0, ids.indexOf(props.selected));
    props.onSelect(ids[(at + delta + ids.length) % ids.length]!);
  };
  createKeybindings(
    {
      Tabs: {
        'tabs:next': stroke => (stroke.key === 'right' ? false : cycle(1)),
        'tabs:previous': stroke => (stroke.key === 'left' ? false : cycle(-1)),
      },
    },
    {isActive: () => props.cycleKeys === true},
  );
  const tabAccent = () => ui.readableRule();
  const hintText = () =>
    props.hint ??
    (props.embedded
      ? `Click tab or press 1–${props.tabs.length}`
      : `Tab/Shift+Tab switch · 1–${props.tabs.length} jump · Click any tab`);
  const showHint = () =>
    (props.showHint ?? (props.isActive !== false && props.width >= 56)) &&
    (props.hint !== undefined ? Boolean(props.hint) : props.tabs.length > 0);

  return (
    <Box flexDirection="column" minWidth={0}>
      <Box flexWrap="wrap">
        <For each={props.tabs}>
          {(tab, at) => {
            const active = () => tab.id === props.selected;
            const text = () => formatTabLabel(tab, tight());
            const color = () => {
              if (active()) return ui.colors ? ui.tokens.background : undefined;
              if (tab.tone) return theme.color(tab.tone);
              if (tab.attention) return theme.color('warning');
              return undefined;
            };
            return (
              <Text
                marginLeft={at() ? 1 : 0}
                bold={active()}
                inverse={active() && !ui.colors}
                color={color()}
                backgroundColor={active() ? tabAccent() : undefined}
                onMouseDown={event => {
                  if (!isPrimaryClick(event)) return;
                  event.stopPropagation();
                  if (enabled()) props.onSelect(tab.id);
                }}
              >
                {active() && (compact() || !ui.colors) ? `[${text()}]` : compact() ? text() : ` ${text()} `}
              </Text>
            );
          }}
        </For>
      </Box>
      <Show when={showHint()}>
        <Text color={theme.color('foregroundMuted')} minWidth={0} preserveWhitespace wrap="wrap">
          {safeText(hintText())}
        </Text>
      </Show>
    </Box>
  );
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

/** Single-node summary strip with semantic status counts and a memoized wrapped empty fallback. */
export function StudioOverview(props: StudioOverviewProps) {
  const theme = useTheme();
  const visibleSegments = createMemo(() => (props.segments ?? []).filter(segment => Boolean(segment.label)));
  const fallbackText = createMemo(() => {
    if (props.total || !props.fallback) return '';
    const wrapWidth = Math.max(10, (props.width ?? 200) - 4);
    return wrapText(safeText(props.fallback), wrapWidth)
      .map(line => line.trim())
      .filter(Boolean)
      .join('\n');
  });

  return (
    <Show
      when={props.total}
      fallback={
        <Show when={fallbackText()}>
          {text => (
            <Text minWidth={0} wrap="wrap">
              {text()}
            </Text>
          )}
        </Show>
      }
    >
      {total => (
        <Text minWidth={0} wrap="wrap">
          {safeText(total())}
          <For each={visibleSegments()}>
            {item => (
              <Text>
                <Text color={theme.color('foregroundMuted')}> · </Text>
                <Text color={item.tone ? theme.color(item.tone) : undefined}>{safeText(item.label)}</Text>
              </Text>
            )}
          </For>
        </Text>
      )}
    </Show>
  );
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

/** Actionable diagnostic block with optional clickable quick fix. */
export function StudioProblemCard(props: StudioProblemCardProps) {
  const theme = useTheme();
  const enabled = useInputEnabled(() => props.isActive !== false);
  const wrappedExplanation = createMemo(() => {
    if (!props.explanation || props.width === undefined) return '';
    const wrapWidth = Math.max(10, props.width);
    return wrapText(safeText(props.explanation), wrapWidth)
      .map(line => line.trim())
      .filter(Boolean)
      .join('\n');
  });
  const quickFixText = () => {
    if (!props.quickFixLabel) return '';
    const label = safeText(props.quickFixLabel);
    return props.quickFixKey ? `Quick fix: press ${safeText(props.quickFixKey)} (${label})` : `Quick fix: ${label}`;
  };

  return (
    <Box flexDirection="column" minWidth={0}>
      <Text bold color={theme.color(props.tone ?? 'warning')} minWidth={0} wrap="wrap">
        {`⚠ ${safeText(props.title)}`}
      </Text>
      <Show when={props.explanation}>
        {explanation => (
          <Show when={props.width !== undefined} fallback={<TextLine>{explanation()}</TextLine>}>
            <Show when={wrappedExplanation()}>
              {text => (
                <Text minWidth={0} wrap="wrap">
                  {text()}
                </Text>
              )}
            </Show>
          </Show>
        )}
      </Show>
      <Show when={quickFixText()}>
        {text => (
          <Text
            color={props.onQuickFix ? theme.color('accent') : theme.color('foregroundMuted')}
            minWidth={0}
            wrap="wrap"
            onMouseDown={
              props.onQuickFix
                ? event => {
                    if (!isPrimaryClick(event)) return;
                    event.stopPropagation();
                    if (enabled()) props.onQuickFix?.();
                  }
                : undefined
            }
          >
            {text()}
          </Text>
        )}
      </Show>
    </Box>
  );
}

export interface StudioEmptyStateProps {
  intro: string;
  width?: number;
}

/** Memoized wrapped empty-state intro text using a single text node. */
export function StudioEmptyState(props: StudioEmptyStateProps) {
  const wrapped = createMemo(() => {
    const clean = safeText(props.intro).trim();
    if (!clean) return '';
    const wrapWidth = Math.max(10, (props.width ?? 200) - 4);
    return wrapText(clean, wrapWidth)
      .map(line => line.trim())
      .filter(Boolean)
      .join('\n');
  });

  return (
    <Show when={wrapped()}>
      {text => (
        <Text minWidth={0} wrap="wrap">
          {text()}
        </Text>
      )}
    </Show>
  );
}

export interface StudioCloseButtonProps {
  onClose: () => void;
  isActive?: boolean;
  label?: string;
}

/** Clickable top-right close control for full-screen Studio headers. */
export function StudioCloseButton(props: StudioCloseButtonProps) {
  const theme = useTheme();
  const enabled = useInputEnabled(() => props.isActive !== false);

  return (
    <Text
      flexShrink={0}
      color={theme.color('foregroundMuted')}
      onMouseDown={event => {
        if (!isPrimaryClick(event)) return;
        event.stopPropagation();
        if (enabled()) props.onClose();
      }}
    >
      {safeText(props.label ?? '✕ Esc')}
    </Text>
  );
}

export interface StudioSectionProps {
  title: string;
  width?: number;
  divider?: boolean;
  marginTop?: number;
  tone?: StudioOverviewTone;
  children?: JSX.Element;
}

/** Lightweight titled section with optional hairline rule for Studio panes. */
export function StudioSection(props: StudioSectionProps) {
  const theme = useTheme();
  const ui = useUiTheme();
  const dividerWidth = () =>
    props.divider && props.width !== undefined && props.width > 0 ? Math.floor(props.width) : 0;

  return (
    <Box flexDirection="column" minWidth={0} marginTop={props.marginTop}>
      <Text bold color={theme.color(props.tone ?? 'foregroundMuted')} minWidth={0} wrap="truncate-end">
        {safeText(props.title)}
      </Text>
      <Show when={dividerWidth() > 0}>
        <Text color={ui.color('dim')}>{'─'.repeat(dividerWidth())}</Text>
      </Show>
      {props.children}
    </Box>
  );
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

/** Aligned two-column metadata block using a single Yoga text node per visible row. */
export function StudioMetaGrid(props: StudioMetaGridProps) {
  const theme = useTheme();
  const visibleRows = createMemo(() =>
    props.rows
      .map(row => ({
        label: safeText(row.label).replace(/\r?\n/g, ' '),
        value: safeText(row.value).replace(/\r?\n/g, ' ').trim(),
        tone: row.tone,
      }))
      .filter(row => row.value.length > 0),
  );
  const labelCols = createMemo(() => {
    if (props.labelWidth !== undefined) return Math.max(1, Math.floor(props.labelWidth));
    let widest = 6;
    for (const row of visibleRows()) {
      const cells = stringCells(row.label);
      if (cells > widest) widest = cells;
    }
    return Math.min(18, widest);
  });
  const valueBudget = () => Math.max(8, Math.floor(props.width) - labelCols() - 2);

  return (
    <Show when={visibleRows().length > 0}>
      <Box flexDirection="column" minWidth={0} marginTop={props.marginTop}>
        <For each={visibleRows()}>
          {row => {
            const fittedLabel = () => {
              const limit = labelCols();
              const base = stringCells(row.label) > limit ? truncateText(row.label, limit) : row.label;
              const pad = Math.max(0, limit - stringCells(base)) + 2;
              return `${base}${' '.repeat(pad)}`;
            };
            const fittedValue = () => truncateText(row.value, valueBudget());
            return (
              <Text minWidth={0} wrap="truncate-end">
                <Text color={theme.color('foregroundMuted')}>{fittedLabel()}</Text>
                <Text color={row.tone ? theme.color(row.tone) : undefined}>{fittedValue()}</Text>
              </Text>
            );
          }}
        </For>
      </Box>
    </Show>
  );
}
