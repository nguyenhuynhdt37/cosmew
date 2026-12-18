import type {PlanState, PlanItem} from '@cosmew/contracts';
export const PLAN_GLYPHS: Record<PlanItem['status'], string> = {
  completed: '☒',
  in_progress: '☐',
  pending: '☐',
  cancelled: '☒',
};
/** Các ký hiệu trạng thái riêng biệt cho danh sách todo ghim trực tiếp. */
export const LIVE_PLAN_GLYPHS: Record<PlanItem['status'], string> = {
  completed: '✔',
  in_progress: '▸',
  pending: '☐',
  cancelled: '✕',
};
export function activePlanLabel(plan: PlanState | null): string | undefined {
  const item = plan?.items.find(item => item.status === 'in_progress');
  return item?.activeForm ?? item?.step;
}
export function planWindow(plan: PlanState | null, maxItems = 5): PlanItem[] {
  const items = plan?.items ?? [];
  const room = Math.max(1, Math.floor(maxItems));
  const focus = Math.max(
    0,
    items.findIndex(item => item.status === 'in_progress'),
  );
  const start = Math.min(Math.max(0, focus - Math.floor(room / 2)), Math.max(0, items.length - room));
  return items.slice(start, start + room);
}
export function todosFromInput(input: unknown): PlanItem[] {
  if (!input || typeof input !== 'object' || !('plan' in input) || !Array.isArray(input.plan)) return [];
  return input.plan
    .filter(
      (item): item is PlanItem =>
        !!item &&
        typeof item === 'object' &&
        typeof item.step === 'string' &&
        ['pending', 'in_progress', 'completed', 'cancelled'].includes(item.status),
    )
    .slice(0, 50);
}

/** Chốt bước `in_progress` cuối cùng sang `completed` khi turn đã hoàn tất sạch và không còn bước `pending`. */
export function settleTrailingTodoItems(items: readonly PlanItem[], shouldSettle: boolean): PlanItem[] {
  if (
    !shouldSettle ||
    !items.some(item => item.status === 'in_progress') ||
    items.some(item => item.status === 'pending')
  ) {
    return [...items];
  }
  return items.map(item => (item.status === 'in_progress' ? {...item, status: 'completed' as const} : item));
}
