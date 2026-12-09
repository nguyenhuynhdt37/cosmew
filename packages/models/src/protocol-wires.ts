import {createAnthropic} from '@ai-sdk/anthropic';
import {createAmazonBedrock} from '@ai-sdk/amazon-bedrock';
import {createGoogle} from '@ai-sdk/google';
import {createOpenAI} from '@ai-sdk/openai';
import {createOpenAICompatible} from '@ai-sdk/openai-compatible';
import type {LanguageModel, ModelMessage, SystemModelMessage, ToolSet} from 'ai';
import {streamText} from 'ai';
import {
  FutrynError,
  estimateAssistantInput,
  estimateMediaTokens,
  estimateUtf8Tokens,
  providerReplaySchema,
  supportsFastMode,
  toolCallSchema,
  type ForkedPromptPrefix,
  type ModelInfo,
  type ModelRequest,
  type PromptReplayProfile,
  type Provider,
  type ProviderReplay,
  type ToolCall,
  type Usage,
} from '@cosmew/contracts';
import {enableChatDeltaValidation} from './chat-delta';
import {estimateUsageCost} from './usage-pricing';

type ChatUsageConverter = NonNullable<Parameters<typeof createOpenAICompatible>[0]['convertUsage']>;
type ProviderOptionsMap = Parameters<typeof streamText>[0]['providerOptions'];

export const isAnthropicWire = (protocol: Provider['protocol'] | undefined) =>
  protocol === 'anthropic' || protocol === 'vertex-anthropic';

export const isGeminiWire = (protocol: Provider['protocol'] | undefined) =>
  protocol === 'gemini' || protocol === 'vertex';

export const isAzureResponses = (provider: Provider) =>
  provider.protocol === 'azure' && provider.azure?.apiMode === 'responses';

export const isResponsesWire = (provider: Provider) => provider.protocol === 'responses' || isAzureResponses(provider);

export const isChatWire = (provider: Provider) =>
  provider.protocol === 'chat' || (provider.protocol === 'azure' && !isAzureResponses(provider));

export function replayNamespaceFor(protocol: Provider['protocol']): 'openai' | 'google' | 'anthropic' | 'bedrock' {
  if (protocol === 'responses' || protocol === 'azure') return 'openai';
  if (isGeminiWire(protocol)) return 'google';
  if (protocol === 'bedrock') return 'bedrock';
  return 'anthropic';
}

const ANTHROPIC_MAX_CACHE_BREAKPOINTS = 4;
const ANTHROPIC_EPHEMERAL_CACHE = {type: 'ephemeral' as const};
const BEDROCK_DEFAULT_CACHE_POINT = {type: 'default' as const};
export const ANTHROPIC_READ_RATE = 0.1;
export const ANTHROPIC_WRITE_RATE = {'5m': 1.25, '1h': 2};
export const ANTHROPIC_TTL_MS = {'5m': 300_000, '1h': 3_600_000};
const OPENAI_WRITE_RATE = 1;
// A conservative rate for GPT families without model-specific cached-input pricing.
const OPENAI_READ_RATE = 0.1;
export type AnthropicCacheTtl = keyof typeof ANTHROPIC_TTL_MS;

type MessageProviderOptions = ModelMessage['providerOptions'];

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

function anthropicToolRoundAnchor(messages: readonly ModelMessage[]): number {
  const round = messages.findLastIndex(
    message =>
      message.role === 'assistant' &&
      Array.isArray(message.content) &&
      message.content.some(part => part.type === 'tool-call'),
  );
  if (round <= 0) return -1;
  let blocks = 0;
  for (let index = round; index < messages.length; index++) {
    const content = messages[index]!.content;
    blocks += typeof content === 'string' ? 1 : content.length;
  }
  // Anchor before the trailing tool round whenever it spans multiple messages (avoid writing a
  // throwaway breakpoint on an intermediate tool-result) or reaches Anthropic's 20-block lookback.
  if (blocks < 20 && messages.length - round < 2) return -1;
  for (let index = round - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.role !== 'system' && isCacheableAnthropicMessage(message)) return index;
  }
  return -1;
}

function mergeCacheMarker(
  existing: MessageProviderOptions,
  providerKey: 'anthropic' | 'bedrock',
  marker: Record<string, unknown>,
): NonNullable<MessageProviderOptions> {
  const current = existing?.[providerKey];
  return {
    ...existing,
    [providerKey]: {
      ...(current && typeof current === 'object' ? current : {}),
      ...marker,
    },
  } as NonNullable<MessageProviderOptions>;
}

