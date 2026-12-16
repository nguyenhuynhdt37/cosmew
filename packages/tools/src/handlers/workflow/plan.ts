import {z} from 'zod';
import {planItemSchema, type PlanState, type ToolDescriptor} from '@cosmew/contracts';
import type {ToolDispatcherOptions, ToolOutput} from '../../context/types';
import type {ToolHandler} from '../types';

/**
 * `update_plan` (ADR 0042). Schema và kết quả "Plan updated" dựa theo Codex
 * `core/src/tools/handlers/plan_spec.rs` + `plan.rs` (openai/codex 090be4df, đọc ngày 2026-11-17):
 * `{explanation?, plan: [{step, status}]}`, tối đa một mục `in_progress`. Bổ sung thêm: `cancelled`
 * (OpenCode `tool/plugin/todo.ts`), `activeForm` (Claude Code TodoWrite) và bộ đếm tóm tắt
 * (OpenCode). Kế hoạch là trạng thái session riêng của agent: không tác động workspace, không cần duyệt.
 */
export const planInput = z.strictObject({
  explanation: z.string().max(2000).optional(),
  plan: z.array(planItemSchema).max(50),
});

export const planDescriptor: ToolDescriptor = {
  name: 'update_plan',
  capability: 'agent.state',
  description: 'Checklist (3+ steps). Batch; skip solo closing call. <=1 in_progress; activeForm labels it.',
  inputSchema: {
    type: 'object',
    properties: {
      explanation: {type: 'string'},
      plan: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            step: {type: 'string'},
            status: {type: 'string', enum: ['pending', 'in_progress', 'completed', 'cancelled']},
            activeForm: {type: 'string'},
          },
          required: ['step', 'status'],
          additionalProperties: false,
        },
      },
    },
    required: ['plan'],
    additionalProperties: false,
  },
  // Kế hoạch là trạng thái session có thứ tự: các lần cập nhật không bao giờ chạy đồng thời.
  parallel: false,
};

/** Định dạng kết quả: "Plan updated: 2/5 completed, 1 in progress, 2 pending." */
export function planSummary(plan: PlanState): string {
  const count = (status: string) => plan.items.filter(item => item.status === status).length;
  const parts = [`${count('completed')}/${plan.items.length} completed`];
  if (count('in_progress')) parts.push(`${count('in_progress')} in progress`);
  if (count('pending')) parts.push(`${count('pending')} pending`);
  if (count('cancelled')) parts.push(`${count('cancelled')} cancelled`);
  return `Plan updated: ${parts.join(', ')}.`;
}

const refuse = (content: string): ToolOutput => ({status: 'error', code: 'INVALID_INPUT', content});

export function planHandler(options: ToolDispatcherOptions): ToolHandler {
  return {
    descriptor: planDescriptor,
    available: () => !!options.agentState?.updatePlan,
    prepare(args) {
      const parsed = planInput.safeParse(args);
      if (!parsed.success)
        return refuse(
          'Expected {explanation?, plan: [{step, status: pending|in_progress|completed|cancelled, activeForm?}]} with at most 50 steps.',
        );
      if (parsed.data.plan.filter(item => item.status === 'in_progress').length > 1)
        return refuse('At most one step can be in_progress at a time. The plan was not changed.');
      const plan: PlanState = {
        ...(parsed.data.explanation ? {explanation: options.redact(parsed.data.explanation)} : {}),
        items: parsed.data.plan.map(item => ({
          ...item,
          step: options.redact(item.step),
          ...(item.activeForm ? {activeForm: options.redact(item.activeForm)} : {}),
        })),
        updatedAt: new Date().toISOString(),
      };
      return {
        kind: 'state',
        execute: () => {
          options.agentState!.updatePlan!(plan);
          return {status: 'ok', content: planSummary(plan)};
        },
      };
    },
  };
}
