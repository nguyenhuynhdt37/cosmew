import {z} from 'zod';
import type {ToolDispatcherOptions} from '../../context/types';
import type {ToolHandler} from '../types';

const enterPlanInput = z.strictObject({
  reason: z.string().trim().min(1).max(500).optional(),
  title: z.string().trim().min(1).max(200).optional(),
});

const writePlanInput = z.strictObject({
  plan: z.string().trim().min(1).max(32000),
  title: z.string().trim().min(1).max(200).optional(),
});

/** Chủ động vào chế độ lập kế hoạch chỉ đọc trong session tương tác (ADR 0166); tắt ở chế độ headless hoặc subagent. */
export function enterPlanHandler(options: ToolDispatcherOptions): ToolHandler {
  const available = () => !!options.agentState?.enterPlanMode && options.agentState.canEnterPlanMode?.() === true;
  return {
    descriptor: {
      name: 'enter_plan_mode',
      capability: 'agent.state',
      parallel: false,
      description:
        'Enter read-only Plan mode for complex multi-file/arch tasks. Explore, write_plan, then exit_plan_mode.',
      inputSchema: {
        type: 'object',
        properties: {
          reason: {type: 'string'},
          title: {type: 'string'},
        },
        additionalProperties: false,
      },
    },
    available,
    prepare(args) {
      const parsed = enterPlanInput.safeParse(args ?? {});
      if (!parsed.success) {
        return {
          status: 'error',
          code: 'INVALID_INPUT',
          content: 'Expected optional reason (1-500 chars) and title (1-200 chars).',
        };
      }
      const reason = parsed.data.reason ? options.redact(parsed.data.reason) : undefined;
      const title = parsed.data.title ? options.redact(parsed.data.title) : undefined;
      return {
        kind: 'state',
        execute: signal => {
          signal?.throwIfAborted();
          if (!available()) {
            return {
              status: 'denied',
              code: 'MODE_RESTRICTED',
              content: 'enter_plan_mode requires an interactive chat session outside plan/review mode.',
            };
          }
          const outcome = options.agentState!.enterPlanMode!({
            ...(reason ? {reason} : {}),
            ...(title ? {title} : {}),
          });
          return {
            status: 'ok',
            content: JSON.stringify({
              status: 'entered_plan_mode',
              ...outcome,
              next: 'Inspect read-only, draft with write_plan if needed, then call exit_plan_mode to request approval.',
            }),
          };
        },
      };
    },
  };
}

/** Lưu hoặc cập nhật bản nháp kế hoạch Markdown (.md) bền vững của session khi đang ở chế độ Plan (ADR 0166). */
export function writePlanHandler(options: ToolDispatcherOptions): ToolHandler {
  const available = () => !!options.agentState?.savePlanDraft && options.agentState.canWritePlan?.() === true;
  return {
    descriptor: {
      name: 'write_plan',
      capability: 'agent.state',
      parallel: false,
      description: 'Save/update Markdown plan (.md) in Plan mode before exit_plan_mode.',
      inputSchema: {
        type: 'object',
        properties: {
          plan: {type: 'string'},
          title: {type: 'string'},
        },
        required: ['plan'],
        additionalProperties: false,
      },
    },
    available,
    prepare(args) {
      const parsed = writePlanInput.safeParse(args);
      if (!parsed.success) {
        return {
          status: 'error',
          code: 'INVALID_INPUT',
          content: 'Expected a nonempty Markdown plan (<=32000 chars) and optional title (<=200 chars).',
        };
      }
      const plan = options.redact(parsed.data.plan);
      const title = parsed.data.title ? options.redact(parsed.data.title) : undefined;
      return {
        kind: 'state',
        execute: signal => {
          signal?.throwIfAborted();
          if (!available()) {
            return {
              status: 'denied',
              code: 'MODE_RESTRICTED',
              content: 'write_plan is available only in Plan mode.',
            };
          }
          const saved = options.agentState!.savePlanDraft!(plan, title);
          return {
            status: 'ok',
            ...(saved.path ? {target: saved.path} : {}),
            content: JSON.stringify({
              status: 'saved',
              revision: saved.revision,
              ...(saved.path ? {path: saved.path} : {}),
            }),
          };
        },
      };
    },
  };
}
