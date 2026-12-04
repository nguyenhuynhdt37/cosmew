import {estimateUsageCost} from './usage-pricing';
import {
  generateText,
  streamText,
  jsonSchema,
  NoOutputGeneratedError,
  NoSuchToolError,
  type LanguageModel,
  type ModelMessage,
  type SystemModelMessage,
  type ToolSet,
} from 'ai';
import {createOpenAI} from '@ai-sdk/openai';
import {createAnthropic} from '@ai-sdk/anthropic';
import {createAmazonBedrock} from '@ai-sdk/amazon-bedrock';
import {createGoogle} from '@ai-sdk/google';
import {createOpenAICompatible} from '@ai-sdk/openai-compatible';
import Ajv, {type ValidateFunction} from 'ajv';
import Ajv2020 from 'ajv/dist/2020.js';
import {parseRateLimitHeaders} from './limits';
import {enableChatDeltaValidation} from './chat-delta';
import {resolveThinkingWire, thinkingProtocolFor} from './effort-wire';
import {
  FutrynError,
  SAMPLED_PROMPT,
  budgetEfforts,
  estimateAssistantInput,
  estimateMediaTokens,
  estimateUtf8Tokens,
  readOptimizationFlags,
  requestSchema,
  supportsFastMode,
  type ForkedPromptPrefix,
  type Message,
  type Provider,
  type ProviderReplay,
  providerReplaySchema,
  type ModelEvent,
  type ModelInfo,
  type ModelPort,
  type ModelRequest,
  type PromptReplayProfile,
  type SampledPromptEvent,
  type ToolCall,
  toolCallSchema,
  type Usage,
  usageSchema,
  attributeUsage,
  GENERATION_LIMITS,
  codexBackoffMs,
} from '@cosmew/contracts';

const isAnthropicWire = (protocol: Provider['protocol'] | undefined) =>
  protocol === 'anthropic' || protocol === 'vertex-anthropic';
const isGeminiWire = (protocol: Provider['protocol'] | undefined) => protocol === 'gemini' || protocol === 'vertex';
const isAzureResponses = (provider: Provider) =>
  provider.protocol === 'azure' && provider.azure?.apiMode === 'responses';
const isResponsesWire = (provider: Provider) => provider.protocol === 'responses' || isAzureResponses(provider);
const isChatWire = (provider: Provider) =>
  provider.protocol === 'chat' || (provider.protocol === 'azure' && !isAzureResponses(provider));

function replayNamespaceFor(protocol: Provider['protocol']): 'openai' | 'google' | 'anthropic' | 'bedrock' {
  if (protocol === 'responses' || protocol === 'azure') return 'openai';
  if (isGeminiWire(protocol)) return 'google';
  if (protocol === 'bedrock') return 'bedrock';
  return 'anthropic';
}

export interface MediaOptions {
  /** Private continuation state is replayed only to its exact originating endpoint/model. */
  replayBinding?: Pick<ProviderReplay, 'providerId' | 'accountId' | 'protocol' | 'modelId' | 'endpointHash'>;
  /** Send assistant reasoning back as `reasoning_content` (DeepSeek, ADR 0048). */
  replayReasoning?: boolean;
  /** Wire protocol of the provider; decides where tool media goes (ADR 0041). */
  protocol?: Provider['protocol'];
  /** Override whether fallback user messages may carry PDF attachments (Chat Completions cannot). */
  supportsPdf?: boolean;
  /** The model's vision capability; `unsupported` never receives media. */
  vision?: 'supported' | 'unsupported' | 'unknown';
}

type UserPart = Exclude<Extract<ModelMessage, {role: 'user'}>['content'], string>[number];

const mediaNote = (count: number) =>
  `[${count} attachment(s) from this result were not sent: the current model cannot view images or PDFs.]`;

/**
 * Cosmew messages → AI SDK messages, including assistant tool calls and tool results. Tool media
 * (ADR 0041): Anthropic carries images and PDFs inside the tool result; other protocols cannot, so
 * the media follows the run of tool results as one user message (OpenAI chat: images only). A model
 * known to lack vision gets a note instead of the media.
 */
export function toModelMessages(messages: Message[], media: MediaOptions = {}): ModelMessage[] {
  const out: ModelMessage[] = [];
  let pending: UserPart[] = [];
  const flush = () => {
    if (!pending.length) return;
    out.push({
      role: 'user',
      content: [{type: 'text', text: 'Attachments returned by the tool results above:'}, ...pending],
    });
    pending = [];
  };
  for (const m of messages) {
    if (m.role !== 'tool') flush();
    if (m.role === 'tool') {
      const attachments = m.attachments ?? [];
      const blocked = attachments.length > 0 && media.vision === 'unsupported';
      if (attachments.length && !blocked && isAnthropicWire(media.protocol)) {
        out.push({
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolCallId: m.toolCallId!,
              toolName: m.toolName!,
              output: {
                type: 'content',
                value: [
                  {type: 'text', text: m.content},
                  ...attachments.map(a => ({
                    type: 'file' as const,
                    data: {type: 'data' as const, data: a.data},
                    mediaType: a.mime,
                    filename: a.name,
                  })),
                ],
              },
            },
          ],
        });
        continue;
      }
      let text = m.content;
      if (blocked) text += '\n' + mediaNote(attachments.length);
      else if (attachments.length) {
        const allowPdf = media.supportsPdf ?? media.protocol !== 'chat';
        const sendable = attachments.filter(a => a.mime !== 'application/pdf' || allowPdf);
        if (sendable.length < attachments.length)
          text += `\n[${attachments.length - sendable.length} PDF attachment(s) not sent: this provider protocol cannot carry PDFs.]`;
        for (const a of sendable) pending.push({type: 'file', data: a.data, mediaType: a.mime, filename: a.name});
      }
      out.push({
        role: 'tool',
        content: [
          {type: 'tool-result', toolCallId: m.toolCallId!, toolName: m.toolName!, output: {type: 'text', value: text}},
        ],
      });
      continue;
    }
    if (m.role === 'user' && m.attachments?.length) {
      out.push({
        role: 'user',
        content:
          media.vision === 'unsupported'
            ? m.content + '\n' + mediaNote(m.attachments.length)
            : [
                {type: 'text', text: m.content},
                ...m.attachments.map(a => ({type: 'file' as const, data: a.data, mediaType: a.mime, filename: a.name})),
              ],
      });
      continue;
    }
    if (m.role === 'assistant' && m.providerReplay && media.replayBinding) {
      const replay = providerReplaySchema.parse(m.providerReplay);
      const bound = media.replayBinding;
      if (
        (replay.protocol !== 'chat' || media.replayReasoning) &&
        replay.providerId === bound.providerId &&
        replay.accountId === bound.accountId &&
        replay.protocol === bound.protocol &&
        replay.modelId === bound.modelId &&
        replay.endpointHash === bound.endpointHash
      ) {
        const namespace = replayNamespaceFor(replay.protocol);
        out.push({
          role: 'assistant',
          content: replay.parts.map(part => {
            const providerOptions = part.metadata ? {[namespace]: part.metadata} : undefined;
            if (part.type === 'tool-call') {
              const call = m.toolCalls?.find(c => c.id === part.callId);
              if (!call) throw new FutrynError('INVALID_INPUT');
              return {
                type: 'tool-call' as const,
                toolCallId: call.id,
                toolName: call.name,
                input: call.input,
                providerOptions,
              };
            }
            return {type: part.type, text: part.text, providerOptions};
          }),
        });
        continue;
      }
    }
    if (m.role === 'assistant' && m.toolCalls) {
      out.push({
        role: 'assistant',
        content: [
          ...(media.replayReasoning && !m.providerReplay && m.reasoning
            ? [{type: 'reasoning' as const, text: m.reasoning}]
            : []),
          ...(m.content ? [{type: 'text' as const, text: m.content}] : []),
          ...m.toolCalls.map(c => ({type: 'tool-call' as const, toolCallId: c.id, toolName: c.name, input: c.input})),
        ],
      });
      continue;
    }
    out.push({role: m.role, content: m.content} as ModelMessage);
  }
  flush();
  return out;
}
import {isCacheControlRejectionError, isEncryptedHistoryError, normalizeError, ProviderTransport, wait} from './http';

const ANTHROPIC_MAX_CACHE_BREAKPOINTS = 4;
const ANTHROPIC_EPHEMERAL_CACHE = {type: 'ephemeral' as const};
const ANTHROPIC_READ_RATE = 0.1;
const ANTHROPIC_WRITE_RATE = {'5m': 1.25, '1h': 2};
const ANTHROPIC_TTL_MS = {'5m': 300_000, '1h': 3_600_000};
const OPENAI_WRITE_RATE = 1;
// A conservative rate for GPT families without model-specific cached-input pricing.
const OPENAI_READ_RATE = 0.1;
type AnthropicCacheTtl = keyof typeof ANTHROPIC_TTL_MS;

