import {
  FutrynError,
  type Message,
  type ModelInfo,
  type ModelPort,
  type ModelRequest,
  type PromptReplayProfile,
  type Selection,
  type Usage,
} from '@cosmew/contracts';
import {estimateContextTokens, truncateToolResults} from '../builder';
import {
  COMPACTION_PROMPT,
  COMPACTION_TRANSIENT_RETRY_DEFAULT_MS,
  COMPACTION_TRANSIENT_RETRY_MAX_MS,
  SUMMARIZER_TOOL_LIMITS,
  SUMMARY_MAX_CHARS,
  SUMMARY_MAX_OUTPUT_TOKENS,
  defaultCompactionSleep,
  isTransientCompactionError,
} from './thresholds';

export interface SummaryResult {
  text: string;
  usage: Usage | null;
}

/** Optional routed model target used for compaction summaries (`[model_routing]`, ADR 0188). */
export interface CompactionModelTarget {
  model: ModelPort;
  selection: Selection;
  info?: ModelInfo;
  providerId?: string;
}

export interface SummarizeWithModelInput {
  model: ModelPort;
  selection: Selection;
  visible: readonly Message[];
  instructions?: string;
  additionalInstructions?: () => string | undefined;
  /** The current main request projection, which can take an appended summary prompt when it fits. */
  cachePrefix?: Pick<ModelRequest, 'cacheKey' | 'messages' | 'instructions' | 'tools'>;
  onCachePrefix?: () => void;
  replay?: PromptReplayProfile;
  /** Keep every prior tool result in the summary request or defer compaction. */
  preserveEvidence?: boolean;
  /**
   * Refuse silently dropping leading exchanges (`[Older exchanges omitted...]`) and throw
   * `CONTEXT_LIMIT` instead so routed smaller-window models fall back cleanly to the primary model.
   */
  disallowHistoryOmission?: boolean;
  /** Model context window, including the summarizer's own output reservation. */
  window: number;
  outputLimit?: number;
  maxEstimatedCostUSD?: number;
  signal?: AbortSignal;
  /** Model-reported reasoning support or current turn effort; summary requests use at most `'medium'` when supported. */
  reasoningEffort?: string;
  supportsReasoning?: boolean;
  /** Optional sleep hook for transient retry backoff (tests). */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Maximum transient retries for `RATE_LIMIT`/`TRANSPORT` errors (default 1; 0 on routed fallback attempts). */
  maxTransientRetries?: number;
  /** Invoked when the model stream is about to start. */
  onDispatch?: () => void;
  /** Final request snapshot, exactly once even if validation, transport or cancellation fails. */
  onUsage?: (usage: Usage) => void;
}

function stripAttachmentsForCompaction(messages: readonly Message[]): Message[] {
  return messages.map(message => {
    if (!message.attachments?.length) return message;
    const {attachments: _attachments, ...rest} = message;
    const note = `[${message.attachments.length} attachment(s) omitted for compaction]`;
    return {...rest, content: rest.content ? `${rest.content}\n${note}` : note};
  });
}

