/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {Box, Text} from '../../ui/primitives/primitives';
import {ResultLine} from '../../ui/primitives/text-line';
import type {PlanProps} from './types';
import {usePlanView} from './use-plan';
import {TodoItems} from './views/todo-items';

export {LIVE_PLAN_GLYPHS, PLAN_GLYPHS, activePlanLabel, planWindow, todosFromInput} from './logic';
export {usePlan, useTodoVisibility} from './use-plan';
export {TodoItems} from './views/todo-items';
export type {PlanProps, TodoItemsProps} from './types';

export function Plan(props: PlanProps) {
  const vm = usePlanView(props);

  return (
    <Show when={props.plan?.items.length}>
      <Box width={props.width} minWidth={0} flexDirection="column">
        <Show when={vm.settled() && !props.expanded}>
          <ResultLine width={props.width}>
            <Text color={vm.color('foregroundMuted')}>{vm.settledSummary()}</Text>
          </ResultLine>
        </Show>
        <Show when={vm.items().length}>
          <ResultLine width={props.width}>
            <TodoItems items={vm.items()} width={vm.todoWidth()} />
          </ResultLine>
        </Show>
        <Show when={vm.items().length > 0 && vm.items().length < props.plan!.items.length}>
          <Text color={vm.color('foregroundMuted')}>{vm.remainingSummary()}</Text>
        </Show>
      </Box>
    </Show>
  );
}
