import type {PlanItem, PlanState} from '@cosmew/contracts';

export interface PlanProps {
  plan: PlanState | null;
  width?: number;
  maxItems?: number;
  expanded?: boolean;
}

export interface TodoItemsProps {
  items: readonly PlanItem[];
  width?: number;
}
