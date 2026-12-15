import type {ModelPort, ModelRequest, Usage} from '@cosmew/contracts';

export const MAX_MCP_SAMPLING_OUTPUT_BYTES = 64 * 1024;
export const MCP_SAMPLING_SESSION_TOKEN_BUDGET = 100_000;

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
  let text = '';
  let outputBytes = 0;
  let stopReason: string | undefined;
  let usage: Usage | undefined;
  let stoppedEarly = false;
  try {
    for await (const event of options.samplingModel.stream(options.request, samplingSignal)) {
      if (event.type === 'textDelta') {
        const deltaBytes = Buffer.byteLength(event.text, 'utf8');
        let hitByteCap = false;
        if (outputBytes + deltaBytes > maxOutputBytes) {
          const clipped = sliceUtf8ToByteLimit(event.text, maxOutputBytes - outputBytes);
          text += clipped;
          outputBytes += Buffer.byteLength(clipped, 'utf8');
          hitByteCap = true;
        } else {
          text += event.text;
          outputBytes += deltaBytes;
        }
        if (stopSequences.length > 0) {
          const stopIndex = findEarliestStopSequence(text, stopSequences);
          if (stopIndex !== -1) {
            text = text.slice(0, stopIndex);
            outputBytes = Buffer.byteLength(text, 'utf8');
            stopReason = 'stopSequence';
            stoppedEarly = true;
            streamStop.abort();
            break;
          }
        }
        if (hitByteCap) {
          stopReason = 'maxTokens';
          stoppedEarly = true;
          streamStop.abort();
          break;
        }
      } else if (event.type === 'responseDiscarded') {
        text = '';
        outputBytes = 0;
      } else if (event.type === 'usage') {
        usage = event.usage;
      } else if (event.type === 'completed') {
        usage = event.usage;
        stopReason = normalizeSamplingStopReason(event.finishReason);
      }
    }
  } catch (streamError) {
    if (!stoppedEarly) throw streamError;
  }
  return {text, outputBytes, stopReason, usage};
}
