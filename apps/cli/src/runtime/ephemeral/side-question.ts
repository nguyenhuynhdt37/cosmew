import {
  CosmewError,
  type Message,
  type ModelPort,
  type ModelRequest,
  type Selection,
  type Usage,
} from '@cosmew/contracts';
import {terminalText, type Redactor} from '@cosmew/security';
import {
  createUsageTrackedModel,
  isCancellationError,
  resolveDistinctRoutedTarget,
  type EphemeralTasksDeps,
  type ResolvedModelTarget,
} from './model-routing';

const MAX_CONTEXT_BYTES = 24 * 1024;
const SIDE_QUESTION_INSTRUCTIONS =
  'Answer the user side question (/btw) concisely using the conversation context. Do not invoke or assume any tools, and do not claim file changes.';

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
  // Tạo một bản ghi tham chiếu duy nhất có giới hạn dung lượng, không để các placeholder assistant rỗng liên tiếp.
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

async function streamSideQuestionOnce(
  model: ModelPort,
  request: ModelRequest,
  signal?: AbortSignal,
): Promise<{text: string; usage?: Usage}> {
  let text = '';
  let usage: Usage | undefined;
  let completed = false;
  for await (const event of model.stream(request, signal)) {
    if (event.type === 'responseDiscarded') text = '';
    else if (event.type === 'textDelta') text += event.text;
    else if (event.type === 'completed') {
      completed = true;
      usage = event.usage;
    }
  }
  if (!completed) throw new CosmewError('PROTOCOL');
  return {text, ...(usage ? {usage} : {})};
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

async function runSideQuestionWithTarget(
  deps: EphemeralTasksDeps,
  sessionId: string | undefined,
  target: ResolvedModelTarget,
  sidePrompt: string,
  signal?: AbortSignal,
): Promise<{text: string; usage?: Usage}> {
  const sideModel = createUsageTrackedModel(deps, sessionId, target);
  // Dùng luồng truyền streaming để các gateway chỉ hỗ trợ SSE hoạt động ổn định, tránh lỗi lệch PROTOCOL kiểu không streaming.
  const request: ModelRequest = {
    requestId: crypto.randomUUID(),
    modelId: target.selection.modelId,
    instructions: SIDE_QUESTION_INSTRUCTIONS,
    messages: [{role: 'user', content: sidePrompt}],
    tools: [],
  };
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await streamSideQuestionOnce(sideModel, request, signal);
      return {
        text: terminalText(deps.redactor.text(response.text)).trim(),
        ...(response.usage ? {usage: response.usage} : {}),
      };
    } catch (error) {
      if (!isRetryableSideQuestionError(error, attempt, signal)) throw error;
    }
  }
}

export async function runAskSideQuestion(
  deps: EphemeralTasksDeps,
  input: {selection: Selection; messages: readonly Message[]; question: string},
  signal?: AbortSignal,
): Promise<{text: string; usage?: Usage}> {
  const account = deps.accounts.get(input.selection.accountId);
  if (account.status === 'logged-out') throw new CosmewError('AUTH');
  const info = deps.cachedModel(account, input.selection.modelId);
  if (!info) throw new CosmewError('NOT_FOUND');

  const sessionId = deps.activeSessionId();
  const sidePrompt = buildSideQuestionPrompt(input.messages, input.question, deps.redactor);
  const routed = resolveDistinctRoutedTarget(deps, deps.currentModelRouting?.().smallModel, input.selection);
  if (routed) {
    try {
      const routedAnswer = await runSideQuestionWithTarget(deps, sessionId, routed, sidePrompt, signal);
      if (routedAnswer.text) return routedAnswer;
    } catch (error) {
      if (isCancellationError(error, signal)) throw error;
      // Model small_model được định tuyến gặp lỗi hoặc trả về rỗng; fallback gọn về model chính của session.
    }
  }

  const primary = await runSideQuestionWithTarget(
    deps,
    sessionId,
    {account, selection: input.selection, info},
    sidePrompt,
    signal,
  );
  return {
    text: primary.text || '(no response)',
    ...(primary.usage ? {usage: primary.usage} : {}),
  };
}