type MessageProviderOptions = ModelMessage['providerOptions'];

function mergeAnthropicCacheControl(
  existing: MessageProviderOptions,
  cacheControl: typeof ANTHROPIC_EPHEMERAL_CACHE & {ttl?: AnthropicCacheTtl},
): NonNullable<MessageProviderOptions> {
  const anthropic = existing?.anthropic;
  return {
    ...existing,
    anthropic: {
      ...(anthropic && typeof anthropic === 'object' ? anthropic : {}),
      cacheControl,
    },
  };
}

function isCacheableAnthropicMessage(message: ModelMessage): boolean {
  if (message.role === 'system') return typeof message.content === 'string' && message.content.trim().length > 0;
  if (message.role === 'user') {
    if (typeof message.content === 'string') return message.content.trim().length > 0;
    return message.content.some(
      part => (part.type === 'text' && part.text.trim().length > 0) || part.type === 'file' || part.type === 'image',
    );
  }
  if (message.role === 'tool') {
    return Array.isArray(message.content) && message.content.some(part => part.type === 'tool-result');
  }
  if (message.role === 'assistant') {
    if (typeof message.content === 'string') return message.content.trim().length > 0;
    if (!Array.isArray(message.content) || message.content.length === 0) return false;
    // Anthropic applies message-level cache_control to the final content part, which cannot be thinking/reasoning.
    const last = message.content[message.content.length - 1]!;
    if (last.type === 'reasoning' || last.type === 'reasoning-file') return false;
    if (last.type === 'text') return last.text.trim().length > 0;
    return true;
  }
  return false;
}

/**
 * Applies up to 4 Anthropic ephemeral cache breakpoints (ADR 0120): last tool definition,
 * system prompt message, and up to 2 recent cacheable conversation messages.
 */
export function applyAnthropicCacheControl(
  instructions: string | undefined,
  messages: ModelMessage[],
  tools: ToolSet,
  toolNames: readonly string[],
  policy?: {ttl: AnthropicCacheTtl},
): {messages: ModelMessage[]; tools: ToolSet; system?: SystemModelMessage} {
  const cacheControl =
    policy?.ttl === '1h' ? {...ANTHROPIC_EPHEMERAL_CACHE, ttl: policy.ttl} : ANTHROPIC_EPHEMERAL_CACHE;
  let used = 0;
  const nextTools: ToolSet = {...tools};
  const lastToolName = toolNames[toolNames.length - 1];
  if (lastToolName && nextTools[lastToolName] && used < ANTHROPIC_MAX_CACHE_BREAKPOINTS) {
    const lastTool = nextTools[lastToolName]!;
    nextTools[lastToolName] = {
      ...lastTool,
      providerOptions: mergeAnthropicCacheControl(lastTool.providerOptions, cacheControl),
    };
    used++;
  }
  const hasSystem = typeof instructions === 'string' && instructions.trim().length > 0;
  let system: SystemModelMessage | undefined;
  if (hasSystem && used < ANTHROPIC_MAX_CACHE_BREAKPOINTS) {
    system = {
      role: 'system',
      content: instructions,
      providerOptions: {anthropic: {cacheControl}},
    };
    used++;
  }
  const nextMessages: ModelMessage[] = [...messages];
  const remaining = Math.min(2, ANTHROPIC_MAX_CACHE_BREAKPOINTS - used);
  const anchor = policy ? anthropicToolRoundAnchor(messages) : -1;
  const candidates: number[] = [];
  for (let index = messages.length - 1; index >= 0 && candidates.length < remaining; index--) {
    const candidate = messages[index]!;
    if (candidate.role !== 'system' && isCacheableAnthropicMessage(candidate)) candidates.push(index);
  }
  // A large tool batch can exceed Anthropic's lookback. Keep one explicit checkpoint before it,
  // at the previous request's tail, in addition to caching the current tail.
  if (anchor >= 0 && candidates.length === 2 && anchor < candidates[0]!) candidates[1] = anchor;
  for (const index of candidates) {
    const candidate = nextMessages[index]!;
    nextMessages[index] = {
      ...candidate,
      providerOptions: mergeAnthropicCacheControl(candidate.providerOptions, cacheControl),
    };
  }
  return {
    messages: nextMessages,
    tools: nextTools,
    ...(system ? {system} : {}),
  };
}

function anthropicToolRoundAnchor(messages: readonly ModelMessage[]): number {
  const round = messages.findLastIndex(
    message =>
      message.role === 'assistant' &&
      Array.isArray(message.content) &&
      message.content.some(part => part.type === 'tool-call'),
  );
  if (round <= 0) return -1;
  let blocks = 0;
  let toolRun: 'tool-call' | 'tool-result' | undefined;
  for (let index = round; index < messages.length; index++) {
    const content = messages[index]!.content;
    if (typeof content === 'string') {
      blocks++;
      toolRun = undefined;
      continue;
    }
    for (const part of content) {
      const type = part.type === 'tool-call' || part.type === 'tool-result' ? part.type : undefined;
      if (!type || type !== toolRun) blocks++;
      toolRun = type;
    }
  }
  if (blocks < 20) return -1;
  for (let index = round - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.role !== 'system' && isCacheableAnthropicMessage(message)) return index;
  }
  return -1;
}

const BEDROCK_DEFAULT_CACHE_POINT = {type: 'default' as const};

function mergeBedrockCachePoint(existing: MessageProviderOptions): NonNullable<MessageProviderOptions> {
  const bedrock = existing?.bedrock;
  return {
    ...existing,
    bedrock: {
      ...(bedrock && typeof bedrock === 'object' ? bedrock : {}),
      cachePoint: BEDROCK_DEFAULT_CACHE_POINT,
    },
  };
}

/**
 * Applies up to 4 AWS Bedrock Converse prompt-caching checkpoints (ADR 0122):
 * last tool definition, system prompt message, and up to 2 recent cacheable conversation messages.
 */
export function applyBedrockCachePoints(
  instructions: string | undefined,
  messages: ModelMessage[],
  tools: ToolSet,
  toolNames: readonly string[],
): {messages: ModelMessage[]; tools: ToolSet; system?: SystemModelMessage} {
  let used = 0;
  const nextTools: ToolSet = {...tools};
  const lastToolName = toolNames[toolNames.length - 1];
  if (lastToolName && nextTools[lastToolName] && used < ANTHROPIC_MAX_CACHE_BREAKPOINTS) {
    const lastTool = nextTools[lastToolName]!;
    nextTools[lastToolName] = {
      ...lastTool,
      providerOptions: mergeBedrockCachePoint(lastTool.providerOptions),
    };
    used++;
  }
  const hasSystem = typeof instructions === 'string' && instructions.trim().length > 0;
  let system: SystemModelMessage | undefined;
  if (hasSystem && used < ANTHROPIC_MAX_CACHE_BREAKPOINTS) {
    system = {
      role: 'system',
      content: instructions,
      providerOptions: {bedrock: {cachePoint: BEDROCK_DEFAULT_CACHE_POINT}},
    };
    used++;
  }
  const nextMessages: ModelMessage[] = [...messages];
  const remaining = Math.min(2, ANTHROPIC_MAX_CACHE_BREAKPOINTS - used);
  let taggedMessages = 0;
  for (let index = nextMessages.length - 1; index >= 0 && taggedMessages < remaining; index--) {
    const candidate = nextMessages[index]!;
    if (candidate.role === 'system' || !isCacheableAnthropicMessage(candidate)) continue;
    nextMessages[index] = {
      ...candidate,
      providerOptions: mergeBedrockCachePoint(candidate.providerOptions),
    };
    taggedMessages++;
  }
  return {
    messages: nextMessages,
    tools: nextTools,
    ...(system ? {system} : {}),
  };
}

export function stripProviderReplay(request: ModelRequest): ModelRequest {
  return {
    ...request,
    messages: request.messages.map(m => {
      if (!m.providerReplay) return m;
      const {providerReplay: _providerReplay, ...rest} = m;
      return rest;
    }),
  };
}

/**
 * Conservative request input token estimate (~3 UTF-8 bytes per token). Media attachments are
 * priced per media budget rather than base64 length so large images/PDFs do not trip cost caps.
 */
