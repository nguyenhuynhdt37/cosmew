/** @jsxImportSource @opentui/solid */
import {createMemo, For, Show} from 'solid-js';
import {useInputEnabled} from '../../contexts/input-scope';
import {createKeybindings} from '../../contexts/keymap';
import {useTheme} from '../../contexts/theme';
import {Box, Text} from '../primitives/primitives';
import {safeText} from '../primitives/text-line';
import {useUiTheme} from '../tokens/ui-theme';
import {
  cycleStudioTab,
  formatStudioTabCell,
  formatStudioTabLabel,
  formatStudioTabsHint,
  onPrimaryClick,
  wrapStudioLines,
  type StudioCloseButtonProps,
  type StudioEmptyStateProps,
  type StudioOverviewProps,
  type StudioTabsProps,
} from './studio-chrome-helpers';

export {StudioMetaGrid, StudioProblemCard, StudioSection, type StudioSectionProps} from './studio-cards';
export type {
  StudioCloseButtonProps,
  StudioEmptyStateProps,
  StudioMetaGridProps,
  StudioMetaRow,
  StudioOverviewProps,
  StudioOverviewSegment,
  StudioOverviewTone,
  StudioProblemCardProps,
  StudioTabItem,
  StudioTabsProps,
  StudioTabTone,
} from './studio-chrome-helpers';

/** Shared Studio tab bar with mouse click, NO_COLOR brackets, and narrow-width compaction. */
export function StudioTabs<T extends string = string>(props: StudioTabsProps<T>) {
  const theme = useTheme();
  const ui = useUiTheme();
  const enabled = useInputEnabled(() => props.isActive !== false);
  const compact = () => props.width < 68;
  const tight = () => props.width < 52;
  const cycle = (delta: 1 | -1) => {
    const next = cycleStudioTab(props.tabs, props.selected, delta);
    if (next !== undefined) props.onSelect(next);
  };
  createKeybindings(
    {
      Tabs: {
        'tabs:next': stroke => {
          if (stroke.key === 'right') return false;
          cycle(1);
        },
        'tabs:previous': stroke => {
          if (stroke.key === 'left') return false;
          cycle(-1);
        },
      },
    },
    {isActive: () => props.cycleKeys === true},
  );
  const tabAccent = () => ui.readableRule();
  const hintText = () => formatStudioTabsHint(props.tabs.length, props.embedded, props.hint);
  const showHint = () =>
    (props.showHint ?? (props.isActive !== false && props.width >= 56)) &&
    (props.hint !== undefined ? Boolean(props.hint) : props.tabs.length > 0);

  return (
    <Box flexDirection="column" minWidth={0}>
      <Box flexWrap="wrap">
        <For each={props.tabs}>
          {(tab, at) => {
            const active = () => tab.id === props.selected;
            const color = () => {
              if (active()) return ui.colors ? ui.tokens.background : undefined;
              return tab.tone ? theme.color(tab.tone) : tab.attention ? theme.color('warning') : undefined;
            };
            return (
              <Text
                marginLeft={at() ? 1 : 0}
                bold={active()}
                inverse={active() && !ui.colors}
                color={color()}
                backgroundColor={active() ? tabAccent() : undefined}
                onMouseDown={onPrimaryClick(enabled, () => props.onSelect(tab.id))}
              >
                {formatStudioTabCell(formatStudioTabLabel(tab, tight()), active(), compact(), ui.colors)}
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

/** Single-node summary strip with semantic status counts and a memoized wrapped empty fallback. */
export function StudioOverview(props: StudioOverviewProps) {
  const theme = useTheme();
  const visibleSegments = createMemo(() => (props.segments ?? []).filter(segment => Boolean(segment.label)));
  const fallbackText = createMemo(() =>
    props.total || !props.fallback ? '' : wrapStudioLines(safeText(props.fallback), (props.width ?? 200) - 4),
  );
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

/** Memoized wrapped empty-state intro text using a single text node. */
export function StudioEmptyState(props: StudioEmptyStateProps) {
  const wrapped = createMemo(() => {
    const clean = safeText(props.intro).trim();
    return clean ? wrapStudioLines(clean, (props.width ?? 200) - 4) : '';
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

/** Clickable top-right close control for full-screen Studio headers. */
export function StudioCloseButton(props: StudioCloseButtonProps) {
  const theme = useTheme();
  const enabled = useInputEnabled(() => props.isActive !== false);
  return (
    <Text
      flexShrink={0}
      color={theme.color('foregroundMuted')}
      onMouseDown={onPrimaryClick(enabled, () => props.onClose())}
    >
      {safeText(props.label ?? '✕ Esc')}
    </Text>
  );
}
