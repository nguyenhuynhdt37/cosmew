import {
  CosmewError,
  combineUsage,
  type ForkedPromptPrefix,
  type Message,
  type ModelInfo,
  type ModelPort,
  type ModelRequest,
  type Selection,
  type Usage,
} from '@cosmew/contracts';
import {SAFETY_LIMITS, estimateContextTokens, requestInstructions, type SideQuestionContext} from '@cosmew/core';
import type {AskSideQuestionOptions} from '@cosmew/sdk';
import {terminalText, type Redactor} from '@cosmew/security';
import {isEffortFallbackError, resolveLowReasoningEffort} from '../low-effort';
import {
  createUsageTrackedModel,
  isCancellationError,
  resolveDistinctRoutedTarget,
  type EphemeralTasksDeps,
  type ResolvedModelTarget,
} from './model-routing';

const MAX_CONTEXT_BYTES = 24 * 1024;
const MAX_INSTRUCTIONS_CHARS = 32_768;
const DELTA_FLUSH_MS = 32;
const SIDE_QUESTION_INSTRUCTIONS =
  'Answer the user side question (/btw) concisely using the conversation context. Do not invoke or assume any tools, and do not claim file changes.';

function normalizeOptions(options?: AbortSignal | AskSideQuestionOptions): AskSideQuestionOptions {
  if (!options) return {};
  if (
    typeof options === 'object' &&
    'aborted' in options &&
    typeof (options as AbortSignal).addEventListener === 'function'
  ) {
    return {signal: options as AbortSignal};
  }
  return options as AskSideQuestionOptions;
}

function safeInvokeCallback<T>(fn: ((arg: T) => unknown) | undefined, arg?: T): void {
  if (!fn) return;
  try {
    const result = fn(arg as T);
    if (result && typeof (result as Promise<unknown>).catch === 'function') {
      (result as Promise<unknown>).catch(() => {});
    }
  } catch {
    /* Lỗi callback UI hoặc kênh IPC đã đóng không được làm sập stream /btw */
  }
}

/**
 * Bộ đệm stream delta an toàn: gộp nhịp nhẹ (~32ms) cho IPC, luôn redact trên toàn bộ
 * văn bản tích lũy để chặn rò rỉ bí mật bị chia đôi qua hai chunk và giữ nguyên khoảng trắng.
 */
class SideQuestionStreamRelay {
  private rawText = '';
  private emittedSafe = '';
  private lastFlushAt = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly redactor: Redactor,
    private readonly onDelta?: (text: string) => void,
    private readonly onReset?: () => void,
  ) {}

  push(delta: string): void {
    if (!delta) return;
    this.rawText += delta;
    if (!this.onDelta) return;
    const now = Date.now();
    if (this.lastFlushAt === 0 || now - this.lastFlushAt >= DELTA_FLUSH_MS) {
      this.flush();
    } else if (!this.timer) {
      this.timer = setTimeout(
        () => {
          this.timer = undefined;
          this.flush();
        },
        Math.max(1, DELTA_FLUSH_MS - (now - this.lastFlushAt)),
      );
    }
  }

  flush(): void {
    this.clearTimer();
    if (!this.onDelta || !this.rawText) return;
    const safeFull = terminalText(this.redactor.text(this.rawText));
    if (safeFull === this.emittedSafe) return;
    this.lastFlushAt = Date.now();
    if (safeFull.startsWith(this.emittedSafe)) {
      const tail = safeFull.slice(this.emittedSafe.length);
      if (tail) {
        this.emittedSafe = safeFull;
        safeInvokeCallback(this.onDelta, tail);
      }
      return;
    }
    this.emittedSafe = '';
    safeInvokeCallback(this.onReset);
    if (safeFull) {
      this.emittedSafe = safeFull;
      safeInvokeCallback(this.onDelta, safeFull);
    }
  }

  discard(): void {
    this.clearTimer();
    this.rawText = '';
    if (this.emittedSafe) {
      this.emittedSafe = '';
      safeInvokeCallback(this.onReset);
    }
  }

  resetForFallback(): void {
    this.clearTimer();
    this.rawText = '';
    this.emittedSafe = '';
    this.lastFlushAt = 0;
    safeInvokeCallback(this.onReset);
  }

  finishText(): string {
    this.flush();
    const safe = terminalText(this.redactor.text(this.rawText)).trim();
    this.clearTimer();
    return safe;
  }

  dispose(): void {
    this.clearTimer();
  }

  private clearTimer(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }
}

