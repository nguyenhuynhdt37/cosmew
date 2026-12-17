import {
  CosmewError,
  combineUsage,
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

/** Model đích định tuyến tuỳ chọn cho tóm tắt compaction (`[model_routing]`, ADR 0188). */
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
  /** Bản chiếu request chính hiện tại, có thể nối thêm prompt tóm tắt khi còn đủ chỗ. */
  cachePrefix?: Pick<ModelRequest, 'cacheKey' | 'messages' | 'instructions' | 'tools'>;
  onCachePrefix?: () => void;
  replay?: PromptReplayProfile;
  /** Giữ mọi kết quả tool trước đó trong request tóm tắt hoặc hoãn compaction. */
  preserveEvidence?: boolean;
  /**
   * Từ chối lược âm thầm các lượt trao đổi đầu (`[Older exchanges omitted...]`) mà ném lỗi
   * `CONTEXT_LIMIT` để model định tuyến cửa sổ nhỏ fallback sạch về model chính.
   */
  disallowHistoryOmission?: boolean;
  /** Cửa sổ ngữ cảnh model, bao gồm cả phần dự trữ đầu ra của chính bộ tóm tắt. */
  window: number;
  outputLimit?: number;
  maxEstimatedCostUSD?: number;
  signal?: AbortSignal;
  /** Mức hỗ trợ reasoning của model hoặc effort turn hiện tại; request tóm tắt dùng tối đa `'medium'` khi hỗ trợ. */
  reasoningEffort?: string;
  supportsReasoning?: boolean;
  /** Hook ngủ tuỳ chọn phục vụ backoff thử lại lỗi tạm thời (dùng trong test). */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Số lần thử lại tạm tối đa cho lỗi `RATE_LIMIT`/`TRANSPORT` (mặc định 1; 0 khi fallback model định tuyến). */
  maxTransientRetries?: number;
  /** Được gọi ngay trước khi stream model bắt đầu. */
  onDispatch?: () => void;
  /** Snapshot request cuối cùng, báo đúng một lần kể cả khi kiểm tra, truyền tải hay huỷ bị lỗi. */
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

function fitSummaryMessages(
  input: SummarizeWithModelInput,
  prompt: string,
  maxOutputTokens: number,
): {messages: Message[]; useCachedPrefix: boolean} {
  const {visible, window} = input;
  const fits = (candidate: Message[], headerTokens = 0) =>
    estimateContextTokens(candidate, input.replay) + headerTokens + maxOutputTokens <= window * 0.95;

  const full: Message[] | undefined = input.preserveEvidence
    ? [...visible, {role: 'user', content: prompt}]
    : undefined;
  if (full && !fits(full)) throw new CosmewError('CONTEXT_LIMIT');

  const selectFitting = (source: readonly Message[]): Message[] | undefined => {
    const candidateFull: Message[] = [...source, {role: 'user', content: prompt}];
    if (fits(candidateFull)) return candidateFull;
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
    // Token media vẫn có thể chiếm phần lớn lịch sử ngay cả sau khi đã cắt bớt văn bản.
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
      // Tìm từ ranh giới cũ nhất có thể để giữ tối đa lịch sử gần đây vừa cửa sổ.
      // Mọi ranh giới đều mở đầu lượt user nên tool call và kết quả của assistant luôn đi cặp.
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
  // Nếu riêng lượt trao đổi mới nhất đã quá lớn, caller có thể tự trích xuất checkpoint cục bộ.
  if (!messages) throw new CosmewError('CONTEXT_LIMIT');
  return {messages, useCachedPrefix};
}

function resolveCompactionEfforts(input: SummarizeWithModelInput, useCachedPrefix: boolean): (string | undefined)[] {
  // Khi replay tiền tố KV-cache nóng, giữ nguyên reasoningEffort của turn hiện tại để các gateway
  // đưa cấu hình effort/thinking vào cache key không làm vô hiệu tiền tố đã cache.
  const compactionEffort = useCachedPrefix
    ? input.reasoningEffort
    : input.reasoningEffort !== undefined
      ? ['none', 'minimal', 'low', 'medium'].includes(input.reasoningEffort)
        ? input.reasoningEffort
        : 'medium'
      : input.supportsReasoning
        ? 'medium'
        : undefined;
  // Một số model reasoning chỉ công bố mức cao/thấp hơn (vd ['high'] hoặc ['low']) và từ chối 'medium'.
  const fallbackEfforts: (string | undefined)[] =
    compactionEffort === 'medium'
      ? input.reasoningEffort !== undefined && input.reasoningEffort !== 'medium'
        ? [input.reasoningEffort]
        : input.supportsReasoning && input.reasoningEffort === undefined
          ? ['low', undefined]
          : []
      : [];
  return [compactionEffort, ...fallbackEfforts];
}

type StreamSummaryOutcome =
  | {ok: true; text: string; usage: Usage | null; finish: string | undefined}
  | {ok: false; error: unknown; usage: Usage | null; fallbackPlain: boolean};

async function streamSummaryWithRetries(params: {
  input: SummarizeWithModelInput;
  messages: Message[];
  useCachedPrefix: boolean;
  maxOutputTokens: number;
}): Promise<StreamSummaryOutcome> {
  const {input, messages, useCachedPrefix, maxOutputTokens} = params;
  const {model, selection, signal} = input;
  const prefix = input.preserveEvidence ? undefined : input.cachePrefix;

  let text = '';
  let usage: Usage | null = null;
  let finish: string | undefined;
  let ignoredToolChoice = false;

  const streamOnce = async (effort: string | undefined) => {
    ignoredToolChoice = false;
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
      // Ghi nhận chi phí trước khi kiểm tra huỷ: provider có thể đã gửi thông tin sử dụng rồi.
      if (event.type === 'usage' || event.type === 'completed') usage = event.usage ?? usage;
      signal?.throwIfAborted();
      if (event.type === 'textDelta' && text.length <= SUMMARY_MAX_CHARS)
        text += event.text.slice(0, SUMMARY_MAX_CHARS + 1 - text.length);
      else if (event.type === 'completed') finish = event.finishReason;
      else if (event.type === 'toolCallComplete') {
        ignoredToolChoice = true;
        throw new CosmewError('PROTOCOL');
      }
    }
  };

  const isRetryableUnsupported = (error: unknown) =>
    error instanceof CosmewError && error.code === 'UNSUPPORTED' && !text && !usage && !signal?.aborted;

  try {
    let lastError: unknown;
    let completed = false;
    let transientRetries = 0;
    const maxTransientRetries = input.maxTransientRetries ?? 1;
    for (const effort of resolveCompactionEfforts(input, useCachedPrefix)) {
      for (;;) {
        try {
          await streamOnce(effort);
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
              if (signal?.aborted) throw new CosmewError('CANCELLED');
              throw sleepError;
            }
            if (signal?.aborted) throw new CosmewError('CANCELLED');
            continue;
          }
          if (isRetryableUnsupported(error)) break;
          throw error;
        }
      }
      if (completed) break;
    }
    if (!completed) throw lastError;
    return {ok: true, text, usage, finish};
  } catch (error) {
    const fallbackPlain =
      useCachedPrefix &&
      !signal?.aborted &&
      error instanceof CosmewError &&
      ((ignoredToolChoice && error.code === 'PROTOCOL') ||
        ((error.code === 'UNSUPPORTED' || error.code === 'INVALID_INPUT') && !text && !usage));
    return {ok: false, error, usage, fallbackPlain};
  }
}

