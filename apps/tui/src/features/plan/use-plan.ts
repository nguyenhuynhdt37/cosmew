import {createMemo, createSignal} from 'solid-js';
import {useClientState} from '../../contexts/client';
import {useTheme} from '../../contexts/theme';
import {useTranslateText} from '../../contexts/ui-language';
import {activePlanLabel, planWindow} from './logic';
import type {PlanProps} from './types';

export function useTodoVisibility(initial = true) {
  const [visible, setVisible] = createSignal(initial);
  return {
    get todosVisible() {
      return visible();
    },
    toggleTodos: () => setVisible(value => !value),
  };
}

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

export function usePlanView(props: PlanProps) {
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
  const settledSummary = () => {
    const total = props.plan!.items.length;
    return `${done()}/${total} ${tr('completed', 'đã hoàn thành')}${done() !== total ? tr(' · cancelled steps', ' · có bước đã hủy') : ''}`;
  };
  const remainingSummary = () => {
    const remaining = props.plan!.items.length - items().length;
    return tr(`     … +${remaining} other steps`, `     … còn ${remaining} bước khác`);
  };
  const todoWidth = () => (props.width === undefined ? undefined : Math.max(1, props.width - 5));

  return {
    color,
    settled,
    items,
    settledSummary,
    remainingSummary,
    todoWidth,
  };
}