/** Ask the current model for a handoff summary of `visible`. Throws on any failure; the caller falls back. */
export async function summarizeWithModel(input: SummarizeWithModelInput): Promise<SummaryResult> {
  const {model, selection, visible, window, signal} = input;
  signal?.throwIfAborted();
  const maxOutputTokens = Math.max(
    1,
    Math.min(SUMMARY_MAX_OUTPUT_TOKENS, Math.floor(window / 6), input.outputLimit ?? Infinity),
  );
  const prompt = [
    COMPACTION_PROMPT,
    input.instructions?.trim() ? `\nAdditional focus from the user:\n${input.instructions.trim()}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  const fits = (candidate: Message[], headerTokens = 0) =>
    estimateContextTokens(candidate, input.replay) + headerTokens + maxOutputTokens <= window * 0.95;
  const full: Message[] | undefined = input.preserveEvidence
    ? [...visible, {role: 'user', content: prompt}]
    : undefined;
  if (full && !fits(full)) throw new FutrynError('CONTEXT_LIMIT');
  const selectFitting = (source: readonly Message[]): Message[] | undefined => {
    const full: Message[] = [...source, {role: 'user', content: prompt}];
    if (fits(full)) return full;
    for (const limit of SUMMARIZER_TOOL_LIMITS) {
      const candidate = [...truncateToolResults(source, limit), {role: 'user', content: prompt} as Message];
      if (fits(candidate)) return candidate;
    }
    return undefined;
  };
  const prefix = input.preserveEvidence ? undefined : input.cachePrefix;
  const cachedMessages = prefix && [...prefix.messages, {role: 'user' as const, content: prompt}];
  const useCachedPrefix = !!(
    cachedMessages &&
    fits(cachedMessages, estimateContextTokens(prefix.tools) + estimateContextTokens(prefix.instructions))
  );
  let messages = useCachedPrefix ? cachedMessages : (full ?? selectFitting(visible));
  if (!messages) {
    // Media tokens can dominate history even after text truncation.
    const withoutMedia = stripAttachmentsForCompaction(visible);
    if (visible.some(message => message.attachments?.length)) messages = selectFitting(withoutMedia);
    if (!messages && !input.disallowHistoryOmission) {
      const source = truncateToolResults(withoutMedia, SUMMARIZER_TOOL_LIMITS.at(-1)!);
      const boundaries = source.flatMap((message, index) => (index > 0 && message.role === 'user' ? [index] : []));
      const omitted: Message = {
        role: 'user',
        content:
          '[Older exchanges omitted from the summary request to fit the context window. Summarize only the available evidence.]',
      };
      // Search from the oldest possible boundary to preserve as much recent history as fits.
      // Every boundary starts a user exchange, so assistant tool calls and results stay paired.
      let start = 0;
      let end = boundaries.length;
      while (start < end) {
        const middle = Math.floor((start + end) / 2);
        if (fits([omitted, ...source.slice(boundaries[middle]!), {role: 'user', content: prompt}])) end = middle;
        else start = middle + 1;
      }
      if (start < boundaries.length) messages = selectFitting([omitted, ...withoutMedia.slice(boundaries[start]!)]);
    }
  }
  // If the newest exchange alone is too large, the caller can extract a checkpoint locally.
  if (!messages) throw new FutrynError('CONTEXT_LIMIT');

  let text = '';
  let usage: Usage | null = null;
  let finish: string | undefined;
  // When replaying a warm KV-cache prefix, retain the active turn's reasoningEffort so gateways
  // that include effort/thinking config in their cache key do not invalidate the cached prefix.
  const compactionEffort = useCachedPrefix
    ? input.reasoningEffort
    : input.reasoningEffort !== undefined
      ? ['none', 'minimal', 'low', 'medium'].includes(input.reasoningEffort)
        ? input.reasoningEffort
        : 'medium'
      : input.supportsReasoning
        ? 'medium'
        : undefined;
  const streamSummary = async (effort: string | undefined) => {
    const instructions = useCachedPrefix ? prefix?.instructions : input.additionalInstructions?.();
    if (useCachedPrefix) input.onCachePrefix?.();
    input.onDispatch?.();
    for await (const event of model.stream(
      {
        requestId: crypto.randomUUID(),
        modelId: selection.modelId,
        messages,
        tools: useCachedPrefix ? prefix!.tools : [],
        ...(useCachedPrefix ? {cacheKey: prefix!.cacheKey, toolChoice: 'none' as const} : {}),
        ...(instructions ? {instructions} : {}),
        ...(effort ? {reasoningEffort: effort} : {}),
        maxOutputTokens,
        ...(input.maxEstimatedCostUSD !== undefined ? {maxEstimatedCostUSD: input.maxEstimatedCostUSD} : {}),
      },
      signal,
    )) {
      // Capture billing before cancellation checks: the provider may have already reported it.
      if (event.type === 'usage' || event.type === 'completed') usage = event.usage ?? usage;
      signal?.throwIfAborted();
      if (event.type === 'textDelta' && text.length <= SUMMARY_MAX_CHARS)
        text += event.text.slice(0, SUMMARY_MAX_CHARS + 1 - text.length);
      else if (event.type === 'completed') {
        finish = event.finishReason;
      } else if (event.type === 'toolCallComplete') throw new FutrynError('PROTOCOL');
    }
  };
  const isRetryableUnsupported = (error: unknown) =>
    error instanceof FutrynError && error.code === 'UNSUPPORTED' && !text && !usage && !signal?.aborted;
  // Some reasoning models advertise only higher/lower efforts (e.g. ['high'] or ['low']) and reject 'medium'.
  const fallbackEfforts: (string | undefined)[] =
    compactionEffort === 'medium'
      ? input.reasoningEffort !== undefined && input.reasoningEffort !== 'medium'
        ? [input.reasoningEffort]
        : input.supportsReasoning && input.reasoningEffort === undefined
          ? ['low', undefined]
          : []
      : [];
  try {
    let lastError: unknown;
    let completed = false;
    let transientRetries = 0;
    const maxTransientRetries = input.maxTransientRetries ?? 1;
    for (const effort of [compactionEffort, ...fallbackEfforts]) {
      for (;;) {
        try {
          await streamSummary(effort);
          completed = true;
          break;
        } catch (error) {
          lastError = error;
          if (
            transientRetries < maxTransientRetries &&
            isTransientCompactionError(error) &&
            !text &&
            !usage &&
            !signal?.aborted
          ) {
            transientRetries++;
            finish = undefined;
            const delayMs =
              error.retryAfterMs !== null
                ? Math.min(COMPACTION_TRANSIENT_RETRY_MAX_MS, Math.max(0, error.retryAfterMs))
                : COMPACTION_TRANSIENT_RETRY_DEFAULT_MS;
            try {
              await (input.sleep ?? defaultCompactionSleep)(delayMs, signal);
            } catch (sleepError) {
              if (signal?.aborted) throw new FutrynError('CANCELLED');
              throw sleepError;
            }
            if (signal?.aborted) throw new FutrynError('CANCELLED');
            continue;
          }
          if (isRetryableUnsupported(error)) break;
          throw error;
        }
      }
      if (completed) break;
    }
    if (!completed) throw lastError;
  } finally {
    if (usage) input.onUsage?.(usage);
  }
  signal?.throwIfAborted();
  text = text.trim();
  const validLength = text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\uFFFD]/g, '').trim().length;
  if (finish === undefined || !text || (finish === 'length' && validLength < 200)) throw new FutrynError('PROTOCOL');
  if (text.length > SUMMARY_MAX_CHARS) text = text.slice(0, SUMMARY_MAX_CHARS) + '\n[summary truncated]';
  return {text, usage};
}

/**
 * Resolve a routed compaction target only when it identifies a model/account distinct from the
 * session's primary selection. Same-model or failing resolvers yield `undefined` so primary-model
 * compaction (and warm KV-cache prefix replay) stays untouched.
 */
export function resolveDistinctCompactionTarget(
  primarySelection: Selection,
  resolver?: () => CompactionModelTarget | undefined,
): CompactionModelTarget | undefined {
  if (!resolver) return undefined;
  let target: CompactionModelTarget | undefined;
  try {
    target = resolver();
  } catch {
    return undefined;
  }
  if (!target) return undefined;
  if (
    target.selection.accountId === primarySelection.accountId &&
    target.selection.modelId === primarySelection.modelId
  ) {
    return undefined;
  }
  return target;
}
