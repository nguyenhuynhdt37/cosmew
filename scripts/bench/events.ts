import type {Agent, Prices} from './launch';

type RecordValue = Record<string, unknown>;
type Counters = {
  inputTokens: number | null;
  cachedInputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
};

const object = (value: unknown): RecordValue =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as RecordValue) : {};
const count = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
const sum = (...values: (number | null)[]) =>
  values.some(value => value === null) ? null : values.reduce<number>((total, value) => total + value!, 0);
const empty: Counters = {inputTokens: null, cachedInputTokens: null, outputTokens: null, reasoningTokens: null};

const milliseconds = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

function parseExecTimings(event: RecordValue) {
  return {
    cliParsedMs: milliseconds(event.cliParsedMs),
    startupStartedMs: milliseconds(event.startupStartedMs),
    applicationReadyMs: milliseconds(event.applicationReadyMs),
    verifyStartedMs: milliseconds(event.verifyStartedMs),
    verifyFinishedMs: milliseconds(event.verifyFinishedMs),
    mcpStartedMs: milliseconds(event.mcpStartedMs),
    mcpSettledMs: milliseconds(event.mcpSettledMs),
    turnSubmittedMs: milliseconds(event.turnSubmittedMs),
    firstRequestMs: milliseconds(event.firstRequestMs),
    firstProviderByteMs: milliseconds(event.firstProviderByteMs),
    firstOutputMs: milliseconds(event.firstOutputMs),
    requestCount: count(event.requestCount),
    requestStartsMs: Array.isArray(event.requestStartsMs)
      ? event.requestStartsMs
          .slice(0, 256)
          .map(milliseconds)
          .filter(value => value !== null)
      : [],
    providerWaitMs: milliseconds(event.providerWaitMs),
    toolMs: milliseconds(event.toolMs),
    turnFinishedMs: milliseconds(event.turnFinishedMs),
    shutdownFinishedMs: milliseconds(event.shutdownFinishedMs),
  };
}

export function execTimingMetrics(timings: ReturnType<typeof parseExecTimings> | null = null) {
  const elapsed = (start?: number | null, end?: number | null) =>
    start != null && end != null && end >= start ? end - start : null;
  return {
    execTimings: timings,
    cliParsedMs: timings?.cliParsedMs ?? null,
    startupMs: elapsed(timings?.startupStartedMs, timings?.applicationReadyMs),
    verifyMs: elapsed(timings?.verifyStartedMs, timings?.verifyFinishedMs),
    mcpMs: elapsed(timings?.mcpStartedMs, timings?.mcpSettledMs),
    firstRequestMs: timings?.firstRequestMs ?? null,
    firstProviderByteMs: timings?.firstProviderByteMs ?? null,
    firstOutputMs: timings?.firstOutputMs ?? null,
    providerWaitMs: timings?.providerWaitMs ?? null,
    toolMs: timings?.toolMs ?? null,
    teardownMs: elapsed(timings?.turnFinishedMs, timings?.shutdownFinishedMs),
  };
}

const codexTools = new Set([
  'command_execution',
  'file_change',
  'mcp_tool_call',
  'dynamic_tool_call',
  'collab_tool_call',
  'web_search',
]);
const maxAnswer = 65_536;