/** Yêu cầu model hiện tại tạo bản tóm tắt handoff của `visible`; ném lỗi khi thất bại để caller fallback. */
export async function summarizeWithModel(input: SummarizeWithModelInput): Promise<SummaryResult> {
  const {window, signal} = input;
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

  let totalUsage: Usage | null = null;
  const recordUsage = (reported: Usage | null) => {
    if (reported) totalUsage = combineUsage(totalUsage, reported);
  };
  const runStream = (requestInput: SummarizeWithModelInput) => {
    const {messages, useCachedPrefix} = fitSummaryMessages(requestInput, prompt, maxOutputTokens);
    return streamSummaryWithRetries({input: requestInput, messages, useCachedPrefix, maxOutputTokens});
  };

  try {
    let outcome = await runStream(input);
    recordUsage(outcome.usage);
    // Gateway từ chối `tools` + `toolChoice: 'none'` hoặc model vẫn gọi tool: fallback 1 lần về đường thường.
    if (!outcome.ok && outcome.fallbackPlain) {
      signal?.throwIfAborted();
      outcome = await runStream({...input, cachePrefix: undefined, onCachePrefix: undefined});
      recordUsage(outcome.usage);
    }
    if (!outcome.ok) throw outcome.error;

    signal?.throwIfAborted();
    let text = outcome.text.trim();
    const validLength = text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\uFFFD]/g, '').trim().length;
    if (outcome.finish === undefined || !text || (outcome.finish === 'length' && validLength < 200))
      throw new CosmewError('PROTOCOL');
    if (text.length > SUMMARY_MAX_CHARS) text = text.slice(0, SUMMARY_MAX_CHARS) + '\n[summary truncated]';
    return {text, usage: totalUsage};
  } finally {
    if (totalUsage) input.onUsage?.(totalUsage);
  }
}

/**
 * Chỉ phân giải đích compaction định tuyến khi nó trỏ tới model/tài khoản khác với lựa chọn
 * chính của session. Trùng model hoặc bộ phân giải lỗi sẽ trả `undefined` để giữ nguyên
 * compaction bằng model chính (và replay tiền tố KV-cache nóng).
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
