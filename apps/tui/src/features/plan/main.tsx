/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, For, Show} from 'solid-js';
import type {PlanState, PlanItem} from '@cosmew/contracts';
import {useClientState} from '../../contexts/client';
import {useTheme} from '../../contexts/theme';
import {useTranslateText} from '../../contexts/ui-language';
import {Box, Text} from '../../ui/primitives/primitives';
import {ResultLine, safeText} from '../../ui/primitives/text-line';
import {LIVE_PLAN_GLYPHS, activePlanLabel, planWindow} from './logic';
export {LIVE_PLAN_GLYPHS, PLAN_GLYPHS, activePlanLabel, planWindow, todosFromInput} from './logic';
export function usePlan() {
  const state = useClientState();
  const plan = createMemo(() => {
    state.revision();
    return state.client.plan();
  });
  const visibility = useTodoVisibility();
  return {
    get plan() {
      return plan();
    },
    get activeLabel() {
      return activePlanLabel(plan());
    },
    get todosVisible() {
      return visibility.todosVisible;
    },
    toggleTodos: visibility.toggleTodos,
  };
}
export interface PlanProps {
  plan: PlanState | null;
  width?: number;
  maxItems?: number;
  expanded?: boolean;
}
export function Plan(props: PlanProps) {
  const {color} = useTheme();
  const tr = useTranslateText();
  const done = () => props.plan?.items.filter(item => item.status === 'completed').length ?? 0;
  const settled = () => props.plan?.items.every(item => item.status === 'completed' || item.status === 'cancelled');
  const items = () =>
    settled() && !props.expanded
      ? []
      : props.expanded
        ? (props.plan?.items ?? [])
        : planWindow(props.plan, props.maxItems ?? 5);
  return (
    <Show when={props.plan?.items.length}>
      <Box width={props.width} minWidth={0} flexDirection="column">
        <Show when={settled() && !props.expanded}>
          <ResultLine width={props.width}>
            <Text
              color={color('foregroundMuted')}
            >{`${done()}/${props.plan!.items.length} ${tr('completed', 'đã hoàn thành')}${done() !== props.plan!.items.length ? tr(' · cancelled steps', ' · có bước đã hủy') : ''}`}</Text>
          </ResultLine>
        </Show>
        <Show when={items().length}>
          <ResultLine width={props.width}>
            <TodoItems items={items()} width={props.width === undefined ? undefined : Math.max(1, props.width - 5)} />
          </ResultLine>
        </Show>
        <Show when={items().length > 0 && items().length < props.plan!.items.length}>
          <Text color={color('foregroundMuted')}>
            {tr(
              `     … +${props.plan!.items.length - items().length} other steps`,
              `     … còn ${props.plan!.items.length - items().length} bước khác`,
            )}
          </Text>
        </Show>
      </Box>
    </Show>
  );
}
export function useTodoVisibility(initial = true) {
  const [visible, setVisible] = createSignal(initial);
  return {
    get todosVisible() {
      return visible();
    },
    toggleTodos: () => setVisible(value => !value),
  };
}
export function TodoItems(props: {items: readonly PlanItem[]; width?: number}) {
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