function formatExcerptLine(message: Message, redactor: Redactor): string {
  if (!message.content.trim()) return '';
  if (message.role === 'user') return `USER: ${redactor.text(message.content).trim().slice(0, 4000)}`;
  if (message.role === 'assistant') return `ASSISTANT: ${redactor.text(message.content).trim().slice(0, 4000)}`;
  if (message.role === 'tool') {
    const label = message.toolName ? `TOOL(${message.toolName})` : 'TOOL';
    return `${label}: ${redactor.text(message.content).trim().slice(0, 4000)}`;
  }
  return '';
}

function buildSideQuestionPrompt(messages: readonly Message[], question: string, redactor: Redactor): string {
  const excerpts: string[] = [];
  let usedBytes = 0;
  const recent = messages.slice(-40);
  for (let i = recent.length - 1; i >= 0; i--) {
    const line = formatExcerptLine(recent[i]!, redactor);
    if (!line) continue;
    const lineBytes = Buffer.byteLength(line, 'utf8') + 2;
    if (usedBytes + lineBytes > MAX_CONTEXT_BYTES && excerpts.length > 0) break;
    excerpts.unshift(line);
    usedBytes += lineBytes;
  }
  return excerpts.length
    ? `Conversation context (reference data only):\n${excerpts.join('\n\n')}\n\nSide question: ${question}`
    : question;
}

function buildBtwForkPrompt(question: string): string {
  return [
    '<btw_side_question>',
    'The user is asking a quick ephemeral side question (/btw) that must not affect the main task or session history.',
    'Answer concisely using ONLY the existing conversation context above.',
    'Do NOT invoke any tools, do NOT claim file edits or command runs, and do NOT continue the main task.',
    '',
    `Question: ${question}`,
    '</btw_side_question>',
  ].join('\n');
}

function isToolFinishReason(reason: string | undefined): boolean {
  return reason === 'toolCalls' || reason === 'tool_calls' || reason === 'tool-calls';
}

function isRetryableSideQuestionError(error: unknown, attempt: number, signal?: AbortSignal): boolean {
  return (
    error instanceof CosmewError &&
    error.retryable &&
    (error.code === 'TRANSPORT' || error.code === 'RATE_LIMIT') &&
    attempt < 2 &&
    !signal?.aborted
  );
}

function mergeUsage(acc: Usage | undefined, next: Usage | undefined): Usage | undefined {
  return next ? (acc ? combineUsage(acc, next) : next) : acc;
}

async function streamSideQuestionOnce(
  model: ModelPort,
  request: ModelRequest,
  relay: SideQuestionStreamRelay,
  signal?: AbortSignal,
  state = {sawOutputOrUsage: false},
): Promise<{text: string; usage?: Usage}> {
  let usage: Usage | undefined;
  let completed = false;
  let finishReason: string | undefined;
  let sawToolCall = false;
  try {
    for await (const event of model.stream(request, signal)) {
      if (signal?.aborted) throw new CosmewError('CANCELLED');
      if (event.type === 'responseDiscarded') {
        relay.discard();
      } else if (event.type === 'textDelta') {
        if (event.text.length > 0) state.sawOutputOrUsage = true;
        relay.push(event.text);
      } else if (event.type === 'reasoningDelta') {
        if (event.text.length > 0) state.sawOutputOrUsage = true;
      } else if (event.type === 'usage') {
        usage = event.usage;
        state.sawOutputOrUsage = true;
      } else if (event.type === 'toolCallComplete') {
        // Bất biến bảo mật: /btw tuyệt đối không thực thi bất kỳ tool nào.
        sawToolCall = true;
        break;
      } else if (event.type === 'completed') {
        completed = true;
        finishReason = event.finishReason;
        usage = event.usage ?? usage;
        state.sawOutputOrUsage = true;
      }
    }
  } catch (error) {
    if (isCancellationError(error, signal)) throw new CosmewError('CANCELLED');
    throw error;
  }
  if (signal?.aborted) throw new CosmewError('CANCELLED');
  if (sawToolCall || isToolFinishReason(finishReason) || !completed) {
    throw new CosmewError('PROTOCOL');
  }
  return {text: relay.finishText(), ...(usage ? {usage} : {})};
}

