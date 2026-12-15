import type {createOpenAICompatible} from '@ai-sdk/openai-compatible';
import {
  FutrynError,
  providerReplaySchema,
  toolCallSchema,
  type ModelInfo,
  type Provider,
  type ProviderReplay,
  type ToolCall,
  type Usage,
} from '@cosmew/contracts';
import {
  ANTHROPIC_WRITE_RATE,
  isAnthropicWire,
  isChatWire,
  isGeminiWire,
  isResponsesWire,
  replayNamespaceFor,
} from './prompt-cache';
import {estimateUsageCost} from './usage-pricing';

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
export const chatUsage: ChatUsageConverter = usage => {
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