export function eventCollector(agent: Agent) {
  let usage: Counters | undefined;
  let totalTokens: number | null = null;
  let closedTurnUsage: Counters[] = [];
  let streamFinished = false;
  let firstModelOutputMs: number | null = null;
  let execTimings: ReturnType<typeof parseExecTimings> | null = null;
  let hasTokenUsage = false;
  let providerError: 'provider-billing' | 'provider-rate-limit' | null = null;
  let answer = '';
  let answerMessage: unknown;
  let checkpoint = '';
  let roundHadTools = false;
  let errorEvents = 0;
  let steps = 0;
  const tools = new Set<string>();
  const retrievalCalls = {read: 0, readColumn: 0, grep: 0, lsp: 0, toolOutput: 0, execCommand: 0};
  const openCodeSteps = new Set<string>();
  const finishedSteps = new Set<string>();
  const finishedMessages = new Set<string>();

  function visible(ms: number) {
    firstModelOutputMs ??= ms;
  }

  function usageCount(value: unknown) {
    const tokens = count(value);
    hasTokenUsage ||= tokens !== null && tokens > 0;
    return tokens;
  }

  function addAnswer(text: string) {
    answer = (answer + text).slice(-maxAnswer);
  }

  function accept(value: unknown, ms: number) {
    const event = object(value);
    const type = event.type;
    if (agent === 'cosmew' && type === 'exec.timings') {
      execTimings ??= parseExecTimings(event);
      return;
    }
    if (type === 'error' || type === 'turn.failed') errorEvents++;
    if (agent === 'cosmew' && type === 'turn.failed') {
      const code = object(event.error).code;
      if (code === 'PROVIDER_BILLING') providerError = 'provider-billing';
      if (code === 'RATE_LIMIT') providerError = 'provider-rate-limit';
    }
    if (agent === 'codex') {
      if (type === 'turn.completed') {
        streamFinished = true;
        const counts = object(event.usage);
        usage = {
          inputTokens: usageCount(counts.input_tokens),
          cachedInputTokens: usageCount(counts.cached_input_tokens),
          outputTokens: usageCount(counts.output_tokens),
          reasoningTokens: usageCount(counts.reasoning_output_tokens),
        };
        totalTokens = usageCount(counts.total_tokens);
      }
      if (type !== 'item.started' && type !== 'item.updated' && type !== 'item.completed') return;
      const item = object(event.item);
      if (typeof item.type !== 'string') return;
      if (
        codexTools.has(item.type) ||
        ((item.type === 'agent_message' || item.type === 'reasoning') &&
          typeof item.text === 'string' &&
          item.text.length)
      )
        visible(ms);
      if (codexTools.has(item.type) && typeof item.id === 'string') tools.add(item.id);
      if (item.type === 'agent_message' && type === 'item.completed' && typeof item.text === 'string')
        answer = item.text.slice(-maxAnswer);
      return;
    }
    if (agent === 'opencode') {
      const part = object(event.part);
      if (type === 'step_start' && typeof part.messageID === 'string' && !openCodeSteps.has(part.messageID)) {
        openCodeSteps.add(part.messageID);
        answer = '';
        answerMessage = part.messageID;
      }
      if (type === 'step_finish') {
        if (typeof part.id !== 'string' || !finishedSteps.has(part.id)) {
          const tokens = object(part.tokens);
          const cache = object(tokens.cache);
          const cachedInputTokens = usageCount(cache.read);
          const reasoningTokens = usageCount(tokens.reasoning);
          closedTurnUsage.push({
            // OpenCode 2.4.x exposes mutually exclusive buckets. The shared output count includes reasoning.
            inputTokens: sum(usageCount(tokens.input), cachedInputTokens, usageCount(cache.write)),
            cachedInputTokens,
            outputTokens: sum(usageCount(tokens.output), reasoningTokens),
            reasoningTokens,
          });
          if (typeof part.id === 'string') finishedSteps.add(part.id);
          if (typeof part.messageID === 'string') finishedMessages.add(part.messageID);
        }
      }
      if (type === 'tool_use') {
        visible(ms);
        const id = part.callID ?? part.id;
        if (typeof id === 'string') tools.add(JSON.stringify([part.messageID, id]));
      }
      if ((type === 'text' || type === 'reasoning') && typeof part.text === 'string' && part.text.length) {
        visible(ms);
        if (type === 'text') {
          if (answerMessage !== part.messageID) answer = '';
          answerMessage = part.messageID;
          addAnswer(part.text);
        }
      }
      return;
    }
    if (type === 'started') {
      steps++;
      if (roundHadTools) answer = '';
      checkpoint = answer;
      roundHadTools = false;
    }
    if (type === 'textDelta' && event.source === undefined && typeof event.text === 'string' && event.text.length) {
      visible(ms);
      addAnswer(event.text);
    }
    if (type === 'reasoningDelta' && typeof event.text === 'string' && event.text.length) visible(ms);
    if (type === 'responseDiscarded') answer = checkpoint;
    if (type === 'toolResult') {
      roundHadTools = true;
      visible(ms);
    }
    if (type === 'toolCallComplete') {
      roundHadTools = true;
      visible(ms);
      const call = object(event.call);
      if (typeof call.id === 'string' && !tools.has(call.id)) {
        tools.add(call.id);
        if (call.name === 'read') {
          retrievalCalls.read++;
          if (count(object(call.input).column)) retrievalCalls.readColumn++;
        }
        if (call.name === 'grep') retrievalCalls.grep++;
        if (call.name === 'lsp') retrievalCalls.lsp++;
        if (call.name === 'tool_output') retrievalCalls.toolOutput++;
        if (call.name === 'exec_command') retrievalCalls.execCommand++;
      }
    }
    if (type === 'usage' || type === 'completed') {
      const counts = object(event.usage);
      usage = {
        inputTokens: usageCount(counts.inputTokens),
        cachedInputTokens: usageCount(counts.cacheReadTokens),
        outputTokens: usageCount(counts.outputTokens),
        reasoningTokens: usageCount(counts.reasoningTokens),
      };
      if (type === 'completed') {
        closedTurnUsage.push(usage);
        usage = undefined;
      }
    }
    if (type === 'turn.completed') streamFinished = true;
  }

  function finish(prices: Prices, exitCode: number | null = 0) {
    const observedTurns = usage ? [...closedTurnUsage, usage] : closedTurnUsage;
    const merge = (key: keyof Counters) => (observedTurns.length ? sum(...observedTurns.map(row => row[key])) : null);
    const {inputTokens, cachedInputTokens, outputTokens, reasoningTokens} =
      agent === 'codex'
        ? (usage ?? empty)
        : {
            inputTokens: merge('inputTokens'),
            cachedInputTokens: merge('cachedInputTokens'),
            outputTokens: merge('outputTokens'),
            reasoningTokens: merge('reasoningTokens'),
          };
    const cacheValid = inputTokens !== null && cachedInputTokens !== null && cachedInputTokens <= inputTokens;
    const modelRequests =
      agent === 'cosmew' && (steps || streamFinished)
        ? steps
        : agent === 'opencode' && openCodeSteps.size
          ? openCodeSteps.size
          : null;
    const openCodeFinished = openCodeSteps.size > 0 && [...openCodeSteps].every(id => finishedMessages.has(id));
    const completeToolStream = streamFinished || (agent === 'opencode' && openCodeFinished && exitCode === 0);
    const observedToolCalls = tools.size || completeToolStream ? tools.size : null;
    return {
      inputTokens,
      cachedInputTokens,
      uncachedInputTokens: cacheValid ? inputTokens - cachedInputTokens : null,
      outputTokens,
      reasoningTokens,
      totalTokens: totalTokens ?? sum(inputTokens, outputTokens),
      modelRequests,
      toolCalls: agent === 'codex' ? null : observedToolCalls,
      observedToolCalls,
      observedRetrievalCalls: agent === 'cosmew' && observedToolCalls !== null ? {...retrievalCalls} : null,
      cacheReadPercent: cacheValid && inputTokens > 0 ? (100 * cachedInputTokens) / inputTokens : null,
      estimatedUSD:
        cacheValid && outputTokens !== null
          ? ((inputTokens - cachedInputTokens) * prices.input +
              cachedInputTokens * prices.cachedInput +
              outputTokens * prices.output) /
            1_000_000
          : null,
      costIsEstimate: true as const,
      usageComplete: exitCode === 0 && (streamFinished || (agent === 'opencode' && openCodeFinished)),
      firstModelOutputMs,
      ...execTimingMetrics(execTimings),
      observedModelActivity:
        firstModelOutputMs !== null || hasTokenUsage || (!providerError && (modelRequests ?? 0) > 0),
      providerError,
      answer,
      errorEvents,
    };
  }

  return {accept, finish};
}

export function completionClaim(answer: string): boolean | null {
  const finalLine = answer.trimEnd().split(/\r?\n/).at(-1);
  if (finalLine === 'BENCH_RESULT: completed') return true;
  if (finalLine === 'BENCH_RESULT: incomplete') return false;
  return null;
}
