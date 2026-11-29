/** @jsxImportSource @opentui/solid */
import {For} from 'solid-js';
import {Box, Text} from './primitives';
import {useInputEnabled} from '../contexts/input-scope';
import {useUiTheme} from './ui-theme';
import {safeText} from './text-line';
export interface PanelTabsProps {
  title?: string;
  tabs: readonly string[];
  selected: string;
  onSelect?: (tab: string) => void;
  isActive?: boolean;
  compact?: boolean;
  labels?: Readonly<Record<string, string>>;
}
export function PanelTabs(props: PanelTabsProps) {
  const ui = useUiTheme();
  const enabled = useInputEnabled(() => props.isActive !== false);
  return (
    <Box flexWrap="wrap">
      {props.title ? (
        <Text bold color={ui.color('rule')}>
          {safeText(props.title)}
        </Text>
      ) : null}
      <For each={props.tabs}>
        {(tab, at) => (
          <Box
            marginLeft={props.title || at() ? 1 : 0}
            onMouseDown={() => {
              if (enabled()) props.onSelect?.(tab);
            }}
          >
            <Text
              bold={tab === props.selected}
              inverse={tab === props.selected}
              color={tab === props.selected ? ui.color('rule') : undefined}
            >
              {props.compact
                ? tab === props.selected
                  ? `[${safeText(props.labels?.[tab] ?? tab)}]`
                  : safeText(props.labels?.[tab] ?? tab)
                : ` ${safeText(tab)} `}
            </Text>
          </Box>
        )}
      </For>
    </Box>
  );
}
