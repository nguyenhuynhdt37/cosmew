/** @jsxImportSource @opentui/solid */
import {Box, Text} from '../../../ui/primitives/primitives';
import {safeText} from '../../../ui/primitives/text-line';
import type {PlanItem} from '@cosmew/contracts';
import {PLAN_GLYPHS} from '../../plan/logic';
export function TodoItems(props: {items: readonly PlanItem[]; width?: number}) {
  return (
    <Box width={props.width} flexDirection="column" minWidth={0}>
      {props.items.map(item => (
        <Text
          bold={item.status === 'in_progress'}
          dimColor={item.status === 'completed' || item.status === 'cancelled'}
          strikethrough={item.status === 'completed' || item.status === 'cancelled'}
        >
          {PLAN_GLYPHS[item.status]} {safeText(item.step)}
        </Text>
      ))}
    </Box>
  );
}
export {ContextBlockView} from '../../usage/main';