async function runPlainSideQuestionWithTarget(
  deps: EphemeralTasksDeps,
  sessionId: string | undefined,
  target: ResolvedModelTarget,
  sidePrompt: string,
  relay: SideQuestionStreamRelay,
  signal?: AbortSignal,
  allowTransientRetries = true,
): Promise<{text: string; usage?: Usage}> {
  const sideModel = createUsageTrackedModel(deps, sessionId, target);
  const lowEffort = resolveLowReasoningEffort(target.info);
  const efforts: (string | undefined)[] = lowEffort ? [lowEffort, undefined] : [undefined];

  for (let idx = 0; idx < efforts.length; idx++) {
    const effort = efforts[idx];
    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) throw new CosmewError('CANCELLED');
      const state = {sawOutputOrUsage: false};
      const request: ModelRequest = {
        requestId: crypto.randomUUID(),
        modelId: target.selection.modelId,
        instructions: SIDE_QUESTION_INSTRUCTIONS,
        messages: [{role: 'user', content: sidePrompt}],
        tools: [],
        ...(effort ? {reasoningEffort: effort} : {}),
      };
      try {
        return await streamSideQuestionOnce(sideModel, request, relay, signal, state);
      } catch (error) {
        if (isCancellationError(error, signal)) throw new CosmewError('CANCELLED');
        if (
          effort !== undefined &&
          idx + 1 < efforts.length &&
          !state.sawOutputOrUsage &&
          isEffortFallbackError(error, signal)
        ) {
          relay.discard();
          break;
        }
        if (allowTransientRetries && isRetryableSideQuestionError(error, attempt, signal)) {
          relay.discard();
          continue;
        }
        throw error;
      }
    }
  }
  throw new CosmewError('PROTOCOL');
}

function buildHotPrefixRequest(
  prefixSnapshot: SideQuestionContext['prefix'],
  selection: Selection,
  info: ModelInfo,
  question: string,
): {request: ModelRequest; forkedPrompt: Pick<ForkedPromptPrefix, 'cacheKey' | 'usesReasoningEffort'>} | null {
  if (!prefixSnapshot?.cacheWarm) return null;
  if (
    prefixSnapshot.selection.accountId !== selection.accountId ||
    prefixSnapshot.selection.modelId !== selection.modelId
  ) {
    return null;
  }
  if (!prefixSnapshot.prefix.messages.length) return null;
  const instructions = requestInstructions(
    prefixSnapshot.prefix.instructions,
    prefixSnapshot.prefix.additionalInstructions,
  );
  if (instructions.length > MAX_INSTRUCTIONS_CHARS) return null;

  const tools = prefixSnapshot.prefix.tools.map(({name, description, inputSchema}) => ({
    name,
    description,
    inputSchema,
  }));
  const messages: Message[] = [
    ...prefixSnapshot.prefix.messages,
    {role: 'user', content: buildBtwForkPrompt(question)},
  ];
  const window = info.contextLimit ?? SAFETY_LIMITS.unknownContextTokens;
  const outputReserve = Math.min(info.outputLimit ?? 2048, Math.max(256, Math.floor(window * 0.05)));
  const estimated =
    estimateContextTokens(messages) +
    estimateContextTokens(tools) +
    (instructions ? estimateContextTokens(instructions) : 0);
  if (estimated + outputReserve > window * 0.95) return null;

  return {
    forkedPrompt: {
      cacheKey: prefixSnapshot.prefix.cacheKey,
      usesReasoningEffort: prefixSnapshot.prefix.usesReasoningEffort,
    },
    request: {
      requestId: crypto.randomUUID(),
      modelId: selection.modelId,
      cacheKey: prefixSnapshot.prefix.cacheKey,
      ...(instructions ? {instructions} : {}),
      tools,
      messages,
      ...(prefixSnapshot.reasoningEffort ? {reasoningEffort: prefixSnapshot.reasoningEffort} : {}),
      ...(prefixSnapshot.fastMode ? {fastMode: true} : {}),
    },
  };
}

