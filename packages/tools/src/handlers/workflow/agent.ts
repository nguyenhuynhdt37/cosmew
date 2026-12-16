import {
  AGENT_WAIT_MAX_MS,
  AGENT_WAIT_MIN_MS,
  agentCloseInputSchema,
  agentMessageInputSchema,
  agentToolInputSchema,
  agentWaitInputSchema,
  type SubagentToolOutcome,
} from '@cosmew/contracts';
import type {ToolDispatcherOptions} from '../../context/types';
import type {ToolHandler} from '../types';

const MAX_AGENT_DESCRIPTION_CHARS = 1950;

const AGENT_DELEGATION_DISCIPLINE =
  'Use only for genuinely independent multi-file parallel workstreams or heavy read-only exploration; do not spawn for single files, small helpers, or sequential edits (cold context prefix).';

const DEFAULT_AGENT_DESCRIPTION = `${AGENT_DELEGATION_DISCIPLINE} Batch <=max_threads; model/effort if asked. Types: explore (read-only), worker (edits), general (multi-step), plan (read-only), custom.`;

function composeAgentDescription(custom: string | undefined): string {
  const trimmed = custom?.trim();
  if (!trimmed) return DEFAULT_AGENT_DESCRIPTION;
  if (trimmed.includes('cold context prefix')) return trimmed.slice(0, MAX_AGENT_DESCRIPTION_CHARS);
  return `${AGENT_DELEGATION_DISCIPLINE}\n${trimmed}`.slice(0, MAX_AGENT_DESCRIPTION_CHARS);
}

const agentTarget = (value: unknown, key: string): string => {
  const raw = value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
  return typeof raw === 'string' ? raw.slice(0, 120) : '';
};

/** Cấu trúc chung của `agent_message`, `agent_wait` và `agent_close` (tương ứng send_input / wait / close_agent của Codex). */
function agentControlHandler(
  options: ToolDispatcherOptions,
  spec: {
    name: 'agent_message' | 'agent_wait' | 'agent_close';
    description: string;
    inputSchema: Record<string, unknown>;
    parse(input: unknown): {ok: boolean; target: string};
    method: 'message' | 'wait' | 'close';
  },
): ToolHandler {
  return {
    descriptor: {
      name: spec.name,
      capability: 'agent.spawn',
      parallel: true,
      description: spec.description,
      inputSchema: spec.inputSchema,
    },
    // Giữ các tool điều khiển subagent luôn đăng ký khi bật subagent thay vì bật/tắt theo
    // `hasChildren()`. Bật/tắt tool giữa turn sẽ làm thay đổi `tools[]` và `instructions`,
    // gây vô hiệu hoá toàn bộ prompt cache ngay lần đầu spawn subagent.
    available: () => !!options.subagents?.[spec.method] && options.subagents.available?.() !== false,
    unavailable: {
      status: 'error',
      code: 'AGENT_UNAVAILABLE',
      content: 'No subagent exists in this session (or subagents are unavailable); start one with agent first.',
    },
    prepare(input) {
      const checked = spec.parse(input);
      if (!checked.ok) {
        return {status: 'error', code: 'INVALID_INPUT', content: `Invalid arguments for ${spec.name}.`};
      }
      return {
        kind: 'agent',
        target: `${spec.name}: ${checked.target}`.slice(0, 240),
        agentType: spec.name,
        async execute(signal): Promise<SubagentToolOutcome> {
          return options.subagents![spec.method]!(input, signal);
        },
      };
    },
  };
}

export function agentControlHandlers(options: ToolDispatcherOptions): ToolHandler[] {
  return [
    agentControlHandler(options, {
      name: 'agent_message',
      method: 'message',
      description: 'Follow up by ID (running: next; idle: new turn; closed: refused).',
      inputSchema: {
        type: 'object',
        properties: {
          id: {type: 'string'},
          message: {type: 'string'},
        },
        required: ['id', 'message'],
        additionalProperties: false,
      },
      parse: input => {
        const parsed = agentMessageInputSchema.safeParse(input);
        return {ok: parsed.success, target: parsed.success ? parsed.data.id : ''};
      },
    }),
    agentControlHandler(options, {
      name: 'agent_wait',
      method: 'wait',
      description: `Wait for any listed background agent to finish (omit ids for all). Returns status/summary or {timed_out:true}. timeout_ms: 30000, clamped ${AGENT_WAIT_MIN_MS}..${AGENT_WAIT_MAX_MS}.`,
      inputSchema: {
        type: 'object',
        properties: {
          ids: {
            type: 'array',
            items: {type: 'string'},
          },
          timeout_ms: {type: 'integer'},
        },
        additionalProperties: false,
      },
      parse: input => {
        const parsed = agentWaitInputSchema.safeParse(input);
        return {ok: parsed.success, target: parsed.success ? (parsed.data.ids?.join(',') ?? 'all') : ''};
      },
    }),
    agentControlHandler(options, {
      name: 'agent_close',
      method: 'close',
      description: 'Close subagent permanently by ID.',
      inputSchema: {
        type: 'object',
        properties: {id: {type: 'string'}},
        required: ['id'],
        additionalProperties: false,
      },
      parse: input => {
        const parsed = agentCloseInputSchema.safeParse(input);
        return {ok: parsed.success, target: parsed.success ? parsed.data.id : agentTarget(input, 'id')};
      },
    }),
  ];
}

export function agentHandler(options: ToolDispatcherOptions): ToolHandler {
  return {
    descriptor: {
      name: 'agent',
      capability: 'agent.spawn',
      parallel: true,
      description: composeAgentDescription(options.subagents?.description?.()),
      inputSchema: {
        type: 'object',
        properties: {
          agent_type: {type: 'string'},
          description: {
            type: 'string',
            description: '3-5 word label.',
          },
          prompt: {
            type: 'string',
            description: 'Self-contained task and context.',
          },
          model: {
            type: 'string',
          },
          reasoning_effort: {
            type: 'string',
            enum: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'],
          },
          background: {
            type: 'boolean',
            description: 'True: async {id} via <subagent>/agent_wait.',
          },
          fork_context: {
            type: 'boolean',
            description: 'Include parent history only if needed.',
          },
          isolation: {
            type: 'string',
            enum: ['worktree'],
            description: 'Git only.',
          },
        },
        required: ['agent_type', 'description', 'prompt'],
        additionalProperties: false,
      },
    },
    available: () => !!options.subagents && options.subagents.available?.() !== false,
    unavailable: {
      status: 'error',
      code: 'AGENT_UNAVAILABLE',
      content: 'Subagents are disabled or unavailable at the current nesting depth.',
    },
    prepare(input) {
      const parsed = agentToolInputSchema.safeParse(input);
      if (!parsed.success) {
        return {
          status: 'error',
          code: 'INVALID_INPUT',
          content: 'Expected {agent_type, description, prompt} for agent.',
        };
      }
      const target =
        `${parsed.data.agent_type}${parsed.data.isolation ? ' [worktree]' : ''}: ${parsed.data.description}`.slice(
          0,
          240,
        );
      return {
        kind: 'agent',
        target,
        agentType: parsed.data.agent_type,
        execute(signal, _onOutput, onEvent, callId) {
          return options.subagents!.run(callId ?? 'agent', parsed.data, signal, onEvent);
        },
      };
    },
  };
}
