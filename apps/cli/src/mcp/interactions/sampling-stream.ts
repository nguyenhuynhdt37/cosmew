import type {ModelPort, ModelRequest, Usage} from '@cosmew/contracts';

export const MAX_MCP_SAMPLING_OUTPUT_BYTES = 64 * 1024;
export const MCP_SAMPLING_SESSION_TOKEN_BUDGET = 100_000;

interface SamplingBufferState {
  text: string;
  outputBytes: number;
  stopReason: string | undefined;
  usage: Usage | undefined;
  stoppedEarly: boolean;
}

function normalizeSamplingStopReason(reason: string): string {
  if (reason === 'length' || reason === 'max_tokens' || reason === 'maxTokens') return 'maxTokens';
  if (reason === 'stop_sequence' || reason === 'stopSequence') return 'stopSequence';
  if (reason === 'stop' || reason === 'end_turn' || reason === 'endTurn') return 'endTurn';
  return reason || 'endTurn';
}

function sliceUtf8ToByteLimit(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= maxBytes) return text;
  let end = maxBytes;
  let start = end;
  while (start > 0 && (bytes[start]! & 0xc0) === 0x80) start--;
  if (start < end) {
    const lead = bytes[start]!;
    const expectedLen =
      lead < 0x80 ? 1 : (lead & 0xe0) === 0xc0 ? 2 : (lead & 0xf0) === 0xe0 ? 3 : (lead & 0xf8) === 0xf0 ? 4 : 1;
    if (start + expectedLen > end) end = start;
  }
  return bytes.subarray(0, end).toString('utf8');
}

function findEarliestStopSequence(text: string, sequences: readonly string[]): number {
  let earliest = -1;
  for (const seq of sequences) {
    const idx = text.indexOf(seq);
    if (idx !== -1 && (earliest === -1 || idx < earliest)) earliest = idx;
  }
  return earliest;
}

function applySamplingTextDelta(
  state: SamplingBufferState,
  delta: string,
  maxOutputBytes: number,
  stopSequences: readonly string[],
): boolean {
  const deltaBytes = Buffer.byteLength(delta, 'utf8');
  let hitByteCap = false;
  if (state.outputBytes + deltaBytes > maxOutputBytes) {
    const clipped = sliceUtf8ToByteLimit(delta, maxOutputBytes - state.outputBytes);
    state.text += clipped;
    state.outputBytes += Buffer.byteLength(clipped, 'utf8');
    hitByteCap = true;
  } else {
    state.text += delta;
    state.outputBytes += deltaBytes;
  }
  if (stopSequences.length > 0) {
    const stopIndex = findEarliestStopSequence(state.text, stopSequences);
    if (stopIndex !== -1) {
      state.text = state.text.slice(0, stopIndex);
      state.outputBytes = Buffer.byteLength(state.text, 'utf8');
      state.stopReason = 'stopSequence';
      state.stoppedEarly = true;
      return true;
    }
  }
  if (hitByteCap) {
    state.stopReason = 'maxTokens';
    state.stoppedEarly = true;
    return true;
  }
  return false;
}

type SamplingStreamEvent =
  Parameters<ModelPort['stream']> extends never
    ? never
    : ReturnType<ModelPort['stream']> extends AsyncIterable<infer E>
      ? E
      : never;

function applySamplingStreamEvent(
  state: SamplingBufferState,
  event: SamplingStreamEvent,
  maxOutputBytes: number,
  stopSequences: readonly string[],
): boolean {
  switch (event.type) {
    case 'textDelta':
      return applySamplingTextDelta(state, event.text, maxOutputBytes, stopSequences);
    case 'responseDiscarded':
      state.text = '';
      state.outputBytes = 0;
      return false;
    case 'usage':
      state.usage = event.usage;
      return false;
    case 'completed':
      state.usage = event.usage;
      state.stopReason = normalizeSamplingStopReason(event.finishReason);
      return false;
    default:
      return false;
  }
}

export async function collectSamplingStream(options: {
  samplingModel: ModelPort;
  request: ModelRequest;
  executionSignal: AbortSignal;
  effectiveMaxTokens: number;
  rawStopSequences: readonly string[] | undefined;
}): Promise<{text: string; outputBytes: number; stopReason: string | undefined; usage: Usage | undefined}> {
  const streamStop = new AbortController();
  const samplingSignal = AbortSignal.any([options.executionSignal, streamStop.signal]);
  const maxOutputBytes = Math.min(MAX_MCP_SAMPLING_OUTPUT_BYTES, Math.max(1024, options.effectiveMaxTokens * 16));
  const stopSequences = (options.rawStopSequences ?? []).filter(seq => seq.length > 0);
  const state: SamplingBufferState = {
    text: '',
    outputBytes: 0,
    stopReason: undefined,
    usage: undefined,
    stoppedEarly: false,
  };
  try {
    for await (const event of options.samplingModel.stream(options.request, samplingSignal)) {
      if (applySamplingStreamEvent(state, event, maxOutputBytes, stopSequences)) {
        streamStop.abort();
        break;
      }
    }
  } catch (streamError) {
    if (!state.stoppedEarly) throw streamError;
  }
  return {text: state.text, outputBytes: state.outputBytes, stopReason: state.stopReason, usage: state.usage};
}