export function estimateRequestInputTokens(request: ModelRequest, replay?: PromptReplayProfile): number {
  let mediaTokens = 0;
  let opaqueBytes = 0;
  const sanitizedMessages = request.messages.map(message => {
    const {providerReplay: _pr, reasoning: _r, ...rest} = message;
    if (!message.attachments?.length)
      return replay
        ? estimateAssistantInput(message, replay, bytes => {
            opaqueBytes += bytes;
          })
        : rest;
    for (const attachment of message.attachments) {
      mediaTokens += estimateMediaTokens(attachment.mime, attachment.data);
    }
    return {
      ...rest,
      attachments: message.attachments.map(({mime, name}) => ({mime, name})),
    };
  });
  const utf8Bytes =
    Buffer.byteLength(JSON.stringify(sanitizedMessages) ?? '') +
    Buffer.byteLength(JSON.stringify(request.tools ?? []) ?? '') +
    Buffer.byteLength(request.instructions ?? '') +
    opaqueBytes;
  return estimateUtf8Tokens(utf8Bytes) + mediaTokens + request.messages.length * 4 + 256;
}

type ChatUsageConverter = NonNullable<Parameters<typeof createOpenAICompatible>[0]['convertUsage']>;
/** Provider usage fields are user supplied JSON. Invalid/negative counters are unknown, never zero. */
const tokenCount = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;

const firstTokenCount = (...values: unknown[]): number | undefined => {
  for (const value of values) {
    const count = tokenCount(value);
    if (count !== undefined) return count;
  }
  return undefined;
};

const moneyAmount = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;

const firstMoneyAmount = (...values: unknown[]): number | undefined => {
  for (const value of values) {
    const amount = moneyAmount(value);
    if (amount !== undefined) return amount;
  }
  return undefined;
};

/**
 * OpenAI-compatible usage with DeepSeek's cache counters: `prompt_cache_hit_tokens` counts as cache
 * reads when the standard `prompt_tokens_details.cached_tokens` is absent (ADR 0048).
 */
const chatUsage: ChatUsageConverter = usage => {
  if (usage == null)
    return {
      inputTokens: {total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined},
      outputTokens: {total: undefined, text: undefined, reasoning: undefined},
    };
  const raw = usage as Record<string, any>;
  const prompt = firstTokenCount(raw.prompt_tokens, raw.input_tokens, raw.inputTokens, raw.promptTokens);
  const completion = firstTokenCount(raw.completion_tokens, raw.output_tokens, raw.outputTokens, raw.completionTokens);
  const cached = firstTokenCount(
    raw.prompt_tokens_details?.cached_tokens,
    raw.prompt_tokens_details?.cache_read_tokens,
    raw.input_token_details?.cached_tokens,
    raw.input_token_details?.cache_read_tokens,
    raw.inputTokenDetails?.cacheReadTokens,
    raw.cachedInputTokens,
    raw.prompt_cache_hit_tokens,
    raw.cache_read_input_tokens,
    raw.cache_read_tokens,
  );
  const cacheWrite = firstTokenCount(
    raw.prompt_tokens_details?.cache_write_tokens,
    raw.prompt_tokens_details?.cache_creation_tokens,
    raw.input_token_details?.cache_write_tokens,
    raw.inputTokenDetails?.cacheWriteTokens,
    raw.prompt_cache_write_tokens,
    raw.cache_write_input_tokens,
  );
  const reasoning = firstTokenCount(
    raw.completion_tokens_details?.reasoning_tokens,
    raw.output_token_details?.reasoning_tokens,
    raw.outputTokenDetails?.reasoningTokens,
    raw.reasoning_tokens,
    raw.reasoningTokens,
  );
  const noCache = firstTokenCount(
    raw.prompt_tokens_details?.no_cache_tokens,
    raw.input_token_details?.no_cache_tokens,
    raw.inputTokenDetails?.noCacheTokens,
  );
  return {
    inputTokens: {
      total: prompt,
      noCache:
        noCache ??
        (prompt !== undefined && cached !== undefined ? Math.max(0, prompt - cached - (cacheWrite ?? 0)) : undefined),
      cacheRead: cached,
      cacheWrite,
    },
    outputTokens: {
      total: completion,
      text: completion !== undefined && reasoning !== undefined ? Math.max(0, completion - reasoning) : undefined,
      reasoning,
    },
    raw: usage,
  } as ReturnType<ChatUsageConverter>;
};

const OPENAI_DEVELOPER_SYSTEM_MODEL = /^(?:gpt-[56]|o[134](?:\b|-))/i;
/** `@ai-sdk/openai` strips `promptCacheRetention` and logs a stderr warning on GPT-6+ models. */
const OPENAI_GPT6_OR_LATER_MODEL = /^gpt-(?:[6-9]|\d{2,})(?:\b|[.-])/i;
const promptCacheRetentionRejectionMarker = /\b(?:prompt_cache_retention|promptCacheRetention)\b/i;

function isPromptCacheRetentionRejectionError(error: unknown): boolean {
  if (!error) return false;
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : typeof error === 'object' && 'message' in (error as Record<string, unknown>)
          ? String((error as Record<string, unknown>).message)
          : '';
  const body =
    typeof error === 'object' && error !== null && 'responseBody' in (error as Record<string, unknown>)
      ? String((error as Record<string, unknown>).responseBody)
      : '';
  return promptCacheRetentionRejectionMarker.test(message) || promptCacheRetentionRejectionMarker.test(body);
}

const usage = (
  u: {
    inputTokens?: number;
    outputTokens?: number;
    inputTokenDetails?: {
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
      noCacheTokens?: number;
    };
    outputTokenDetails?: {reasoningTokens?: number; textTokens?: number};
    /** AI SDK 4/5 compatibility fields retained by some provider adapters. */
    cachedInputTokens?: number;
    reasoningTokens?: number;
    raw?: unknown;
  },
  info?: ModelInfo,
  extendedAnthropicCache = false,
): Usage => {
  const inputTokens = tokenCount(u.inputTokens);
  const outputTokens = tokenCount(u.outputTokens);
  const cacheReadTokens = firstTokenCount(u.inputTokenDetails?.cacheReadTokens, u.cachedInputTokens);
  const cacheWriteTokens = tokenCount(u.inputTokenDetails?.cacheWriteTokens);
  const reasoningTokens = firstTokenCount(u.outputTokenDetails?.reasoningTokens, u.reasoningTokens);
  const raw = u.raw && typeof u.raw === 'object' ? (u.raw as Record<string, unknown>) : undefined;
  // Some gateways return an exact USD amount. Trust it only when the field is explicitly named in USD.
  const reportedCost = firstMoneyAmount(raw?.costUSD, raw?.cost_usd);
  const pricing = info?.pricing;
  const estimatedCost =
    reportedCost === undefined
      ? estimateUsageCost(
          {inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens},
          pricing && extendedAnthropicCache
            ? {...pricing, cacheWritePerMillion: pricing.inputPerMillion * ANTHROPIC_WRITE_RATE['1h']}
            : (pricing ?? null),
        )
      : null;
  return {
    inputTokens: inputTokens ?? null,
    outputTokens: outputTokens ?? null,
    ...(cacheReadTokens !== undefined ? {cacheReadTokens} : {}),
    ...(cacheWriteTokens !== undefined ? {cacheWriteTokens} : {}),
    ...(reasoningTokens !== undefined ? {reasoningTokens} : {}),
    ...(info?.pricing ? {pricingSource: info.metadataSource, pricingAt: info.metadataFetchedAt} : {}),
    costUSD: reportedCost ?? estimatedCost,
    ...(estimatedCost !== null || reportedCost !== undefined ? {costEstimated: estimatedCost !== null} : {}),
  };
};
/** Unparseable or non-object arguments still reach the router, which rejects them as INVALID_INPUT. */
const objectInput = (input: unknown): Record<string, unknown> =>
  input && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {invalidArguments: String(JSON.stringify(input) ?? input).slice(0, 1000)};

/**
 * Provider SDKs type tool names and ids as arbitrary strings.  Keep the wire boundary strict so a
 * malformed call cannot enter the core journal (the tool router still owns unknown, but well-formed,
 * tool names).  Invalid arguments deliberately remain data for the router to reject.
 */
const normalizeToolCall = (id: unknown, name: unknown, input: unknown): ToolCall => {
  const call = {
    id: typeof id === 'string' ? id : '',
    name: typeof name === 'string' ? name : '',
    input: objectInput(input),
  };
  if (!toolCallSchema.safeParse(call).success) throw new FutrynError('PROTOCOL');
  return call;
};

