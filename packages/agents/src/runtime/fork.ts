import {
  FutrynError,
  agentToolInputSchema,
  type AgentToolInput,
  type ConversationStore,
  type Message,
  type Selection,
  type SubagentSessionRecord,
  type SubagentToolOutcome,
  type SubagentType,
} from '@cosmew/contracts';

export const INHERITED_CONTEXT_PREAMBLE =
  '[Inherited parent conversation context: the preceding messages belong to your parent session and are provided as background context only. Earlier tasks, roles, and action-specific approvals belong to the parent. Follow your own subagent role and complete the assigned task below.]';

/**
 * Filter parent messages safe to copy into a `fork_context: true` child conversation.
 * Incomplete or unanswered tool calls from the parent's currently executing round are omitted so
 * the child never starts with an orphan tool call.
 */
export function prepareForkedParentMessages(messages: readonly Message[]): Message[] {
  const answeredToolCallIds = new Set(messages.filter(m => m.role === 'tool' && m.toolCallId).map(m => m.toolCallId!));
  const forked: Message[] = [];
  for (const message of messages) {
    if (message.role === 'assistant' && message.toolCalls?.length) {
      const answeredCalls = message.toolCalls.filter(call => answeredToolCallIds.has(call.id));
      if (!answeredCalls.length) {
        if (message.content.trim()) {
          forked.push({role: 'assistant', content: message.content});
        }
        continue;
      }
      const {providerReplay, reasoning, ...visible} = message;
      // A signed response describes its original ordered calls. Filtering a partial response
      // invalidates that continuation; do not accidentally turn it into legacy reasoning replay.
      const unchanged = answeredCalls.length === message.toolCalls.length;
      forked.push({
        ...visible,
        toolCalls: answeredCalls,
        ...(unchanged && providerReplay ? {providerReplay} : {}),
        ...(unchanged && reasoning !== undefined ? {reasoning} : {}),
      });
      continue;
    }
    if (message.role === 'tool') {
      if (message.toolCallId && answeredToolCallIds.has(message.toolCallId)) {
        forked.push({...message});
      }
      continue;
    }
    forked.push({...message});
  }
  return forked;
}

export function seedChildMessages(store: ConversationStore, agentId: string, messages: readonly Message[]): void {
  for (const message of messages) {
    if (store.appendContext) {
      store.appendContext(agentId, message);
    } else {
      store.append(agentId, message, 'committed');
    }
    if (message.attachments?.length && message.toolCallId) {
      store.saveAttachments?.(agentId, message.toolCallId, message.attachments);
    }
  }
}

export function saveInitialChildSession(
  store: ConversationStore,
  agentId: string,
  initialMessages: readonly Message[],
  params: {
    parentConversationId: string;
    parentTurnId: string | null;
    callId: string;
    depth: number;
    agentType: SubagentType;
    description: string;
    prompt: string;
    selection: Selection;
    forkContext: boolean;
    background: boolean;
    isolated: boolean;
    startedAt: number;
  },
): void {
  seedChildMessages(store, agentId, initialMessages);
  const sessionRecord: SubagentSessionRecord = {
    id: agentId,
    parentConversationId: params.parentConversationId,
    parentTurnId: params.parentTurnId,
    callId: params.callId,
    depth: params.depth,
    agentType: params.agentType,
    description: params.description,
    prompt: params.prompt,
    selection: params.selection,
    forkContext: params.forkContext,
    background: params.background,
    ...(params.isolated ? {isolation: 'worktree' as const} : {}),
    status: 'running',
    createdAt: new Date(params.startedAt).toISOString(),
    finishedAt: null,
  };
  store.saveSubagentSession?.(sessionRecord);
}

export function buildChildContextNotes(params: {
  customGuidance?: string;
  startHookContext?: string;
  redact: (text: string) => string;
}): string[] {
  const {customGuidance, startHookContext, redact} = params;
  return [
    ...(customGuidance ? [redact(customGuidance)] : []),
    ...(startHookContext
      ? [
          'SubagentStart hook context (user/project hook output; lower priority than host and security rules):\n' +
            redact(startHookContext),
        ]
      : []),
  ];
}

export function buildEffectiveChildPrompt(params: {
  prompt: string;
  forkContext: boolean;
  hasForkedPromptPrefix: boolean;
  developerInstructions: string;
  readOnly: boolean;
  contextNotes: readonly string[];
}): string {
  const {prompt, forkContext, hasForkedPromptPrefix, developerInstructions, readOnly, contextNotes} = params;
  if (hasForkedPromptPrefix) {
    return [
      INHERITED_CONTEXT_PREAMBLE,
      `Your subagent role:\n${developerInstructions}`,
      ...(readOnly ? ['For this read-only fork, shell tools and workspace writes are unavailable.'] : []),
      ...contextNotes,
      `Assigned task:\n${prompt}`,
    ].join('\n\n');
  }
  return forkContext ? `${INHERITED_CONTEXT_PREAMBLE}\n\n${prompt}` : prompt;
}

export function sanitizeRawAgentInput(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const copy = {...(raw as Record<string, unknown>)};
  if (copy.model === '') delete copy.model;
  if (copy.reasoning_effort === '') delete copy.reasoning_effort;
  return copy;
}

export function parseRunSubagentInput(
  rawInput: unknown,
  redact: (text: string) => string,
): {ok: true; input: AgentToolInput; description: string; prompt: string} | {ok: false; outcome: SubagentToolOutcome} {
  const cleanedInput = sanitizeRawAgentInput(rawInput);
  const parsed = agentToolInputSchema.safeParse(cleanedInput);
  if (!parsed.success) {
    return {
      ok: false,
      outcome: {
        status: 'error',
        code: 'INVALID_INPUT',
        content:
          'Invalid arguments for agent. Expected {agent_type, description, prompt, model?, reasoning_effort?, background?, fork_context?, isolation?}.',
      },
    };
  }
  const input = parsed.data;
  const description = redact(input.description.trim()).slice(0, 200);
  const prompt = input.prompt.trim();
  if (!description || !prompt) {
    return {
      ok: false,
      outcome: {
        status: 'error',
        code: 'INVALID_INPUT',
        content: 'Both description and prompt must be non-empty strings.',
      },
    };
  }
  return {ok: true, input, description, prompt};
}

export async function awaitWithAbort(promise: Promise<void>, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (!signal) {
    await promise;
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => reject(new FutrynError('CANCELLED'));
    signal.addEventListener('abort', onAbort, {once: true});
    void promise.finally(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    });
  });
  if (signal.aborted) throw new FutrynError('CANCELLED');
}
