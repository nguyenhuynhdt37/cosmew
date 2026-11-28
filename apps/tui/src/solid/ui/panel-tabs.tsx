/** @jsxImportSource @opentui/solid */
import {For} from 'solid-js';
import {Box, Text} from './primitives';
import {useUiTheme} from './ui-theme';
import {safeText} from './text-line';
export interface PanelTabsProps {
  title?: string;
  tabs: readonly string[];
  selected: string;
  onSelect?: (tab: string) => void;
  isActive?: boolean;
}
export function PanelTabs(props: PanelTabsProps) {
  const ui = useUiTheme();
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
            onMouseOver={() => {
              if (props.isActive !== false) props.onSelect?.(tab);
            }}
            onMouseDown={() => {
              if (props.isActive !== false) props.onSelect?.(tab);
            }}
          >
            <Text
              bold={tab === props.selected}
              inverse={tab === props.selected}
              color={tab === props.selected ? ui.color('rule') : undefined}
            >{` ${safeText(tab)} `}</Text>
          </Box>
        )}
      </For>
    </Box>
  );
}