/** Aborts with a TimeoutError after `ms` without `touch()`; `stop()` disarms it. */
function idleDeadline(ms: number): {signal: AbortSignal; touch: () => void; stop: () => void} {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastActivity = performance.now();
  const check = () => {
    const remaining = ms - (performance.now() - lastActivity);
    if (remaining > 0) {
      timer = setTimeout(check, Math.ceil(remaining));
      return;
    }
    timer = undefined;
    controller.abort(new DOMException('Model stream idle', 'TimeoutError'));
  };
  const stop = () => clearTimeout(timer);
  const touch = () => {
    lastActivity = performance.now();
  };
  timer = setTimeout(check, ms);
  return {signal: controller.signal, touch, stop};
}

function hasSchemaIdentity(schema: unknown): boolean {
  if (schema === null || typeof schema !== 'object') return false;
  return (
    ['$id', 'id', '$anchor', '$dynamicAnchor'].some(keyword => Object.hasOwn(schema, keyword)) ||
    Object.values(schema).some(hasSchemaIdentity)
  );
}

/** Reconcile the SDK's additive thinking budget before ProviderTransport signs the final request. */
function capBedrockThinking(body: RequestInit['body'], cap: number): RequestInit['body'] {
  if (typeof body !== 'string') return body;
  const request = JSON.parse(body) as {
    inferenceConfig?: {maxTokens?: number};
    additionalModelRequestFields?: {thinking?: {budget_tokens?: number}};
  };
  const budget = request.additionalModelRequestFields?.thinking?.budget_tokens;
  const inference = request.inferenceConfig;
  if (budget === undefined || inference?.maxTokens === undefined || inference.maxTokens <= cap) return body;
  if (budget >= cap) throw new FutrynError('UNSUPPORTED');
  inference.maxTokens = cap;
  return JSON.stringify(request);
}

export class ProviderAdapter implements ModelPort {
  /** Set on an Anthropic/Bedrock endpoint that rejects prompt-caching markers before any output. */
  private promptCacheUnsupported = false;
  private extendedAnthropicCacheUnsupported = false;
  /** Set on an OpenAI/ChatGPT Responses endpoint that rejects `prompt_cache_retention` before any output. */
  private promptCacheRetentionUnsupported = false;
  constructor(
    private readonly transport: ProviderTransport,
    private readonly modelId: string,
    private readonly info?: ModelInfo,
    private readonly forkedPrompt?: Pick<ForkedPromptPrefix, 'cacheKey' | 'usesReasoningEffort'>,
    private readonly thinkingBudgetMode: 'configured' | 'minimum' = 'configured',
  ) {}

  static forProbe(transport: ProviderTransport, modelId: string, info: ModelInfo | undefined, maxOutputTokens: number) {
    const adapter = new ProviderAdapter(transport, modelId, info, undefined, 'minimum');
    const levels = info?.reasoningEfforts ?? info?.reasoningOptions?.efforts;
    const effort =
      info?.capabilities.reasoning === 'supported'
        ? (['none', ...budgetEfforts] as const).find(level => levels?.includes(level))
        : undefined;
    if (!effort) return {adapter};

    const provider = transport.provider;
    const protocol = thinkingProtocolFor(provider.protocol);
    if (protocol) {
      try {
        resolveThinkingWire(provider, protocol, info, effort, maxOutputTokens, 'minimum');
      } catch (error) {
        // A budget model may have no room for thinking under the probe's small output cap.
        if (error instanceof FutrynError && error.code === 'UNSUPPORTED') return {adapter};
        throw error;
      }
    } else if (
      provider.protocol === 'bedrock' &&
      effort !== 'none' &&
      (effort === 'minimal' ||
        (provider.reasoning?.models?.[modelId]?.budgets?.[effort] ?? provider.reasoning?.budgets?.[effort]) !==
          undefined)
    ) {
      // Bedrock's configured budgets do not describe a provider minimum.
      return {adapter};
    }
    return {adapter, effort};
  }