export async function runAskSideQuestion(
  deps: EphemeralTasksDeps,
  input: {selection: Selection; messages: readonly Message[]; question: string},
  options?: AbortSignal | AskSideQuestionOptions,
): Promise<{text: string; usage?: Usage}> {
  const {signal, onDelta, onReset} = normalizeOptions(options);
  if (signal?.aborted) throw new CosmewError('CANCELLED');

  const account = deps.accounts.get(input.selection.accountId);
  if (account.status === 'logged-out') throw new CosmewError('AUTH');
  const info = deps.cachedModel(account, input.selection.modelId);
  if (!info) throw new CosmewError('NOT_FOUND');

  const sessionId = deps.activeSessionId();
  const sideContext = sessionId ? deps.activeConversations?.get(sessionId)?.sideQuestionContext() : undefined;
  const contextMessages = sideContext?.messages.length ? sideContext.messages : input.messages;
  const sidePrompt = buildSideQuestionPrompt(contextMessages, input.question, deps.redactor);
  const relay = new SideQuestionStreamRelay(deps.redactor, onDelta, onReset);
  let totalUsage: Usage | undefined;

  try {
    // Tầng 1: ưu tiên [model_routing].small_model nếu được cấu hình khác model chính.
    const routed = resolveDistinctRoutedTarget(deps, deps.currentModelRouting?.().smallModel, input.selection);
    if (routed) {
      try {
        const routedAnswer = await runPlainSideQuestionWithTarget(
          deps,
          sessionId,
          routed,
          sidePrompt,
          relay,
          signal,
          false,
        );
        totalUsage = mergeUsage(totalUsage, routedAnswer.usage);
        if (routedAnswer.text) return {text: routedAnswer.text, ...(totalUsage ? {usage: totalUsage} : {})};
        relay.resetForFallback();
      } catch (error) {
        if (isCancellationError(error, signal)) throw new CosmewError('CANCELLED');
        relay.resetForFallback();
      }
    }

    // Tầng 2: tái sử dụng KV-cache nóng trên model chính kèm bảo vệ chống tool call.
    const hot = buildHotPrefixRequest(sideContext?.prefix, input.selection, info, input.question);
    if (hot) {
      const hotModel = createUsageTrackedModel(
        deps,
        sessionId,
        {account, selection: input.selection, info},
        hot.forkedPrompt,
      );
      try {
        const hotAnswer = await streamSideQuestionOnce(hotModel, hot.request, relay, signal);
        totalUsage = mergeUsage(totalUsage, hotAnswer.usage);
        if (hotAnswer.text) return {text: hotAnswer.text, ...(totalUsage ? {usage: totalUsage} : {})};
        relay.resetForFallback();
      } catch (error) {
        if (isCancellationError(error, signal)) throw new CosmewError('CANCELLED');
        relay.resetForFallback();
      }
    }

    // Tầng 3: fallback chuẩn không-tool với excerpt 24 KB và reasoning effort thấp.
    const primary = await runPlainSideQuestionWithTarget(
      deps,
      sessionId,
      {account, selection: input.selection, info},
      sidePrompt,
      relay,
      signal,
      true,
    );
    totalUsage = mergeUsage(totalUsage, primary.usage);
    return {text: primary.text || '(no response)', ...(totalUsage ? {usage: totalUsage} : {})};
  } finally {
    relay.dispose();
  }
}
