import {z} from 'zod';
import type {LessonLearnedEvent} from '../agent/lessons';
import type {SubagentEvent} from '../agent/subagent-events';
import {
  attachmentSchema,
  idSchema,
  MAX_ATTACHMENT_BYTES,
  modelIdSchema,
  toolCallSchema,
  type ToolCall,
} from '../core/primitives';
import type {HookRanEvent} from '../hooks/types';
import type {ContextMeasurement} from '../telemetry/context-budget';
import type {Usage} from '../telemetry/usage';
import type {ToolResult} from '../tools/tools';
import {protocolSchema} from './provider';

/** Private provider continuation state (ADR 0082). Never display, log or treat as instructions. */
const replayMetadataSchema = z.strictObject({
  itemId: z.string().max(512).optional(),
  reasoningEncryptedContent: z.string().max(524288).optional(),
  phase: z.enum(['commentary', 'final_answer']).optional(),
  thoughtSignature: z.string().max(524288).optional(),
  signature: z.string().max(524288).optional(),
  redactedData: z.string().max(524288).optional(),
  type: z.literal('compaction').optional(),
});
export const providerReplaySchema = z
  .strictObject({
    version: z.literal(1),
    providerId: idSchema,
    accountId: z.string().uuid(),
    protocol: protocolSchema,
    modelId: modelIdSchema,
    endpointHash: z.string().regex(/^[a-f0-9]{64}$/),
    parts: z
      .array(
        z.discriminatedUnion('type', [
          z.strictObject({
            type: z.literal('reasoning'),
            text: z.string().max(524288),
            metadata: replayMetadataSchema.optional(),
          }),
          z.strictObject({
            type: z.literal('text'),
            text: z.string().max(524288),
            metadata: replayMetadataSchema.optional(),
          }),
          z.strictObject({
            type: z.literal('tool-call'),
            callId: z.string().min(1).max(200),
            metadata: replayMetadataSchema.optional(),
          }),
        ]),
      )
      .min(1)
      .max(2048),
  })
  .superRefine((replay, ctx) => {
    const allowed =
      replay.protocol === 'responses' || replay.protocol === 'azure'
        ? ['itemId', 'reasoningEncryptedContent', 'phase']
        : replay.protocol === 'gemini' || replay.protocol === 'vertex'
          ? ['thoughtSignature']
          : replay.protocol === 'anthropic' || replay.protocol === 'vertex-anthropic' || replay.protocol === 'bedrock'
            ? ['signature', 'redactedData', 'type']
            : [];
    if (replay.parts.some(part => part.metadata && Object.keys(part.metadata).some(key => !allowed.includes(key))))
      ctx.addIssue({code: 'custom', message: 'invalid continuation metadata'});
    // Bound encoded storage in bytes, including multibyte text and escaped JSON.
    if (new TextEncoder().encode(JSON.stringify(replay)).byteLength > 1048576)
      ctx.addIssue({code: 'custom', message: 'continuation state exceeds limit'});
  });
export type ProviderReplay = z.infer<typeof providerReplaySchema>;

/**
 * Conversation message. `assistant` may carry `toolCalls` (then `content` may be empty);
 * `tool` carries one tool result for `toolCallId`. Plain user/assistant text messages are
 * unchanged, so stored sessions from before tool support still parse.
 */
export const messageSchema = z
  .strictObject({
    role: z.enum(['user', 'assistant', 'tool']),
    // No size ceilings (Codex): the context window bounds history.
    content: z.string(),
    toolCalls: z.array(toolCallSchema).min(1).optional(),
    toolCallId: z.string().min(1).max(200).optional(),
    toolName: idSchema.optional(),
    /** Assistant messages with tool calls: the model's reasoning, sent back only to providers that require it (ADR 0048). */
    reasoning: z.string().optional(),
    providerReplay: providerReplaySchema.optional(),
    /** User or tool media (ADRs 0041/0072/0193). User attachment bytes are ephemeral; never journaled. */
    attachments: z.array(attachmentSchema).max(8).optional(),
  })
  .superRefine((m, ctx) => {
    const issue = (message: string) => ctx.addIssue({code: 'custom', message});
    if (m.attachments && m.role === 'assistant') issue('only user or tool messages carry attachments');
    if (m.role === 'user' && m.attachments) {
      for (const attachment of m.attachments) {
        if (attachment.mime !== 'application/pdf') continue;
        const padding = attachment.data.endsWith('==') ? 2 : attachment.data.endsWith('=') ? 1 : 0;
        const decodedBytes = (attachment.data.length * 3) / 4 - padding;
        if (attachment.data.length === 0 || attachment.data.length % 4 !== 0 || decodedBytes > MAX_ATTACHMENT_BYTES) {
          issue('user PDF attachments must carry valid bounded base64 data');
          break;
        }
      }
    }
    if (m.providerReplay && m.role !== 'assistant') issue('only assistant messages carry provider replay');
    if (m.providerReplay) {
      const ids = m.providerReplay.parts.filter(p => p.type === 'tool-call').map(p => p.callId);
      if (ids.length !== (m.toolCalls?.length ?? 0) || ids.some((id, i) => id !== m.toolCalls?.[i]?.id))
        issue('continuation tool order must match assistant calls');
    }
    if (m.reasoning !== undefined && m.role !== 'assistant') issue('only assistant messages carry reasoning');
    if (m.role === 'tool') {
      if (!m.toolCallId || !m.toolName || m.toolCalls) issue('tool message needs toolCallId and toolName only');
    } else {
      if (m.toolCallId || m.toolName) issue('only tool messages carry toolCallId/toolName');
      if (m.role === 'user' && (m.toolCalls || !m.content)) issue('user message needs text and no tool calls');
      if (m.role === 'assistant' && !m.content && !m.toolCalls && !m.providerReplay)
        issue('assistant message needs text or tool calls');
    }
  });
