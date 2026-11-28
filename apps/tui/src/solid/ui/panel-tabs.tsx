/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import {Box, Text} from './primitives';
import {useUiTheme} from './ui-theme';
import {safeText} from './text-line';

export interface PanelTabsProps {
  /** Bold, rule coloured first word (`Settings`, `Help`, `Permissions`). */
  title?: string;
  tabs: readonly string[];
  /** The selected tab is drawn reversed with one space of padding on both sides. */
  selected: string;
  onSelect?: (tab: string) => void;
  isActive?: boolean;
}

/** Tab bar of the command panels: `Settings  Status   Config   Usage   Stats` (spec 7). */
export function PanelTabs(props: PanelTabsProps) {
  const ui = useUiTheme();
  const rule = () => ui.color('rule');
  const active = () => props.isActive !== false;
  return (
    <Box flexWrap="wrap">
      <Show when={props.title}>
        {title => (
          <Text bold color={rule()}>
            {safeText(title())}
          </Text>
        )}
      </Show>
      <For each={props.tabs}>
        {(tab, at) => (
          <Box
            marginLeft={props.title || at() ? 1 : 0}
            onMouseDown={() => {
              if (active()) props.onSelect?.(tab);
            }}
          >
            <Text
              bold={tab === props.selected}
              inverse={tab === props.selected}
              color={tab === props.selected ? rule() : undefined}
            >
              {` ${safeText(tab)} `}
            </Text>
          </Box>
        )}
      </For>
    </Box>
  );
}
