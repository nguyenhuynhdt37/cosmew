import {InvalidToolInputError, JSONParseError, NoSuchToolError} from 'ai';
import {
  FutrynError,
  idSchema,
  type ModelEvent,
  type ProviderReplay,
  type ToolCall,
  type Usage,
} from '@cosmew/contracts';

export type GenerateOutput = {
  text: string;
  calls: ToolCall[];
  usage: Usage;
  finishReason: string;
  providerReplay?: ProviderReplay;
};

export type StreamToolCallPart = {
  toolCallId: string;
  toolName: string;
  input: unknown;
  invalid?: boolean;
  providerExecuted?: boolean;
  error?: unknown;
};

export type ClassifiedStreamToolCall =
  {kind: 'held'; recoverable: boolean; name: string; input: unknown} | {kind: 'emit'; unknown: boolean};

export function classifyStreamToolCall(
  part: StreamToolCallPart,
  reportHiddenTools: readonly string[] | undefined,
  toolNames: ReadonlySet<string>,
): ClassifiedStreamToolCall {
  const invalid = 'invalid' in part && part.invalid;
  // SDK phát tool-error tổng hợp cho tool có sẵn ở runtime nhưng bị policy/deferral giữ lại
  // khỏi `tools`. Chỉ chuyển các lời gọi hợp lệ đó sang router/dispatcher
  // (UNKNOWN_TOOL / DENIED); khả năng thực sự chưa quảng bá vẫn giữ lỗi PROTOCOL.
  const allowedHidden = reportHiddenTools?.includes(part.toolName) ?? false;
  const unknown =
    Boolean(allowedHidden) &&
    Boolean(invalid) &&
    !part.providerExecuted &&
    NoSuchToolError.isInstance(part.error) &&
    typeof part.input === 'object' &&
    part.input !== null;
  const recoverableInvalid =
    Boolean(invalid) &&
    !unknown &&
    !part.providerExecuted &&
    idSchema.safeParse(part.toolName).success &&
    toolNames.has(part.toolName) &&
    (InvalidToolInputError.isInstance(part.error) ||
      JSONParseError.isInstance(part.error) ||
      (part.error !== undefined && !NoSuchToolError.isInstance(part.error)));
  if (recoverableInvalid) {
    const safeInput =
      part.input !== null && typeof part.input === 'object' && !Array.isArray(part.input)
        ? part.input
        : {
            __cosmew_invalid_json__:
              typeof part.input === 'string' ? part.input : (JSON.stringify(part.input ?? '') ?? ''),
          };
    return {kind: 'held', recoverable: true, name: part.toolName, input: safeInput};
  }
  if (invalid && !unknown) {
    return {kind: 'held', recoverable: false, name: part.toolName, input: part.input};
  }
  return {kind: 'emit', unknown};
}

/**
 * Bỏ phong bì phát lại của SDK mỗi khi chuỗi tool call lệch khỏi các lời gọi đã phát
 * (vd khi các lời gọi lỗi có thể phục hồi bị giữ đến lúc kết thúc) để yêu cầu sau / `--resume`
 * không bao giờ dính `INVALID_INPUT`.
 */
export function filterStreamReplay(
  rawReplay: ProviderReplay | undefined,
  emittedCallIds: readonly string[],
): ProviderReplay | undefined {
  if (!rawReplay) return undefined;
  const replayCallIds = rawReplay.parts.filter(p => p.type === 'tool-call').map(p => p.callId);
  const replayMatchesCalls =
    replayCallIds.length === emittedCallIds.length && replayCallIds.every((id, index) => id === emittedCallIds[index]);
  return replayMatchesCalls ? rawReplay : undefined;
}

export function reconcileGenerateReplay(
  calls: ToolCall[],
  rawReplay: ProviderReplay | undefined,
): {orderedCalls: ToolCall[]; providerReplay?: ProviderReplay} {
  if (!rawReplay) return {orderedCalls: calls};
  const replayCallIds = rawReplay.parts.filter(p => p.type === 'tool-call').map(p => p.callId);
  const byId = new Map(calls.map(c => [c.id, c]));
  if (replayCallIds.length === calls.length && replayCallIds.every(id => byId.has(id))) {
    return {
      orderedCalls: replayCallIds.map(id => byId.get(id)!),
      providerReplay: rawReplay,
    };
  }
  return {orderedCalls: calls};
}

export async function collectStreamEvents(
  events: AsyncIterable<ModelEvent>,
  onObservedOutput?: () => void,
): Promise<GenerateOutput> {
  let text = '';
  const calls: ToolCall[] = [];
  let providerReplay: ProviderReplay | undefined;
  let completion: {usage: Usage; finishReason: string} | undefined;
  for await (const event of events) {
    if (event.type !== 'started') onObservedOutput?.();
    if (event.type === 'responseDiscarded') {
      text = '';
      calls.length = 0;
      providerReplay = undefined;
    } else if (event.type === 'textDelta') text += event.text;
    else if (event.type === 'toolCallComplete') calls.push(event.call);
    else if (event.type === 'providerReplay') providerReplay = event.replay;
    else if (event.type === 'completed') completion = event;
  }
  if (!completion) throw new FutrynError('PROTOCOL');
  return {
    text,
    calls,
    usage: completion.usage,
    finishReason: completion.finishReason,
    ...(providerReplay ? {providerReplay} : {}),
  };
}
