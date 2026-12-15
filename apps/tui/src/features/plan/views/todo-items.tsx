/** @jsxImportSource @opentui/solid */
import {For} from 'solid-js';
import {useTheme} from '../../../contexts/theme';
import {Box, Text} from '../../../ui/primitives/primitives';
import {safeText} from '../../../ui/primitives/text-line';
import {LIVE_PLAN_GLYPHS} from '../logic';
import type {TodoItemsProps} from '../types';

export function TodoItems(props: TodoItemsProps) {
  const {color} = useTheme();
  return (
    <Box width={props.width} flexDirection="column" minWidth={0}>
      <For each={props.items}>
        {item => {
          const text = item.status === 'in_progress' && item.activeForm ? item.activeForm : item.step;
          const itemColor =
            item.status === 'in_progress'
              ? color('accent')
              : item.status === 'completed'
                ? color('success')
                : item.status === 'cancelled'
                  ? color('foregroundMuted')
                  : undefined;
          return (
            <Text
              color={itemColor}
              bold={item.status === 'in_progress'}
              dimColor={item.status === 'completed' || item.status === 'cancelled'}
              strikethrough={item.status === 'completed' || item.status === 'cancelled'}
            >
              {LIVE_PLAN_GLYPHS[item.status]} {safeText(text)}
            </Text>
          );
        }}
      </For>
    </Box>
  );
}