  private attributedUsage(value: Usage): Usage {
    return attributeUsage(value, {
      accountId: this.transport.account.id,
      providerId: this.transport.provider.id,
      modelId: this.modelId,
    });
  }
  private replayBinding() {
    const p = this.transport.provider;
    return {
      providerId: p.id,
      accountId: this.transport.account.id,
      protocol: p.protocol as ProviderReplay['protocol'],
      modelId: this.modelId,
      endpointHash: new Bun.CryptoHasher('sha256').update(p.baseURL).digest('hex'),
    };
  }
  /** SDK content is authoritative for ordering and final signatures; deltas are display-only. */
  private captureReplay(content: readonly unknown[]): ProviderReplay | undefined {
    const p = this.transport.provider;
    const protocol = p.protocol;
    if (isChatWire(p) && !p.replayReasoning) return;
    const namespace = replayNamespaceFor(protocol);
    const keys = isResponsesWire(p)
      ? ['itemId', 'reasoningEncryptedContent', 'phase']
      : isGeminiWire(protocol)
        ? ['thoughtSignature']
        : isAnthropicWire(protocol)
          ? ['signature', 'redactedData', 'type']
          : protocol === 'bedrock'
            ? ['signature', 'redactedData']
            : [];
    let hasMetadata = false;
    const parts: ProviderReplay['parts'] = [];
    for (const value of content) {
      const part = value as {
        type: string;
        text?: string;
        toolCallId?: string;
        providerMetadata?: Record<string, Record<string, unknown>>;
      };
      if (!['text', 'reasoning', 'tool-call'].includes(part.type)) continue;
      const source = part.providerMetadata?.[namespace];
      const metadata = Object.fromEntries(
        keys.flatMap(key => {
          const raw = source?.[key];
          if (typeof raw !== 'string') return [];
          if (key === 'phase' && raw !== 'commentary' && raw !== 'final_answer') return [];
          return [[key, raw]];
        }),
      );
      hasMetadata ||= Object.keys(metadata).length > 0;
      const extra = Object.keys(metadata).length ? {metadata} : {};
      if (part.type === 'tool-call') parts.push({type: 'tool-call', callId: part.toolCallId!, ...extra});
      else parts.push({type: part.type as 'text' | 'reasoning', text: part.text ?? '', ...extra});
    }
    if (!hasMetadata && !(isChatWire(p) && parts.some(part => part.type === 'reasoning'))) return;
    const parsed = providerReplaySchema.safeParse({version: 1, ...this.replayBinding(), parts});
    if (!parsed.success) {
      const onlyContentSizeLimit = parsed.error.issues.every(
        issue =>
          issue.message === 'continuation state exceeds limit' ||
          (issue.code === 'too_big' &&
            !issue.path.includes('metadata') &&
            issue.path[0] === 'parts' &&
            (issue.path.length === 1 || issue.path[2] === 'text')),
      );
      if (onlyContentSizeLimit) return;
      throw new FutrynError('PROTOCOL');
    }
    return parsed.data;
  }
  private async options(
    input: ModelRequest,
    signal?: AbortSignal,
    disablePromptCacheRetention = false,
    onPromptCacheRetentionSent?: () => void,
    requestMaxRetries?: number,
  ) {
    let request: ModelRequest;
    try {
      request = requestSchema.parse(input);
    } catch {
      throw new FutrynError('INVALID_INPUT');
    }
    if (request.modelId !== this.modelId) throw new FutrynError('INVALID_INPUT');
    const p = this.transport.provider;
    const flags = readOptimizationFlags();
    const useAnthropicCache = isAnthropicWire(p.protocol) && !this.promptCacheUnsupported;
    const ttl = this.anthropicCacheTtl(flags.providerCache);
    const extendedAnthropicCache = useAnthropicCache && ttl === '1h';
    const replayReasoning = isChatWire(p) && p.replayReasoning === true;
    const replay: PromptReplayProfile = {
      accountId: this.transport.account.id,
      modelId: this.modelId,
      binding: this.replayBinding(),
      replayReasoning,
    };
    const useFastMode = request.fastMode === true && supportsFastMode(p, this.modelId);
    const useOpenAIPriority = useFastMode && (isResponsesWire(p) || isChatWire(p));
    const effort = request.reasoningEffort;
    const thinkingProtocol = thinkingProtocolFor(p.protocol);
    const thinking =
      effort && thinkingProtocol
        ? resolveThinkingWire(p, thinkingProtocol, this.info, effort, request.maxOutputTokens, this.thinkingBudgetMode)
        : undefined;
    const maxOutputTokens = thinking?.maxOutputTokens ?? this.outputCap(request);
    const bedrockOutputCap = maxOutputTokens ?? this.info?.outputLimit ?? undefined;
    // The Anthropic SDK adds the budget back to max_tokens. Keep the wire cap
    // within the request/model ceiling and reserve at least one output token.
    const sdkMaxOutputTokens =
      maxOutputTokens === undefined ? undefined : maxOutputTokens - (thinking?.thinkingBudget ?? 0);
    // Unknown capability is tried (ADR 0017); only a model known to reject tools is refused up front.
    if (request.tools.length && this.info?.capabilities.tools === 'unsupported') throw new FutrynError('UNSUPPORTED');
    if (request.maxEstimatedCostUSD !== undefined) {
      const prices = this.info?.pricing;
      if (!prices) throw new FutrynError('BUDGET');
      // Deliberately an estimate guard, not an exact tokenizer or provider billing ceiling.
      const inputEstimate = estimateRequestInputTokens(request, flags.cacheAwarePrune ? replay : undefined);
      const outputEstimate =
        maxOutputTokens ?? this.info?.outputLimit ?? GENERATION_LIMITS.anthropicFallbackOutputTokens;
      if (
        (inputEstimate * prices.inputPerMillion * (extendedAnthropicCache ? ANTHROPIC_WRITE_RATE['1h'] : 1) +
          outputEstimate * prices.outputPerMillion) /
          1000000 >
        request.maxEstimatedCostUSD
      )
        throw new FutrynError('BUDGET');
    }
    const supportedEfforts = this.info?.reasoningEfforts ?? this.info?.reasoningOptions?.efforts;
    const reasoningSupport = this.info?.capabilities.reasoning;
    if (effort && !thinking && (reasoningSupport === 'unsupported' || !supportedEfforts?.includes(effort)))
      throw new FutrynError('UNSUPPORTED', false, null, 'levels');
    if (this.info?.contextLimit && maxOutputTokens !== undefined && maxOutputTokens >= this.info.contextLimit)
      throw new FutrynError('CONTEXT_LIMIT');
    const directOpenAIResponses = isResponsesWire(p) && p.id === 'openai' && p.baseURL === 'https://api.openai.com/v1';
    const useDefaultReasoningSummary =
      directOpenAIResponses &&
      !effort &&
      reasoningSupport !== 'unsupported' &&
      (reasoningSupport === 'supported' || Boolean(supportedEfforts?.length));
    const key = await this.transport.credential(signal);
    // OpenAI/ChatGPT Responses API routing requires BOTH `prompt_cache_key` in the JSON body AND
    // the `session_id` HTTP header: without `session_id`, `chatgpt-api` overwrites `prompt_cache_key`
    // with a fresh random UUID per request, collapsing KV-cache hit rate across rounds.
    const directOpenAIChat = isChatWire(p) && p.id === 'openai' && p.baseURL === 'https://api.openai.com/v1';
    const useChatCacheKey = flags.providerCache && directOpenAIChat;
    const resolvedCacheKey =
      (isResponsesWire(p) || useChatCacheKey) && request.cacheKey ? promptCacheKey(request.cacheKey) : undefined;
    const responseHeaders: {value?: Headers} = {};
    const customFetch = ((url: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      if (
        resolvedCacheKey &&
        isResponsesWire(p) &&
        (p.id === 'openai' || p.id === 'chatgpt-api') &&
        (flags.providerCache || !headers.has('session_id'))
      ) {
        headers.set('session_id', resolvedCacheKey);
      }
      if (typeof init?.body === 'string' && init.body.includes('"prompt_cache_retention"')) {
        onPromptCacheRetentionSent?.();
      }
      // Always resolve auth explicitly, never allow the SDK's environment fallback.
      if (!key) {
        headers.delete('authorization');
        headers.delete('x-api-key');
        headers.delete('x-goog-api-key');
        headers.delete('api-key');
      }
      let body = init?.body;
      if (useChatCacheKey && resolvedCacheKey && typeof body === 'string')
        body = JSON.stringify({...JSON.parse(body), prompt_cache_key: resolvedCacheKey});
      if (useDefaultReasoningSummary && typeof body === 'string') {
        // The SDK drops reasoningSummary for model IDs absent from its reasoning catalog.
        // Add the requested summary at the wire boundary and retain the provider's default effort.
        const payload: {reasoning?: {summary?: string}} = JSON.parse(body);
        if (payload.reasoning?.summary === undefined) {
          payload.reasoning = {...payload.reasoning, summary: 'auto'};
          body = JSON.stringify(payload);
        }
      }
      return this.requestWithRetries(url, {...init, headers, body}, idle.touch, requestMaxRetries).then(response => {
        responseHeaders.value = response.headers;
        return response;
      });
    }) as typeof fetch;
    const settings = {baseURL: p.baseURL, apiKey: key ?? 'hannes-no-credential', fetch: customFetch};
    let model: LanguageModel;
    if (p.protocol === 'anthropic') {
      model = createAnthropic(settings)(this.modelId);
    } else if (p.protocol === 'vertex-anthropic') {
      const vertexAnthropicFetch = ((_url: string | URL | Request, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        headers.delete('x-api-key');
        headers.delete('anthropic-version');
        if (p.auth === 'api-key' && key) {
          headers.delete('authorization');
          headers.set('x-goog-api-key', key);
        } else if ((p.auth === 'google-adc' || p.auth === 'command') && key) {
          headers.delete('x-goog-api-key');
          headers.set('authorization', `Bearer ${key}`);
        } else {
          headers.delete('authorization');
          headers.delete('x-goog-api-key');
        }
        let bodyObj: Record<string, unknown> = {};
        if (typeof init?.body === 'string' && init.body) {
          try {
            const parsed: unknown = JSON.parse(init.body);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              bodyObj = {...(parsed as Record<string, unknown>)};
            }
          } catch {
            throw new FutrynError('PROTOCOL');
          }
        }
        const modelName = typeof bodyObj.model === 'string' && bodyObj.model ? bodyObj.model : this.modelId;
        const isStream = bodyObj.stream === true;
        delete bodyObj.model;
        bodyObj.anthropic_version = 'vertex-2023-10-16';
        const endpoint = `${p.baseURL.replace(/\/$/, '')}/models/${encodeURIComponent(modelName)}:${isStream ? 'streamRawPredict' : 'rawPredict'}`;
        return this.requestWithRetries(
          endpoint,
          {...init, headers, body: JSON.stringify(bodyObj)},
          idle.touch,
          requestMaxRetries,
        ).then(response => {
          responseHeaders.value = response.headers;
          return response;
        });
      }) as typeof fetch;
      model = createAnthropic({baseURL: p.baseURL, apiKey: 'cosmew-vertex-anthropic', fetch: vertexAnthropicFetch})(
        this.modelId,
      );
    } else if (p.protocol === 'gemini') {
      model = createGoogle(settings)(this.modelId);
    } else if (p.protocol === 'vertex') {
      const vertexGeminiFetch = ((url: string | URL | Request, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        if (p.auth === 'api-key' && key) {
          headers.delete('authorization');
          headers.set('x-goog-api-key', key);
        } else if ((p.auth === 'google-adc' || p.auth === 'command') && key) {
          headers.delete('x-goog-api-key');
          headers.set('authorization', `Bearer ${key}`);
        } else {
          headers.delete('authorization');
          headers.delete('x-goog-api-key');
        }
        return this.requestWithRetries(url, {...init, headers}, idle.touch, requestMaxRetries).then(response => {
          responseHeaders.value = response.headers;
          return response;
        });
      }) as typeof fetch;
      model = createGoogle({baseURL: p.baseURL, apiKey: key ?? 'cosmew-vertex-gemini', fetch: vertexGeminiFetch})(
        this.modelId,
      );
    } else if (p.protocol === 'bedrock') {
      const bedrockFetch = ((url: string | URL | Request, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        headers.delete('authorization');
        if ((p.auth === 'api-key' || p.auth === 'command') && key) {
          headers.set('authorization', `Bearer ${key}`);
        }
        const reasoningConfig = bedrockReasoningOptions?.bedrock.reasoningConfig;
        const body =
          bedrockOutputCap !== undefined && reasoningConfig && 'budgetTokens' in reasoningConfig
            ? capBedrockThinking(init?.body, bedrockOutputCap)
            : init?.body;
        return this.requestWithRetries(url, {...init, headers, body}, idle.touch, requestMaxRetries).then(response => {
          responseHeaders.value = response.headers;
          return response;
        });
      }) as typeof fetch;
      model = createAmazonBedrock({
        region: p.aws?.region ?? 'us-east-1',
        baseURL: p.baseURL,
        apiKey: 'cosmew-managed-bedrock',
        fetch: bedrockFetch,
      })(this.modelId);
    } else if (p.protocol === 'azure') {
      const azureBaseURL = p.azure?.useDeploymentBasedUrls
        ? `${p.baseURL.replace(/\/$/, '').replace(/\/openai$/, '')}/openai/deployments/${encodeURIComponent(this.modelId)}`
        : p.baseURL;
      const azureSettings = {baseURL: azureBaseURL, apiKey: key ?? 'hannes-no-credential', fetch: customFetch};
      model = isAzureResponses(p)
        ? createOpenAI(azureSettings).responses(this.modelId)
        : createOpenAICompatible({
            ...azureSettings,
            name: p.id,
            includeUsage: p.streamUsage ?? true,
            convertUsage: chatUsage,
          }).chatModel(this.modelId);
    } else if (p.protocol === 'responses') {
      model = createOpenAI(settings).responses(this.modelId);
    } else if (isChatWire(p) && useOpenAIPriority) {
      model = createOpenAI(settings).chat(this.modelId);
    } else {
      model = createOpenAICompatible({
        ...settings,
        name: p.id,
        includeUsage: p.streamUsage ?? false,
        convertUsage: chatUsage,
      }).chatModel(this.modelId);
    }
    model = enableChatDeltaValidation(model);
    // Adapters convert, never decide (ADR 0029): a call with wrong arguments or an unknown name is
    // passed to the Cosmew ToolRouter, which answers the model with INVALID_INPUT / UNKNOWN_TOOL, as
    // Codex responds-to-model. Only genuine wire faults (duplicate ids, >32 calls, oversize) fail here.
    const tools: ToolSet = {};
    const toolNames: string[] = [];
    const names = new Set<string>();
    // Keep Ajv aligned with `compileMcpSchema`. Ajv's strict lint rules for
    // type, tuples and required properties reject valid schema compositions.
    const schemaOptions = {
      strict: true,
      strictTypes: false,
      strictTuples: false,
      strictRequired: false,
      addUsedSchema: false,
      coerceTypes: false,
      removeAdditional: false,
      useDefaults: false,
      validateFormats: false,
      logger: false as const,
    };
    let ajv: Ajv | undefined;
    let ajv2020: Ajv2020 | undefined;
    for (const descriptor of request.tools) {
      let validate: ValidateFunction;
      try {
        const dialect = descriptor.inputSchema.$schema;
        const modern =
          dialect === 'https://json-schema.org/draft/2020-12/schema' ||
          dialect === 'https://json-schema.org/draft/2020-12/schema#';
        // Nested IDs and anchors can still populate Ajv's reference registry
        // even with addUsedSchema disabled. Each tool owns its own namespace.
        const validator = hasSchemaIdentity(descriptor.inputSchema)
          ? new (modern ? Ajv2020 : Ajv)(schemaOptions)
          : modern
            ? (ajv2020 ??= new Ajv2020(schemaOptions))
            : (ajv ??= new Ajv(schemaOptions));
        const schema =
          dialect === 'https://json-schema.org/draft-07/schema' ||
          dialect === 'https://json-schema.org/draft-07/schema#'
            ? {...descriptor.inputSchema, $schema: 'http://json-schema.org/draft-07/schema#'}
            : descriptor.inputSchema;
        validate = validator.compile(schema);
        if (('$async' in validate && validate.$async) || names.has(descriptor.name)) throw new Error();
      } catch {
        throw new FutrynError('INVALID_INPUT');
      }
      names.add(descriptor.name);
      toolNames.push(descriptor.name);
      tools[descriptor.name] = {
        description: descriptor.description,
        inputSchema: jsonSchema(descriptor.inputSchema, {
          validate: value => ({success: true, value}),
        }),
      };
    }
    // Codex stream_idle_timeout_ms: the provider timeout bounds silence (waiting for headers or
    // between chunks), not the whole response, so a long streamed answer or file is never cut.
    const idle = idleDeadline(p.streamIdleTimeoutMs ?? GENERATION_LIMITS.streamIdleTimeoutMs);
    const controller = new AbortController();
    const abortSignal = AbortSignal.any([controller.signal, ...(signal ? [signal] : []), idle.signal]);
    controller.signal.addEventListener('abort', idle.stop, {once: true});
    // OpenAI prompt caching (Responses API `prompt_cache_key`): a stable per-conversation value so the
    // provider routes every round of one session to the same cache. It is a hash, never the raw id.
    // Needs verification: xAI `x-grok-conv-id` is not sent until its documentation is cited.
    // A fork may use a different effort without changing the role of the cached system prompt.
    const inheritedReasoning =
      this.forkedPrompt && request.cacheKey === this.forkedPrompt.cacheKey
        ? this.forkedPrompt.usesReasoningEffort
        : undefined;
    const useDeveloperSystemMessage =
      (inheritedReasoning ?? Boolean(request.reasoningEffort)) || OPENAI_DEVELOPER_SYSTEM_MODEL.test(this.modelId);
    const systemMessageMode = useDeveloperSystemMessage
      ? 'developer'
      : inheritedReasoning === false
        ? 'system'
        : undefined;
    const usePromptCacheRetention =
      Boolean(request.cacheKey) &&
      (p.id === 'openai' || p.id === 'chatgpt-api') &&
      !OPENAI_GPT6_OR_LATER_MODEL.test(this.modelId) &&
      !this.promptCacheRetentionUnsupported &&
      !disablePromptCacheRetention;
    const providerOptions = isResponsesWire(p)
      ? {
          store: false,
          include: ['reasoning.encrypted_content'],
          ...(useOpenAIPriority ? {serviceTier: 'priority' as const} : {}),
          ...(systemMessageMode ? {systemMessageMode} : {}),
          ...(resolvedCacheKey ? {promptCacheKey: resolvedCacheKey} : {}),
          ...(usePromptCacheRetention ? {promptCacheRetention: '24h' as const} : {}),
          ...(effort
            ? {
                reasoningEffort: effort,
                forceReasoning: true,
                // Explicit null suppresses the AI SDK's implicit detailed summary. Verified live:
                // `chatgpt-api` returns `summary: null`, so keep `'auto'` restricted to OpenAI's
                // direct API (`https://api.openai.com/v1`) and pass `null` elsewhere.
                reasoningSummary: directOpenAIResponses ? 'auto' : null,
              }
            : useDefaultReasoningSummary
              ? {reasoningSummary: 'auto'}
              : {}),
        }
      : isChatWire(p) && (request.reasoningEffort || useOpenAIPriority)
        ? {
            ...(request.reasoningEffort ? {reasoningEffort: request.reasoningEffort} : {}),
            ...(useOpenAIPriority ? {serviceTier: 'priority' as const} : {}),
          }
        : undefined;
    const bedrockReasoningOptions =
      p.protocol === 'bedrock' && request.reasoningEffort
        ? (() => {
            const level = request.reasoningEffort;
            if (level === 'none') return {bedrock: {reasoningConfig: {type: 'disabled' as const}}};
            const modelDecl = p.reasoning?.models?.[this.modelId];
            const budget =
              level === 'minimal' ||
              level === 'low' ||
              level === 'medium' ||
              level === 'high' ||
              level === 'xhigh' ||
              level === 'max'
                ? (modelDecl?.budgets?.[level] ?? p.reasoning?.budgets?.[level])
                : undefined;
            if (budget !== undefined) {
              return {bedrock: {reasoningConfig: {type: 'enabled' as const, budgetTokens: budget}}};
            }
            if (level === 'low' || level === 'medium' || level === 'high' || level === 'xhigh' || level === 'max') {
              return {bedrock: {reasoningConfig: {type: 'enabled' as const, maxReasoningEffort: level}}};
            }
            return undefined;
          })()
        : undefined;
    // The OpenAI-compatible AI SDK adapter names its provider options after the configured
    // provider (`<id>.chat` -> `<id>`). This is the only generic Chat transport option we
    // pass through: model metadata must explicitly advertise the effort first (above).
    const thinkingOptions = thinking?.providerOptions;
    const providerOptionsByProtocol: Parameters<typeof streamText>[0]['providerOptions'] =
      useFastMode && p.protocol === 'anthropic'
        ? {
            ...thinkingOptions,
            anthropic: {
              ...(thinkingOptions && 'anthropic' in thinkingOptions ? thinkingOptions.anthropic : {}),
              speed: 'fast',
            },
          }
        : (thinkingOptions ??
          bedrockReasoningOptions ??
          (providerOptions === undefined
            ? undefined
            : isResponsesWire(p) || useOpenAIPriority
              ? {openai: providerOptions}
              : {[p.id]: providerOptions}));
    const baseMessages = toModelMessages(request.messages, {
      protocol: p.protocol,
      supportsPdf: !isChatWire(p),
      replayBinding: replay.binding,
      vision: this.info?.capabilities.vision,
      replayReasoning,
    });
    const useBedrockCache = p.protocol === 'bedrock' && !this.promptCacheUnsupported;
    const cached = useAnthropicCache
      ? applyAnthropicCacheControl(
          request.instructions,
          baseMessages,
          tools,
          toolNames,
          flags.providerCache ? {ttl} : undefined,
        )
      : useBedrockCache
        ? applyBedrockCachePoints(request.instructions, baseMessages, tools, toolNames)
        : null;
    const finalMessages = cached ? cached.messages : baseMessages;
    const finalTools = cached ? cached.tools : tools;
    const systemPrompt = cached ? cached.system : request.instructions || undefined;
    return {
      model,
      ...(systemPrompt ? {system: systemPrompt} : {}),
      messages: finalMessages,
      ...(sdkMaxOutputTokens !== undefined ? {maxOutputTokens: sdkMaxOutputTokens} : {}),
      ...(providerOptionsByProtocol ? {providerOptions: providerOptionsByProtocol} : {}),
      maxRetries: 0,
      abortSignal,
      idleSignal: idle.signal,
      tools: request.tools.length ? finalTools : undefined,
      ...(request.toolChoice !== undefined && request.tools.length > 0 ? {toolChoice: request.toolChoice} : {}),
      experimental_telemetry: {isEnabled: false, recordInputs: false, recordOutputs: false},
      controller,
      responseHeaders,
      extendedAnthropicCache,
      promptSample:
        flags.cacheAwarePrune || flags.providerCache
          ? {
              replay,
              ...(flags.providerCache && resolvedCacheKey ? {keyRouting: true as const} : {}),
              cache: useAnthropicCache
                ? {readRate: ANTHROPIC_READ_RATE, writeRate: ANTHROPIC_WRITE_RATE[ttl], ttlMs: ANTHROPIC_TTL_MS[ttl]}
                : directOpenAIResponses || directOpenAIChat || p.id === 'chatgpt-api'
                  ? this.openAICacheEconomics()
                  : undefined,
            }
          : undefined,
    };
  }

  private anthropicCacheTtl(enabled = readOptimizationFlags().providerCache): AnthropicCacheTtl {
    return enabled &&
      this.transport.provider.protocol === 'anthropic' &&
      !this.extendedAnthropicCacheUnsupported &&
      process.env.COSMEW_ANTHROPIC_CACHE_TTL === '1h'
      ? '1h'
      : '5m';
  }

  private openAICacheEconomics() {
    const prices = this.info?.pricing;
    const rate =
      prices && prices.inputPerMillion > 0 && prices.cacheReadPerMillion !== undefined
        ? prices.cacheReadPerMillion / prices.inputPerMillion
        : OPENAI_READ_RATE;
    if (rate >= 0 && rate < OPENAI_WRITE_RATE) return {readRate: rate, writeRate: OPENAI_WRITE_RATE};
  }

  private reduceAnthropicCache(error: unknown): boolean {
    if (
      this.promptCacheUnsupported ||
      !(isAnthropicWire(this.transport.provider.protocol) || this.transport.provider.protocol === 'bedrock') ||
      !isCacheControlRejectionError(error)
    )
      return false;
    if (this.anthropicCacheTtl() === '1h') this.extendedAnthropicCacheUnsupported = true;
    else this.promptCacheUnsupported = true;
    return true;
  }
  /**
   * Output cap sent to the provider. Like Codex none is sent unless the caller asked for one; the
   * Anthropic API requires `max_tokens`, so it gets the model's own output limit.
   */
  private outputCap(request: ModelRequest): number | undefined {
    const limit = this.info?.outputLimit ?? undefined;
    if (request.maxOutputTokens !== undefined) return Math.min(request.maxOutputTokens, limit ?? Infinity);
    if (isAnthropicWire(this.transport.provider.protocol))
      return limit ?? GENERATION_LIMITS.anthropicFallbackOutputTokens;
    return undefined;
  }

  /**
   * Codex request retries (`request_max_retries`, retry_5xx + retry_transport, not 429): a request
   * that fails before its response streams is resent with backoff; a failed stream is the agent
   * loop's to re-sample.
   */
  private async requestWithRetries(
    url: string | URL | Request,
    init: RequestInit,
    activity: () => void,
    maxRetries = this.transport.provider.requestMaxRetries ?? GENERATION_LIMITS.requestMaxRetries,
  ) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.transport.request(url, init, Infinity, activity);
      } catch (error) {
        const retry =
          error instanceof FutrynError &&
          error.code === 'TRANSPORT' &&
          error.retryable &&
          attempt < maxRetries &&
          !init.signal?.aborted;
        if (!retry) throw error;
        activity();
        await wait(error.retryAfterMs ?? codexBackoffMs(attempt + 1), init.signal ?? undefined);
      }
    }
  }

  /** Single bounded review sample, without provider compatibility replays. */
  streamOnce(request: ModelRequest, signal?: AbortSignal): AsyncIterable<ModelEvent> {
    return this.doStream(request, signal, false, true, undefined, 0);
  }

  async *stream(request: ModelRequest, signal?: AbortSignal): AsyncIterable<ModelEvent> {
    let current = request;
    let strippedReplay = false;
    let retriedWithoutRetention = false;
    let started = false;
    for (;;) {
      let observedOutput = false;
      let sentPromptCacheRetention = false;
      try {
        for await (const event of this.doStream(current, signal, started, retriedWithoutRetention, () => {
          sentPromptCacheRetention = true;
        })) {
          if (event.type === 'started') started = true;
          else {
            observedOutput = true;
            if (retriedWithoutRetention) this.promptCacheRetentionUnsupported = true;
          }
          yield event;
        }
        if (retriedWithoutRetention) this.promptCacheRetentionUnsupported = true;
        return;
      } catch (e) {
        // A streamed tool may already have executed in core. Retrying here after
        // observable output would duplicate work without the loop's discard protocol.
        if (!observedOutput && !signal?.aborted) {
          if (!strippedReplay && current.messages.some(m => m.providerReplay) && isEncryptedHistoryError(e)) {
            strippedReplay = true;
            current = stripProviderReplay(current);
            continue;
          }
          if (this.reduceAnthropicCache(e)) continue;
          const explicitRetentionRejection = isPromptCacheRetentionRejectionError(e);
          if (
            isResponsesWire(this.transport.provider) &&
            !this.promptCacheRetentionUnsupported &&
            !retriedWithoutRetention &&
            (explicitRetentionRejection ||
              (sentPromptCacheRetention &&
                ((e instanceof FutrynError && e.code === 'INVALID_INPUT' && !isEncryptedHistoryError(e)) ||
                  isCacheControlRejectionError(e))))
          ) {
            if (explicitRetentionRejection) this.promptCacheRetentionUnsupported = true;
            retriedWithoutRetention = true;
            continue;
          }
        }
        throw e;
      }
    }
  }

  private async *doStream(
    request: ModelRequest,
    signal?: AbortSignal,
    skipStarted = false,
    disablePromptCacheRetention = false,
    onPromptCacheRetentionSent?: () => void,
    requestMaxRetries?: number,
  ): AsyncIterable<ModelEvent> {
    const options = await this.options(
      request,
      signal,
      disablePromptCacheRetention,
      onPromptCacheRetentionSent,
      requestMaxRetries,
    );
    let complete = false;
    const calls = new Set<string>();
    const pending = new Set<string>();
    const unknownCalls = new Set<string>();
    // The SDK may flush a truncated argument fragment as both an invalid call
    // and a tool-error. Wait for the finish reason before deciding its outcome.
    const held = new Map<string, {name: string; input: unknown}>();
    let invalidToolError = false;
    const afterInvalidTool: ToolCall[] = [];
    try {
      if (!skipStarted) yield {type: 'started', requestId: request.requestId};
      const result = streamText({...options, onError: () => {}});
      for await (const part of result.fullStream) {
        options.abortSignal.throwIfAborted();
        if (part.type === 'error') {
          if (NoOutputGeneratedError.isInstance(part.error)) throw new FutrynError('PROTOCOL', true);
          throw part.error;
        }
        if (part.type === 'tool-error') {
          if (part.providerExecuted) throw new FutrynError('PROTOCOL');
          if (unknownCalls.delete(part.toolCallId)) continue;
          if (!held.has(part.toolCallId)) throw new FutrynError('PROTOCOL');
          invalidToolError = true;
        }
        if (part.type === 'tool-input-start') {
          pending.add(part.id);
        }
        if (part.type === 'abort') throw new FutrynError('CANCELLED');
        if (part.type === 'reasoning-delta') {
          yield {type: 'reasoningDelta', text: part.text};
        } else if (part.type === 'text-delta') {
          yield {type: 'textDelta', text: part.text};
        } else if (part.type === 'tool-call') {
          // No size or count ceiling (Codex); a repeated call id is still a broken stream.
          if (calls.has(part.toolCallId)) throw new FutrynError('PROTOCOL');
          calls.add(part.toolCallId);
          pending.delete(part.toolCallId);
          const invalid = 'invalid' in part && part.invalid;
          // The SDK emits a synthetic tool-error for an unknown name even with complete JSON arguments.
          // Pass those calls to the router, which owns UNKNOWN_TOOL. A raw string may be truncated JSON.
          const unknown =
            request.reportHiddenVerificationCalls === true &&
            invalid &&
            !part.providerExecuted &&
            ['verification_plan', 'verify_http', 'verify_terminal', 'verify_qa'].includes(part.toolName) &&
            NoSuchToolError.isInstance(part.error) &&
            typeof part.input === 'object' &&
            part.input !== null;
          if (invalid && !unknown) {
            held.set(part.toolCallId, {name: part.toolName, input: part.input});
          } else {
            if (unknown) unknownCalls.add(part.toolCallId);
            const call = normalizeToolCall(part.toolCallId, part.toolName, part.input);
            // A non-length tool error ends the response. Hold later calls until
            // we know they belong to a length-limited response.
            if (invalidToolError) afterInvalidTool.push(call);
            else yield {type: 'toolCallComplete', call};
          }
        } else if (part.type === 'finish') {
          const quota = options.responseHeaders.value ? parseRateLimitHeaders(options.responseHeaders.value) : [];
          const reported = this.attributedUsage(
            usageSchema.parse({
              ...usage(part.totalUsage, this.info, options.extendedAnthropicCache),
              ...(quota.length ? {quota} : {}),
            }),
          );
          yield {type: 'usage', usage: reported};
          if (part.finishReason === 'interrupted') throw new FutrynError('PROTOCOL', true);
          const length = part.finishReason === 'length';
          if (
            part.finishReason === 'error' ||
            part.finishReason === 'other' ||
            (!length && (pending.size || invalidToolError))
          )
            throw new FutrynError('PROTOCOL');
          if (length) {
            for (const call of afterInvalidTool) yield {type: 'toolCallComplete', call};
          } else {
            for (const [id, call] of held)
              yield {type: 'toolCallComplete', call: normalizeToolCall(id, call.name, call.input)};
          }
          // Codex Completed { end_turn: Some(false) }: the only such signal these transports expose is
          // Anthropic's `pause_turn` (the AI SDK folds it into "stop" but keeps the raw reason).
          const raw = (part as {rawFinishReason?: unknown}).rawFinishReason;
          // The SDK replay envelope may contain omitted call parts that do not
          // belong in the next request's assistant/tool sequence.
          const providerReplay =
            length && (pending.size || held.size) ? undefined : this.captureReplay(await result.content);
          if (providerReplay) yield {type: 'providerReplay', replay: providerReplay};
          complete = true;
          const sampled: SampledPromptEvent = {
            type: 'completed',
            finishReason: part.finishReason.replaceAll('-', '_'),
            usage: reported,
            ...(raw === 'pause_turn' ? {endTurn: false} : {}),
          };
          if (options.promptSample) Object.defineProperty(sampled, SAMPLED_PROMPT, {value: options.promptSample});
          yield sampled;
        }
      }
      if (!complete) throw new FutrynError('PROTOCOL', true);
    } catch (e) {
      if (options.idleSignal.aborted && !signal?.aborted) throw new FutrynError('TIMEOUT', true);
      throw normalizeError(e, options.abortSignal, this.transport.sanitizeErrorText);
    } finally {
      options.controller.abort();
    }
  }

  async generate(
    request: ModelRequest,
    signal?: AbortSignal,
  ): Promise<{text: string; calls: ToolCall[]; usage: Usage; finishReason: string; providerReplay?: ProviderReplay}> {
    // OAuth Responses generation delegates to stream(), which owns its recovery retries.
    const streamOwnsRecovery =
      this.transport.provider.auth === 'oauth' && this.transport.provider.protocol === 'responses';
    let current = request;
    let strippedReplay = false;
    let retriedWithoutRetention = false;
    for (;;) {
      let sentPromptCacheRetention = false;
      try {
        const result = await this.doGenerate(current, signal, retriedWithoutRetention, () => {
          sentPromptCacheRetention = true;
        });
        if (retriedWithoutRetention) this.promptCacheRetentionUnsupported = true;
        return result;
      } catch (e) {
        if (!streamOwnsRecovery && !signal?.aborted) {
          if (!strippedReplay && current.messages.some(m => m.providerReplay) && isEncryptedHistoryError(e)) {
            strippedReplay = true;
            current = stripProviderReplay(current);
            continue;
          }
          if (this.reduceAnthropicCache(e)) continue;
          const explicitRetentionRejection = isPromptCacheRetentionRejectionError(e);
          if (
            isResponsesWire(this.transport.provider) &&
            !this.promptCacheRetentionUnsupported &&
            !retriedWithoutRetention &&
            (explicitRetentionRejection ||
              (sentPromptCacheRetention &&
                ((e instanceof FutrynError && e.code === 'INVALID_INPUT' && !isEncryptedHistoryError(e)) ||
                  isCacheControlRejectionError(e))))
          ) {
            if (explicitRetentionRejection) this.promptCacheRetentionUnsupported = true;
            retriedWithoutRetention = true;
            continue;
          }
        }
        throw e;
      }
    }
  }

  private async collectStream(
    request: ModelRequest,
    signal?: AbortSignal,
  ): Promise<{text: string; calls: ToolCall[]; usage: Usage; finishReason: string; providerReplay?: ProviderReplay}> {
    let text = '';
    const calls: ToolCall[] = [];
    let providerReplay: ProviderReplay | undefined;
    let completion: {usage: Usage; finishReason: string} | undefined;
    for await (const event of this.stream(request, signal)) {
      if (event.type === 'responseDiscarded') {
        text = '';
        calls.length = 0;
        providerReplay = undefined;
      } else if (event.type === 'textDelta') text += event.text;
      else if (event.type === 'toolCallComplete') calls.push(event.call);
      else if (event.type === 'providerReplay') providerReplay = event.replay;
      else if (event.type === 'completed') completion = event;
    }
    if (!completion) throw new FutrynError('PROTOCOL');
    return {
      text,
      calls,
      usage: completion.usage,
      finishReason: completion.finishReason,
      ...(providerReplay ? {providerReplay} : {}),
    };
  }

  private async doGenerate(
    request: ModelRequest,
    signal?: AbortSignal,
    disablePromptCacheRetention = false,
    onPromptCacheRetentionSent?: () => void,
  ): Promise<{text: string; calls: ToolCall[]; usage: Usage; finishReason: string; providerReplay?: ProviderReplay}> {
    // ChatGPT plan inference requires stream=true and store=false, including validation probes.
    if (this.transport.provider.auth === 'oauth' && this.transport.provider.protocol === 'responses') {
      return this.collectStream(request, signal);
    }
    const options = await this.options(request, signal, disablePromptCacheRetention, onPromptCacheRetentionSent);
    let sseFallback = false;
    try {
      const result = await generateText(options);
      if (
        result.finishReason === 'error' ||
        ['other', 'interrupted'].includes(result.finishReason) ||
        new Set(result.toolCalls.map(c => c.toolCallId)).size !== result.toolCalls.length
      )
        throw new FutrynError('PROTOCOL');
      const providerReplay = this.captureReplay(result.content);
      const quota = options.responseHeaders.value ? parseRateLimitHeaders(options.responseHeaders.value) : [];
      return {
        ...(providerReplay ? {providerReplay} : {}),
        text: result.text,
        calls: result.toolCalls.map(call => normalizeToolCall(call.toolCallId, call.toolName, call.input)),
        usage: this.attributedUsage(
          usageSchema.parse({
            ...usage(result.totalUsage, this.info, options.extendedAnthropicCache),
            ...(quota.length ? {quota} : {}),
          }),
        ),
        finishReason: result.finishReason.replaceAll('-', '_'),
      };
    } catch (e) {
      // Gateways such as 9Router may always return SSE (`text/event-stream`) even for non-streaming calls.
      const contentType = options.responseHeaders.value?.get('content-type')?.toLowerCase() ?? '';
      if (!signal?.aborted && contentType.includes('text/event-stream')) {
        sseFallback = true;
      } else {
        throw normalizeError(e, options.abortSignal, this.transport.sanitizeErrorText);
      }
    } finally {
      options.controller.abort();
    }
    if (sseFallback) return this.collectStream(request, signal);
    throw new FutrynError('PROTOCOL');
  }
}

/** Stable, non-reversible per-conversation cache key (`prompt_cache_key`). */
export function promptCacheKey(conversationId: string): string {
  return (
    'futryn-' +
    new Bun.CryptoHasher('sha256')
      .update('futryn-prompt-cache:' + conversationId)
      .digest('hex')
      .slice(0, 32)
  );
}
