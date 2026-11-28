/** @jsxImportSource react */
import {useCallback, useState} from 'react';
import {Box, Text} from '../../render';
import type {PlanState, PlanItem} from '@cosmew/contracts';
import {useEvents, useFutrynClient} from '../../hooks';
import {useTheme} from '../../theme';
import {ResultLine, safeText} from '../../ui';
import {PLAN_GLYPHS, activePlanLabel, planWindow} from './logic';
export {PLAN_GLYPHS, activePlanLabel, planWindow, todosFromInput} from './logic';
export function usePlan() {
  const client = useFutrynClient();
  const [plan, setPlan] = useState(() => client.plan());
  useEvents({reactive: () => setPlan(client.plan())});
  const visibility = useTodoVisibility();
  return {plan, activeLabel: activePlanLabel(plan), ...visibility};
}
export interface PlanProps {
  plan: PlanState | null;
  width?: number;
  maxItems?: number;
  expanded?: boolean;
}
/** Place in the plan slot to pin above the composer. */
export function Plan({plan, width, maxItems = 5, expanded = false}: PlanProps) {
  const {color} = useTheme();
  if (!plan?.items.length) return null;
  const done = plan.items.filter(item => item.status === 'completed').length;
  const settled = plan.items.every(item => item.status === 'completed' || item.status === 'cancelled');
  const items = settled && !expanded ? [] : expanded ? plan.items : planWindow(plan, maxItems);
  return (
    <Box width={width} minWidth={0} flexDirection="column">
      {settled && !expanded ? (
        <ResultLine width={width}>
          <Text
            color={color('foregroundMuted')}
          >{`${done}/${plan.items.length} completed${done !== plan.items.length ? ' · cancelled steps' : ''}`}</Text>
        </ResultLine>
      ) : null}
      {items.length ? (
        <ResultLine width={width}>
          <TodoItems items={items} width={width === undefined ? undefined : Math.max(1, width - 5)} />
        </ResultLine>
      ) : null}
      {items.length > 0 && items.length < plan.items.length ? (
        <Text color={color('foregroundMuted')}>{`     … +${plan.items.length - items.length} other steps`}</Text>
      ) : null}
    </Box>
  );
}
/** Host binds toggleTodos to Ctrl+T, respecting overlay input ownership. */
export function useTodoVisibility(initial = true) {
  const [todosVisible, setVisible] = useState(initial);
  return {todosVisible, toggleTodos: useCallback(() => setVisible(value => !value), [])};
}
export function TodoItems({items, width}: {items: readonly PlanItem[]; width?: number}) {
  return (
    <Box width={width} flexDirection="column" minWidth={0}>
      {items.map((item, index) => (
        <Text
          key={index}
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
