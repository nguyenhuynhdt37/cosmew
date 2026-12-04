import {z} from 'zod';
import type {ToolDispatcherOptions} from '../context';
import type {ToolHandler} from './types';

const input = z.strictObject({
  plan: z.string().trim().min(1).max(32000).optional(),
  title: z.string().trim().min(1).max(200).optional(),
});
/** Review is session state, never a filesystem or shell grant (ADR 0071, ADR 0166). */
export function exitPlanHandler(options: ToolDispatcherOptions): ToolHandler {
  const available = () => !!options.agentState?.proposePlan && options.agentState.canProposePlan?.() === true;
  return {
    descriptor: {
      name: 'exit_plan_mode',
      capability: 'agent.state',
      parallel: false,
      description:
        'Submit the completed Markdown plan for user approval (pass plan or omit to submit the latest write_plan draft). Only in Plan mode.',
      inputSchema: {
        type: 'object',
        properties: {plan: {type: 'string'}, title: {type: 'string'}},
        additionalProperties: false,
      },
    },
    available,
    prepare(args) {
      const parsed = input.safeParse(args ?? {});
      if (!parsed.success)
        return {
          status: 'error',
          code: 'INVALID_INPUT',
          content: 'Expected a nonempty plan (or an existing write_plan draft), at most 32000 characters.',
        };
      const draft = parsed.data.plan === undefined ? options.agentState?.getPlanDraft?.() : undefined;
      const rawPlan = parsed.data.plan ?? draft?.plan;
      if (!rawPlan || !rawPlan.trim() || rawPlan.length > 32000)
        return {
          status: 'error',
          code: 'INVALID_INPUT',
          content: 'Expected a nonempty plan (or an existing write_plan draft), at most 32000 characters.',
        };
      const plan = options.redact(rawPlan.trim());
      const rawTitle = parsed.data.title ?? draft?.title;
      const title = rawTitle ? options.redact(rawTitle) : undefined;
      return {
        kind: 'state',
        execute: async signal => {
          signal?.throwIfAborted();
          if (!available())
            return {
              status: 'denied',
              code: 'MODE_RESTRICTED',
              content: 'Plan approval is available only in plan mode.',
            };
          const outcome =
            title !== undefined
              ? await options.agentState!.proposePlan!(plan, signal, title)
              : await options.agentState!.proposePlan!(plan, signal);
          signal?.throwIfAborted();
          return {status: 'ok', content: JSON.stringify(outcome)};
        },
      };
    },
  };
}
