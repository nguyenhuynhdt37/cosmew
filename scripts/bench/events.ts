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
  let answer = '';
  let answerMessage: unknown;
  let checkpoint = '';
  let roundHadTools = false;
  let errorEvents = 0;
  let steps = 0;
  const tools = new Set<string>();
  const openCodeSteps = new Set<string>();
  const finishedSteps = new Set<string>();
  const finishedMessages = new Set<string>();

  function visible(ms: number) {
    firstModelOutputMs ??= ms;
  }

  function addAnswer(text: string) {
    answer = (answer + text).slice(-maxAnswer);
  }

  function accept(value: unknown, ms: number) {
    const event = object(value);
    const type = event.type;
    if (type === 'error' || type === 'turn.failed') errorEvents++;
    if (agent === 'codex') {
      if (type === 'turn.completed') {
        streamFinished = true;
        const counts = object(event.usage);
        usage = {
          inputTokens: count(counts.input_tokens),
          cachedInputTokens: count(counts.cached_input_tokens),
          outputTokens: count(counts.output_tokens),
          reasoningTokens: count(counts.reasoning_output_tokens),
        };
        totalTokens = count(counts.total_tokens);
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
          closedTurnUsage.push({
            // OpenCode 2.4.x exposes mutually exclusive buckets. The shared output count includes reasoning.
            inputTokens: sum(count(tokens.input), count(cache.read), count(cache.write)),
            cachedInputTokens: count(cache.read),
            outputTokens: sum(count(tokens.output), count(tokens.reasoning)),
            reasoningTokens: count(tokens.reasoning),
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
    if (type === 'toolResult') roundHadTools = true;
    if (type === 'toolCallComplete') {
      roundHadTools = true;
      visible(ms);
      const id = object(event.call).id;
      if (typeof id === 'string') tools.add(id);
    }
    if (type === 'usage' || type === 'completed') {
      const counts = object(event.usage);
      usage = {
        inputTokens: count(counts.inputTokens),
        cachedInputTokens: count(counts.cacheReadTokens),
        outputTokens: count(counts.outputTokens),
        reasoningTokens: count(counts.reasoningTokens),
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
      outputTokens,
      reasoningTokens,
      totalTokens: totalTokens ?? sum(inputTokens, outputTokens),
      modelRequests,
      toolCalls: agent === 'codex' ? null : observedToolCalls,
      observedToolCalls,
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