function applyPromptCacheBreakpoints(
  instructions: string | undefined,
  messages: ModelMessage[],
  tools: ToolSet,
  toolNames: readonly string[],
  providerKey: 'anthropic' | 'bedrock',
  marker: Record<string, unknown>,
  useToolRoundAnchor: boolean,
): {messages: ModelMessage[]; tools: ToolSet; system?: SystemModelMessage} {
  let used = 0;
  const nextTools: ToolSet = {...tools};
  const lastToolName = toolNames[toolNames.length - 1];
  if (lastToolName && nextTools[lastToolName] && used < ANTHROPIC_MAX_CACHE_BREAKPOINTS) {
    const lastTool = nextTools[lastToolName]!;
    nextTools[lastToolName] = {
      ...lastTool,
      providerOptions: mergeCacheMarker(lastTool.providerOptions, providerKey, marker),
    };
    used++;
  }
  const hasSystem = typeof instructions === 'string' && instructions.trim().length > 0;
  let system: SystemModelMessage | undefined;
  if (hasSystem && used < ANTHROPIC_MAX_CACHE_BREAKPOINTS) {
    system = {
      role: 'system',
      content: instructions,
      providerOptions: {[providerKey]: marker} as NonNullable<MessageProviderOptions>,
    };
    used++;
  }
  const nextMessages: ModelMessage[] = [...messages];
  const remaining = Math.min(2, ANTHROPIC_MAX_CACHE_BREAKPOINTS - used);
  const anchor = useToolRoundAnchor ? anthropicToolRoundAnchor(messages) : -1;
  const candidates: number[] = [];
  for (let index = nextMessages.length - 1; index >= 0 && candidates.length < remaining; index--) {
    const candidate = nextMessages[index]!;
    if (candidate.role !== 'system' && isCacheableAnthropicMessage(candidate)) candidates.push(index);
  }
  // A large tool batch can exceed Anthropic's lookback. Keep one explicit checkpoint before it,
  // at the previous request's tail, in addition to caching the current tail.
  if (anchor >= 0 && candidates.length === 2 && anchor < candidates[0]!) candidates[1] = anchor;
  for (const index of candidates) {
    const candidate = nextMessages[index]!;
    nextMessages[index] = {
      ...candidate,
      providerOptions: mergeCacheMarker(candidate.providerOptions, providerKey, marker),
    };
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
  return applyPromptCacheBreakpoints(
    instructions,
    messages,
    tools,
    toolNames,
    'anthropic',
    {cacheControl},
    Boolean(policy),
  );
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
  return applyPromptCacheBreakpoints(
    instructions,
    messages,
    tools,
    toolNames,
    'bedrock',
    {cachePoint: BEDROCK_DEFAULT_CACHE_POINT},
    true,
  );
}

export function resolveCacheEconomics(
  provider: Provider,
  info: ModelInfo | undefined,
  useAnthropicCache: boolean,
  ttl: AnthropicCacheTtl,
  directOpenAI: boolean,
) {
  if (useAnthropicCache) {
    return {readRate: ANTHROPIC_READ_RATE, writeRate: ANTHROPIC_WRITE_RATE[ttl], ttlMs: ANTHROPIC_TTL_MS[ttl]};
  }
  const prices = info?.pricing;
  if (directOpenAI) {
    const rate =
      prices && prices.inputPerMillion > 0 && prices.cacheReadPerMillion !== undefined
        ? prices.cacheReadPerMillion / prices.inputPerMillion
        : OPENAI_READ_RATE;
    if (rate >= 0 && rate < OPENAI_WRITE_RATE) return {readRate: rate, writeRate: OPENAI_WRITE_RATE};
    return undefined;
  }
  if (prices && prices.inputPerMillion > 0 && prices.cacheReadPerMillion !== undefined) {
    const readRate = prices.cacheReadPerMillion / prices.inputPerMillion;
    const writeRate =
      prices.cacheWritePerMillion !== undefined ? prices.cacheWritePerMillion / prices.inputPerMillion : 1;
    if (readRate >= 0 && readRate < writeRate) return {readRate, writeRate, ttlMs: 5 * 60_000};
  }
  if (provider.protocol === 'gemini' || provider.protocol === 'vertex') {
    return {readRate: 0.25, writeRate: 1, ttlMs: 5 * 60_000};
  }
  if (provider.id === 'deepseek') {
    return {readRate: 0.1, writeRate: 1, ttlMs: 5 * 60_000};
  }
  return undefined;
}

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
  if (usage == null) {
    return {
      inputTokens: {total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined},
      outputTokens: {total: undefined, text: undefined, reasoning: undefined},
    };
  }
  const raw = usage as Record<string, any>;
  const promptTokens = firstTokenCount(raw.prompt_tokens, raw.promptTokens);
  const inputTokens = tokenCount(raw.input_tokens);
  const prompt = firstTokenCount(promptTokens, inputTokens, raw.inputTokens);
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
    raw.prompt_tokens_details?.cache_creation_input_tokens,
    raw.input_token_details?.cache_write_tokens,
    raw.input_token_details?.cache_creation_tokens,
    raw.input_token_details?.cache_creation_input_tokens,
    raw.inputTokenDetails?.cacheWriteTokens,
    raw.prompt_cache_write_tokens,
    raw.cache_creation_input_tokens,
    raw.cache_creation_tokens,
    raw.cache_write_input_tokens,
  );
  const reasoning = firstTokenCount(
    raw.completion_tokens_details?.reasoning_tokens,
    raw.output_token_details?.reasoning_tokens,
    raw.outputTokenDetails?.reasoningTokens,
    raw.reasoning_tokens,
    raw.reasoningTokens,
  );
  const explicitNoCache = firstTokenCount(
    raw.prompt_tokens_details?.no_cache_tokens,
    raw.input_token_details?.no_cache_tokens,
    raw.inputTokenDetails?.noCacheTokens,
  );
  // Anthropic-style proxies report `input_tokens` as uncached input alongside top-level
  // `cache_read_input_tokens` / `cache_creation_input_tokens` (distinct from OpenAI `prompt_tokens`
  // or Responses `input_tokens` + `input_token_details`, which already include cached tokens).
  const isAnthropicStyleInput =
    promptTokens === undefined &&
    inputTokens !== undefined &&
    explicitNoCache === undefined &&
    raw.prompt_tokens_details === undefined &&
    raw.input_token_details === undefined &&
    raw.inputTokenDetails === undefined &&
    (tokenCount(raw.cache_read_input_tokens) !== undefined ||
      tokenCount(raw.cache_creation_input_tokens) !== undefined);
  const totalInput = isAnthropicStyleInput ? inputTokens + (cached ?? 0) + (cacheWrite ?? 0) : prompt;
  const noCache = isAnthropicStyleInput
    ? inputTokens
    : (explicitNoCache ??
      (prompt !== undefined && (cached !== undefined || cacheWrite !== undefined)
        ? Math.max(0, prompt - (cached ?? 0) - (cacheWrite ?? 0))
        : undefined));
  return {
    inputTokens: {
      total: totalInput,
      noCache,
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

export function normalizeWireUsage(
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
): Usage {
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
}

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
export const normalizeToolCall = (id: unknown, name: unknown, input: unknown): ToolCall => {
  const call = {
    id: typeof id === 'string' ? id : '',
    name: typeof name === 'string' ? name : '',
    input: objectInput(input),
  };
  if (!toolCallSchema.safeParse(call).success) throw new FutrynError('PROTOCOL');
  return call;
};

/** Aborts with a TimeoutError after `ms` without `touch()`; `stop()` disarms it. */
export function idleDeadline(ms: number): {signal: AbortSignal; touch: () => void; stop: () => void} {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let lastActivity = performance.now();
  const arm = (delay: number) => {
    timer = setTimeout(check, delay);
    if (typeof timer === 'object' && timer !== null && 'unref' in timer && typeof timer.unref === 'function') {
      timer.unref();
    }
  };
  const check = () => {
    if (stopped) return;
    const remaining = ms - (performance.now() - lastActivity);
    if (remaining > 0) {
      arm(Math.ceil(remaining));
      return;
    }
    timer = undefined;
    controller.abort(new DOMException('Model stream idle', 'TimeoutError'));
  };
  const stop = () => {
    stopped = true;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
  const touch = () => {
    lastActivity = performance.now();
  };
  arm(ms);
  return {signal: controller.signal, touch, stop};
}

/** SDK content is authoritative for ordering and final signatures; deltas are display-only. */
export function captureProviderReplay(
  provider: Provider,
  binding: Pick<ProviderReplay, 'providerId' | 'accountId' | 'protocol' | 'modelId' | 'endpointHash'>,
  content: readonly unknown[],
): ProviderReplay | undefined {
  const protocol = provider.protocol;
  if (isChatWire(provider) && !provider.replayReasoning) return;
  const namespace = replayNamespaceFor(protocol);
  const keys = isResponsesWire(provider)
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
  if (!hasMetadata && !(isChatWire(provider) && parts.some(part => part.type === 'reasoning'))) return;
  const parsed = providerReplaySchema.safeParse({version: 1, ...binding, parts});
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

const OPENAI_DEVELOPER_SYSTEM_MODEL = /^(?:gpt-[56]|o[134](?:\b|-))/i;
/** `@ai-sdk/openai` strips `promptCacheRetention` and logs a stderr warning on GPT-6+ models. */
const OPENAI_GPT6_OR_LATER_MODEL = /^gpt-(?:[6-9]|\d{2,})(?:\b|[.-])/i;
const OPENAI_GPT5_OR_LATER_MODEL = /^(?:openai\/)?gpt-(?:[5-9]|\d{2,})(?:\b|[.-])/i;
const PROMPT_CACHE_RETENTION_REJECTION_MARKER = /\b(?:prompt_cache_retention|promptCacheRetention)\b/i;
const TEXT_VERBOSITY_REJECTION_MARKER =
  /(?:\btext\.verbosity\b|\btextVerbosity\b|(?:unknown|unsupported|invalid|unrecognized)[^.\n]{0,60}\bverbosity\b|\bverbosity\b[^.\n]{0,60}(?:unknown|unsupported|not supported|invalid|unrecognized))/i;

export type OpenAITextVerbosity = 'low' | 'medium' | 'high';

export function resolveConfiguredTextVerbosity(
  env: Record<string, string | undefined> = process.env,
): OpenAITextVerbosity | undefined {
  const raw = env.COSMEW_TEXT_VERBOSITY?.trim().toLowerCase();
  if (!raw) return 'medium';
  if (raw === 'off' || raw === 'false' || raw === '0') return undefined;
  if (raw === 'low' || raw === 'medium' || raw === 'high') return raw;
  return 'medium';
}

export function isTextVerbosityRejectionError(error: unknown): boolean {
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
  let dataText = '';
  if (typeof error === 'object' && error !== null && 'data' in (error as Record<string, unknown>)) {
    const data = (error as Record<string, unknown>).data;
    if (typeof data === 'string') dataText = data;
    else if (data && typeof data === 'object') {
      try {
        dataText = JSON.stringify(data);
      } catch {
        dataText = '';
      }
    }
  }
  return (
    TEXT_VERBOSITY_REJECTION_MARKER.test(message) ||
    TEXT_VERBOSITY_REJECTION_MARKER.test(body) ||
    (dataText.length <= 8192 && TEXT_VERBOSITY_REJECTION_MARKER.test(dataText))
  );
}

export function isPromptCacheRetentionRejectionError(error: unknown): boolean {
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
  return PROMPT_CACHE_RETENTION_REJECTION_MARKER.test(message) || PROMPT_CACHE_RETENTION_REJECTION_MARKER.test(body);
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

type WireAuthMode = 'standard' | 'vertex' | 'bedrock';
type WireDispatch = (url: string | URL | Request, init: RequestInit) => Promise<Response>;
type WireFetchTransform = (
  url: string | URL | Request,
  init: RequestInit | undefined,
  headers: Headers,
) => {url: string | URL | Request; body: RequestInit['body']};

function applyWireAuthHeaders(headers: Headers, provider: Provider, key: string | undefined, mode: WireAuthMode): void {
  if (mode === 'vertex') {
    if (provider.auth === 'api-key' && key) {
      headers.delete('authorization');
      headers.set('x-goog-api-key', key);
    } else if ((provider.auth === 'google-adc' || provider.auth === 'command') && key) {
      headers.delete('x-goog-api-key');
      headers.set('authorization', `Bearer ${key}`);
    } else {
      headers.delete('authorization');
      headers.delete('x-goog-api-key');
    }
    return;
  }
  if (mode === 'bedrock') {
    headers.delete('authorization');
    if ((provider.auth === 'api-key' || provider.auth === 'command') && key) {
      headers.set('authorization', `Bearer ${key}`);
    }
    return;
  }
  // Always resolve auth explicitly; never allow the SDK's environment fallback.
  if (!key) {
    headers.delete('authorization');
    headers.delete('x-api-key');
    headers.delete('x-goog-api-key');
    headers.delete('api-key');
  }
}

/** Update outgoing request headers with a freshly resolved credential before retrying an HTTP request. */
export function applyRefreshedAuthHeaders(headers: Headers, provider: Provider, key: string | undefined): void {
  if (provider.protocol === 'vertex' || provider.protocol === 'vertex-anthropic') {
    applyWireAuthHeaders(headers, provider, key, 'vertex');
    return;
  }
  if (provider.protocol === 'bedrock') {
    applyWireAuthHeaders(headers, provider, key, 'bedrock');
    return;
  }
  if (!key) {
    applyWireAuthHeaders(headers, provider, undefined, 'standard');
    return;
  }
  if (provider.protocol === 'azure' && provider.auth === 'api-key') {
    headers.delete('authorization');
    headers.set('api-key', key);
    return;
  }
  if (headers.has('authorization')) {
    headers.set('authorization', `Bearer ${key}`);
  } else if (headers.has('x-api-key')) {
    headers.set('x-api-key', key);
  } else if (headers.has('x-goog-api-key')) {
    headers.set('x-goog-api-key', key);
  } else if (headers.has('api-key')) {
    headers.set('api-key', key);
  } else if (provider.protocol === 'anthropic') {
    headers.set('x-api-key', key);
  } else if (provider.protocol === 'gemini' && provider.auth === 'api-key') {
    headers.set('x-goog-api-key', key);
  } else {
    headers.set('authorization', `Bearer ${key}`);
  }
}

function createWireFetch(
  provider: Provider,
  key: string | undefined,
  dispatch: WireDispatch,
  responseHeaders: {value?: Headers},
  authMode: WireAuthMode,
  transform?: WireFetchTransform,
): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    applyWireAuthHeaders(headers, provider, key, authMode);
    const next = transform ? transform(url, init, headers) : {url, body: init?.body};
    const response = await dispatch(next.url, {...init, headers, body: next.body});
    responseHeaders.value = response.headers;
    return response;
  }) as typeof fetch;
}

type BedrockReasoningOptions = {
  bedrock: {
    reasoningConfig:
      | {type: 'disabled'}
      | {type: 'enabled'; budgetTokens: number}
      | {type: 'enabled'; maxReasoningEffort: 'low' | 'medium' | 'high' | 'xhigh' | 'max'};
  };
};

export interface WireConfiguration {
  useOpenAIPriority: boolean;
  anthropicFastModeSent: boolean;
  directOpenAIResponses: boolean;
  directOpenAIChat: boolean;
  useChatCacheKey: boolean;
  useChatSessionHeaders: boolean;
  useDefaultReasoningSummary: boolean;
  textVerbositySent: boolean;
  resolvedCacheKey?: string;
  bedrockOutputCap?: number;
  bedrockReasoningOptions?: BedrockReasoningOptions;
  providerOptionsByProtocol?: ProviderOptionsMap;
}

function resolveBedrockReasoningOptions(
  provider: Provider,
  modelId: string,
  effort: string | undefined,
): BedrockReasoningOptions | undefined {
  if (provider.protocol !== 'bedrock' || !effort) return undefined;
  if (effort === 'none') return {bedrock: {reasoningConfig: {type: 'disabled'}}};
  const modelDecl = provider.reasoning?.models?.[modelId];
  const budget =
    effort === 'minimal' ||
    effort === 'low' ||
    effort === 'medium' ||
    effort === 'high' ||
    effort === 'xhigh' ||
    effort === 'max'
      ? (modelDecl?.budgets?.[effort] ?? provider.reasoning?.budgets?.[effort])
      : undefined;
  if (budget !== undefined) {
    return {bedrock: {reasoningConfig: {type: 'enabled', budgetTokens: budget}}};
  }
  if (effort === 'low' || effort === 'medium' || effort === 'high' || effort === 'xhigh' || effort === 'max') {
    return {bedrock: {reasoningConfig: {type: 'enabled', maxReasoningEffort: effort}}};
  }
  return undefined;
}

export function resolveWireConfiguration(params: {
  provider: Provider;
  modelId: string;
  info?: ModelInfo;
  request: ModelRequest;
  thinkingProviderOptions?: ProviderOptionsMap;
  hasThinking: boolean;
  maxOutputTokens?: number;
  forkedPrompt?: Pick<ForkedPromptPrefix, 'cacheKey' | 'usesReasoningEffort'>;
  providerCacheEnabled: boolean;
  promptCacheRetentionUnsupported: boolean;
  disablePromptCacheRetention: boolean;
  textVerbosityUnsupported?: boolean;
  disableTextVerbosity?: boolean;
  anthropicFastModeUnsupported?: boolean;
  disableAnthropicFastMode?: boolean;
  resolveCacheKey: (rawKey: string) => string;
}): WireConfiguration {
  const {
    provider: p,
    modelId,
    info,
    request,
    thinkingProviderOptions,
    hasThinking,
    maxOutputTokens,
    forkedPrompt,
    providerCacheEnabled,
    promptCacheRetentionUnsupported,
    disablePromptCacheRetention,
    textVerbosityUnsupported = false,
    disableTextVerbosity = false,
    anthropicFastModeUnsupported = false,
    disableAnthropicFastMode = false,
    resolveCacheKey,
  } = params;

  const useFastMode = request.fastMode === true && supportsFastMode(p, modelId);
  const useAnthropicFastMode =
    useFastMode && isAnthropicWire(p.protocol) && !anthropicFastModeUnsupported && !disableAnthropicFastMode;
  const useOpenAIPriority = useFastMode && (isResponsesWire(p) || isChatWire(p));
  const effort = request.reasoningEffort;
  const supportedEfforts = info?.reasoningEfforts ?? info?.reasoningOptions?.efforts;
  const reasoningSupport = info?.capabilities.reasoning;
  if (effort && !hasThinking && (reasoningSupport === 'unsupported' || !supportedEfforts?.includes(effort))) {
    throw new FutrynError('UNSUPPORTED', false, null, 'levels');
  }
  if (info?.contextLimit && maxOutputTokens !== undefined && maxOutputTokens >= info.contextLimit) {
    throw new FutrynError('CONTEXT_LIMIT');
  }

  const directOpenAIResponses = isResponsesWire(p) && p.id === 'openai' && p.baseURL === 'https://api.openai.com/v1';
  const useDefaultReasoningSummary =
    directOpenAIResponses &&
    !effort &&
    reasoningSupport !== 'unsupported' &&
    (reasoningSupport === 'supported' || Boolean(supportedEfforts?.length));
  const directOpenAIChat = isChatWire(p) && p.id === 'openai' && p.baseURL === 'https://api.openai.com/v1';
  const useChatCacheKey = providerCacheEnabled && directOpenAIChat;
  // OpenAI-compatible gateways/routers (e.g. 9Router, LiteLLM, OpenRouter, vLLM/SGLang) rely on
  // sticky-session HTTP headers for shard/account KV-cache affinity across `--resume` invocations
  // without altering the strict Chat Completions JSON body schema (ADR 0183).
  const useChatSessionHeaders = providerCacheEnabled && isChatWire(p) && !directOpenAIChat;
  const resolvedCacheKey =
    (isResponsesWire(p) || useChatCacheKey || useChatSessionHeaders) && request.cacheKey
      ? resolveCacheKey(request.cacheKey)
      : undefined;

  // A fork may use a different effort without changing the role of the cached system prompt.
  const inheritedReasoning =
    forkedPrompt && request.cacheKey === forkedPrompt.cacheKey ? forkedPrompt.usesReasoningEffort : undefined;
  const useDeveloperSystemMessage =
    (inheritedReasoning ?? Boolean(request.reasoningEffort)) || OPENAI_DEVELOPER_SYSTEM_MODEL.test(modelId);
  const systemMessageMode = useDeveloperSystemMessage
    ? 'developer'
    : inheritedReasoning === false
      ? 'system'
      : undefined;
  const usePromptCacheRetention =
    Boolean(request.cacheKey) &&
    (p.id === 'openai' || p.id === 'chatgpt-api') &&
    !OPENAI_GPT6_OR_LATER_MODEL.test(modelId) &&
    !promptCacheRetentionUnsupported &&
    !disablePromptCacheRetention;
  const configuredTextVerbosity =
    isResponsesWire(p) && OPENAI_GPT5_OR_LATER_MODEL.test(modelId) && !textVerbosityUnsupported && !disableTextVerbosity
      ? resolveConfiguredTextVerbosity()
      : undefined;
  const textVerbositySent = configuredTextVerbosity !== undefined;

  const providerOptions = isResponsesWire(p)
    ? {
        store: false,
        include: ['reasoning.encrypted_content'],
        ...(request.tools.length > 0 ? {parallelToolCalls: true} : {}),
        ...(configuredTextVerbosity ? {textVerbosity: configuredTextVerbosity} : {}),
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

  const bedrockOutputCap = maxOutputTokens ?? info?.outputLimit ?? undefined;
  const bedrockReasoningOptions = resolveBedrockReasoningOptions(p, modelId, request.reasoningEffort);
  // The OpenAI-compatible AI SDK adapter names its provider options after the configured
  // provider (`<id>.chat` -> `<id>`). This is the only generic Chat transport option we
  // pass through: model metadata must explicitly advertise the effort first (above).
  const providerOptionsByProtocol: ProviderOptionsMap = useAnthropicFastMode
    ? {
        ...thinkingProviderOptions,
        anthropic: {
          ...(thinkingProviderOptions && 'anthropic' in thinkingProviderOptions
            ? thinkingProviderOptions.anthropic
            : {}),
          speed: 'fast',
        },
      }
    : (thinkingProviderOptions ??
      bedrockReasoningOptions ??
      (providerOptions === undefined
        ? undefined
        : isResponsesWire(p) || useOpenAIPriority
          ? {openai: providerOptions}
          : {[p.id]: providerOptions}));

  return {
    useOpenAIPriority,
    anthropicFastModeSent: useAnthropicFastMode,
    directOpenAIResponses,
    directOpenAIChat,
    useChatCacheKey,
    useChatSessionHeaders,
    useDefaultReasoningSummary,
    textVerbositySent,
    resolvedCacheKey,
    bedrockOutputCap,
    bedrockReasoningOptions,
    providerOptionsByProtocol,
  };
}

export function createWireLanguageModel(params: {
  provider: Provider;
  modelId: string;
  key: string | undefined;
  fallbackApiKey: string;
  wire: WireConfiguration;
  providerCacheEnabled: boolean;
  dispatch: WireDispatch;
  responseHeaders: {value?: Headers};
  onPromptCacheRetentionSent?: () => void;
  onTextVerbositySent?: () => void;
  onAnthropicFastModeSent?: () => void;
}): LanguageModel {
  const {
    provider: p,
    modelId,
    key,
    fallbackApiKey,
    wire,
    providerCacheEnabled,
    dispatch,
    responseHeaders,
    onPromptCacheRetentionSent,
    onTextVerbositySent,
    onAnthropicFastModeSent,
  } = params;

  const customFetch = createWireFetch(p, key, dispatch, responseHeaders, 'standard', (url, init, headers) => {
    // OpenAI/ChatGPT Responses API routing requires BOTH `prompt_cache_key` in the JSON body AND
    // the `session_id` HTTP header: without `session_id`, `chatgpt-api` overwrites `prompt_cache_key`
    // with a fresh random UUID per request, collapsing KV-cache hit rate across rounds.
    if (
      wire.resolvedCacheKey &&
      isResponsesWire(p) &&
      (p.id === 'openai' || p.id === 'chatgpt-api') &&
      (providerCacheEnabled || !headers.has('session_id'))
    ) {
      headers.set('session_id', wire.resolvedCacheKey);
    }
    if (wire.useChatSessionHeaders && wire.resolvedCacheKey) {
      const configuredHeader = (target: string) =>
        Object.keys(p.httpHeaders ?? {}).some(name => name.toLowerCase() === target) ||
        Object.keys(p.envHttpHeaders ?? {}).some(name => name.toLowerCase() === target);
      if (!headers.has('x-session-id') && !configuredHeader('x-session-id')) {
        headers.set('x-session-id', wire.resolvedCacheKey);
      }
      if (!headers.has('x-session-affinity') && !configuredHeader('x-session-affinity')) {
        headers.set('x-session-affinity', wire.resolvedCacheKey);
      }
    }
    if (typeof init?.body === 'string' && init.body.includes('"prompt_cache_retention"')) {
      onPromptCacheRetentionSent?.();
    }
    if (wire.textVerbositySent && typeof init?.body === 'string' && init.body.includes('"verbosity"')) {
      onTextVerbositySent?.();
    }
    if (wire.anthropicFastModeSent && typeof init?.body === 'string' && init.body.includes('"speed"')) {
      onAnthropicFastModeSent?.();
    }
    let body = init?.body;
    if (wire.useChatCacheKey && wire.resolvedCacheKey && typeof body === 'string') {
      body = JSON.stringify({...JSON.parse(body), prompt_cache_key: wire.resolvedCacheKey});
    }
    if (wire.useDefaultReasoningSummary && typeof body === 'string') {
      // The SDK drops reasoningSummary for model IDs absent from its reasoning catalog.
      // Add the requested summary at the wire boundary and retain the provider's default effort.
      const payload: {reasoning?: {summary?: string}} = JSON.parse(body);
      if (payload.reasoning?.summary === undefined) {
        payload.reasoning = {...payload.reasoning, summary: 'auto'};
        body = JSON.stringify(payload);
      }
    }
    return {url, body};
  });

  const settings = {baseURL: p.baseURL, apiKey: key ?? fallbackApiKey, fetch: customFetch};
  let model: LanguageModel;

  if (p.protocol === 'anthropic') {
    model = createAnthropic(settings)(modelId);
  } else if (p.protocol === 'vertex-anthropic') {
    const vertexAnthropicFetch = createWireFetch(p, key, dispatch, responseHeaders, 'vertex', (_url, init, headers) => {
      headers.delete('x-api-key');
      headers.delete('anthropic-version');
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
      if (wire.anthropicFastModeSent && bodyObj.speed === 'fast') {
        onAnthropicFastModeSent?.();
      }
      const betaHeader = headers.get('anthropic-beta');
      if (betaHeader) {
        const headerBetas = betaHeader
          .split(',')
          .map(value => value.trim())
          .filter(Boolean);
        const existingBetas = Array.isArray(bodyObj.anthropic_beta)
          ? bodyObj.anthropic_beta.filter(
              (value): value is string => typeof value === 'string' && value.trim().length > 0,
            )
          : [];
        const mergedBetas = [...new Set([...existingBetas, ...headerBetas])];
        if (mergedBetas.length > 0) bodyObj.anthropic_beta = mergedBetas;
      }
      headers.delete('anthropic-beta');
      const targetModel = typeof bodyObj.model === 'string' && bodyObj.model ? bodyObj.model : modelId;
      const isStream = bodyObj.stream === true;
      delete bodyObj.model;
      bodyObj.anthropic_version = 'vertex-2023-10-16';
      const endpoint = `${p.baseURL.replace(/\/$/, '')}/models/${encodeURIComponent(targetModel)}:${isStream ? 'streamRawPredict' : 'rawPredict'}`;
      return {url: endpoint, body: JSON.stringify(bodyObj)};
    });
    model = createAnthropic({baseURL: p.baseURL, apiKey: 'cosmew-vertex-anthropic', fetch: vertexAnthropicFetch})(
      modelId,
    );
  } else if (p.protocol === 'gemini') {
    model = createGoogle(settings)(modelId);
  } else if (p.protocol === 'vertex') {
    const vertexGeminiFetch = createWireFetch(p, key, dispatch, responseHeaders, 'vertex');
    model = createGoogle({baseURL: p.baseURL, apiKey: key ?? 'cosmew-vertex-gemini', fetch: vertexGeminiFetch})(
      modelId,
    );
  } else if (p.protocol === 'bedrock') {
    const bedrockFetch = createWireFetch(p, key, dispatch, responseHeaders, 'bedrock', (url, init) => {
      const reasoningConfig = wire.bedrockReasoningOptions?.bedrock.reasoningConfig;
      const body =
        wire.bedrockOutputCap !== undefined && reasoningConfig && 'budgetTokens' in reasoningConfig
          ? capBedrockThinking(init?.body, wire.bedrockOutputCap)
          : init?.body;
      return {url, body};
    });
    model = createAmazonBedrock({
      region: p.aws?.region ?? 'us-east-1',
      baseURL: p.baseURL,
      apiKey: 'cosmew-managed-bedrock',
      fetch: bedrockFetch,
    })(modelId);
  } else if (p.protocol === 'azure') {
    const azureBaseURL = p.azure?.useDeploymentBasedUrls
      ? `${p.baseURL.replace(/\/$/, '').replace(/\/openai(?:\/v1)?$/i, '')}/openai/deployments/${encodeURIComponent(modelId)}`
      : p.baseURL;
    const azureSettings = {baseURL: azureBaseURL, apiKey: key ?? fallbackApiKey, fetch: customFetch};
    model = isAzureResponses(p)
      ? createOpenAI(azureSettings).responses(modelId)
      : createOpenAICompatible({
          ...azureSettings,
          name: p.id,
          includeUsage: p.streamUsage ?? true,
          convertUsage: chatUsage,
        }).chatModel(modelId);
  } else if (p.protocol === 'responses') {
    model = createOpenAI(settings).responses(modelId);
  } else if (isChatWire(p) && wire.useOpenAIPriority) {
    model = createOpenAI(settings).chat(modelId);
  } else {
    model = createOpenAICompatible({
      ...settings,
      name: p.id,
      includeUsage: p.streamUsage ?? false,
      convertUsage: chatUsage,
    }).chatModel(modelId);
  }

  return enableChatDeltaValidation(model);
}