export type Message = z.infer<typeof messageSchema>;

export const requestSchema = z.strictObject({
  requestId: z.string().uuid(),
  modelId: modelIdSchema,
  // No message-count ceiling (ADR 0030): the context window, checked by the agent loop, bounds history.
  messages: z.array(messageSchema).min(1).max(100000),
  /** Absent: no cap is sent (Codex); the provider uses the model's own output limit. */
  maxOutputTokens: z.number().int().min(1).optional(),
  temperature: z.number().min(0).max(2).optional(),
  stopSequences: z.array(z.string().max(256)).max(16).optional(),
  reasoningEffort: z.string().min(1).max(40).optional(),
  fastMode: z.boolean().optional(),
  maxEstimatedCostUSD: z.number().positive().max(1000).optional(),
  /** Forward well-formed calls to registered tools withheld from `tools` by policy/deferral to the dispatcher. */
  reportHiddenTools: z.array(idSchema).max(500).optional(),
  // MCP catalogs can offer many more tools than a model calls in a response.
  tools: z
    .array(
      z.strictObject({
        name: idSchema,
        description: z.string().max(2000),
        inputSchema: z.record(z.string(), z.unknown()),
      }),
    )
    .default([]),
  toolChoice: z.enum(['auto', 'none']).optional(),
  /**
   * Host guidance (ADR 0020) plus explicitly labeled untrusted skill metadata (ADR 0056). Adapters place it in the
   * provider's system/developer channel; it is not stored with the conversation.
   */
  instructions: z.string().min(1).max(32768).optional(),
  /**
   * Opaque conversation identifier for provider prompt caching. Adapters hash it before it leaves
   * the process; it is never a secret and carries no user text.
   */
  cacheKey: z.string().min(1).max(200).optional(),
});
export type ModelRequest = z.infer<typeof requestSchema>;

/** What one compaction did to the model-visible context. Durable history is never changed. */
export interface ContextCompaction {
  trigger: 'auto' | 'manual';
  /** `model`: handoff summary written by the current model; `excerpt`: deterministic fallback. */
  strategy: 'model' | 'excerpt';
  /** Estimated model-visible tokens before and after (conservative estimate, not provider-measured). */
  tokensBefore: number;
  tokensAfter: number;
  /** True when the model summary failed and the excerpt checkpoint was used instead. */
  fallback?: boolean;
}

export type ModelEvent =
  | {type: 'started'; requestId: string}
  | {type: 'textDelta'; text: string; source?: 'lesson-verification'}
  | {type: 'reasoningDelta'; text: string}
  /** Private adapter-to-core state; consume internally, never forward as an agent/UI event. */
  | {type: 'providerReplay'; replay: ProviderReplay}
  | {type: 'usage'; usage: Usage}
  | {type: 'context'; context: ContextMeasurement}
  | {type: 'toolCallComplete'; call: ToolCall}
  | {type: 'toolOutputDelta'; callId: string; name: string; stream: 'stdout' | 'stderr'; text: string}
  | {type: 'toolResult'; result: ToolResult}
  /** Steering input accepted during the turn was delivered to model-visible history before the next request. */
  | {type: 'steered'; steerId: string; content: string}
  /**
   * `endTurn: false` is a provider statement that the turn is not over (Codex `Completed { end_turn }`;
   * Anthropic `pause_turn`). Absent means the provider exposed no such signal.
   */
  | {type: 'completed'; finishReason: string; usage: Usage; endTurn?: boolean}
  /** Streamed text/reasoning of the current response is void: it is being retried or was preempted by steering. */
  | {type: 'responseDiscarded'; reason: 'retry' | 'preempted' | 'lesson'; attempt?: number; maxRetries?: number}
  /** Accepted steering the turn could not deliver (budget, context or interruption); it opens the next turn. */
  | {type: 'inputDeferred'; steerIds: string[]; reason: string}
  /** Older history was replaced by a handoff summary (or, as a fallback, an excerpt checkpoint). ADR 0054. */
  | ({type: 'context.compacted'} & ContextCompaction)
  /** Subagent lifecycle and progress events (Wave 2 S5). */
  | SubagentEvent
  | HookRanEvent
  | LessonLearnedEvent;

/** A provider API adapter: Cosmew sends the request and reads the response; it owns the loop and tools. */
export interface ModelPort {
  stream(request: ModelRequest, signal?: AbortSignal): AsyncIterable<ModelEvent>;
  generate(
    request: ModelRequest,
    signal?: AbortSignal,
  ): Promise<{text: string; calls: ToolCall[]; usage: Usage; finishReason: string; providerReplay?: ProviderReplay}>;
}
