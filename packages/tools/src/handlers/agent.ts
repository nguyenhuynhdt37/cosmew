import {
  AGENT_WAIT_MAX_MS,
  AGENT_WAIT_MIN_MS,
  agentCloseInputSchema,
  agentMessageInputSchema,
  agentToolInputSchema,
  agentWaitInputSchema,
  type SubagentToolOutcome,
} from '@cosmew/contracts';
import type {ToolDispatcherOptions} from '../context';
import type {ToolHandler} from './types';

const DEFAULT_AGENT_DESCRIPTION =
  'Delegate scoped tasks in isolated contexts. Batch independent calls up to max_threads. ' +
  'Set model/reasoning_effort only if requested. Types: explore (read-only search), worker (assigned edits), general (multi-step work), plan (read-only planning), or custom types in project context.';

const agentTarget = (value: unknown, key: string): string => {
  const raw = value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
  return typeof raw === 'string' ? raw.slice(0, 120) : '';
};

/** Shared shape of `agent_message`, `agent_wait` and `agent_close` (Codex send_input / wait / close_agent). */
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
    // Keep subagent control tools registered whenever subagents are enabled instead of toggling
    // them on `hasChildren()`. Toggling tools mid-turn mutates `tools[]` and `instructions`,
    // invalidating the entire prompt cache on the first subagent spawn.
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
      description: 'Follow up by agent ID. Running: next step. Idle: new turn with prior context. Closed: refused.',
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
      description: `Wait for any listed background agent to finish (omit ids for all). Returns statuses and summaries or {timed_out:true}. timeout_ms: 30000, clamped ${AGENT_WAIT_MIN_MS}..${AGENT_WAIT_MAX_MS}.`,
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
      description: 'Close a subagent permanently by ID. Returns its prior status.',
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
      description: options.subagents?.description?.() ?? DEFAULT_AGENT_DESCRIPTION,
      inputSchema: {
        type: 'object',
        properties: {
          agent_type: {type: 'string'},
          description: {
            type: 'string',
            description: '3-5 word UI label.',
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
            description:
              'Default false: wait for summary. True: return {id} now, continue working; results via <subagent> or agent_wait.',
          },
          fork_context: {
            type: 'boolean',
            description: 'Include parent history only if needed.',
          },
          isolation: {
            type: 'string',
            enum: ['worktree'],
            description: 'Git repos only.',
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
